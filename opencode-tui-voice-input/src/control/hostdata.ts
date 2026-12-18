/**
 * Reads the live host collections (commands, skills, agents, models, sessions, MCP servers, tabs) into the
 * catalog the router matches against, and into the rows of voice lists.
 *
 * Accessed structurally through `resolveMethod`: the typings this plugin compiles against can lag the running
 * host, and a missing collection must degrade to "not available by voice" rather than crash.
 */
import { buildCatalog, type CatalogIndex, type CatalogInput } from "./catalog.ts"
import { resolveMethod, type HostApi } from "./compat.ts"
import type { Action, VoiceListKind } from "./types.ts"
import type { ListEntry, ListSource } from "./voicelist.ts"

export interface HostDataContext {
  readonly data: unknown
  readonly ui: unknown
  readonly keymap: { commands(): readonly { readonly id?: string; readonly title?: string; readonly description?: string; readonly group?: string; readonly enabled?: boolean | (() => boolean); readonly slash?: { readonly name: string; readonly aliases?: readonly string[] } }[] }
}

type Rec = Record<string, unknown>

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)
const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter((x): x is Rec => !!x && typeof x === "object") : [])

/** Sessions shown and matched by voice: newest first, top-level, not archived. */
const MAX_SESSIONS = 60

export class HostData implements ListSource {
  private cached: { key: string; index: CatalogIndex } | undefined

  constructor(
    private readonly ctx: HostDataContext,
    private readonly host: HostApi,
  ) {}

  private list(path: string): Rec[] {
    try {
      return arr(resolveMethod(this.ctx.data, path)?.())
    } catch {
      return []
    }
  }

  sessions(): { id: string; title: string; updated: number }[] {
    return this.list("session.list")
      .filter((s) => !s.parentID && !(s.time as Rec | undefined)?.archived)
      .map((s) => ({ id: str(s.id) ?? "", title: str(s.title) ?? "Untitled session", updated: Number((s.time as Rec | undefined)?.updated ?? 0) }))
      .filter((s) => s.id)
      .sort((a, b) => b.updated - a.updated)
      .slice(0, MAX_SESSIONS)
  }

  models(): { providerID: string; modelID: string; name: string; providerName?: string; variants: string[] }[] {
    const providers = new Map(this.list("location.provider.list").map((p) => [str(p.id) ?? "", p]))
    return this.list("location.model.list")
      .filter((m) => m.enabled !== false && m.status !== "deprecated")
      .filter((m) => {
        const p = providers.get(str(m.providerID) ?? "")
        return !p || p.activation !== "disabled"
      })
      .map((m) => ({
        providerID: str(m.providerID) ?? "",
        modelID: str(m.modelID) ?? str(m.id) ?? "",
        name: str(m.name) ?? str(m.modelID) ?? "",
        providerName: str(providers.get(str(m.providerID) ?? "")?.name),
        variants: arr(m.variants).map((v) => str(v.id)).filter((v): v is string => !!v),
      }))
      .filter((m) => m.providerID && m.modelID)
  }

  agents(): { id: string; name: string; description?: string; mode?: string }[] {
    return this.list("location.agent.list")
      .filter((a) => !a.hidden && a.mode !== "subagent")
      .map((a) => ({ id: str(a.id) ?? str(a.name) ?? "", name: str(a.name) ?? str(a.id) ?? "", description: str(a.description), mode: str(a.mode) }))
      .filter((a) => a.id)
  }

  mcpServers(): { name: string; title?: string; connected: boolean }[] {
    return this.list("location.mcp.server.list").map((s) => ({
      name: str(s.name) ?? "",
      title: str(s.title),
      connected: (s.status as Rec | undefined)?.status === "connected",
    }))
  }

  catalogInput(): CatalogInput {
    const enabled = (e: boolean | (() => boolean) | undefined) => (typeof e === "function" ? e() : e) !== false
    return {
      hostCommands: this.ctx.keymap
        .commands()
        .filter((c): c is typeof c & { id: string } => !!c.id)
        .map((c) => ({ id: c.id, title: c.title, description: c.description, group: c.group, enabled: enabled(c.enabled), slash: c.slash })),
      serverCommands: this.list("location.command.list").map((c) => ({ name: str(c.name) ?? "", description: str(c.description) })).filter((c) => c.name),
      skills: this.list("location.skill.list").map((s) => ({ name: str(s.name) ?? "", description: str(s.description) })).filter((s) => s.name),
      agents: this.agents().map((a) => ({ id: a.id, name: a.name, description: a.description, mode: a.mode, builtin: ["build", "plan", "general", "explore"].includes(a.id) })),
      models: this.models().map((m) => ({ providerID: m.providerID, modelID: m.modelID, name: m.name, providerName: m.providerName, variants: m.variants })),
      sessions: this.sessions().map((s) => ({ id: s.id, title: s.title, updatedAt: s.updated })),
      mcpServers: this.mcpServers().map((s) => ({ name: s.name, description: s.title, connected: s.connected })),
    }
  }

  /** The catalog, rebuilt only when its inputs change (building runs phonetic indexing). */
  catalog(): CatalogIndex {
    const input = this.catalogInput()
    const key = JSON.stringify(input)
    if (this.cached?.key !== key) this.cached = { key, index: buildCatalog(input) }
    return this.cached.index
  }

  entries(kind: VoiceListKind): readonly ListEntry[] | undefined {
    switch (kind) {
      case "sessions": {
        const route = this.host.route()
        const current = route.type === "session" ? route.sessionID : undefined
        return this.sessions().map((s) => ({ label: s.title, detail: ago(s.updated), current: s.id === current, action: { type: "openSession", sessionID: s.id } as Action }))
      }
      case "models": {
        const cur = this.host.currentModel()
        return this.models().map((m) => ({
          label: m.name,
          detail: m.providerName ?? m.providerID,
          current: cur?.providerID === m.providerID && cur.modelID === m.modelID,
          action: { type: "switchModel", providerID: m.providerID, modelID: m.modelID } as Action,
        }))
      }
      case "agents":
        return this.agents().map((a) => ({ label: a.name, detail: a.description, action: { type: "switchAgent", agent: a.id } as Action }))
      case "variants": {
        const cur = this.host.currentModel()?.variant
        return [
          { label: "Default", current: !cur, action: { type: "switchVariant", variant: undefined } as Action },
          ...this.host.variants().map((v) => ({ label: v, current: v === cur, action: { type: "switchVariant", variant: v } as Action })),
        ]
      }
      case "mcp":
        return this.mcpServers().map((s) => ({
          label: s.title ?? s.name,
          detail: s.connected ? "connected" : "not connected",
          action: { type: "mcp", name: s.name, op: s.connected ? "disconnect" : "connect" } as Action,
        }))
      case "tabs":
        if (!this.host.tabsEnabled()) return undefined
        return this.host.tabs().map((t) => ({
          label: this.host.sessionTitle(t.sessionID) ?? t.sessionID,
          detail: t.busy ? "working" : undefined,
          current: t.active,
          action: { type: "openSession", sessionID: t.sessionID } as Action,
        }))
      case "skills":
        return this.list("location.skill.list").map((s) => ({ label: str(s.name) ?? "", detail: str(s.description), action: { type: "useSkill", name: str(s.name) ?? "", args: "" } as Action }))
      case "commands":
        return this.list("location.command.list").map((c) => ({ label: `/${str(c.name) ?? ""}`, detail: str(c.description), action: { type: "serverCommand", name: str(c.name) ?? "", args: "" } as Action }))
      case "files":
        return undefined
    }
  }
}

function ago(ms: number): string | undefined {
  if (!ms) return undefined
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 90) return "just now"
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`
  if (s < 129600) return `${Math.round(s / 3600)} hours ago`
  return `${Math.round(s / 86400)} days ago`
}
