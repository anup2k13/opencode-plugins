import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runTurn, type Turn } from "../src/acp"
import { prompt, stream } from "../src/bridge"

const cwd = mkdtempSync(join(tmpdir(), "antigravity-test-"))
afterAll(() => rmSync(cwd, { recursive: true, force: true }))
const binary = join(cwd, "agy")
writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${import.meta.dir}/agent.ts"\n`, { mode: 0o700 })

function turn(overrides: Partial<Turn> = {}) {
  const output: string[] = []
  const ids: string[] = []
  const done = runTurn({
    binary, cwd, model: "example-low", plan: false, signal: AbortSignal.timeout(3000),
    prompt: [{ type: "text", text: "hello" }],
    async remember(id) { ids.push(id) },
    async approve() {},
    write(text) { output.push(text) },
    ...overrides,
  })
  return { done, ids, output }
}

test("new turn saves its ID, selects the requested model and approves only once", async () => {
  const t = turn()
  await t.done
  expect(t.ids).toEqual(["saved-thread"])
  expect(t.output).toEqual(["example-low:new", "once"])
})

test("resume suppresses replay and fails closed on permission rejection", async () => {
  const t = turn({ previous: "saved-thread", async approve() { throw Error("denied") } })
  await t.done
  expect(t.ids).toEqual([])
  expect(t.output).toEqual(["example-low:resumed", "cancelled"])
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
