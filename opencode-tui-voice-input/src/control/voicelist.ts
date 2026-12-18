/**
 * Voice lists: numbered, filterable lists the plugin draws itself (sessions, models, agents, …). The plugin never
 * guesses which row a built-in picker has highlighted; instead it shows its own rows, frozen under a revision,
 * and a pick names a row of that exact revision. Any change (filter, page, new data) bumps the revision, so a
 * "number three" spoken against an older view is refused by policy rather than picking the wrong thing.
 */
import type { VoiceListItem } from "./router.ts"
import type { Action, VoiceListKind } from "./types.ts"

export interface ListEntry {
  readonly label: string
  /** Secondary text ("2 hours ago", "anthropic"). */
  readonly detail?: string
  /** What picking this row does. Undefined rows are informational. */
  readonly action?: Action
  /** Marks the current selection (current model, active tab). */
  readonly current?: boolean
}

/** Supplies live rows for each list kind; implemented by the host adapter. */
export interface ListSource {
  entries(kind: VoiceListKind): readonly ListEntry[] | undefined
}

export interface OpenList {
  readonly listID: string
  readonly kind: VoiceListKind
  readonly revision: number
  readonly filter?: string
  readonly page: number
  readonly pageCount: number
  /** Rows on the visible page, numbered from 1 within the page. */
  readonly rows: readonly (ListEntry & { readonly row: number })[]
  readonly total: number
}

export type ListResult =
  | { readonly ok: true; readonly list: OpenList; readonly message: string }
  | { readonly ok: false; readonly message: string }

export type PickResult =
  | { readonly ok: true; readonly action: Action; readonly label: string }
  | { readonly ok: false; readonly message: string }

const TITLES: Record<VoiceListKind, string> = {
  sessions: "sessions",
  models: "models",
  agents: "agents",
  variants: "reasoning settings",
  commands: "commands",
  skills: "skills",
  mcp: "MCP servers",
  tabs: "tabs",
  files: "files",
}

const SINGULAR: Record<VoiceListKind, string> = {
  sessions: "session",
  models: "model",
  agents: "agent",
  variants: "reasoning setting",
  commands: "command",
  skills: "skill",
  mcp: "MCP server",
  tabs: "tab",
  files: "file",
}

export class VoiceLists {
  private current: OpenList | undefined
  private all: readonly ListEntry[] = []
  private revisionCounter = 0
  private listCounter = 0

  constructor(
    private readonly source: ListSource,
    private readonly pageSize = 9,
  ) {}

  get open(): OpenList | undefined {
    return this.current
  }

  /** Rows of the open list in the router's shape. */
  routerItems(): readonly VoiceListItem[] | undefined {
    return this.current?.rows.map((r) => ({ row: r.row, label: r.label, value: r.detail }))
  }

  show(kind: VoiceListKind, filter?: string, entries = this.source.entries(kind)): ListResult {
    if (entries === undefined) return { ok: false, message: `I can't list ${TITLES[kind]} here.` }
    this.all = entries
    this.listCounter++
    return this.render(kind, `voicelist-${this.listCounter}`, filter, 0)
  }

  page(listID: string, revision: number, dir: "next" | "previous"): ListResult {
    const list = this.check(listID, revision)
    if (!list) return { ok: false, message: "That list has changed. Say the number again." }
    const next = Math.max(0, Math.min(list.pageCount - 1, list.page + (dir === "next" ? 1 : -1)))
    if (next === list.page) return { ok: false, message: dir === "next" ? "That's the last page." : "That's the first page." }
    return this.render(list.kind, list.listID, list.filter, next)
  }

  filter(listID: string, revision: number, filter: string): ListResult {
    const list = this.check(listID, revision)
    if (!list) return { ok: false, message: "That list has changed." }
    return this.render(list.kind, list.listID, filter, 0)
  }

  /** Resolves a row of the exact revision the user saw. */
  pick(listID: string, revision: number, row: number): PickResult {
    const list = this.check(listID, revision)
    if (!list) return { ok: false, message: "That list has changed, so I didn't pick anything." }
    const entry = list.rows.find((r) => r.row === row)
    if (!entry) return { ok: false, message: `There's no number ${row} on this page.` }
    if (!entry.action) return { ok: false, message: `${entry.label} can't be opened from here.` }
    return { ok: true, action: entry.action, label: entry.label }
  }

  close(): void {
    this.current = undefined
    this.all = []
  }

  private check(listID: string, revision: number): OpenList | undefined {
    const list = this.current
    return list && list.listID === listID && list.revision === revision ? list : undefined
  }

  private render(kind: VoiceListKind, listID: string, filter: string | undefined, page: number): ListResult {
    const needle = filter?.toLowerCase().trim()
    const matching = needle ? this.all.filter((e) => `${e.label} ${e.detail ?? ""}`.toLowerCase().includes(needle)) : this.all
    if (matching.length === 0) {
      return { ok: false, message: needle ? `No ${TITLES[kind]} match "${filter}".` : `There are no ${TITLES[kind]}.` }
    }
    const pageCount = Math.max(1, Math.ceil(matching.length / this.pageSize))
    const p = Math.min(page, pageCount - 1)
    const rows = matching.slice(p * this.pageSize, (p + 1) * this.pageSize).map((e, i) => ({ ...e, row: i + 1 }))
    const list: OpenList = { listID, kind, revision: ++this.revisionCounter, filter, page: p, pageCount, rows, total: matching.length }
    this.current = list
    const more = pageCount > 1 ? ` Page ${p + 1} of ${pageCount}; say "next page" for more.` : ""
    const noun = matching.length === 1 ? SINGULAR[kind] : TITLES[kind]
    return { ok: true, list, message: `${matching.length} ${noun}. Say a number.${more}` }
  }
}
