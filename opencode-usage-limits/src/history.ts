import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import {
  addTokens,
  monthRange,
  parseMonthKey,
  providerDisplayName,
  zeroTokens,
  type MonthlyModelEntry,
  type MonthlyProviderEntry,
  type MonthlyRecord,
  type MonthlySnapshot,
  type TokenTotals,
} from "./monthly.ts"
import { antigravityBaseModel } from "./pricing.ts"

export interface HistoryQuery {
  readonly month?: string
  readonly fromMonth?: string
  readonly toMonth?: string
  readonly provider?: string
  readonly limit?: number
}

export interface UpsertOptions {
  readonly closed?: boolean
  readonly antigravityFromTranscripts?: boolean
}

export interface HistoryStore {
  readonly path: string
  upsert(snapshot: MonthlySnapshot, options?: UpsertOptions): MonthlyRecord
  get(month: string): MonthlyRecord | undefined
  query(filter?: HistoryQuery): MonthlyRecord[]
  closedMonths(): string[]
  unmigratedClosedMonths(): string[]
  close(): void
}

interface MonthRow {
  month: string
  period_start: number
  period_end: number
  api_cost_usd: number
  priced_models: number
  missing_models: number
  sessions: number
  subagents: number
  prompts: number
  steps: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  total_tokens: number
  observed_sessions: number
  carried_sessions: number
  observed_subagents: number
  carried_subagents: number
  observed_prompts: number
  carried_prompts: number
  observed_steps: number
  carried_steps: number
  observed_usd: number
  carried_usd: number
  observed_input: number
  carried_input: number
  observed_output: number
  carried_output: number
  observed_reasoning: number
  carried_reasoning: number
  observed_cache_read: number
  carried_cache_read: number
  observed_cache_write: number
  carried_cache_write: number
  observed_total: number
  carried_total: number
  antigravity_source: string
  closed: number
  updated_at: number
}

interface ProviderRow {
  month: string
  provider_id: string
  provider_name: string
  api_cost_usd: number
  priced_models: number
  missing_models: number
  steps: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  total_tokens: number
}

interface ModelRow {
  month: string
  provider_id: string
  model_id: string
  api_cost_usd: number
  priced_models: number
  missing_models: number
  steps: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  total_tokens: number
  observed_usd: number
  observed_priced: number
  observed_missing: number
  observed_steps: number
  observed_input: number
  observed_output: number
  observed_reasoning: number
  observed_cache_read: number
  observed_cache_write: number
  observed_total: number
  carried_usd: number
  carried_steps: number
  carried_input: number
  carried_output: number
  carried_reasoning: number
  carried_cache_read: number
  carried_cache_write: number
  carried_total: number
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS monthly_usage (
  month TEXT PRIMARY KEY,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  api_cost_usd REAL NOT NULL,
  priced_models INTEGER NOT NULL,
  missing_models INTEGER NOT NULL,
  sessions INTEGER NOT NULL,
  subagents INTEGER NOT NULL,
  prompts INTEGER NOT NULL,
  steps INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  reasoning_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  total_tokens INTEGER NOT NULL,
  observed_sessions INTEGER NOT NULL DEFAULT 0,
  carried_sessions INTEGER NOT NULL DEFAULT 0,
  observed_subagents INTEGER NOT NULL DEFAULT 0,
  carried_subagents INTEGER NOT NULL DEFAULT 0,
  observed_prompts INTEGER NOT NULL DEFAULT 0,
  carried_prompts INTEGER NOT NULL DEFAULT 0,
  observed_steps INTEGER NOT NULL DEFAULT 0,
  carried_steps INTEGER NOT NULL DEFAULT 0,
  observed_usd REAL NOT NULL DEFAULT 0,
  carried_usd REAL NOT NULL DEFAULT 0,
  observed_input INTEGER NOT NULL DEFAULT 0,
  carried_input INTEGER NOT NULL DEFAULT 0,
  observed_output INTEGER NOT NULL DEFAULT 0,
  carried_output INTEGER NOT NULL DEFAULT 0,
  observed_reasoning INTEGER NOT NULL DEFAULT 0,
  carried_reasoning INTEGER NOT NULL DEFAULT 0,
  observed_cache_read INTEGER NOT NULL DEFAULT 0,
  carried_cache_read INTEGER NOT NULL DEFAULT 0,
  observed_cache_write INTEGER NOT NULL DEFAULT 0,
  carried_cache_write INTEGER NOT NULL DEFAULT 0,
  observed_total INTEGER NOT NULL DEFAULT 0,
  carried_total INTEGER NOT NULL DEFAULT 0,
  antigravity_source TEXT NOT NULL DEFAULT 'opencode',
  closed INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS monthly_provider_usage (
  month TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  api_cost_usd REAL NOT NULL,
  priced_models INTEGER NOT NULL,
  missing_models INTEGER NOT NULL,
  steps INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  reasoning_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  total_tokens INTEGER NOT NULL,
  PRIMARY KEY (month, provider_id),
  FOREIGN KEY (month) REFERENCES monthly_usage(month) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS monthly_model_usage (
  month TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  api_cost_usd REAL NOT NULL,
  priced_models INTEGER NOT NULL,
  missing_models INTEGER NOT NULL,
  steps INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  reasoning_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  total_tokens INTEGER NOT NULL,
  observed_usd REAL NOT NULL DEFAULT 0,
  observed_priced INTEGER NOT NULL DEFAULT 0,
  observed_missing INTEGER NOT NULL DEFAULT 0,
  observed_steps INTEGER NOT NULL DEFAULT 0,
  observed_input INTEGER NOT NULL DEFAULT 0,
  observed_output INTEGER NOT NULL DEFAULT 0,
  observed_reasoning INTEGER NOT NULL DEFAULT 0,
  observed_cache_read INTEGER NOT NULL DEFAULT 0,
  observed_cache_write INTEGER NOT NULL DEFAULT 0,
  observed_total INTEGER NOT NULL DEFAULT 0,
  carried_usd REAL NOT NULL DEFAULT 0,
  carried_steps INTEGER NOT NULL DEFAULT 0,
  carried_input INTEGER NOT NULL DEFAULT 0,
  carried_output INTEGER NOT NULL DEFAULT 0,
  carried_reasoning INTEGER NOT NULL DEFAULT 0,
  carried_cache_read INTEGER NOT NULL DEFAULT 0,
  carried_cache_write INTEGER NOT NULL DEFAULT 0,
  carried_total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, provider_id, model_id),
  FOREIGN KEY (month) REFERENCES monthly_usage(month) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_monthly_provider_month ON monthly_provider_usage(month);
CREATE INDEX IF NOT EXISTS idx_monthly_model_month ON monthly_model_usage(month);
`

export function defaultHistoryPath(): string {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
    return join(base, "opencode", "usage-limits-history.sqlite")
  }
  const base = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  return join(base, "opencode", "usage-limits-history.sqlite")
}

function safeInt(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

function safeUsd(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

function mergeCounter(observedPrev: number, carriedPrev: number, live: number): { observed: number; carried: number; total: number } {
  const safeLive = safeInt(live)
  const carried = safeLive < observedPrev ? carriedPrev + (observedPrev - safeLive) : carriedPrev
  return { observed: safeLive, carried, total: carried + safeLive }
}

function mergeModel(existing: ModelRow | undefined, live: MonthlyModelEntry): Omit<ModelRow, "month"> {
  const liveUsd = safeUsd(live.usd)
  const livePriced = safeInt(live.priced)
  const liveMissing = safeInt(live.missing)
  const liveSteps = safeInt(live.steps)
  const liveInput = safeInt(live.tokens.input)
  const liveOutput = safeInt(live.tokens.output)
  const liveReasoning = safeInt(live.tokens.reasoning)
  const liveCacheRead = safeInt(live.tokens.cacheRead)
  const liveCacheWrite = safeInt(live.tokens.cacheWrite)
  const liveTotal = liveInput + liveOutput + liveReasoning + liveCacheRead + liveCacheWrite

  if (!existing) {
    return {
      provider_id: live.providerID,
      model_id: live.modelID,
      api_cost_usd: liveUsd,
      priced_models: livePriced,
      missing_models: liveMissing,
      steps: liveSteps,
      input_tokens: liveInput,
      output_tokens: liveOutput,
      reasoning_tokens: liveReasoning,
      cache_read_tokens: liveCacheRead,
      cache_write_tokens: liveCacheWrite,
      total_tokens: liveTotal,
      observed_usd: liveUsd,
      observed_priced: livePriced,
      observed_missing: liveMissing,
      observed_steps: liveSteps,
      observed_input: liveInput,
      observed_output: liveOutput,
      observed_reasoning: liveReasoning,
      observed_cache_read: liveCacheRead,
      observed_cache_write: liveCacheWrite,
      observed_total: liveTotal,
      carried_usd: 0,
      carried_steps: 0,
      carried_input: 0,
      carried_output: 0,
      carried_reasoning: 0,
      carried_cache_read: 0,
      carried_cache_write: 0,
      carried_total: 0,
    }
  }

  // If live tokens dropped below what we previously observed in this month,
  // some sessions were deleted/pruned. Carry the deleted difference forward
  // so persisted monthly consumption never shrinks.
  const dropped = liveTotal < existing.observed_total
  let carriedUsd = existing.carried_usd
  let carriedSteps = existing.carried_steps
  let carriedInput = existing.carried_input
  let carriedOutput = existing.carried_output
  let carriedReasoning = existing.carried_reasoning
  let carriedCacheRead = existing.carried_cache_read
  let carriedCacheWrite = existing.carried_cache_write
  let carriedTotal = existing.carried_total

  let observedUsd = liveUsd
  let observedPriced = livePriced
  let observedMissing = liveMissing

  if (dropped) {
    carriedInput += Math.max(0, existing.observed_input - liveInput)
    carriedOutput += Math.max(0, existing.observed_output - liveOutput)
    carriedReasoning += Math.max(0, existing.observed_reasoning - liveReasoning)
    carriedCacheRead += Math.max(0, existing.observed_cache_read - liveCacheRead)
    carriedCacheWrite += Math.max(0, existing.observed_cache_write - liveCacheWrite)
    carriedTotal = carriedInput + carriedOutput + carriedReasoning + carriedCacheRead + carriedCacheWrite
    carriedSteps += Math.max(0, existing.observed_steps - liveSteps)
    if (liveTotal === 0) {
      carriedUsd += existing.observed_usd
    } else if (liveMissing > 0 && existing.observed_missing === 0 && existing.observed_total > 0) {
      // Price catalog outage coincided with session deletion: attribute only the deleted token share
      // to carried_usd so returning catalog prices won't double-count the remaining live tokens.
      const deletedShare = (existing.observed_total - liveTotal) / existing.observed_total
      const usdDelta = existing.observed_usd * deletedShare
      carriedUsd += usdDelta
      observedUsd = Math.max(0, existing.observed_usd - usdDelta)
      observedPriced = existing.observed_priced
      observedMissing = existing.observed_missing
    } else {
      carriedUsd += Math.max(0, existing.observed_usd - liveUsd)
    }
  } else if (liveMissing > 0 && existing.observed_missing === 0 && existing.observed_usd > 0) {
    // Transient price catalog failure: keep previously priced USD rather than regressing to $0.
    // If tokens stayed flat, keep observed_missing = 0; if new unpriced tokens arrived during
    // the outage, mark observed_missing so the UI shows (partial) until the catalog returns.
    observedUsd = existing.observed_usd
    observedPriced = existing.observed_priced
    observedMissing = liveTotal === existing.observed_total ? existing.observed_missing : liveMissing
  }

  const input = carriedInput + liveInput
  const output = carriedOutput + liveOutput
  const reasoning = carriedReasoning + liveReasoning
  const cacheRead = carriedCacheRead + liveCacheRead
  const cacheWrite = carriedCacheWrite + liveCacheWrite
  const total = input + output + reasoning + cacheRead + cacheWrite
  const steps = carriedSteps + liveSteps
  const apiCost = carriedUsd + observedUsd

  const priced = observedPriced > 0 || carriedUsd > 0 ? Math.max(1, observedPriced) : 0
  const missing = observedMissing

  return {
    provider_id: live.providerID,
    model_id: live.modelID,
    api_cost_usd: apiCost,
    priced_models: priced,
    missing_models: missing,
    steps,
    input_tokens: input,
    output_tokens: output,
    reasoning_tokens: reasoning,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    total_tokens: total,
    observed_usd: observedUsd,
    observed_priced: observedPriced,
    observed_missing: observedMissing,
    observed_steps: liveSteps,
    observed_input: liveInput,
    observed_output: liveOutput,
    observed_reasoning: liveReasoning,
    observed_cache_read: liveCacheRead,
    observed_cache_write: liveCacheWrite,
    observed_total: liveTotal,
    carried_usd: carriedUsd,
    carried_steps: carriedSteps,
    carried_input: carriedInput,
    carried_output: carriedOutput,
    carried_reasoning: carriedReasoning,
    carried_cache_read: carriedCacheRead,
    carried_cache_write: carriedCacheWrite,
    carried_total: carriedTotal,
  }
}

function rowToProvider(row: ProviderRow): MonthlyProviderEntry {
  return {
    providerID: row.provider_id,
    providerName: row.provider_name,
    usd: row.api_cost_usd,
    priced: row.priced_models,
    missing: row.missing_models,
    steps: row.steps,
    tokens: {
      input: row.input_tokens,
      output: row.output_tokens,
      reasoning: row.reasoning_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
      total: row.total_tokens,
    },
  }
}

function rowToModel(row: ModelRow): MonthlyModelEntry {
  return {
    providerID: row.provider_id,
    modelID: row.model_id,
    usd: row.api_cost_usd,
    priced: row.priced_models,
    missing: row.missing_models,
    steps: row.steps,
    tokens: {
      input: row.input_tokens,
      output: row.output_tokens,
      reasoning: row.reasoning_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
      total: row.total_tokens,
    },
  }
}

export function openHistoryStore(dbPath?: string): HistoryStore {
  const path = dbPath || defaultHistoryPath()
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true })
  }

  const db = new Database(path, { create: true })
  db.run("PRAGMA journal_mode = WAL;")
  db.run("PRAGMA busy_timeout = 5000;")
  db.run("PRAGMA foreign_keys = ON;")
  db.run(SCHEMA_SQL)

  const columns = db.query<{ name: string }, []>("PRAGMA table_info(monthly_usage)").all()
  if (!columns.some((c) => c.name === "antigravity_source")) {
    db.run("ALTER TABLE monthly_usage ADD COLUMN antigravity_source TEXT NOT NULL DEFAULT 'opencode';")
  }

  const selectMonth = db.query<MonthRow, [string]>("SELECT * FROM monthly_usage WHERE month = ?")
  const selectProviders = db.query<ProviderRow, [string]>(
    "SELECT * FROM monthly_provider_usage WHERE month = ? ORDER BY api_cost_usd DESC, total_tokens DESC, provider_name ASC",
  )
  const selectModels = db.query<ModelRow, [string]>(
    "SELECT * FROM monthly_model_usage WHERE month = ? ORDER BY api_cost_usd DESC, total_tokens DESC, model_id ASC",
  )
  const selectClosedMonths = db.query<{ month: string }, []>("SELECT month FROM monthly_usage WHERE closed = 1 ORDER BY month DESC")
  const selectUnmigratedClosedMonths = db.query<{ month: string }, []>(
    "SELECT month FROM monthly_usage WHERE closed = 1 AND antigravity_source != 'transcripts' ORDER BY month DESC",
  )
  const markAntigravitySourceStmt = db.query("UPDATE monthly_usage SET antigravity_source = ? WHERE month = ?")

  const upsertMonthStmt = db.query(`
    INSERT INTO monthly_usage (
      month, period_start, period_end,
      api_cost_usd, priced_models, missing_models,
      sessions, subagents, prompts, steps,
      input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
      observed_sessions, carried_sessions, observed_subagents, carried_subagents,
      observed_prompts, carried_prompts, observed_steps, carried_steps,
      observed_usd, carried_usd,
      observed_input, carried_input, observed_output, carried_output,
      observed_reasoning, carried_reasoning, observed_cache_read, carried_cache_read,
      observed_cache_write, carried_cache_write, observed_total, carried_total,
      antigravity_source, closed, updated_at
    ) VALUES (
      $month, $period_start, $period_end,
      $api_cost_usd, $priced_models, $missing_models,
      $sessions, $subagents, $prompts, $steps,
      $input_tokens, $output_tokens, $reasoning_tokens, $cache_read_tokens, $cache_write_tokens, $total_tokens,
      $observed_sessions, $carried_sessions, $observed_subagents, $carried_subagents,
      $observed_prompts, $carried_prompts, $observed_steps, $carried_steps,
      $observed_usd, $carried_usd,
      $observed_input, $carried_input, $observed_output, $carried_output,
      $observed_reasoning, $carried_reasoning, $observed_cache_read, $carried_cache_read,
      $observed_cache_write, $carried_cache_write, $observed_total, $carried_total,
      $antigravity_source, $closed, $updated_at
    )
    ON CONFLICT(month) DO UPDATE SET
      period_start = excluded.period_start,
      period_end = excluded.period_end,
      api_cost_usd = excluded.api_cost_usd,
      priced_models = excluded.priced_models,
      missing_models = excluded.missing_models,
      sessions = excluded.sessions,
      subagents = excluded.subagents,
      prompts = excluded.prompts,
      steps = excluded.steps,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      reasoning_tokens = excluded.reasoning_tokens,
      cache_read_tokens = excluded.cache_read_tokens,
      cache_write_tokens = excluded.cache_write_tokens,
      total_tokens = excluded.total_tokens,
      observed_sessions = excluded.observed_sessions,
      carried_sessions = excluded.carried_sessions,
      observed_subagents = excluded.observed_subagents,
      carried_subagents = excluded.carried_subagents,
      observed_prompts = excluded.observed_prompts,
      carried_prompts = excluded.carried_prompts,
      observed_steps = excluded.observed_steps,
      carried_steps = excluded.carried_steps,
      observed_usd = excluded.observed_usd,
      carried_usd = excluded.carried_usd,
      observed_input = excluded.observed_input,
      carried_input = excluded.carried_input,
      observed_output = excluded.observed_output,
      carried_output = excluded.carried_output,
      observed_reasoning = excluded.observed_reasoning,
      carried_reasoning = excluded.carried_reasoning,
      observed_cache_read = excluded.observed_cache_read,
      carried_cache_read = excluded.carried_cache_read,
      observed_cache_write = excluded.observed_cache_write,
      carried_cache_write = excluded.carried_cache_write,
      observed_total = excluded.observed_total,
      carried_total = excluded.carried_total,
      antigravity_source = excluded.antigravity_source,
      closed = excluded.closed,
      updated_at = excluded.updated_at
  `)

  const deleteProvidersStmt = db.query("DELETE FROM monthly_provider_usage WHERE month = ?")
  const insertProviderStmt = db.query(`
    INSERT INTO monthly_provider_usage (
      month, provider_id, provider_name,
      api_cost_usd, priced_models, missing_models, steps,
      input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, total_tokens
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const deleteModelsStmt = db.query("DELETE FROM monthly_model_usage WHERE month = ?")
  const insertModelStmt = db.query(`
    INSERT INTO monthly_model_usage (
      month, provider_id, model_id,
      api_cost_usd, priced_models, missing_models, steps,
      input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
      observed_usd, observed_priced, observed_missing, observed_steps,
      observed_input, observed_output, observed_reasoning, observed_cache_read, observed_cache_write, observed_total,
      carried_usd, carried_steps,
      carried_input, carried_output, carried_reasoning, carried_cache_read, carried_cache_write, carried_total
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  function hydrate(row: MonthRow): MonthlyRecord {
    const providers = selectProviders.all(row.month).map(rowToProvider)
    const models = selectModels.all(row.month).map(rowToModel)
    return {
      month: row.month,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      usd: row.api_cost_usd,
      priced: row.priced_models,
      missing: row.missing_models,
      sessions: row.sessions,
      subagents: row.subagents,
      prompts: row.prompts,
      steps: row.steps,
      tokens: {
        input: row.input_tokens,
        output: row.output_tokens,
        reasoning: row.reasoning_tokens,
        cacheRead: row.cache_read_tokens,
        cacheWrite: row.cache_write_tokens,
        total: row.total_tokens,
      },
      providers,
      models,
      closed: row.closed === 1,
      updatedAt: row.updated_at,
    }
  }

  const runUpsert = db.transaction((snapshot: MonthlySnapshot, options?: UpsertOptions): MonthlyRecord => {
    const range = monthRange(snapshot.month)
    const existing = selectMonth.get(range.month) ?? undefined
    const existingModels = selectModels.all(range.month)
    const existingProviders = selectProviders.all(range.month)

    const closed = existing?.closed === 1 || options?.closed === true
    const upgradingClosed =
      existing?.closed === 1 &&
      existing.antigravity_source !== "transcripts" &&
      options?.antigravityFromTranscripts === true

    const nonIncreasingClosed =
      existing?.closed === 1 &&
      safeInt(snapshot.tokens.total) <= existing.observed_total &&
      safeInt(snapshot.sessions) <= existing.observed_sessions &&
      safeInt(snapshot.subagents) <= existing.observed_subagents &&
      safeUsd(snapshot.usd) <= existing.observed_usd

    // Preserve an already-closed month if an empty or non-increasing re-query arrives.
    if (nonIncreasingClosed) {
      if (upgradingClosed) {
        markAntigravitySourceStmt.run("transcripts", range.month)
        return hydrate(selectMonth.get(range.month)!)
      }
      return hydrate(existing)
    }

    // If this month is already transcript-backed and a transient RPC/read failure causes
    // an OpenCode-only fallback snapshot to arrive, keep existing Antigravity rows verbatim
    // rather than carrying forward the drop (which would permanently double-count on recovery)
    // or adding effort-aliased duplicate rows.
    const preserveAntigravity =
      existing?.antigravity_source === "transcripts" && options?.antigravityFromTranscripts !== true

    const providerNames = new Map<string, string>()
    for (const p of existingProviders) providerNames.set(p.provider_id, p.provider_name)
    for (const p of snapshot.providers) providerNames.set(p.providerID, p.providerName)

    const existingModelMap = new Map<string, ModelRow>()
    for (const m of existingModels) existingModelMap.set(`${m.provider_id}\0${m.model_id}`, m)

    const incomingModelMap = new Map<string, MonthlyModelEntry>()
    for (const m of snapshot.models) {
      if (preserveAntigravity && m.providerID === "antigravity") continue
      incomingModelMap.set(`${m.providerID}\0${m.modelID}`, m)
    }

    // One-time migration when a month switches from OpenCode's session.stats to
    // Antigravity's local transcripts: OpenCode may have logged a different effort
    // suffix (e.g. `claude-opus-5-5-high` with variant `medium`) than `agy` wrote
    // (`claude-opus-5-5-medium`). Rebase previously observed Antigravity rows whose
    // base model is already fully covered by the transcript snapshot so they aren't
    // carried forward and double-counted, while preserving any prior carried totals.
    const rekeyedAntigravityBases = new Set<string>()
    let catalogOutageDuringRekey = false
    if (options?.antigravityFromTranscripts === true && existing && existing.antigravity_source !== "transcripts") {
      const prevByBase = new Map<string, { tokens: number; missing: number }>()
      const nextByBase = new Map<string, { tokens: number; missing: number }>()
      for (const m of existingModels) {
        if (m.provider_id !== "antigravity") continue
        const base = antigravityBaseModel(m.model_id)
        const cur = prevByBase.get(base)
        if (cur) {
          cur.tokens += m.observed_total
          cur.missing += m.observed_missing
        } else {
          prevByBase.set(base, { tokens: m.observed_total, missing: m.observed_missing })
        }
      }
      for (const m of snapshot.models) {
        if (m.providerID !== "antigravity") continue
        const base = antigravityBaseModel(m.modelID)
        const cur = nextByBase.get(base)
        if (cur) {
          cur.tokens += safeInt(m.tokens.total)
          cur.missing += safeInt(m.missing)
        } else {
          nextByBase.set(base, { tokens: safeInt(m.tokens.total), missing: safeInt(m.missing) })
        }
      }
      for (const [base, prev] of prevByBase) {
        const next = nextByBase.get(base)
        if (!next) continue
        if (prev.missing === 0 && next.missing > 0) {
          catalogOutageDuringRekey = true
          continue
        }
        if (next.tokens >= prev.tokens) {
          rekeyedAntigravityBases.add(base)
        }
      }
    }

    const nextAntigravitySource =
      options?.antigravityFromTranscripts === true && !catalogOutageDuringRekey
        ? "transcripts"
        : (existing?.antigravity_source ?? "opencode")

    const allModelKeys = new Set([...existingModelMap.keys(), ...incomingModelMap.keys()])
    const mergedModels: Omit<ModelRow, "month">[] = []

    for (const key of allModelKeys) {
      const rawPrev = existingModelMap.get(key)
      if (preserveAntigravity && rawPrev?.provider_id === "antigravity") {
        const { month: _month, ...kept } = rawPrev
        if (kept.total_tokens > 0 || kept.api_cost_usd > 0 || kept.steps > 0) {
          mergedModels.push(kept)
        }
        continue
      }
      const prev =
        rawPrev && rawPrev.provider_id === "antigravity" && rekeyedAntigravityBases.has(antigravityBaseModel(rawPrev.model_id))
          ? {
              ...rawPrev,
              observed_usd: 0,
              observed_priced: 0,
              observed_missing: 0,
              observed_steps: 0,
              observed_input: 0,
              observed_output: 0,
              observed_reasoning: 0,
              observed_cache_read: 0,
              observed_cache_write: 0,
              observed_total: 0,
            }
          : rawPrev
      const incoming =
        incomingModelMap.get(key) ??
        ({
          providerID: rawPrev!.provider_id,
          modelID: rawPrev!.model_id,
          usd: 0,
          priced: 0,
          missing: 0,
          steps: 0,
          tokens: zeroTokens(),
        } satisfies MonthlyModelEntry)
      const merged = mergeModel(prev, incoming)
      if (merged.total_tokens > 0 || merged.api_cost_usd > 0 || merged.steps > 0) {
        mergedModels.push(merged)
      }
    }

    // Aggregate providers from merged models so provider sums always match model sums.
    const providerTotals = new Map<string, MonthlyProviderEntry>()
    let totalUsd = 0
    let totalPriced = 0
    let totalMissing = 0
    let modelSteps = 0
    let modelTokens = zeroTokens()

    for (const m of mergedModels) {
      const tokens: TokenTotals = {
        input: m.input_tokens,
        output: m.output_tokens,
        reasoning: m.reasoning_tokens,
        cacheRead: m.cache_read_tokens,
        cacheWrite: m.cache_write_tokens,
        total: m.total_tokens,
      }
      totalUsd += m.api_cost_usd
      totalPriced += m.priced_models
      totalMissing += m.missing_models
      modelSteps += m.steps
      modelTokens = addTokens(modelTokens, tokens)

      const prevP = providerTotals.get(m.provider_id)
      if (prevP) {
        providerTotals.set(m.provider_id, {
          providerID: m.provider_id,
          providerName: prevP.providerName,
          usd: prevP.usd + m.api_cost_usd,
          priced: prevP.priced + m.priced_models,
          missing: prevP.missing + m.missing_models,
          steps: prevP.steps + m.steps,
          tokens: addTokens(prevP.tokens, tokens),
        })
      } else {
        providerTotals.set(m.provider_id, {
          providerID: m.provider_id,
          providerName: providerDisplayName(m.provider_id, providerNames),
          usd: m.api_cost_usd,
          priced: m.priced_models,
          missing: m.missing_models,
          steps: m.steps,
          tokens,
        })
      }
    }

    const clampCounter = (prevObs: number, incoming: number) =>
      preserveAntigravity ? Math.max(prevObs, safeInt(incoming)) : safeInt(incoming)
    const sessions = mergeCounter(existing?.observed_sessions ?? 0, existing?.carried_sessions ?? 0, clampCounter(existing?.observed_sessions ?? 0, snapshot.sessions))
    const subagents = mergeCounter(existing?.observed_subagents ?? 0, existing?.carried_subagents ?? 0, clampCounter(existing?.observed_subagents ?? 0, snapshot.subagents))
    const prompts = mergeCounter(existing?.observed_prompts ?? 0, existing?.carried_prompts ?? 0, clampCounter(existing?.observed_prompts ?? 0, snapshot.prompts))
    const stepsCounter = mergeCounter(existing?.observed_steps ?? 0, existing?.carried_steps ?? 0, clampCounter(existing?.observed_steps ?? 0, snapshot.steps))

    // Fallback when there are no per-model rows (only top-level stats).
    let finalTokens = modelTokens
    let finalUsd = totalUsd
    let finalPriced = totalPriced
    let finalMissing = totalMissing
    let obsInput = snapshot.tokens.input
    let carInput = existing?.carried_input ?? 0
    let obsOutput = snapshot.tokens.output
    let carOutput = existing?.carried_output ?? 0
    let obsReasoning = snapshot.tokens.reasoning
    let carReasoning = existing?.carried_reasoning ?? 0
    let obsCacheRead = snapshot.tokens.cacheRead
    let carCacheRead = existing?.carried_cache_read ?? 0
    let obsCacheWrite = snapshot.tokens.cacheWrite
    let carCacheWrite = existing?.carried_cache_write ?? 0
    let obsTotal = snapshot.tokens.total
    let carTotal = existing?.carried_total ?? 0
    let obsUsd = snapshot.usd
    let carUsd = existing?.carried_usd ?? 0

    if (mergedModels.length === 0) {
      const mIn = mergeCounter(existing?.observed_input ?? 0, existing?.carried_input ?? 0, snapshot.tokens.input)
      const mOut = mergeCounter(existing?.observed_output ?? 0, existing?.carried_output ?? 0, snapshot.tokens.output)
      const mReas = mergeCounter(existing?.observed_reasoning ?? 0, existing?.carried_reasoning ?? 0, snapshot.tokens.reasoning)
      const mCR = mergeCounter(existing?.observed_cache_read ?? 0, existing?.carried_cache_read ?? 0, snapshot.tokens.cacheRead)
      const mCW = mergeCounter(existing?.observed_cache_write ?? 0, existing?.carried_cache_write ?? 0, snapshot.tokens.cacheWrite)
      obsInput = mIn.observed
      carInput = mIn.carried
      obsOutput = mOut.observed
      carOutput = mOut.carried
      obsReasoning = mReas.observed
      carReasoning = mReas.carried
      obsCacheRead = mCR.observed
      carCacheRead = mCR.carried
      obsCacheWrite = mCW.observed
      carCacheWrite = mCW.carried
      obsTotal = obsInput + obsOutput + obsReasoning + obsCacheRead + obsCacheWrite
      carTotal = carInput + carOutput + carReasoning + carCacheRead + carCacheWrite
      finalTokens = {
        input: mIn.total,
        output: mOut.total,
        reasoning: mReas.total,
        cacheRead: mCR.total,
        cacheWrite: mCW.total,
        total: mIn.total + mOut.total + mReas.total + mCR.total + mCW.total,
      }
      if (snapshot.tokens.total < (existing?.observed_total ?? 0)) {
        carUsd += Math.max(0, (existing?.observed_usd ?? 0) - snapshot.usd)
      }
      finalUsd = carUsd + obsUsd
      finalPriced = snapshot.priced
      finalMissing = snapshot.missing
    } else {
      obsInput = mergedModels.reduce((s, m) => s + m.observed_input, 0)
      carInput = mergedModels.reduce((s, m) => s + m.carried_input, 0)
      obsOutput = mergedModels.reduce((s, m) => s + m.observed_output, 0)
      carOutput = mergedModels.reduce((s, m) => s + m.carried_output, 0)
      obsReasoning = mergedModels.reduce((s, m) => s + m.observed_reasoning, 0)
      carReasoning = mergedModels.reduce((s, m) => s + m.carried_reasoning, 0)
      obsCacheRead = mergedModels.reduce((s, m) => s + m.observed_cache_read, 0)
      carCacheRead = mergedModels.reduce((s, m) => s + m.carried_cache_read, 0)
      obsCacheWrite = mergedModels.reduce((s, m) => s + m.observed_cache_write, 0)
      carCacheWrite = mergedModels.reduce((s, m) => s + m.carried_cache_write, 0)
      obsTotal = mergedModels.reduce((s, m) => s + m.observed_total, 0)
      carTotal = mergedModels.reduce((s, m) => s + m.carried_total, 0)
      obsUsd = mergedModels.reduce((s, m) => s + m.observed_usd, 0)
      carUsd = mergedModels.reduce((s, m) => s + m.carried_usd, 0)
    }

    const finalSteps = Math.max(modelSteps, stepsCounter.total)

    upsertMonthStmt.run({
      $month: range.month,
      $period_start: range.start,
      $period_end: range.end,
      $api_cost_usd: finalUsd,
      $priced_models: finalPriced,
      $missing_models: finalMissing,
      $sessions: sessions.total,
      $subagents: subagents.total,
      $prompts: prompts.total,
      $steps: finalSteps,
      $input_tokens: finalTokens.input,
      $output_tokens: finalTokens.output,
      $reasoning_tokens: finalTokens.reasoning,
      $cache_read_tokens: finalTokens.cacheRead,
      $cache_write_tokens: finalTokens.cacheWrite,
      $total_tokens: finalTokens.total,
      $observed_sessions: sessions.observed,
      $carried_sessions: sessions.carried,
      $observed_subagents: subagents.observed,
      $carried_subagents: subagents.carried,
      $observed_prompts: prompts.observed,
      $carried_prompts: prompts.carried,
      $observed_steps: stepsCounter.observed,
      $carried_steps: stepsCounter.carried,
      $observed_usd: obsUsd,
      $carried_usd: carUsd,
      $observed_input: obsInput,
      $carried_input: carInput,
      $observed_output: obsOutput,
      $carried_output: carOutput,
      $observed_reasoning: obsReasoning,
      $carried_reasoning: carReasoning,
      $observed_cache_read: obsCacheRead,
      $carried_cache_read: carCacheRead,
      $observed_cache_write: obsCacheWrite,
      $carried_cache_write: carCacheWrite,
      $observed_total: obsTotal,
      $carried_total: carTotal,
      $antigravity_source: nextAntigravitySource,
      $closed: closed ? 1 : 0,
      $updated_at: Math.max(existing?.updated_at ?? 0, snapshot.updatedAt || Date.now()),
    })

    deleteProvidersStmt.run(range.month)
    for (const p of providerTotals.values()) {
      insertProviderStmt.run(
        range.month,
        p.providerID,
        p.providerName,
        p.usd,
        p.priced,
        p.missing,
        p.steps,
        p.tokens.input,
        p.tokens.output,
        p.tokens.reasoning,
        p.tokens.cacheRead,
        p.tokens.cacheWrite,
        p.tokens.total,
      )
    }

    deleteModelsStmt.run(range.month)
    for (const m of mergedModels) {
      insertModelStmt.run(
        range.month,
        m.provider_id,
        m.model_id,
        m.api_cost_usd,
        m.priced_models,
        m.missing_models,
        m.steps,
        m.input_tokens,
        m.output_tokens,
        m.reasoning_tokens,
        m.cache_read_tokens,
        m.cache_write_tokens,
        m.total_tokens,
        m.observed_usd,
        m.observed_priced,
        m.observed_missing,
        m.observed_steps,
        m.observed_input,
        m.observed_output,
        m.observed_reasoning,
        m.observed_cache_read,
        m.observed_cache_write,
        m.observed_total,
        m.carried_usd,
        m.carried_steps,
        m.carried_input,
        m.carried_output,
        m.carried_reasoning,
        m.carried_cache_read,
        m.carried_cache_write,
        m.carried_total,
      )
    }

    return hydrate(selectMonth.get(range.month)!)
  })

  return {
    path,
    upsert(snapshot, options) {
      return runUpsert(snapshot, options)
    },
    get(month) {
      if (!parseMonthKey(month)) return undefined
      const row = selectMonth.get(month.trim())
      return row ? hydrate(row) : undefined
    },
    query(filter = {}) {
      const clauses: string[] = []
      const params: (string | number)[] = []

      if (filter.month) {
        if (!parseMonthKey(filter.month)) return []
        clauses.push("month = ?")
        params.push(filter.month.trim())
      } else {
        if (filter.fromMonth && parseMonthKey(filter.fromMonth)) {
          clauses.push("month >= ?")
          params.push(filter.fromMonth.trim())
        }
        if (filter.toMonth && parseMonthKey(filter.toMonth)) {
          clauses.push("month <= ?")
          params.push(filter.toMonth.trim())
        }
      }

      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""
      const limit = Math.max(1, Math.min(240, Math.round(filter.limit ?? 24)))
      const rows = db.query<MonthRow, (string | number)[]>(`SELECT * FROM monthly_usage ${where} ORDER BY month DESC LIMIT ?`).all(...params, limit)
      const records = rows.map(hydrate)

      const needle = filter.provider?.trim().toLowerCase()
      if (!needle) return records

      const filtered: MonthlyRecord[] = []
      for (const record of records) {
        const providers = record.providers.filter(
          (p) => p.providerID.toLowerCase().includes(needle) || p.providerName.toLowerCase().includes(needle),
        )
        const matchedIds = new Set(providers.map((p) => p.providerID))
        const models = record.models.filter((m) => matchedIds.has(m.providerID) || m.providerID.toLowerCase().includes(needle))
        if (providers.length === 0 && models.length === 0) continue

        let usd = 0
        let priced = 0
        let missing = 0
        let steps = 0
        let tokens = zeroTokens()
        for (const p of providers) {
          usd += p.usd
          priced += p.priced
          missing += p.missing
          steps += p.steps
          tokens = addTokens(tokens, p.tokens)
        }
        filtered.push({
          ...record,
          usd,
          priced,
          missing,
          steps,
          tokens,
          providers,
          models,
        })
      }
      return filtered
    },
    closedMonths() {
      return selectClosedMonths.all().map((r) => r.month)
    },
    unmigratedClosedMonths() {
      return selectUnmigratedClosedMonths.all().map((r) => r.month)
    },
    close() {
      db.close()
    },
  }
}
