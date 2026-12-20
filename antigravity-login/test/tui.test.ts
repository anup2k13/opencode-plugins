import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import plugin, { resume } from "../src/tui"

type KeymapLayer = ReturnType<Parameters<Plugin.Context["keymap"]["layer"]>[0]>

test("resume searches older pages, filters providers, and opens the original session", async () => {
  const nav: unknown[] = []
  const context = {
    location: { directory: "/project" },
    client: { session: { async list({ cursor }: { cursor?: string }) {
      return {
        data: [{ id: cursor ? "original" : "skip", title: "Review", time: { updated: 1000 },
          model: { providerID: cursor ? "antigravity" : "other", id: "example-low" } }],
        cursor: { next: cursor ? undefined : "older" },
      }
    } } },
    ui: {
      dialog: { async select({ options }: { options: { value: string }[] }) {
        expect(options.map(o => o.value)).toEqual(["original"])
        return options[0].value
      } },
      router: { navigate(input: unknown) { nav.push(input) } },
    },
  } as unknown as Plugin.Context
  await resume(context)
  expect(nav).toEqual([{ type: "session", sessionID: "original" }])
})

test("registers /antigravity in a global keymap layer so slash completion and palette offer it", () => {
  const layers: KeymapLayer[] = []
  const context = {
    keymap: {
      layer(factory: () => KeymapLayer) {
        layers.push(factory())
      },
    },
  } as unknown as Plugin.Context

  plugin.setup(context)

  expect(layers).toHaveLength(1)
  expect(layers[0]?.mode).toBe("global")
  expect(layers[0]?.commands).toEqual([
    expect.objectContaining({
      id: "antigravity-login.resume",
      palette: true,
      slash: { name: "antigravity" },
    }),
  ])
})
