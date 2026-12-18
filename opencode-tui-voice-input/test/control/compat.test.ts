import { describe, expect, test } from "bun:test"
import { createHostApi, HostUnsupported, resolveMethod, type PluginContextLike } from "../../src/control/compat.ts"

function fakeContext(overrides: { client?: unknown; data?: unknown; ui?: unknown; commands?: { id: string; enabled?: boolean }[] } = {}) {
  const dispatched: { id: string; input?: string }[] = []
  const calls: { path: string; args: unknown[] }[] = []
  const rec = (path: string, result: unknown = undefined) => (...args: unknown[]) => {
    calls.push({ path, args })
    return Promise.resolve(result)
  }
  const ctx: PluginContextLike = {
    location: { directory: "/project" },
    app: { version: "2.6.3" },
    client: overrides.client ?? {
      session: {
        create: rec("session.create", { id: "ses_new" }),
        prompt: rec("session.prompt", { id: "msg_1", delivery: "queue" }),
        interrupt: rec("session.interrupt", { interrupted: true }),
        switchModel: rec("session.switchModel"),
      },
      permission: { reply: rec("permission.reply") },
      experimental: { generate: { text: rec("generate.text", { text: "hello" }) } },
    },
    data: overrides.data ?? {
      session: {
        family: (sid: string) => (sid === "ses_parent" ? ["ses_parent", "ses_child"] : [sid]),
        status: () => "running",
        permission: {
          list: (sid: string) =>
            sid === "ses_child" ? [{ id: "per_1", sessionID: "ses_child", action: "shell", resources: ["npm test"] }] : [],
        },
        form: { list: () => [] },
      },
    },
    keymap: {
      commands: () => overrides.commands ?? [{ id: "session.new" }, { id: "diff.close", enabled: false }],
      dispatch: (id, input) => void dispatched.push({ id, input }),
      mode: { current: () => "base" },
    },
    ui: overrides.ui ?? {},
  }
  return { ctx, dispatched, calls }
}

describe("compat host adapter", () => {
  test("unknown location and missing session caches cannot authorize sends", async () => {
    const { ctx, calls } = fakeContext()
    const host = createHostApi({ ...ctx, location: undefined })
    await expect(host.createSession({})).rejects.toBeInstanceOf(HostUnsupported)
    expect(calls).toHaveLength(0)
    expect(host.ready?.("s")).toBe(false)
    expect(createHostApi({ ...ctx, data: {} }).ready?.("s")).toBe(false)
    expect(host.route().type).not.toBe("home")
  })
  test("resolveMethod binds nested methods and returns undefined for gaps", () => {
    const obj = { a: { b: { value: 2, get() { return this.value } } } }
    expect(resolveMethod(obj, "a.b.get")?.()).toBe(2)
    expect(resolveMethod(obj, "a.x.get")).toBeUndefined()
    expect(resolveMethod(undefined, "a")).toBeUndefined()
  })

  test("dispatch refuses unreachable or disabled commands instead of no-op dispatching", () => {
    const { ctx, dispatched } = fakeContext()
    const host = createHostApi(ctx)
    expect(host.dispatch("session.new")).toBe(true)
    expect(host.dispatch("diff.close")).toBe(false)
    expect(host.dispatch("nope.fake")).toBe(false)
    expect(dispatched).toEqual([{ id: "session.new", input: undefined }])
  })

  test("pending permissions are collected over the whole session family", () => {
    const { ctx } = fakeContext()
    const host = createHostApi(ctx)
    const pending = host.pendingPermissions("ses_parent")
    expect(pending.map((p) => p.id)).toEqual(["per_1"])
    expect(pending[0]?.sessionID).toBe("ses_child")
    expect(pending[0]?.resources).toEqual(["npm test"])
  })

  test("uses the 2.6.3 client.permission.reply path and never sends always", async () => {
    const { ctx, calls } = fakeContext()
    const host = createHostApi(ctx)
    await host.replyPermission("ses_child", "per_1", "once")
    expect(calls).toContainEqual({ path: "permission.reply", args: [{ sessionID: "ses_child", requestID: "per_1", decision: "once" }] })
  })

  test("prompt always passes delivery explicitly and maps model refs to the server shape", async () => {
    const { ctx, calls } = fakeContext()
    const host = createHostApi(ctx)
    await host.prompt("ses_1", { id: "msg_1", text: "hi", delivery: "queue" })
    await host.switchModel("ses_1", { providerID: "anthropic", modelID: "claude-opus-5-5" })
    const created = await host.createSession({ agent: "plan", model: { providerID: "anthropic", modelID: "claude-haiku-5-5" } })
    expect(created.id).toBe("ses_new")
    expect(calls[0]).toEqual({ path: "session.prompt", args: [{ sessionID: "ses_1", id: "msg_1", text: "hi", delivery: "queue" }] })
    expect(calls[1]?.args[0]).toEqual({ sessionID: "ses_1", model: { providerID: "anthropic", id: "claude-opus-5-5" } })
    expect(calls[2]?.args[0]).toEqual({ location: { directory: "/project" }, agent: "plan", model: { providerID: "anthropic", id: "claude-haiku-5-5" } })
  })

  test("missing host capabilities raise HostUnsupported rather than guessing", async () => {
    const { ctx } = fakeContext({ client: { session: {} } })
    const host = createHostApi(ctx)
    await expect(host.interrupt("ses_1")).rejects.toBeInstanceOf(HostUnsupported)
  })

  test("generateText reads .text from the result", async () => {
    const { ctx } = fakeContext()
    const host = createHostApi(ctx)
    expect(await host.generateText({ prompt: "x", model: { providerID: "p", modelID: "m" } })).toBe("hello")
  })
})
