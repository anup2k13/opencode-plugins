import { describe, expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import plugin from "../src/tui.tsx"

type KeymapLayer = ReturnType<Parameters<Plugin.Context["keymap"]["layer"]>[0]>

function createMockTuiContext() {
  const layers: KeymapLayer[] = []
  const toasts: Array<{ message: string; variant?: string }> = []
  const usageCalls: Array<{ integrationID: string; refresh?: boolean }> = []
  let slotRemoved = false
  let unsubscribed = 0

  const stores = new Map<string, Record<string, unknown>>()
  const makeStore = <T extends object>(key: string, initial: T): readonly [T, (mutate: (draft: T) => void) => void] => {
    const value = structuredClone(initial)
    stores.set(key, value as Record<string, unknown>)
    return [value, (mutate) => mutate(value)] as const
  }

  const context = {
    location: { directory: "/project" },
    client: {
      rpc: () => ({
        usage: async (input: { integrationID: string; refresh?: boolean }) => {
          usageCalls.push(input)
          return { status: "unsupported", message: "none", windows: [], checkedAt: Date.now() }
        },
        antigravityStats: async () => ({
          available: true,
          sessions: 0,
          subagents: 0,
          steps: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          cost: 0,
          models: [],
        }),
        recordMonthly: async ({ snapshot, closed }: { snapshot: Record<string, unknown>; closed?: boolean }) => ({
          ...snapshot,
          closed: closed === true,
        }),
        monthlyHistory: async () => ({ months: [], closedMonths: [], unmigratedClosedMonths: [], dbPath: "/tmp/test.sqlite" }),
      }),
      experimental: {
        session: {
          stats: async () => ({
            sessions: 0,
            subagents: 0,
            steps: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            models: [],
          }),
        },
        usage: {
          limits: async () => ({ data: {} }),
        },
      },
    },
    storage: {
      memory: <T extends object>(key: string, opts: { initial: T }) => makeStore(`mem:${key}`, opts.initial),
      store: <T extends object>(key: string, opts: { initial: T }) => {
        const [val, mutate] = makeStore(`store:${key}`, opts.initial)
        return [val, async (fn: (draft: T) => void) => mutate(fn)] as const
      },
    },
    data: {
      on: () => () => {
        unsubscribed += 1
      },
      location: {
        default: () => ({ directory: "/project" }),
        integration: {
          list: () => [],
          sync: async () => {},
        },
        provider: {
          list: () => [{ id: "antigravity", name: "Antigravity", activation: "active" }],
          sync: async () => {},
        },
        model: {
          list: () => [],
          sync: async () => {},
        },
      },
    },
    ui: {
      slot: () => () => {
        slotRemoved = true
      },
      toast: {
        show: (opts: { message: string; variant?: string }) => {
          toasts.push(opts)
        },
      },
      dialog: {
        select: async () => undefined,
        alert: async () => {},
      },
    },
    keymap: {
      layer: (factory: () => KeymapLayer) => {
        layers.push(factory())
      },
    },
  } as unknown as Plugin.Context

  return {
    context,
    layers,
    toasts,
    usageCalls,
    get sidebarState() {
      return stores.get("mem:sidebar") as { expanded: Record<string, boolean> }
    },
    get slotRemoved() {
      return slotRemoved
    },
    get unsubscribed() {
      return unsubscribed
    },
  }
}

describe("usage-limits TUI commands", () => {
  test("registers all slash and palette commands in a global keymap layer", async () => {
    const mock = createMockTuiContext()
    const cleanup = await plugin.setup(mock.context)

    try {
      expect(mock.layers).toHaveLength(1)
      expect(mock.layers[0]?.mode).toBe("global")

      const commands = mock.layers[0]?.commands ?? []
      expect(commands.map((c) => c.id)).toEqual([
        "usage-limits.toggle",
        "usage-limits.history",
        "usage-limits.refresh",
        "usage-limits.collapse",
      ])

      const slashCommands = commands.filter((c) => c.slash).map((c) => ({ id: c.id, slash: c.slash, palette: c.palette }))
      expect(slashCommands).toEqual([
        { id: "usage-limits.toggle", slash: { name: "limits" }, palette: true },
        { id: "usage-limits.history", slash: { name: "limits-history", aliases: ["usage-history"], arguments: true }, palette: true },
        { id: "usage-limits.refresh", slash: { name: "limits-refresh" }, palette: true },
      ])

      // Running /limits-refresh with no expanded providers shows info toast.
      const refreshCmd = commands.find((c) => c.id === "usage-limits.refresh")!
      refreshCmd.run()
      expect(mock.toasts.some((t) => /Refreshed monthly API cost/i.test(t.message))).toBe(true)

      // Expanding a provider and running /limits-refresh triggers forced refresh (refresh: true).
      mock.usageCalls.length = 0
      mock.sidebarState.expanded["antigravity"] = true
      refreshCmd.run()
      await Bun.sleep(10)
      expect(mock.usageCalls).toContainEqual({ integrationID: "antigravity", refresh: true })
    } finally {
      if (typeof cleanup === "function") await cleanup()
    }

    expect(mock.slotRemoved).toBe(true)
    expect(mock.unsubscribed).toBe(4)
  })
})
