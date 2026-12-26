import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import { filterSwarmPosts, formatContextSummary, formatTokens, shortModel, swarmStatusSummary } from "../src/format"
import type { AntigravitySessionSnapshot, SwarmMember, SwarmPost } from "../src/state"
import plugin, { PANEL_NAME, resume } from "../src/tui"

type KeymapLayer = ReturnType<Parameters<Plugin.Context["keymap"]["layer"]>[0]>

test("resume searches older pages, filters providers, includes variant, and opens the original session", async () => {
  const nav: unknown[] = []
  const context = {
    location: { directory: "/project" },
    client: { session: { async list({ cursor }: { cursor?: string }) {
      return {
        data: [{ id: cursor ? "original" : "skip", title: "Review", time: { updated: 1000 },
          model: { providerID: cursor ? "antigravity" : "other", id: "gemini-helium", variant: "xhigh" } }],
        cursor: { next: cursor ? undefined : "older" },
      }
    } } },
    ui: {
      dialog: { async select({ options }: { options: { value: string; description?: string }[] }) {
        expect(options.map(o => o.value)).toEqual(["original"])
        expect(options[0]?.description).toBe("gemini-helium (xhigh)")
        return options[0].value
      } },
      router: { navigate(input: unknown) { nav.push(input) } },
    },
  } as unknown as Plugin.Context
  await resume(context)
  expect(nav).toEqual([{ type: "session", sessionID: "original" }])
})

test("registers all Antigravity TUI slash commands in a global keymap layer and mounts all 3 UI slots", () => {
  const layers: KeymapLayer[] = []
  const slots: string[] = []
  const context = {
    keymap: {
      layer(factory: () => KeymapLayer) {
        layers.push(factory())
      },
    },
    ui: {
      slot(claim: { append?: string }) {
        if (claim.append) slots.push(claim.append)
        return () => {}
      },
    },
  } as unknown as Plugin.Context

  const cleanup = plugin.setup(context)
  try {
    expect(layers).toHaveLength(1)
    expect(layers[0]?.mode).toBe("global")
    const slashNames = (layers[0]?.commands ?? []).map(c => c.slash?.name)
    expect(slashNames).toEqual([
      "antigravity",
      "swarm-board",
      "agy-agents",
      "agy-swarms",
      "agy-tasks",
      "agy-artifacts",
      "agy-context",
      "agy-commands",
      "agy-changelog",
    ])
    const boardCmd = layers[0]?.commands?.find(c => c.id === "antigravity-login.swarm-board")
    expect(boardCmd).toMatchObject({
      palette: true,
      bind: "alt+s",
      slash: { name: "swarm-board", aliases: ["agy-board", "agy-swarm"] },
    })
    const agentsCmd = layers[0]?.commands?.find(c => c.id === "antigravity-login.agents")
    expect(agentsCmd?.slash?.aliases).toContain("subagents")
    expect(slots).toEqual(["session.composer.top", "sidebar.content", "session.panel"])
  } finally {
    if (typeof cleanup === "function") cleanup()
  }
})

test("listens to rpc.antigravity-login.openPanel event and opens the inspector panel", async () => {
  const listeners: ((event: { details: unknown }) => void)[] = []
  const opened: { name: string; options?: unknown }[] = []
  const context = {
    location: { directory: "/project" },
    keymap: { layer() {} },
    data: {
      listen(fn: (event: { details: unknown }) => void) {
        listeners.push(fn)
        return () => {}
      },
    },
    ui: {
      router: { current: () => ({ type: "session", sessionID: "ses_1" }), navigate() {} },
      panel: {
        open(name: string, options?: unknown) {
          opened.push({ name, options })
          return true
        },
        close() {},
        current: () => undefined,
      },
      toast: { show() {} },
      dialog: { set() {}, show() {}, clear() {} },
    },
  } as unknown as Plugin.Context

  const cleanup = plugin.setup(context)
  try {
    expect(listeners).toHaveLength(1)
    listeners[0]!({
      details: {
        type: "rpc.antigravity-login.openPanel",
        data: { sessionID: "ses_1", view: "board" },
      },
    })
    await Bun.sleep(10)
    expect(opened).toEqual([{ name: PANEL_NAME, options: { presentation: "panel" } }])
  } finally {
    if (typeof cleanup === "function") cleanup()
  }
})

test("format helpers summarize tokens, models, posts, swarm status, and context cleanly", () => {
  expect(formatTokens(950)).toBe("950")
  expect(formatTokens(12_400)).toBe("12.4k")
  expect(formatTokens(23_441_452)).toBe("23.4M")
  expect(shortModel("gemini-4-neon-xhigh")).toBe("neon-xhigh")
  expect(shortModel("gemini-helium-xhigh")).toBe("helium-xhigh")
  expect(shortModel("claude-opus-5-5-high")).toBe("opus-5.5-high")

  const posts: SwarmPost[] = [
    { seq: 1, agent: "coordinator", text: "@worker-a do A", time: "14:00:00", kind: "brief", mentions: ["worker-a"], isDone: false, screenshots: [] },
    { seq: 2, agent: "worker-b", text: "@coordinator done", time: "14:01:00", kind: "post", mentions: ["coordinator"], isDone: true, screenshots: [] },
  ]
  expect(filterSwarmPosts(posts, "worker-a").map(p => p.seq)).toEqual([1])
  expect(filterSwarmPosts(posts, "coordinator").map(p => p.seq)).toEqual([1, 2])

  const members: SwarmMember[] = [
    {
      name: "coordinator", conversationId: "c0", role: "coordinator", state: "working", model: "gemini-4-neon-xhigh",
      workspaceMode: "inherit", taskSummary: "", threadTitle: "", lastPostSeq: 1, lastPostTime: "", lastReadSeq: 1,
      unreadCount: 0, postCount: 1, stepCount: 10, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      lastActivity: "", lastModified: 0,
    },
    {
      name: "w1", conversationId: "c1", role: "worker", state: "working", model: "gemini-helium-xhigh",
      workspaceMode: "inherit", taskSummary: "", threadTitle: "", lastPostSeq: 0, lastPostTime: "", lastReadSeq: 0,
      unreadCount: 0, postCount: 0, stepCount: 5, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      lastActivity: "", lastModified: 0,
    },
    {
      name: "w2", conversationId: "c2", role: "worker", state: "waiting", model: "gemini-helium-xhigh",
      workspaceMode: "inherit", taskSummary: "", threadTitle: "", lastPostSeq: 0, lastPostTime: "", lastReadSeq: 0,
      unreadCount: 0, postCount: 0, stepCount: 5, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      lastActivity: "", lastModified: 0,
    },
  ]
  expect(swarmStatusSummary(members)).toBe("1 working · 1 waiting")

  const snap: AntigravitySessionSnapshot = {
    available: true, sessionID: "s1", antigravityId: "cid-1", title: "Demo", status: "running",
    activeTurn: true, model: "gemini-4-neon-xhigh", contextUsed: 120_000, contextSize: 1_000_000,
    swarm: null, subagents: [], tasks: [], messages: [], artifacts: [],
    totals: {
      coordinatorTokens: { input: 1000, output: 500, cacheRead: 2000, cacheWrite: 0, total: 3500 },
      subagentTokens: { input: 500, output: 200, cacheRead: 800, cacheWrite: 0, total: 1500 },
      totalTokens: { input: 1500, output: 700, cacheRead: 2800, cacheWrite: 0, total: 5000 },
      activeWorkers: 0, totalWorkers: 0, activeSubagents: 0, totalSubagents: 0, taskCount: 0, artifactCount: 0,
    },
    updatedAt: 1000,
  }
  const summary = formatContextSummary(snap)
  expect(summary).toContain("cid-1")
  expect(summary).toContain("120k / 1.0M (12%)")
  expect(summary).toContain("Combined:    5.0k")
})
