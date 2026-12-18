import { describe, expect, test } from "bun:test"
import { HostUnsupported } from "../../src/control/compat.ts"
import { Executor, type ExecResult } from "../../src/control/executor.ts"
import { FakeHost } from "./fake-host.ts"

function setup() {
  const host = new FakeHost()
  let draft = ""
  let ids = 0
  const exec = new Executor({
    host,
    draft: { text: () => draft, stage: (t) => void (draft = draft ? `${draft} ${t}` : t), clear: () => void (draft = "") },
    lists: {
      open: (kind): ExecResult => ({ status: "done", message: `list ${kind}` }),
      pick: async () => ({ status: "done", message: "picked" }),
      page: (_id, _rev, dir): ExecResult => ({ status: "done", message: `page ${dir}` }),
      filter: (_id, _rev, f): ExecResult => ({ status: "done", message: `filter ${f}` }),
    },
    voice: { run: (op): ExecResult => ({ status: "done", message: `voice ${op}` }) },
    status: { describe: async (topic) => `status ${topic}` },
    newMessageID: () => `msg_t${++ids}`,
    settle: async () => {},
  })
  return { host, exec, getDraft: () => draft }
}

describe("Executor", () => {
  test("dispatch refuses unreachable commands instead of a silent no-op", async () => {
    const { host, exec } = setup()
    expect((await exec.run({ type: "dispatch", commandID: "diff.close" })).status).toBe("unavailable")
    expect((await exec.run({ type: "dispatch", commandID: "session.compact" })).status).toBe("requested")
    expect(host.calls).toEqual(["dispatch session.compact"])
  })

  test("plain new session uses the native command; without it, creates and navigates", async () => {
    const { host, exec } = setup()
    expect((await exec.run({ type: "newSession" })).message).toBe("New session.")
    expect(host.calls).toEqual(["dispatch session.new"])
    host.reachable.delete("session.new")
    const r = await exec.run({ type: "newSession" })
    expect(r.status).toBe("done")
    expect(host.calls.slice(1)).toEqual(["create ses_new1", "open ses_new1"])
  })

  test("chain folds new session + model + agent into one create, then prompts that session", async () => {
    const { host, exec } = setup()
    const { completed, results } = await exec.runChain([
      { type: "newSession" },
      { type: "switchModel", providerID: "anthropic", modelID: "claude-haiku-5-5" },
      { type: "switchAgent", agent: "plan" },
      { type: "prompt", text: "write tests for auth", delivery: "auto", target: "new" },
    ])
    expect(host.calls).toEqual([
      "create ses_new1 model=claude-haiku-5-5 agent=plan",
      "open ses_new1",
      "prompt ses_new1 steer write tests for auth",
    ])
    expect(completed).toBe(2)
    expect(results[0]?.message).toBe("New session with claude-haiku-5-5 in plan mode.")
  })

  test("chain stops at the first failure and reports partial completion", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    const { completed, results } = await exec.runChain([
      { type: "tab", op: "next" },
      { type: "dispatch", commandID: "nope.missing" },
      { type: "interrupt" },
    ])
    expect(completed).toBe(1)
    expect(results.map((r) => r.status)).toEqual(["requested", "unavailable"])
    expect(host.calls).toEqual(["dispatch session.tab.next"])
  })

  test("failed navigation after creation never prompts the previous session", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    host.openSession = () => {}
    const chain = await exec.runChain([
      { type: "newSession" },
      { type: "prompt", text: "private", delivery: "auto", target: "new" },
    ])
    expect(chain.results.at(-1)?.status).toBe("unavailable")
    expect(host.calls.some(call => call.startsWith("prompt"))).toBe(false)
  })

  test("auto delivery steers an idle session and degrades to queue if it became busy", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    await exec.run({ type: "prompt", text: "hello", delivery: "auto", target: "current" })
    host.status.ses_a = "running"
    const r = await exec.run({ type: "prompt", text: "again", delivery: "auto", target: "current" })
    expect(host.calls).toEqual(["prompt ses_a steer hello", "prompt ses_a queue again"])
    expect(r.message).toBe("Queued: it was busy.")
  })

  test("each prompt attempt gets a fresh idempotency ID", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    const seen: string[] = []
    host.prompt = async (_sid, input) => {
      seen.push(input.id)
      return { id: input.id }
    }
    await exec.run({ type: "prompt", text: "a", delivery: "queue", target: "current" })
    await exec.run({ type: "prompt", text: "a", delivery: "queue", target: "current" })
    expect(new Set(seen).size).toBe(2)
  })

  test("send uses the voice draft, clears it only after success, and never sends an empty draft", async () => {
    const { host, exec, getDraft } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    expect((await exec.run({ type: "send", delivery: "auto" })).status).toBe("unavailable")
    await exec.run({ type: "stage", text: "refactor useAuth" })
    host.failNext = new Error("network down")
    expect((await exec.run({ type: "send", delivery: "auto" })).status).toBe("failed")
    expect(getDraft()).toBe("refactor useAuth")
    expect((await exec.run({ type: "send", delivery: "queue" })).status).toBe("requested")
    expect(getDraft()).toBe("")
  })

  test("permission replies target the request's own session (child sessions) and vanish-safe", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_parent" }
    host.permissions = [{ id: "per_1", sessionID: "ses_child", action: "shell", resources: ["npm test"] }]
    expect((await exec.run({ type: "read", what: "permission" })).message).toBe("It wants to run shell: npm test.")
    expect((await exec.run({ type: "permission", requestID: "per_1", reply: "once" })).message).toBe("Allowed once.")
    expect(host.calls).toEqual(["permission ses_child per_1 once"])
    expect((await exec.run({ type: "permission", requestID: "per_1", reply: "once" })).status).toBe("unavailable")
  })

  test("interrupt reports honestly when nothing was running", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    expect((await exec.run({ type: "interrupt" })).message).toBe("It wasn't running.")
    host.status.ses_a = "running"
    expect((await exec.run({ type: "interrupt" })).message).toBe("Stopped.")
  })

  test("session-scoped actions at home are unavailable, not guessed", async () => {
    const { exec } = setup()
    for (const a of [
      { type: "switchModel", providerID: "p", modelID: "m" },
      { type: "switchAgent", agent: "plan" },
      { type: "interrupt" },
      { type: "shell", command: "ls" },
    ] as const) {
      expect((await exec.run(a)).status).toBe("unavailable")
    }
  })

  test("host errors become results, never exceptions", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    host.failNext = new HostUnsupported("compacting")
    expect((await exec.run({ type: "background" })).status).toBe("unsupported")
  })

  test("unknown variants are rejected before touching the host", async () => {
    const { exec } = setup()
    expect((await exec.run({ type: "switchVariant", variant: "ultra" })).status).toBe("unavailable")
    expect((await exec.run({ type: "switchVariant", variant: "high" })).status).toBe("done")
  })
})

describe("Executor: newer actions", () => {
  test("MCP connect goes through the host; skills run as commands in the session", async () => {
    const { host, exec } = setup()
    host.current = { type: "session", sessionID: "ses_a" }
    expect((await exec.run({ type: "mcp", name: "github", op: "connect" })).status).not.toBe("failed")
    await exec.run({ type: "useSkill", name: "pdf", args: "summarise report.pdf" })
    expect(host.calls).toContain("mcp connect github")
    expect(host.calls.some((c) => c.startsWith("command ses_a pdf"))).toBe(true)
  })

  test("voice list page and filter go to the list port", async () => {
    const { exec } = setup()
    expect((await exec.run({ type: "voiceListPage", listID: "l", revision: 1, dir: "next" } as never)).message).toBe("page next")
    expect((await exec.run({ type: "voiceListFilter", listID: "l", revision: 1, filter: "opus" } as never)).message).toBe("filter opus")
  })

  test("a new session started by a send uses the prompt's model", async () => {
    const { host, exec } = setup()
    await exec.run({ type: "prompt", text: "write tests for auth", delivery: "auto", target: "new" })
    expect(host.calls).toEqual(["create ses_new1 model=claude-opus-5-5", "open ses_new1", "prompt ses_new1 steer write tests for auth"])
  })
})
