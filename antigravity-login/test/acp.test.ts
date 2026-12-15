import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runTurn, Sessions, type Turn } from "../src/acp"
import { approvalChoices, questionFields } from "../src/permissions"
import { prompt, stream } from "../src/bridge"

const cwd = mkdtempSync(join(tmpdir(), "antigravity-test-"))
afterAll(() => rmSync(cwd, { recursive: true, force: true }))
const binary = join(cwd, "agy")
writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${import.meta.dir}/agent.ts" "$@"\n`, { mode: 0o700 })

function turn(overrides: Partial<Turn> = {}, pool?: Sessions) {
  const output: string[] = []
  const ids: string[] = []
  const input: Turn = {
    binary, cwd, model: "example-low", mode: "default", signal: AbortSignal.timeout(3000),
    prompt: [{ type: "text", text: "hello" }],
    async remember(id) { ids.push(id) },
    async approve() { return "once" },
    write(text) { output.push(text) },
    ...overrides,
  }
  const done = pool ? pool.run("thread", input) : runTurn(input)
  return { done, ids, output }
}

test("new turn saves its ID, selects the requested model and approves only once", async () => {
  const t = turn()
  await t.done
  expect(t.ids).toEqual(["saved-thread"])
  expect(t.output).toEqual(["example-low:new", "once"])
})

test("the exact CLI approval ID is used, unknown choices and plan edits fail closed", async () => {
  for (const [mode, choice, expected] of [
    ["default", "always", "always"], ["auto", "deny", "deny"],
    ["plan", "always", "deny"], ["default", "unoffered", "deny"],
  ] as const) {
    const t = turn({ mode, async approve(request) {
      expect(approvalChoices(request).map(o => o.label)).toEqual(["Allow once", "Deny", "Allow always"])
      return choice
    } })
    await t.done
    expect(t.output.at(-1)).toBe(expected)
  }
})

test("reuses a thread for compaction, restarts for both Turbo transitions", async () => {
  const pool = new Sessions()
  try {
    const prompt = [{ type: "text" as const, text: "settings" }]
    const previous = "saved-thread"
    for (const [options, expected] of [
      [{ mode: "accept-edits", effort: "high" }, "1:settings:accept-edits:high:false"],
      [{ previous, compact: true }, "2:/compact:default:low:false"],
      [{ previous, mode: "turbo" }, "1:settings:default::true"],
      [{ previous, mode: "auto" }, "1:settings:auto::false"],
    ] as const) {
      const t = turn({ prompt, ...options }, pool)
      await t.done
      expect(t.output).toEqual([expected])
    }
  } finally { pool.close() }
})

test("activity is separated from assistant Markdown", async () => {
  const activity: string[] = []
  const t = turn({ prompt: [{ type: "text", text: "activity" }], activity: text => activity.push(text.trim()) })
  await t.done
  expect(activity).toEqual(["Read example.ts"])
  expect(t.output.join("")).not.toContain("example.ts")
})

test("question fields preserve labels and wire values", () => {
  const fields = questionFields({ properties: {
    q1: { type: "string", oneOf: [{ const: "x", title: "Choose X" }] },
    q2: { type: "array", items: { type: "string", enum: ["a", "b"] } },
  } })
  expect(fields?.[0]).toMatchObject({ type: "string", options: [{ value: "x", label: "Choose X" }] })
  expect(fields?.[1].type).toBe("multiselect")
})

test("resume suppresses replay and fails closed on permission rejection", async () => {
  const t = turn({ previous: "saved-thread", async approve() { throw Error("denied") } })
  await t.done
  expect(t.ids).toEqual([])
  expect(t.output).toEqual(["example-low:resumed", "deny"])
})

test("a missing CLI thread can recover from history; other resume failures never resend", async () => {
  const recover = () => [{ type: "text" as const, text: "settings" }]
  const t = turn({ previous: "missing", recover })
  await t.done
  expect(t.ids).toEqual(["saved-thread"])
  expect(t.output.at(-1)).toBe("1:settings:default::false")
  const failed = turn({ previous: "other-error", recover })
  await expect(failed.done).rejects.toThrow()
  expect(failed.ids).toEqual([])
})

test("stream cancellation interrupts an active ACP turn", async () => {
  let done: ReturnType<typeof runTurn> | undefined
  const response = stream("model", new AbortController().signal, (write, signal) => {
    done = turn({ signal, write, prompt: [{ type: "text", text: "wait" }] }).done
    return done
  })
  const reader = response.body!.getReader()
  await reader.read()
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("example-low:new")
  await reader.cancel()
  await expect(done).rejects.toThrow("cancelled")
})

test("ACP usage is emitted once, with inclusive prompt and completion totals", async () => {
  const response = stream("model", new AbortController().signal, (write, signal) => turn({ signal, write }).done)
  const frames = (await response.text()).split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)))
  expect(frames.filter(frame => frame.usage).map(frame => frame.usage)).toEqual([{
    prompt_tokens: 11276, completion_tokens: 13, total_tokens: 11289,
    prompt_tokens_details: { cached_tokens: 8835, cache_write_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 11 },
  }])
})

test("resumed prompts include only new user content and inline images", () => {
  expect(prompt([
    { role: "user", content: "old" }, { role: "assistant", content: "reply" },
    { role: "user", content: [{ type: "text", text: "new" }, { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } }] },
  ], true)).toEqual([{ type: "text", text: "new" }, { type: "image", mimeType: "image/png", data: "YQ==" }])
})
