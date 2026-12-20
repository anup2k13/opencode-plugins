import { antigravityBaseModel, estimate, tokenCount, type Catalog, type Usage } from "./pricing.ts"

export interface TokenTotals {
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly total: number
}

export interface MonthlyModelEntry {
  readonly providerID: string
  readonly modelID: string
  readonly usd: number
  readonly priced: number
  readonly missing: number
  readonly steps: number
  readonly tokens: TokenTotals
}

export interface MonthlyProviderEntry {
  readonly providerID: string
  readonly providerName: string
  readonly usd: number
  readonly priced: number
  readonly missing: number
  readonly steps: number
  readonly tokens: TokenTotals
}

export interface MonthlySnapshot {
  readonly month: string
  readonly periodStart: number
  readonly periodEnd: number
  readonly usd: number
  readonly priced: number
  readonly missing: number
  readonly sessions: number
  readonly subagents: number
  readonly prompts: number
  readonly steps: number
  readonly tokens: TokenTotals
  readonly providers: MonthlyProviderEntry[]
  readonly models: MonthlyModelEntry[]
  readonly updatedAt: number
}

export interface MonthlyRecord extends MonthlySnapshot {
  readonly closed: boolean
}

export interface StatsModelRow extends Usage {
  readonly steps: number
  readonly cost?: number
}

export interface StatsLike {
  readonly sessions: number
  readonly subagents: number
  readonly prompts: number
  readonly steps: number
  readonly tokens: Usage["tokens"]
  readonly models: readonly StatsModelRow[]
}

export type PricingModel = Parameters<typeof estimate>[2][number]

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const

const DEFAULT_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  antigravity: "Antigravity CLI",
  "claude-agent": "Claude Agent",
  anthropic: "Anthropic",
  openai: "OpenAI",
  opencode: "OpenCode",
  "opencode-go": "OpenCode Go",
}

export function zeroTokens(): TokenTotals {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
}

export function toTokenTotals(t: Usage["tokens"]): TokenTotals {
  const input = Math.max(0, Math.round(t.input || 0))
  const output = Math.max(0, Math.round(t.output || 0))
  const reasoning = Math.max(0, Math.round(t.reasoning || 0))
  const cacheRead = Math.max(0, Math.round(t.cache?.read || 0))
  const cacheWrite = Math.max(0, Math.round(t.cache?.write || 0))
  return {
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    total: input + output + reasoning + cacheRead + cacheWrite,
  }
}

export function addTokens(a: TokenTotals, b: TokenTotals): TokenTotals {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    total: a.total + b.total,
  }
}

/** Local calendar month key in YYYY-MM format. */
export function monthKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
}

export function parseMonthKey(month: string): { year: number; month: number } | undefined {
  const match = MONTH_RE.exec(month.trim())
  if (!match) return undefined
  return { year: Number(match[1]), month: Number(match[2]) }
}

/** Inclusive local millisecond bounds [start, end] for a YYYY-MM calendar month. */
export function monthRange(month: string): { month: string; start: number; end: number } {
  const parsed = parseMonthKey(month)
  if (!parsed) throw new Error(`Invalid month "${month}" (expected YYYY-MM)`)
  const start = new Date(parsed.year, parsed.month - 1, 1, 0, 0, 0, 0).getTime()
  const nextStart = new Date(parsed.year, parsed.month, 1, 0, 0, 0, 0).getTime()
  return { month: `${parsed.year}-${String(parsed.month).padStart(2, "0")}`, start, end: nextStart - 1 }
}

/** Returns `count` calendar months strictly before `month`, newest first. */
export function previousMonths(month: string, count: number): string[] {
  const parsed = parseMonthKey(month)
  if (!parsed || count <= 0) return []
  const result: string[] = []
  let year = parsed.year
  let m = parsed.month
  for (let i = 0; i < count; i++) {
    m -= 1
    if (m === 0) {
      m = 12
      year -= 1
    }
    result.push(`${year}-${String(m).padStart(2, "0")}`)
  }
  return result
}

export function shortMonthLabel(month: string): string {
  const parsed = parseMonthKey(month)
  return parsed ? SHORT_MONTHS[parsed.month - 1]! : month
}

export function monthLabel(month: string): string {
  const parsed = parseMonthKey(month)
  return parsed ? `${SHORT_MONTHS[parsed.month - 1]} ${parsed.year}` : month
}

export function formatTokens(count: number): string {
  const n = Math.max(0, Math.round(count))
  if (n < 1_000) return String(n)
  if (n < 1_000_000) return `${(n / 1_000).toFixed(n < 10_000 ? 1 : 0)}K`
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`
  return `${(n / 1_000_000_000).toFixed(2)}B`
}

export function formatUsd(usd: number, missing = 0, priced = 1): string {
  if (!Number.isFinite(usd) || usd < 0) return "n/a"
  if (!priced && missing > 0) return "n/a"
  if (usd === 0) return missing > 0 ? "$0.00 (partial)" : "$0.00"
  const amount = usd < 0.01 ? "<$0.01" : `~$${usd.toFixed(2)}`
  return missing > 0 ? `${amount} (partial)` : amount
}

export function providerDisplayName(providerID: string, names?: ReadonlyMap<string, string>): string {
  return names?.get(providerID) ?? DEFAULT_PROVIDER_NAMES[providerID] ?? providerID
}

function emptyUsageTokens(): Usage["tokens"] {
  return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
}

function addUsageTokens(a: Usage["tokens"], b: Usage["tokens"]): Usage["tokens"] {
  return {
    input: (a.input || 0) + (b.input || 0),
    output: (a.output || 0) + (b.output || 0),
    reasoning: (a.reasoning || 0) + (b.reasoning || 0),
    cache: {
      read: (a.cache?.read || 0) + (b.cache?.read || 0),
      write: (a.cache?.write || 0) + (b.cache?.write || 0),
    },
  }
}

/**
 * Reconciles OpenCode's aggregate session stats with local Antigravity CLI
 * transcript stats.
 *
 * OpenCode's session stats only see completed top-level ACP turns and miss
 * Antigravity internal subagents, workflows, swarms, compaction checkpoints,
 * steered/interrupted turns, and standalone `agy` CLI usage. Comparing per
 * Antigravity base model avoids double-counting both normal sessions and
 * effort-variant mismatches (e.g. OpenCode recording `claude-opus-5-5-high`
 * with variant `medium` while `agy` logs `claude-opus-5-5-medium`), while
 * still falling back to OpenCode's totals if old local transcripts were deleted.
 */
export function mergeAntigravityStats(
  openCode: StatsLike,
  transcripts: (StatsLike & { readonly available?: boolean }) | undefined,
): StatsLike {
  if (!transcripts) return openCode
  const trAgyModels = transcripts.models.filter((m) => m.model.providerID === "antigravity" && tokenCount(m.tokens) > 0)
  const hasTranscriptData = trAgyModels.length > 0 || tokenCount(transcripts.tokens) > 0
  if (transcripts.available !== true && !hasTranscriptData) return openCode

  const otherModels: StatsModelRow[] = []
  const ocByBase = new Map<string, StatsModelRow[]>()
  let ocAgySteps = 0

  for (const row of openCode.models) {
    if (row.model.providerID !== "antigravity") {
      otherModels.push(row)
      continue
    }
    ocAgySteps += Math.max(0, Math.round(row.steps || 0))
    const base = antigravityBaseModel(row.model.id)
    const list = ocByBase.get(base)
    if (list) list.push(row)
    else ocByBase.set(base, [row])
  }

  const trByBase = new Map<string, StatsModelRow[]>()
  for (const row of trAgyModels) {
    const base = antigravityBaseModel(row.model.id)
    const list = trByBase.get(base)
    if (list) list.push(row)
    else trByBase.set(base, [row])
  }

  const mergedAgyModels: StatsModelRow[] = []
  const allBases = new Set([...ocByBase.keys(), ...trByBase.keys()])
  for (const base of allBases) {
    // Drop zero-token OpenCode ghost rows (aborted/errored/compaction turns) when transcripts
    // are authoritative, so they never poison estimates as missing/partial.
    const ocRows = (ocByBase.get(base) ?? []).filter((r) => tokenCount(r.tokens) > 0)
    const trRows = trByBase.get(base) ?? []
    const ocTok = ocRows.reduce((s, r) => s + tokenCount(r.tokens), 0)
    const trTok = trRows.reduce((s, r) => s + tokenCount(r.tokens), 0)
    if (trTok > 0 && trTok >= ocTok) mergedAgyModels.push(...trRows)
    else if (ocTok > 0) mergedAgyModels.push(...ocRows)
  }

  const models = [...otherModels, ...mergedAgyModels]
  let tokens = emptyUsageTokens()
  for (const row of models) tokens = addUsageTokens(tokens, row.tokens)

  const mergedAgySteps = mergedAgyModels.reduce((s, r) => s + Math.max(0, Math.round(r.steps || 0)), 0)
  const nonAgySteps = Math.max(0, Math.round(openCode.steps || 0) - ocAgySteps)

  return {
    sessions: Math.max(Math.max(0, Math.round(openCode.sessions || 0)), Math.max(0, Math.round(transcripts.sessions || 0))),
    subagents: Math.max(0, Math.round(openCode.subagents || 0)) + Math.max(0, Math.round(transcripts.subagents || 0)),
    prompts: Math.max(Math.max(0, Math.round(openCode.prompts || 0)), Math.max(0, Math.round(transcripts.prompts || 0))),
    steps: nonAgySteps + mergedAgySteps,
    tokens,
    models,
  }
}

/**
 * Prices OpenCode's aggregate session statistics for a calendar month using
 * public API rates (models.dev with local model catalog fallback), falling back
 * to OpenCode's recorded USD cost when a model has no public catalog entry.
 */
export function buildMonthlySnapshot(input: {
  readonly month: string
  readonly stats: StatsLike
  readonly catalog: Catalog
  readonly models: readonly PricingModel[]
  readonly providerNames?: ReadonlyMap<string, string>
  readonly updatedAt?: number
}): MonthlySnapshot {
  const range = monthRange(input.month)
  const modelMap = new Map<string, MonthlyModelEntry>()
  const providerMap = new Map<string, MonthlyProviderEntry>()

  let totalUsd = 0
  let totalPriced = 0
  let totalMissing = 0
  let totalSteps = 0
  let totalTokens = zeroTokens()

  for (const row of input.stats.models) {
    const tokens = toTokenTotals(row.tokens)
    const steps = Math.max(0, Math.round(row.steps || 0))
    const hasTokens = tokenCount(row.tokens) > 0
    const recordedCost = typeof row.cost === "number" && Number.isFinite(row.cost) && row.cost > 0 ? row.cost : 0
    if (!hasTokens && recordedCost === 0 && steps === 0) continue

    let usd = 0
    let priced = 0
    let missing = 0
    if (hasTokens || row.model.providerID === "antigravity") {
      const est = estimate([row], input.catalog, input.models, true)
      usd = Number.isFinite(est.usd) && est.usd >= 0 ? est.usd : 0
      priced = est.priced
      missing = est.missing
      if (missing > 0 && recordedCost > 0) {
        usd = recordedCost
        priced = 1
        missing = 0
      }
    } else if (recordedCost > 0) {
      usd = recordedCost
      priced = 1
    }

    const mKey = `${row.model.providerID}\0${row.model.id}`
    const prevModel = modelMap.get(mKey)
    if (prevModel) {
      modelMap.set(mKey, {
        providerID: prevModel.providerID,
        modelID: prevModel.modelID,
        usd: prevModel.usd + usd,
        priced: prevModel.priced + priced,
        missing: prevModel.missing + missing,
        steps: prevModel.steps + steps,
        tokens: addTokens(prevModel.tokens, tokens),
      })
    } else {
      modelMap.set(mKey, {
        providerID: row.model.providerID,
        modelID: row.model.id,
        usd,
        priced,
        missing,
        steps,
        tokens,
      })
    }

    const providerID = row.model.providerID
    const providerName = providerDisplayName(providerID, input.providerNames)
    const prevProvider = providerMap.get(providerID)
    if (prevProvider) {
      providerMap.set(providerID, {
        providerID,
        providerName: prevProvider.providerName,
        usd: prevProvider.usd + usd,
        priced: prevProvider.priced + priced,
        missing: prevProvider.missing + missing,
        steps: prevProvider.steps + steps,
        tokens: addTokens(prevProvider.tokens, tokens),
      })
    } else {
      providerMap.set(providerID, {
        providerID,
        providerName,
        usd,
        priced,
        missing,
        steps,
        tokens,
      })
    }

    totalUsd += usd
    totalPriced += priced
    totalMissing += missing
    totalSteps += steps
    totalTokens = addTokens(totalTokens, tokens)
  }

  // If models list was empty but aggregate tokens exist, keep the aggregate token counts.
  if (modelMap.size === 0) {
    totalTokens = toTokenTotals(input.stats.tokens)
    totalSteps = Math.max(0, Math.round(input.stats.steps || 0))
  }

  const providers = [...providerMap.values()].sort(
    (a, b) => b.usd - a.usd || b.tokens.total - a.tokens.total || a.providerName.localeCompare(b.providerName),
  )
  const models = [...modelMap.values()].sort(
    (a, b) => b.usd - a.usd || b.tokens.total - a.tokens.total || a.modelID.localeCompare(b.modelID),
  )

  return {
    month: range.month,
    periodStart: range.start,
    periodEnd: range.end,
    usd: totalUsd,
    priced: totalPriced,
    missing: totalMissing,
    sessions: Math.max(0, Math.round(input.stats.sessions || 0)),
    subagents: Math.max(0, Math.round(input.stats.subagents || 0)),
    prompts: Math.max(0, Math.round(input.stats.prompts || 0)),
    steps: Math.max(totalSteps, Math.round(input.stats.steps || 0)),
    tokens: totalTokens,
    providers,
    models,
    updatedAt: input.updatedAt ?? Date.now(),
  }
}

function isoDate(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

/** Formats one month's detailed breakdown (used by both the TUI dialog and agent tool). */
export function formatMonthDetail(
  record: MonthlyRecord,
  options: { readonly includeModels?: boolean; readonly dbPath?: string } = {},
): string {
  const status = record.closed ? "closed" : "in progress"
  const lines: string[] = [
    `${monthLabel(record.month)} (${record.month} · ${status})`,
    `Period: ${isoDate(record.periodStart)} to ${isoDate(record.periodEnd)}`,
    `API cost: ${formatUsd(record.usd, record.missing, record.priced)}`,
    `Sessions: ${record.sessions}${record.subagents > 0 ? ` · Subagents: ${record.subagents}` : ""} · Steps: ${record.steps} · Tokens: ${formatTokens(record.tokens.total)}`,
    `  input ${formatTokens(record.tokens.input)} · output ${formatTokens(record.tokens.output)} · reasoning ${formatTokens(record.tokens.reasoning)} · cache read ${formatTokens(record.tokens.cacheRead)} · cache write ${formatTokens(record.tokens.cacheWrite)}`,
  ]

  if (record.providers.length > 0) {
    lines.push("", "By provider:")
    for (const p of record.providers) {
      lines.push(
        `  - ${p.providerName}: ${formatUsd(p.usd, p.missing, p.priced)} (${formatTokens(p.tokens.total)} tokens, ${p.steps} steps)`,
      )
    }
  } else {
    lines.push("", "No provider usage recorded for this month.")
  }

  if (options.includeModels && record.models.length > 0) {
    lines.push("", "By model:")
    for (const m of record.models) {
      lines.push(
        `  - ${m.providerID}/${m.modelID}: ${formatUsd(m.usd, m.missing, m.priced)} (${formatTokens(m.tokens.total)} tokens, ${m.steps} steps)`,
      )
    }
  }

  if (options.dbPath) {
    lines.push("", `History DB: ${options.dbPath}`)
  }

  return lines.join("\n")
}

/** Formats a summary table across one or more months for OpenCode tool output. */
export function formatMonthlyHistoryTable(
  records: readonly MonthlyRecord[],
  options: { readonly provider?: string; readonly includeModels?: boolean; readonly dbPath?: string } = {},
): string {
  if (records.length === 0) {
    const qualifier = options.provider ? ` matching provider "${options.provider}"` : ""
    return [
      `No monthly API usage history recorded${qualifier} yet.`,
      options.dbPath ? `History DB: ${options.dbPath}` : undefined,
    ]
      .filter(Boolean)
      .join("\n")
  }

  if (records.length === 1) {
    return formatMonthDetail(records[0]!, { includeModels: options.includeModels ?? true, dbPath: options.dbPath })
  }

  const lines: string[] = []
  if (options.provider) {
    lines.push(`Monthly API usage history (filtered by provider "${options.provider}"):`, "")
  } else {
    lines.push("Monthly API usage history:", "")
  }

  lines.push("| Month | Period | API Cost | Sessions | Tokens | Status |")
  lines.push("|---|---|---:|---:|---:|---|")

  let grandUsd = 0
  let grandPriced = 0
  let grandMissing = 0
  let grandSessions = 0
  let grandTokens = 0

  for (const r of records) {
    grandUsd += r.usd
    grandPriced += r.priced
    grandMissing += r.missing
    grandSessions += r.sessions
    grandTokens += r.tokens.total
    lines.push(
      `| ${r.month} (${shortMonthLabel(r.month)}) | ${isoDate(r.periodStart)}..${isoDate(r.periodEnd)} | ${formatUsd(r.usd, r.missing, r.priced)} | ${r.sessions} | ${formatTokens(r.tokens.total)} | ${r.closed ? "closed" : "current"} |`,
    )
  }

  lines.push(
    `| **Total** | ${records.length} months | **${formatUsd(grandUsd, grandMissing, grandPriced)}** | **${grandSessions}** | **${formatTokens(grandTokens)}** | |`,
  )

  for (const r of records) {
    if (r.providers.length > 0) {
      const breakdown = r.providers
        .map((p) => `${p.providerName} ${formatUsd(p.usd, p.missing, p.priced)}`)
        .join(", ")
      lines.push("", `- **${r.month}**: ${breakdown}`)
      if (options.includeModels && r.models.length > 0) {
        for (const m of r.models) {
          lines.push(`  - ${m.providerID}/${m.modelID}: ${formatUsd(m.usd, m.missing, m.priced)} (${formatTokens(m.tokens.total)} tok)`)
        }
      }
    }
  }

  if (options.dbPath) {
    lines.push("", `History DB: ${options.dbPath}`)
  }

  return lines.join("\n")
}
