import { describe, expect, test } from "bun:test"
import { HostData } from "../../src/control/hostdata.ts"
import { FakeHost } from "./fake-host.ts"

function setup() {
  const now = Date.now()
  const data = {
    session: {
      list: () => [
        { id: "ses_old", title: "Old work", time: { updated: now - 86_400_000 * 3 } },
        { id: "ses_new", title: "Auth refactor", time: { updated: now - 60_000 } },
        { id: "ses_child", title: "subtask", parentID: "ses_new", time: { updated: now } },
        { id: "ses_arch", title: "Archived", time: { updated: now, archived: now } },
      ],
    },
    location: {
      provider: { list: () => [{ id: "anthropic", name: "Anthropic", activation: "enabled" }, { id: "off", name: "Off", activation: "disabled" }] },
      model: {
        list: () => [
          { id: "claude-opus-5-5", modelID: "claude-opus-5-5", providerID: "anthropic", name: "Claude Opus 5.5", enabled: true, status: "active", variants: [{ id: "high" }] },
          { id: "old", modelID: "old", providerID: "anthropic", name: "Old", enabled: true, status: "deprecated", variants: [] },
          { id: "x", modelID: "x", providerID: "off", name: "Disabled provider", enabled: true, status: "active", variants: [] },
          { id: "y", modelID: "y", providerID: "anthropic", name: "Disabled model", enabled: false, status: "active", variants: [] },
        ],
      },
      agent: { list: () => [{ id: "build", name: "Build", mode: "primary", hidden: false }, { id: "explore", name: "Explore", mode: "subagent", hidden: false }, { id: "secret", name: "Secret", mode: "primary", hidden: true }] },
      command: { list: () => [{ name: "review", description: "Review code" }] },
      skill: { list: () => [{ name: "pdf", description: "Read PDFs" }] },
      mcp: { server: { list: () => [{ name: "github", status: { status: "connected" } }, { name: "linear", status: { status: "disabled" } }] } },
    },
  }
  const keymap = { commands: () => [{ id: "session.new", title: "New session" }, { title: "inline, no id" }, { id: "x.off", title: "Off", enabled: () => false }] }
  const host = new FakeHost()
  host.current = { type: "session", sessionID: "ses_new" }
  return new HostData({ data, ui: {}, keymap }, host)
}

describe("HostData", () => {
  test("catalog input: top-level live sessions newest first, usable models, primary visible agents", () => {
    const input = setup().catalogInput()
    expect(input.sessions?.map((s) => s.id)).toEqual(["ses_new", "ses_old"])
    expect(input.models?.map((m) => m.modelID)).toEqual(["claude-opus-5-5"])
    expect(input.models?.[0]?.variants).toEqual(["high"])
    expect(input.agents?.map((a) => a.id)).toEqual(["build"])
    expect(input.hostCommands?.map((c) => [c.id, c.enabled])).toEqual([["session.new", true], ["x.off", false]])
    expect(input.mcpServers).toEqual([{ name: "github", description: undefined, connected: true }, { name: "linear", description: undefined, connected: false }])
  })

  test("list rows carry the action they perform", () => {
    const d = setup()
    const sessions = d.entries("sessions")!
    expect(sessions[0]).toEqual(expect.objectContaining({ label: "Auth refactor", current: true, action: { type: "openSession", sessionID: "ses_new" } }))
    expect(d.entries("mcp")!.map((e) => e.action)).toEqual([
      { type: "mcp", name: "github", op: "disconnect" },
      { type: "mcp", name: "linear", op: "connect" },
    ])
    expect(d.entries("variants")!.map((e) => e.label)).toEqual(["Default", "low", "high"])
    expect(d.entries("files")).toBeUndefined()
  })

  test("catalog is cached until its inputs change", () => {
    const d = setup()
    expect(d.catalog()).toBe(d.catalog())
  })

  test("a missing collection degrades to empty instead of throwing", () => {
    const d = new HostData({ data: {}, ui: {}, keymap: { commands: () => [] } }, new FakeHost())
    expect(d.catalogInput().models).toEqual([])
    expect(d.entries("sessions")).toEqual([])
  })
})
