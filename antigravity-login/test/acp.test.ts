import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describeTool, runTurn, Sessions, sumUsage, type Decision, type Turn } from "../src/acp"
import { checks, commands, elicitationText, pattern, permissionQuestion } from "../src/permissions"
import { prompt, stream } from "../src/bridge"
import { describeError } from "../src/errors"
import { titleFrom } from "../src/server"

const cwd = mkdtempSync(join(tmpdir(), "antigravity-test-"))
afterAll(() => rmSync(cwd, { recursive: true, force: true }))
const binary = join(cwd, "agy")
writeFileSync(binary, `#!/bin/sh\nBUN_BE_BUN=1 exec "${process.execPath}" "${import.meta.dir}/agent.ts" "$@"\n`, { mode: 0o700 })
const allow: Decision = { allow: true }

function turn(overrides: Partial<Turn> = {}, pool?: Sessions) {
  const output: string[] = []
  const ids: string[] = []
  const input: Turn = {
    binary, cwd, model: "example-low", mode: "default", signal: AbortSignal.timeout(5000),
    prompt: [{ type: "text", text: "hello" }],
    async remember(id) { ids.push(id) },
    async approve() { return allow },
    write(text) { output.push(text) },
    ...overrides,
  }
  const done = pool ? pool.run("thread", input) : runTurn(input)
  return { done, ids, output }
}

test("a new turn saves its ID, selects the model and answers an approval with allow once", async () => {
  const t = turn()
  await t.done
  expect(t.ids).toEqual(["saved-thread"])
  expect(t.output).toEqual(["example-low:new", "once"])
})

test("OpenCode's decision picks the agent's one-time options; Always allow is never persisted in the agent", async () => {
  for (const [decision, expected] of [
    [{ allow: true }, "once"], [{ allow: false }, "deny"], [undefined, "deny"],
  ] as const) {
    const t = turn({ async approve() { return decision } })
    await t.done
    expect(t.output.at(-1)).toBe(expected)
  }
  const failed = turn({ async approve() { throw new Error("permission service down") } })
  await failed.done
  expect(failed.output.at(-1)).toBe("deny")
})

test("a plain rejection ends the turn quietly, like rejecting a built-in tool", async () => {
  const t = turn({ async approve() { return { allow: false, stop: true } } })
  expect(await t.done).toBeUndefined()
  expect(t.output).toEqual(["example-low:new"])
})

test("tool requests become the same permission checks OpenCode's own tools use", () => {
  const bash = checks({ toolCallId: "1", kind: "execute", rawInput: { CommandLine: "git status -sb && ls -la | head" } }, cwd)
  expect(bash).toEqual([{ action: "shell", resources: ["git status -sb", "ls -la", "head"], save: ["git status *", "ls *", "head *"] }])
  expect(checks({ toolCallId: "2", kind: "edit", locations: [{ path: join(cwd, "src/a.ts") }] }, cwd))
    .toEqual([{ action: "edit", resources: ["src/a.ts"], save: ["src/a.ts"] }])
  expect(checks({ toolCallId: "3", kind: "edit", rawInput: { TargetFile: "/etc/hosts" } }, cwd)).toEqual([
    { action: "external_directory", resources: ["/etc/*"] },
    { action: "edit", resources: ["/etc/hosts"], save: ["/etc/hosts"] },
  ])
  expect(checks({ toolCallId: "4", kind: "fetch", rawInput: { Url: "https://example.com" } }, cwd)[0].action).toBe("webfetch")
  expect(checks({ toolCallId: "5", title: "browser_click" }, cwd)).toEqual([{ action: "antigravity", resources: ["browser_click"], save: ["browser_click"] }])
  expect(commands(`echo "a && b" ; FOO=1 npm run test`)).toEqual([`echo "a && b"`, "FOO=1 npm run test"])
  expect(pattern("FOO=1 npm run test")).toBe("npm run *")
})

test("questions appear in the transcript and end the turn so the next message answers them", async () => {
  for (const input of ["question", "interaction"]) {
    const questions: string[] = []
    const t = turn({
      prompt: [{ type: "text", text: input }], question: text => questions.push(text),
      questionText: { permission: permissionQuestion, form: elicitationText },
    })
    await t.done
    expect(questions).toHaveLength(1)
  }
  expect(elicitationText("Which environment?", { type: "object", properties: { c: { type: "string", enum: ["dev", "test"] } } }))
    .toBe("**Which environment?**\n\n1. dev\n2. test\n\n_Reply with your choice to continue._")
})

test("tool activity is short, relative and separate from the reply; context and title are reported", async () => {
  const activity: string[] = []
  const sizes: number[] = []
  const titles: string[] = []
  const t = turn({
    prompt: [{ type: "text", text: "activity" }], activity: text => activity.push(text.trim()),
    context: (_used, size) => sizes.push(size), title: title => titles.push(title),
  })
  await t.done
  expect(activity).toEqual(["Read src/example.ts"])
  expect(t.output.join("")).toBe("looked")
  expect(sizes).toEqual([1048576])
  expect(titles).toEqual(["Agent title"])
  expect(describeTool({ kind: "execute", rawInput: { CommandLine: "npm test" } }, cwd)).toBe("$ npm test")
  expect(describeTool({ title: "Run ask_question" }, cwd)).toBe("Ask question")
})

test("guidance sent during a turn reaches the running prompt and sums usage across both parts", async () => {
  const pool = new Sessions()
  try {
    const t = turn({ prompt: [{ type: "text", text: "wait" }] }, pool)
    while (!pool.busy("thread")) await Bun.sleep(10)
    await pool.steer("thread", "use tabs")
    const usage = await t.done
    expect(t.output).toEqual(["example-low:new", "steered:use tabs"])
    expect(usage).toEqual({
      inputTokens: 1500, cachedReadTokens: 11000, cachedWriteTokens: undefined,
      outputTokens: 350, thoughtTokens: 150, totalTokens: 12850,
    })
    expect(pool.busy("thread")).toBe(false)
  } finally { pool.close() }
})

test("a message sent mid-turn ends the step and the next step continues the same agent turn with combined usage", async () => {
  const pool = new Sessions()
  try {
    const first = turn({ prompt: [{ type: "text", text: "wait" }] }, pool)
    // Wait for the agent's first reply text, so the step ends mid-turn rather than before the reply starts.
    while (!pool.busy("thread") || !first.output.length) await Bun.sleep(10)
    expect(pool.release("thread")).toBe(true)
    expect(await first.done).toBeUndefined()
    expect(first.output).toEqual(["example-low:new"])
    const next = turn({ previous: "saved-thread", prompt: [{ type: "text", text: "use tabs" }] }, pool)
    const usage = await next.done
    expect(next.output).toEqual(["steered:use tabs"])
    expect(usage?.totalTokens).toBe(12850)
    expect(pool.release("thread")).toBe(false)
    expect(sumUsage(undefined, usage)).toEqual(usage)
    expect(sumUsage(usage, undefined)).toEqual(usage)
  } finally { pool.close() }
})

test("reuses a thread for compaction and settings", async () => {
  const pool = new Sessions()
  try {
    const prompt = [{ type: "text" as const, text: "settings" }]
    for (const [options, expected] of [
      [{ mode: "accept-edits", effort: "high" }, "1:settings:accept-edits:high"],
      [{ previous: "saved-thread", compact: true }, "2:/compact:default:low"],
      [{ previous: "saved-thread", mode: "auto" }, "3:settings:auto:low"],
    ] as const) {
      const t = turn({ prompt, ...options }, pool)
      await t.done
      expect(t.output).toEqual([expected])
    }
  } finally { pool.close() }
})

test("selects bare family ID + advertised thought_level config when ACP lists family models, and skips thought_level on non-thinking models", async () => {
  const familyBinary = join(cwd, "agy-family")
  writeFileSync(
    familyBinary,
    `#!/bin/sh\nMOCK_ACP_MODEL_MODE=family BUN_BE_BUN=1 exec "${process.execPath}" "${import.meta.dir}/agent.ts" "$@"\n`,
    { mode: 0o700 },
  )
  const pool = new Sessions()
  try {
    const prompt = [{ type: "text" as const, text: "model-settings" }]
    const t1 = turn({ binary: familyBinary, model: "gemini-helium-xhigh", modelFamily: "gemini-helium", effort: "xhigh", prompt }, pool)
    await t1.done
    expect(t1.output).toEqual(["1:gemini-helium:xhigh"])

    // Returning to default effort resets thought_level back to the model's recorded default ("high").
    const t2 = turn({ binary: familyBinary, previous: "saved-thread", model: "gemini-helium-high", modelFamily: "gemini-helium", prompt }, pool)
    await t2.done
    expect(t2.output).toEqual(["2:gemini-helium:high"])

    // Switching to a model without a thought_level config option never sends a failing set_config_option.
    const t3 = turn({ binary: familyBinary, previous: "saved-thread", model: "gemini-helium-xhigh", modelFamily: "gemini-helium", effort: "xhigh", prompt }, pool)
    await t3.done
    const t4 = turn({ binary: familyBinary, previous: "saved-thread", model: "orchestrator-neon", prompt }, pool)
    await t4.done
    expect(t4.output).toEqual(["4:orchestrator-neon:xhigh"])
  } finally { pool.close() }
})

test("selects combined effort model ID and skips thought_level when ACP advertises combined IDs without thought_level", async () => {
  const combinedBinary = join(cwd, "agy-combined")
  writeFileSync(
    combinedBinary,
    `#!/bin/sh\nMOCK_ACP_MODEL_MODE=combined-no-thought BUN_BE_BUN=1 exec "${process.execPath}" "${import.meta.dir}/agent.ts" "$@"\n`,
    { mode: 0o700 },
  )
  const t = turn({
    binary: combinedBinary,
    model: "gemini-helium-xhigh",
    modelFamily: "gemini-helium",
    effort: "xhigh",
    prompt: [{ type: "text" as const, text: "model-settings" }],
  })
  await t.done
  expect(t.output).toEqual(["1:gemini-helium-xhigh:"])
})

test("resume suppresses replay", async () => {
  const t = turn({ previous: "saved-thread" })
  await t.done
  expect(t.ids).toEqual([])
  expect(t.output).toEqual(["example-low:resumed", "once"])
})

test("a missing thread can recover from history; other resume failures never resend", async () => {
  const recover = () => [{ type: "text" as const, text: "settings" }]
  const t = turn({ previous: "missing", recover })
  await t.done
  expect(t.ids).toEqual(["saved-thread"])
  expect(t.output.at(-1)).toBe("1:settings:default:")
  const failed = turn({ previous: "other-error", recover })
  await expect(failed.done).rejects.toThrow()
  expect(failed.ids).toEqual([])
})

test("agent failures are explained in plain language", async () => {
  await expect(turn({ prompt: [{ type: "text", text: "quota" }] }).done)
    .rejects.toThrow("You've reached your Google Antigravity usage limit for now. It resets in 2h 5m.")
  await expect(turn({ authMethod: "gemini-api-key" }).done).rejects.toThrow("couldn't sign in with gemini-api-key")
  expect(describeError(new Error("dial tcp: lookup googleapis.com: no such host")).message).toContain("couldn't reach Google")
  expect(describeError(new Error("weird")).message).toBe("Antigravity: weird")
})

test("stream cancellation interrupts an active turn", async () => {
  let done: ReturnType<typeof runTurn> | undefined
  const response = stream("model", new AbortController().signal, (write, signal) => {
    done = turn({ signal, write, prompt: [{ type: "text", text: "wait" }] }).done
    return done
  })
  const reader = response.body!.getReader()
  await reader.read()
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("example-low:new")
  await reader.cancel()
  await expect(done).rejects.toThrow()
})

test("silent stretches send empty keepalive deltas that add no content", async () => {
  const response = stream("model", new AbortController().signal, (write, signal) =>
    turn({ signal, write, prompt: [{ type: "text", text: "silent" }] }).done, 50)
  const frames = (await response.text()).split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)))
  const empty = frames.filter(f => !f.choices[0].finish_reason && Object.keys(f.choices[0].delta).length === 0)
  expect(empty.length).toBeGreaterThan(1)
  expect(frames.map(f => f.choices[0].delta.content ?? "").join("")).toBe("done")
})

test("usage is emitted once, with inclusive prompt and completion totals", async () => {
  const response = stream("model", new AbortController().signal, (write, signal) => turn({ signal, write }).done)
  const frames = (await response.text()).split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)))
  expect(frames.filter(frame => frame.usage).map(frame => frame.usage)).toEqual([{
    prompt_tokens: 11276, completion_tokens: 13, total_tokens: 11289,
    prompt_tokens_details: { cached_tokens: 8835, cache_write_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 11 },
  }])
})

test("resumed prompts include only new user content and inline images", () => {
  const messages = [
    { role: "user", content: "old" }, { role: "assistant", content: "reply" },
    { role: "user", content: [{ type: "text" as const, text: "new" }, { type: "image_url" as const, image_url: { url: "data:image/png;base64,YQ==" } }] },
  ]
  expect(prompt(messages, true)).toEqual([{ type: "text", text: "new" }, { type: "image", mimeType: "image/png", data: "YQ==" }])
})

test("titles skip the title request's preamble and stay short", () => {
  expect(titleFrom("Here is the first message of the conversation:\n\nFix the **login** bug in auth.ts")).toBe("Fix the login bug in auth.ts")
  expect(titleFrom("Refactor the session pool so that each conversation keeps its own agent process alive"))
    .toBe("Refactor the session pool so that each conversation keeps…")
})

test("describeTool formats swarm, subagent, board, schedule, workflow, and checklist tool calls clearly", () => {
  expect(describeTool({ title: "Run swarm", rawInput: { action: "title", title: "Build Dashboard" } }, cwd))
    .toBe("Swarm title: Build Dashboard")
  expect(describeTool({ title: "Run swarm", rawInput: { action: "add", name: "ui-worker", model: "gemini-helium-xhigh", workspace: "share" } }, cwd))
    .toBe("Swarm add @ui-worker (gemini-helium-xhigh, share)")
  expect(describeTool({ title: "Run swarm", rawInput: { action: "kill", name: "ui-worker" } }, cwd))
    .toBe("Swarm kill @ui-worker")
  expect(describeTool({ title: "Run swarm", rawInput: { action: "model", name: "all", model: "gemini-4-carbon-high" } }, cwd))
    .toBe("Swarm model @all → gemini-4-carbon-high")
  expect(describeTool({ title: "Run post_message", rawInput: { text: "@coordinator [done] Tests pass" } }, cwd))
    .toBe("Board post: @coordinator [done] Tests pass")
  expect(describeTool({ title: "Run invoke_subagent", rawInput: { TypeName: "research", Role: "API Auditor", Model: "flash" } }, cwd))
    .toBe("Subagent research · API Auditor (flash)")
  expect(describeTool({ title: "Run schedule", rawInput: { DurationSeconds: 90, Prompt: "Check swarm status" } }, cwd))
    .toBe("Schedule (90s timer): Check swarm status")
  expect(describeTool({ title: "Run run_workflow", rawInput: { Description: "Parallel test runner" } }, cwd))
    .toBe("Workflow: Parallel test runner")
  expect(describeTool({ title: "Run update_steps", rawInput: { steps: [{ status: "done" }, { status: "in_progress" }] } }, cwd))
    .toBe("Checklist (1/2 done)")
})
