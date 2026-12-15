import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import { resume } from "../src/tui"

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
