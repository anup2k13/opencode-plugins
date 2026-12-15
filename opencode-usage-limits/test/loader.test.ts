import { describe, expect, test } from "bun:test"
import { createLoader, FRESH_MS, KEEP_GOOD_MS, MIN_REFRESH_MS, UNSUPPORTED_MS } from "../src/loader.ts"
import { RateLimited, type UsageReport } from "../src/types.ts"

/** How often the sidebar polls (src/tui.tsx). */
const POLL_MS = 5 * 60_000

const ok = (at: number, used = 10): UsageReport => ({
  status: "ok",
  message: "",
  plan: null,
  via: null,
  windows: [{ key: "five_hour", usedPercent: used, resetsAt: null, limited: false }],
  checkedAt: at,
})
const err = (at: number, message: string): UsageReport => ({ status: "error", message, plan: null, via: null, windows: [], checkedAt: at })

function setup(answers: Array<(at: number) => UsageReport>, identity = () => "login-1") {
  let clock = 1_000_000
  let calls = 0
  const load = createLoader({
    now: () => clock,
    identity: async () => identity(),
    check: async () => answers[Math.min(calls++, answers.length - 1)]!(clock),
  })
  return {
    load,
    calls: () => calls,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

const used = (result: UsageReport) => result.windows[0]?.usedPercent

describe("polling", () => {
  test("every 5-minute poll gets fresh numbers", async () => {
    const poll = setup([(at) => ok(at, 1), (at) => ok(at, 2), (at) => ok(at, 3)])
    expect(used(await poll.load("p"))).toBe(1)
    poll.advance(POLL_MS)
    expect(used(await poll.load("p"))).toBe(2)
    poll.advance(POLL_MS)
    expect(used(await poll.load("p"))).toBe(3)
    expect(poll.calls()).toBe(3)
  })

  test("several OpenCode windows asking within a minute cost one request", async () => {
    const poll = setup([(at) => ok(at, 1), (at) => ok(at, 2)])
    await poll.load("p")
    poll.advance(FRESH_MS - 1)
    expect(used(await poll.load("p"))).toBe(1)
    expect(poll.calls()).toBe(1)
  })

  test("concurrent asks share one request", async () => {
    const poll = setup([(at) => ok(at)])
    await Promise.all([poll.load("p"), poll.load("p"), poll.load("p")])
    expect(poll.calls()).toBe(1)
  })

  test("a manual refresh gets new numbers after a few seconds", async () => {
    const poll = setup([(at) => ok(at, 1), (at) => ok(at, 2)])
    await poll.load("p")
    poll.advance(MIN_REFRESH_MS)
    expect(used(await poll.load("p", true))).toBe(2)
  })

  test("'no limits here' answers are rechecked rarely", async () => {
    const poll = setup([(at) => ({ ...err(at, "API key"), status: "unsupported" })])
    await poll.load("p")
    poll.advance(UNSUPPORTED_MS - 1)
    await poll.load("p")
    expect(poll.calls()).toBe(1)
  })
})

describe("problems", () => {
  test("when a provider says slow down, it waits as asked and keeps the last numbers", async () => {
    const poll = setup([
      (at) => ok(at, 5),
      () => {
        throw new RateLimited(10 * 60_000, "Claude is limiting how often usage can be checked")
      },
      (at) => ok(at, 6),
    ])
    await poll.load("p")
    poll.advance(POLL_MS)
    expect(used(await poll.load("p"))).toBe(5)
    // The next poll falls inside the wait, so the provider isn't asked (capped at 5 minutes).
    poll.advance(POLL_MS - 1)
    expect(used(await poll.load("p"))).toBe(5)
    expect(poll.calls()).toBe(2)
    poll.advance(1)
    expect(used(await poll.load("p"))).toBe(6)
  })

  test("repeated slow-downs back off further, up to 5 minutes", async () => {
    const limited = () => {
      throw new RateLimited(0, "Limited")
    }
    const poll = setup([limited])
    const waits: string[] = []
    for (const gap of [0, 30_000, 60_000, 120_000, 240_000]) {
      poll.advance(gap)
      waits.push((await poll.load("p")).message.match(/in (\d+)s/)![1]!)
    }
    expect(waits).toEqual(["30", "60", "120", "240", "300"])
  })

  test("a network hiccup keeps the last good numbers; a real error (e.g. login ended) shows", async () => {
    const poll = setup([
      (at) => ok(at, 7),
      () => {
        throw new TypeError("fetch failed")
      },
      (at) => err(at, "The Codex app's sign-in has ended"),
    ])
    await poll.load("p")
    poll.advance(POLL_MS)
    expect(used(await poll.load("p"))).toBe(7)
    // Another window asking right after the hiccup also sees the good numbers.
    poll.advance(1_000)
    expect((await poll.load("p")).status).toBe("ok")
    poll.advance(POLL_MS)
    expect((await poll.load("p")).message).toContain("sign-in has ended")
  })

  test("old good numbers aren't shown forever", async () => {
    const poll = setup([
      (at) => ok(at),
      () => {
        throw new TypeError("fetch failed")
      },
    ])
    await poll.load("p")
    poll.advance(KEEP_GOOD_MS + 1)
    expect((await poll.load("p")).status).toBe("error")
  })

  test("switching account never shows the previous account's numbers", async () => {
    let who = "login-1"
    const poll = setup([(at) => ok(at, 1), (at) => ok(at, 2)], () => who)
    await poll.load("p")
    who = "login-2"
    expect(used(await poll.load("p"))).toBe(2)
  })
})
