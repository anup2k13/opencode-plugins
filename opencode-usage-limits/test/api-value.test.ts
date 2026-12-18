import { expect, test } from "bun:test"
import { dollars, estimate } from "../src/pricing.ts"
import { baseline, claudeReset, windowStart, windowValue } from "../src/windows.ts"
import type { UsageWindow } from "../src/types.ts"

const hour = 3600_000
const start = 1_800_000_000_000
const five: UsageWindow = { key: "five_hour", usedPercent: 10, resetsAt: start + 5 * hour, limited: false }
const weekly: UsageWindow = { ...five, key: "weekly", usedPercent: 40, resetsAt: start + 7 * 24 * hour }
const cost = (usd: number) => ({ usd, priced: 1, missing: 0 })

test("mid-window calibration survives polls and extrapolates each limit independently", () => {
  const short = baseline(undefined, five, start + hour)
  const week = baseline(undefined, weekly, start + hour)
  expect(baseline(short, { ...five, usedPercent: 15, resetsAt: five.resetsAt! + 3000 }, start + 2 * hour)).toEqual({ ...short, peak: 15 })
  expect(windowValue(short, 15, cost(2), cost(2))).toEqual({ used: "~$6.00 est.", full: "~$40.00" })
  expect(windowValue(week, 41, cost(2), cost(2))).toEqual({ used: "~$82.00 est.", full: "~$200.00" })
  expect(windowValue(short, 15, cost(12), cost(2)).used).toBe("~$12.00 logged")
})

test("first and flat readings project from the full recorded window", () => {
  const base = baseline(undefined, five, start + hour)
  expect(windowValue(base, 10, cost(1))).toEqual({ used: "~$1.00 logged", full: "~$10.00" })
  expect(windowValue(base, 10, cost(1), cost(1)).full).toBe("~$10.00")
  expect(windowValue(base, 15, cost(1), cost(0)).full).toBe("~$6.67")
  expect(windowValue(base, 100, cost(4), cost(3)).full).toBe("~$4.00")
})

test("unusable readings show why a forecast is not available", () => {
  const base = baseline(undefined, five, start + hour)
  expect(windowValue(base, 0, cost(1)).full).toBe("waiting")
  expect(windowValue(base, 10, cost(0)).full).toBe("waiting")
  expect(windowValue(base, 15, { ...cost(2), missing: 1 }, cost(1))).toEqual({ used: "~$2.00 (partial)", full: "n/a" })
})

test("a reset retires only its own calibration, even when the first poll is above zero", () => {
  for (const w of [five, weekly]) {
    const base = baseline(undefined, w, start + hour)
    expect(windowStart(w, start + hour)).toBe(start)
    const next = { ...w, resetsAt: w.resetsAt! + (w.resetsAt! - start), usedPercent: 2 }
    const fresh = baseline(base, next, w.resetsAt! + 240_000)
    expect(windowStart(next, fresh.at)).toBe(w.resetsAt!)
    expect(windowValue(fresh, 20, cost(7), cost(3))).toEqual({ used: "~$7.00", full: "~$35.00" })
  }
})

test("an early reset with an unchanged reset time restarts the cost window at detection", () => {
  // Tracked from 0%: the stored percentage stays 0, so only the peak can reveal the drop.
  const empty = baseline(undefined, { ...weekly, usedPercent: 0 }, start + 60_000)
  expect(empty.complete).toBe(true)
  const busy = baseline(empty, { ...weekly, usedPercent: 60 }, start + 2 * 24 * hour)
  expect(busy).toEqual({ ...empty, peak: 60 })
  expect(baseline(busy, { ...weekly, usedPercent: 45 }, start + 2 * 24 * hour + 1)).not.toEqual(busy)
  const at = start + 3 * 24 * hour
  const reset = baseline(busy, { ...weekly, usedPercent: 0 }, at)
  expect(reset).toEqual({ at, percent: 0, reset: weekly.resetsAt, complete: true, since: at })
  expect(windowStart(weekly, at, reset)).toBe(at)
  // Later polls keep the reset point; spend since it is priced as a fresh window.
  const later = baseline(reset, { ...weekly, usedPercent: 10, resetsAt: weekly.resetsAt! + 2000 }, at + hour)
  expect(later).toEqual({ ...reset, peak: 10 })
  expect(windowStart(weekly, at + hour, later)).toBe(at)
  expect(windowValue(later, 10, cost(5))).toEqual({ used: "~$5.00", full: "~$50.00" })
})

test("a reset seen only after usage resumed is calibrated from the reset point", () => {
  const base = baseline(undefined, weekly, start + hour)
  const at = start + 4 * 24 * hour
  // OpenCode was closed during the reset; the first reading afterwards is 4%.
  const reset = baseline(base, { ...weekly, usedPercent: 4 }, at)
  expect(reset).toEqual({ at, percent: 4, reset: weekly.resetsAt, complete: false, since: at })
  expect(windowStart(weekly, at, reset)).toBe(at)
  // Everything recorded since the reset point is the sample: $2 for 10 points.
  expect(windowValue(reset, 14, cost(2), cost(2))).toEqual({ used: "~$2.80 est.", full: "~$20.00" })
  expect(windowValue(reset, 4, cost(0)).full).toBe("waiting")
})

test("rounding and drift are not resets", () => {
  const base = baseline(undefined, weekly, start + hour)
  const up = baseline(base, { ...weekly, usedPercent: 41 }, start + 2 * hour)
  expect(baseline(up, { ...weekly, usedPercent: 40, resetsAt: weekly.resetsAt! - 3000 }, start + 3 * hour)).toBe(up)
  expect(baseline(up, { ...weekly, usedPercent: 40.5 }, start + 3 * hour)).toBe(up)
  // Antigravity reports fine fractions.
  const tiny = baseline(undefined, { ...five, usedPercent: 0.2 }, start + hour)
  expect(baseline(tiny, { ...five, usedPercent: 0.15 }, start + 2 * hour)).toBe(tiny)
  expect(windowStart(weekly, start + 3 * hour, up)).toBe(start)
})

test("a normal rollover keeps using the reported window and forgets the old reset point", () => {
  const at = start + 2 * 24 * hour
  const reset = baseline(baseline(undefined, weekly, start + hour), { ...weekly, usedPercent: 0 }, at)
  const next = { ...weekly, usedPercent: 30, resetsAt: weekly.resetsAt! + 7 * 24 * hour }
  const fresh = baseline(reset, next, weekly.resetsAt! + hour)
  expect(fresh).toEqual({ at: weekly.resetsAt! + hour, percent: 30, reset: next.resetsAt, complete: true })
  expect(windowStart(next, fresh.at, fresh)).toBe(weekly.resetsAt!)
})

test("5-hour baseline resets: kept, moved, or cleared reset times", () => {
  const base = baseline(undefined, { ...five, usedPercent: 70 }, start + hour)
  const at = start + 2 * hour
  // Same reset time (Claude keeps the old one).
  expect(baseline(base, { ...five, usedPercent: 0 }, at)).toEqual({ at, percent: 0, reset: five.resetsAt, complete: true, since: at })
  // The provider restarted the window at the first request after the reset (ChatGPT).
  const moved = { ...five, usedPercent: 3, resetsAt: start + 90 * 60_000 + 5 * hour }
  const restarted = baseline(base, moved, at)
  expect(restarted).toEqual({ at, percent: 3, reset: moved.resetsAt, complete: true, since: start + 90 * 60_000 })
  expect(windowStart(moved, at, restarted)).toBe(start + 90 * 60_000)
  // No session yet after the reset: the trailing 5 hours would include old spend.
  const idle = { ...five, usedPercent: 0, resetsAt: null }
  const cleared = baseline(base, idle, at)
  expect(windowStart(idle, at, cleared)).toBe(at)
  expect(baseline(cleared, idle, at + 5 * 60_000)).toBe(cleared)
  // A normal 5-hour rollover after the session ended is not an early reset.
  const after = { ...five, usedPercent: 5, resetsAt: five.resetsAt! + hour + 5 * hour }
  const rolled = baseline(base, after, five.resetsAt! + 2 * hour)
  expect(rolled.since).toBeUndefined()
  expect(windowStart(after, rolled.at, rolled)).toBe(five.resetsAt! + hour)
  // A weekly meter whose percentage only rose keeps its own window.
  const week = baseline(undefined, weekly, start + hour)
  const busier = baseline(week, { ...weekly, usedPercent: 45 }, at)
  expect(busier.since).toBeUndefined()
  expect(windowStart(weekly, at, busier)).toBe(start)
  // A partial weekly reset (e.g. only one model family refunded) counts from detection.
  const partial = baseline(busier, { ...weekly, usedPercent: 30 }, at + hour)
  expect(partial).toEqual({ at: at + hour, percent: 30, reset: weekly.resetsAt, complete: false, since: at + hour })
})

test("a Claude reset prices the weekly API value from the same 5-hour start", () => {
  const t0 = start
  const t1 = start + 2 * hour
  const fiveWindow = { ...five, usedPercent: 20, resetsAt: t1 + 5 * hour }
  const weekWindow = { ...weekly, usedPercent: 1 }
  const fiveBefore = baseline(undefined, { ...five, usedPercent: 80, resetsAt: t1 + 30 * 60_000 }, t0)
  const weekBefore = baseline(undefined, { ...weekly, usedPercent: 60 }, t0)
  const fiveBase = baseline(fiveBefore, fiveWindow, t1)
  const weekBase = baseline(weekBefore, weekWindow, t1)
  expect(fiveBase).toEqual({ at: t1, percent: 20, reset: fiveWindow.resetsAt, complete: true, since: t1 })
  expect(weekBase).toEqual({ at: t1, percent: 1, reset: weekWindow.resetsAt, complete: false, since: t1 })

  const aligned = claudeReset("claude-agent", fiveWindow, weekWindow, fiveBase, weekBase, t1)!
  expect(aligned.five).toBe(fiveBase)
  expect(aligned.week).toEqual({ ...weekBase, complete: true })
  expect(windowStart(fiveWindow, t1, aligned.five)).toBe(t1)
  expect(windowStart(weekWindow, t1, aligned.week)).toBe(t1)
  expect(windowValue(aligned.five, 20, cost(2)).used).toBe(windowValue(aligned.week, 1, cost(2)).used)
})

test("a weekly meter first seen empty just after a Claude reset counts from the 5-hour start", () => {
  const resetAt = start + 2 * hour
  const at = resetAt + 2 * 60_000
  const fiveWindow = { ...five, usedPercent: 2, resetsAt: resetAt + 5 * hour }
  const weekWindow = { ...weekly, usedPercent: 0 }
  const fiveBase = baseline(undefined, fiveWindow, at)
  const weekBase = baseline(undefined, weekWindow, at)
  expect(fiveBase.complete).toBe(false)
  expect(weekBase).toEqual({ at, percent: 0, reset: weekWindow.resetsAt, complete: true })
  expect(windowStart(weekWindow, at, weekBase)).toBe(start)

  const aligned = claudeReset("claude-agent", fiveWindow, weekWindow, fiveBase, weekBase, at)!
  expect(aligned.five).toEqual({ ...fiveBase, complete: true, since: resetAt })
  expect(aligned.week).toEqual({ ...weekBase, complete: true, since: resetAt })
  expect(windowStart(fiveWindow, at, aligned.five)).toBe(resetAt)
  expect(windowStart(weekWindow, at, aligned.week)).toBe(resetAt)
  expect(windowValue(aligned.five, 5, cost(0.4)).used).toBe(windowValue(aligned.week, 0.2, cost(0.4)).used)
})

test("normal Claude windows and other providers keep their own API windows", () => {
  const at = start + hour
  const fiveWindow = { ...five, usedPercent: 20 }
  const weekWindow = { ...weekly, usedPercent: 40 }
  const fiveBase = baseline(undefined, fiveWindow, at)
  const weekBase = baseline(undefined, weekWindow, at)
  expect(fiveBase.since).toBeUndefined()
  expect(claudeReset("claude-agent", fiveWindow, weekWindow, fiveBase, weekBase, at)).toBeUndefined()
  // A weekly meter first seen empty long before this 5-hour window stays put.
  const old = { ...weekBase, percent: 0, at: start - hour, complete: true }
  expect(claudeReset("claude-agent", fiveWindow, weekWindow, fiveBase, old, at)).toBeUndefined()
  expect(claudeReset("openai", fiveWindow, weekWindow, { ...fiveBase, since: at }, weekBase, at)).toBeUndefined()
})

// ChatGPT reports each window's length and starts a new period at the first request after a reset.
const W = 7 * 24 * hour
const codexWeek = (usedPercent: number, resetsAt: number): UsageWindow => ({ key: "weekly", usedPercent, resetsAt, windowMs: W, limited: false })

test("ChatGPT reset: estimated reset time while idle, then the exact start of the new period", () => {
  const busy = baseline(undefined, codexWeek(60, start + W), start + hour)
  const at = start + 2 * 24 * hour
  // Reset used; no request yet, so the reset time is an estimate of about now + 7 days (server clock 2 s ahead).
  const idle = codexWeek(0, at + W + 2000)
  const reset = baseline(busy, idle, at)
  expect(reset).toEqual({ at, percent: 0, reset: idle.resetsAt, complete: true })
  expect(windowStart(idle, at, reset)).toBe(at)
  expect(windowValue(reset, 0, cost(0))).toEqual({ used: "~$0.00", full: "waiting" })
  // Still idle at the next check: the estimate moves along, nothing is counted.
  const idleLater = codexWeek(0, at + 5 * 60_000 + W)
  const still = baseline(reset, idleLater, at + 5 * 60_000)
  expect(still.complete).toBe(true)
  expect(windowStart(idleLater, still.at, still)).toBe(still.at)
  // The first request two minutes later starts the period; the next check sees 3%.
  const first = at + 7 * 60_000
  const used = codexWeek(3, first + W)
  const fresh = baseline(still, used, at + 10 * 60_000)
  expect(fresh).toEqual({ at: at + 10 * 60_000, percent: 3, reset: first + W, complete: true })
  expect(windowStart(used, fresh.at, fresh)).toBe(first)
  expect(windowValue(fresh, 3, cost(1.5))).toEqual({ used: "~$1.50", full: "~$50.00" })
  // A request within a minute of the estimate keeps the baseline; the start still follows the reported reset.
  const soon = codexWeek(1, at + 30_000 + W)
  expect(baseline(reset, soon, at + 60_000)).toEqual({ ...reset, peak: 1 })
  expect(windowStart(soon, at + 60_000, reset)).toBe(at + 30_000)
})

test("ChatGPT reset: the old reset time first, then a re-anchored period", () => {
  const busy = baseline(undefined, codexWeek(60, start + W), start + hour)
  const at = start + 2 * 24 * hour
  const reset = baseline(busy, codexWeek(0, start + W), at)
  expect(reset.since).toBe(at)
  // The period restarts at the first request, after the reset was seen: exact again.
  const first = at + 3 * 60_000
  const used = codexWeek(2, first + W)
  const next = baseline(reset, used, at + 5 * 60_000)
  expect(next).toEqual({ at: at + 5 * 60_000, percent: 2, reset: first + W, complete: true })
  expect(windowStart(used, next.at, next)).toBe(first)
})

test("ChatGPT reset missed while OpenCode was closed: the moved reset time still dates the new period", () => {
  const before = baseline(undefined, codexWeek(30, start + W), start + hour)
  // A reset and two days of use elsewhere later, the meter reads more than before.
  const first = start + 3 * 24 * hour
  const later = codexWeek(45, first + W)
  const seen = baseline(before, later, first + 2 * 24 * hour)
  expect(seen).toEqual({ at: first + 2 * 24 * hour, percent: 45, reset: first + W, complete: true })
  expect(windowStart(later, seen.at, seen)).toBe(first)
})

test("reported window lengths and clock skew", () => {
  const month = 30 * 24 * hour
  const go: UsageWindow = { key: "weekly", usedPercent: 20, resetsAt: start + month, windowMs: month, limited: false }
  const base = baseline(undefined, go, start + 10 * 24 * hour)
  expect(base.complete).toBe(false)
  expect(windowStart(go, base.at, base)).toBe(start)
  expect(baseline(base, { ...go, usedPercent: 25 }, start + 20 * 24 * hour)).toEqual({ ...base, peak: 25 })
  // A start more than a minute in the future is not a clock difference: the value stays unavailable.
  expect(windowStart(codexWeek(0, start + W + 2 * 60_000), start)).toBe(start + 2 * 60_000)
})

test("Claude aliases, reasoning, cache, and per-request context tiers", () => {
  const model = { providerID: "claude-agent", id: "opus" }
  const models = [{ ...model, name: "Opus 5.5", modelID: "opus", cost: [] }]
  const rate = { input: 4, output: 20, cache_read: 0.2, cache_write: 5,
    tiers: [{ tier: { size: 200_000 }, input: 8, output: 40, cache_read: 0.4, cache_write: 10 }] }
  const data = { anthropic: { models: { "claude-opus-5-5": { cost: rate } } } }
  const row = { model, tokens: { input: 100_000, output: 10_000, reasoning: 5000, cache: { read: 100_000, write: 10_000 } } }
  expect(estimate([row], data, models).usd).toBeCloseTo(1.54)
  expect(estimate([row], data, models, true).usd).toBeCloseTo(0.77)
  expect(dollars(estimate([row], {}, models))).toBe("n/a")
  expect(dollars(estimate([row, { ...row, model: { ...model, id: "unknown" } }], data, models))).toBe("~$1.54 (partial)")
})
