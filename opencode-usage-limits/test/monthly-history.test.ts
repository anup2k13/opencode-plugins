import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openHistoryStore } from "../src/history.ts"
import {
  buildMonthlySnapshot,
  formatMonthDetail,
  formatMonthlyHistoryTable,
  formatTokens,
  formatUsd,
  monthKey,
  monthRange,
  parseMonthKey,
  previousMonths,
  type StatsLike,
} from "../src/monthly.ts"
import type { Catalog } from "../src/pricing.ts"
import { runMonthlyHistoryTool } from "../src/server.ts"

const sampleCatalog: Catalog = {
  anthropic: {
    models: {
      "claude-sonnet-4-5": {
        cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
      },
    },
  },
  google: {
    models: {
      "gemini-2.5-pro": {
        cost: { input: 1.25, output: 10, cache_read: 0.31 },
      },
    },
  },
  openai: {
    models: {
      "gpt-5": {
        cost: { input: 2, output: 8, cache_read: 0.5 },
      },
    },
  },
}

function emptyStats(): StatsLike {
  return {
    sessions: 0,
    subagents: 0,
    prompts: 0,
    steps: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    models: [],
  }
}

describe("monthly calendar helpers", () => {
  test("computes month boundaries and walks previous months across year boundaries", () => {
    expect(parseMonthKey("2026-12")).toEqual({ year: 2026, month: 12 })
    expect(parseMonthKey("2026-13")).toBeUndefined()
    expect(parseMonthKey("26-12")).toBeUndefined()

    const dec = monthRange("2026-12")
    expect(monthKey(dec.start)).toBe("2026-12")
    expect(monthKey(dec.end)).toBe("2026-12")
    expect(monthKey(dec.end + 1)).toBe("2027-01")
    expect(new Date(dec.start).getDate()).toBe(1)
    expect(new Date(dec.end).getDate()).toBe(31)

    const febLeap = monthRange("2024-02")
    expect(new Date(febLeap.end).getDate()).toBe(29)

    const febRegular = monthRange("2026-02")
    expect(new Date(febRegular.end).getDate()).toBe(28)

    expect(previousMonths("2026-02", 4)).toEqual(["2026-01", "2025-12", "2025-11", "2025-10"])
  })

  test("formats token counts and USD values cleanly", () => {
    expect(formatTokens(0)).toBe("0")
    expect(formatTokens(850)).toBe("850")
    expect(formatTokens(2_400)).toBe("2.4K")
    expect(formatTokens(42_000)).toBe("42K")
    expect(formatTokens(1_500_000)).toBe("1.50M")
    expect(formatTokens(18_400_000)).toBe("18.4M")
    expect(formatTokens(1_250_000_000)).toBe("1.25B")

    expect(formatUsd(0, 0, 0)).toBe("$0.00")
    expect(formatUsd(0.004, 0, 1)).toBe("<$0.01")
    expect(formatUsd(12.345, 0, 1)).toBe("~$12.35")
    expect(formatUsd(12.34, 1, 1)).toBe("~$12.34 (partial)")
    expect(formatUsd(0, 1, 0)).toBe("n/a")
  })
})

describe("buildMonthlySnapshot", () => {
  test("prices models across providers and falls back to recorded cost for uncataloged models", () => {
    const stats: StatsLike = {
      sessions: 8,
      subagents: 2,
      prompts: 25,
      steps: 40,
      tokens: { input: 2_500_000, output: 300_000, reasoning: 100_000, cache: { read: 1_000_000, write: 0 } },
      models: [
        {
          model: { providerID: "antigravity", id: "gemini-2.5-pro-high" },
          steps: 20,
          tokens: { input: 1_000_000, output: 100_000, reasoning: 100_000, cache: { read: 1_000_000, write: 0 } },
          cost: 0,
        },
        {
          model: { providerID: "claude-agent", id: "claude-sonnet-4-5" },
          steps: 15,
          tokens: { input: 1_000_000, output: 100_000, reasoning: 0, cache: { read: 0, write: 0 } },
          cost: 0,
        },
        {
          model: { providerID: "openrouter", id: "custom/model-x" },
          steps: 5,
          tokens: { input: 500_000, output: 100_000, reasoning: 0, cache: { read: 0, write: 0 } },
          cost: 1.75,
        },
      ],
    }

    const snap = buildMonthlySnapshot({
      month: "2026-12",
      stats,
      catalog: sampleCatalog,
      models: [],
      providerNames: new Map([["openrouter", "OpenRouter"]]),
      updatedAt: 1_700_000_000_000,
    })

    // Antigravity: 1M * 1.25 + 0.2M * 10 + 1M * 0.31 = 1.25 + 2.0 + 0.31 = $3.56
    // Claude Agent: 1M * 3 + 0.1M * 15 = 3.0 + 1.5 = $4.50
    // OpenRouter fallback: $1.75
    expect(snap.usd).toBeCloseTo(9.81, 4)
    expect(snap.missing).toBe(0)
    expect(snap.sessions).toBe(8)
    expect(snap.tokens.total).toBe(3_900_000)
    expect(snap.providers.map((p) => p.providerName)).toEqual(["Claude Agent", "Antigravity CLI", "OpenRouter"])
    expect(snap.providers[0]!.usd).toBeCloseTo(4.5, 4)
    expect(snap.providers[1]!.usd).toBeCloseTo(3.56, 4)
    expect(snap.providers[2]!.usd).toBeCloseTo(1.75, 4)
  })
})

describe("SQLite persistent monthly history store", () => {
  test("persists across restarts and exposes relational SQLite history tables", () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-history-"))
    const dbPath = join(dir, "history.sqlite")
    try {
      const store1 = openHistoryStore(dbPath)
      const nov = buildMonthlySnapshot({
        month: "2026-11",
        stats: {
          sessions: 12,
          subagents: 1,
          prompts: 30,
          steps: 50,
          tokens: { input: 2_000_000, output: 200_000, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 50,
              tokens: { input: 2_000_000, output: 200_000, reasoning: 0, cache: { read: 0, write: 0 } },
              cost: 0,
            },
          ],
        },
        catalog: sampleCatalog,
        models: [],
        updatedAt: 1000,
      })
      const savedNov = store1.upsert(nov, { closed: true })
      expect(savedNov.closed).toBe(true)
      expect(savedNov.usd).toBeCloseTo(5.6, 4) // 2*2 + 0.2*8 = 5.60
      store1.close()

      // Reopen on a fresh store instance and verify persistence.
      const store2 = openHistoryStore(dbPath)
      const loaded = store2.get("2026-11")
      expect(loaded).toBeDefined()
      expect(loaded!.closed).toBe(true)
      expect(loaded!.usd).toBeCloseTo(5.6, 4)
      expect(loaded!.sessions).toBe(12)
      expect(loaded!.providers).toHaveLength(1)
      expect(loaded!.providers[0]!.providerName).toBe("OpenAI")
      expect(store2.closedMonths()).toEqual(["2026-11"])
      store2.close()

      // Verify raw SQLite history tables are queryable directly.
      const raw = new Database(dbPath, { readonly: true })
      const row = raw.query<{ month: string; api_cost_usd: number; sessions: number; closed: number }, []>(
        "SELECT month, api_cost_usd, sessions, closed FROM monthly_usage",
      ).get()
      expect(row).toEqual({ month: "2026-11", api_cost_usd: 5.6, sessions: 12, closed: 1 })
      raw.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("keeps accumulating across session deletions without losing spend or double-counting", () => {
    const store = openHistoryStore(":memory:")
    try {
      // Poll 1: $10 from Claude ($3/M input, $15/M output -> 1M input + 0.4M output = $9; let's use openai gpt-5: $2/M input -> 5M input = $10).
      const snap1 = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 5,
          subagents: 0,
          prompts: 10,
          steps: 10,
          tokens: { input: 5_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 10,
              tokens: { input: 5_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
        catalog: sampleCatalog,
        models: [],
        updatedAt: 1000,
      })
      const r1 = store.upsert(snap1)
      expect(r1.usd).toBeCloseTo(10, 4)
      expect(r1.tokens.total).toBe(5_000_000)
      expect(r1.sessions).toBe(5)

      // Poll 2: User deleted 2 sessions worth 2M tokens ($4). Live stats now show 3M tokens ($6), 3 sessions.
      const snap2 = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 3,
          subagents: 0,
          prompts: 6,
          steps: 6,
          tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 6,
              tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
        catalog: sampleCatalog,
        models: [],
        updatedAt: 2000,
      })
      const r2 = store.upsert(snap2)
      expect(r2.usd).toBeCloseTo(10, 4)
      expect(r2.tokens.total).toBe(5_000_000)
      expect(r2.sessions).toBe(5)

      // Poll 3: User runs 1 new session worth 1.5M tokens ($3). Live stats now show 4.5M tokens ($9), 4 sessions.
      // Persisted monthly total should now be $13 (6.5M tokens, 6 sessions)!
      const snap3 = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 4,
          subagents: 0,
          prompts: 8,
          steps: 9,
          tokens: { input: 4_500_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 9,
              tokens: { input: 4_500_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
        catalog: sampleCatalog,
        models: [],
        updatedAt: 3000,
      })
      const r3 = store.upsert(snap3)
      expect(r3.usd).toBeCloseTo(13, 4)
      expect(r3.tokens.total).toBe(6_500_000)
      expect(r3.sessions).toBe(6)

      // Poll 4: User deletes EVERY session in OpenCode. Persisted total stays $13!
      const snap4 = buildMonthlySnapshot({
        month: "2026-12",
        stats: emptyStats(),
        catalog: sampleCatalog,
        models: [],
        updatedAt: 4000,
      })
      const r4 = store.upsert(snap4)
      expect(r4.usd).toBeCloseTo(13, 4)
      expect(r4.tokens.total).toBe(6_500_000)
      expect(r4.sessions).toBe(6)
    } finally {
      store.close()
    }
  })

  test("handles transient price catalog outages without losing spend or double-counting", () => {
    const store = openHistoryStore(":memory:")
    try {
      const snap1 = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 2,
          subagents: 0,
          prompts: 4,
          steps: 4,
          tokens: { input: 5_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 4,
              tokens: { input: 5_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
        catalog: sampleCatalog,
        models: [],
        updatedAt: 1000,
      })
      expect(store.upsert(snap1).usd).toBeCloseTo(10, 4)

      // Catalog goes down while token count stays flat: preserve $10.
      const outageFlat = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 2,
          subagents: 0,
          prompts: 4,
          steps: 4,
          tokens: { input: 5_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 4,
              tokens: { input: 5_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
        catalog: {},
        models: [],
        updatedAt: 2000,
      })
      expect(store.upsert(outageFlat).usd).toBeCloseTo(10, 4)

      // Catalog goes down AT THE SAME TIME a 2M-token session is deleted (3M remain).
      const outageDrop = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 1,
          subagents: 0,
          prompts: 2,
          steps: 2,
          tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 2,
              tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
        catalog: {},
        models: [],
        updatedAt: 3000,
      })
      expect(store.upsert(outageDrop).usd).toBeCloseTo(10, 4)

      // Catalog recovers on the next poll (still 3M live tokens): must stay $10, NOT $16!
      const recovered = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 1,
          subagents: 0,
          prompts: 2,
          steps: 2,
          tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            {
              model: { providerID: "openai", id: "gpt-5" },
              steps: 2,
              tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
        catalog: sampleCatalog,
        models: [],
        updatedAt: 4000,
      })
      expect(store.upsert(recovered).usd).toBeCloseTo(10, 4)
    } finally {
      store.close()
    }
  })

  test("supports range/provider queries and formats OpenCode tool responses", () => {
    const store = openHistoryStore(":memory:")
    try {
      store.upsert(
        buildMonthlySnapshot({
          month: "2026-10",
          stats: {
            sessions: 4,
            subagents: 0,
            prompts: 10,
            steps: 10,
            tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            models: [
              {
                model: { providerID: "claude-agent", id: "claude-sonnet-4-5" },
                steps: 10,
                tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
            ],
          },
          catalog: sampleCatalog,
          models: [],
          updatedAt: 1000,
        }),
        { closed: true },
      )
      store.upsert(
        buildMonthlySnapshot({
          month: "2026-11",
          stats: {
            sessions: 6,
            subagents: 0,
            prompts: 15,
            steps: 20,
            tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            models: [
              {
                model: { providerID: "antigravity", id: "gemini-2.5-pro-high" },
                steps: 10,
                tokens: { input: 2_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
              {
                model: { providerID: "openai", id: "gpt-5" },
                steps: 10,
                tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
            ],
          },
          catalog: sampleCatalog,
          models: [],
          updatedAt: 2000,
        }),
        { closed: true },
      )
      store.upsert(
        buildMonthlySnapshot({
          month: "2026-12",
          stats: {
            sessions: 3,
            subagents: 0,
            prompts: 8,
            steps: 10,
            tokens: { input: 4_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            models: [
              {
                model: { providerID: "antigravity", id: "gemini-2.5-pro-high" },
                steps: 10,
                tokens: { input: 4_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
            ],
          },
          catalog: sampleCatalog,
          models: [],
          updatedAt: 3000,
        }),
      )

      // All months, newest first
      const all = store.query()
      expect(all.map((m) => m.month)).toEqual(["2026-12", "2026-11", "2026-10"])

      // Range filter
      expect(store.query({ fromMonth: "2026-10", toMonth: "2026-11" }).map((m) => m.month)).toEqual(["2026-11", "2026-10"])

      // Provider filter recalculates provider-only totals
      const agyOnly = store.query({ provider: "antigravity" })
      expect(agyOnly.map((m) => m.month)).toEqual(["2026-12", "2026-11"])
      expect(agyOnly[0]!.usd).toBeCloseTo(5.0, 4) // 4M * $1.25
      expect(agyOnly[1]!.usd).toBeCloseTo(2.5, 4) // 2M * $1.25

      // Tool execution: full table
      const tableResult = runMonthlyHistoryTool(store, {})
      expect(tableResult.content).toContain("| Month | Period | API Cost |")
      expect(tableResult.content).toContain("2026-12")
      expect(tableResult.content).toContain("2026-11")
      expect(tableResult.content).toContain("2026-10")
      expect(tableResult.metadata.count).toBe(3)

      // Tool execution: specific month
      const novResult = runMonthlyHistoryTool(store, { month: "2026-11" })
      expect(novResult.content).toContain("Nov 2026 (2026-11 · closed)")
      expect(novResult.content).toContain("Antigravity CLI")
      expect(novResult.content).toContain("antigravity/gemini-2.5-pro-high")
      expect(novResult.content).toContain("openai/gpt-5")

      // Tool execution: invalid month format
      const badResult = runMonthlyHistoryTool(store, { month: "November" })
      expect(badResult.content).toContain("Invalid month")

      // Format helpers smoke check
      expect(formatMonthDetail(all[0]!)).toContain("Dec 2026")
      expect(formatMonthlyHistoryTable([])).toContain("No monthly API usage history")
    } finally {
      store.close()
    }
  })

  test("migrates v0.2.0 DB and switches Antigravity to transcript model IDs without double-counting", () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-history-migrate-"))
    const dbPath = join(dir, "history.sqlite")
    const agyCatalog: Catalog = {
      anthropic: {
        models: {
          "claude-opus-5-5": {
            cost: { input: 4, output: 20, cache_read: 0.2 },
          },
        },
      },
      google: {
        models: {
          "gemini-4-carbon": {
            cost: { input: 4, output: 20, cache_read: 0.2 },
          },
        },
      },
    }

    try {
      // Simulate a pre-existing v0.2.0 DB (no `antigravity_source` column) that already
      // recorded `claude-opus-5-5-high` from OpenCode (1M input = $4).
      const legacy = new Database(dbPath, { create: true })
      legacy.run(`
        CREATE TABLE monthly_usage (
          month TEXT PRIMARY KEY, period_start INTEGER NOT NULL, period_end INTEGER NOT NULL,
          api_cost_usd REAL NOT NULL, priced_models INTEGER NOT NULL, missing_models INTEGER NOT NULL,
          sessions INTEGER NOT NULL, subagents INTEGER NOT NULL, prompts INTEGER NOT NULL, steps INTEGER NOT NULL,
          input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, reasoning_tokens INTEGER NOT NULL,
          cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
          observed_sessions INTEGER NOT NULL DEFAULT 0, carried_sessions INTEGER NOT NULL DEFAULT 0,
          observed_subagents INTEGER NOT NULL DEFAULT 0, carried_subagents INTEGER NOT NULL DEFAULT 0,
          observed_prompts INTEGER NOT NULL DEFAULT 0, carried_prompts INTEGER NOT NULL DEFAULT 0,
          observed_steps INTEGER NOT NULL DEFAULT 0, carried_steps INTEGER NOT NULL DEFAULT 0,
          observed_usd REAL NOT NULL DEFAULT 0, carried_usd REAL NOT NULL DEFAULT 0,
          observed_input INTEGER NOT NULL DEFAULT 0, carried_input INTEGER NOT NULL DEFAULT 0,
          observed_output INTEGER NOT NULL DEFAULT 0, carried_output INTEGER NOT NULL DEFAULT 0,
          observed_reasoning INTEGER NOT NULL DEFAULT 0, carried_reasoning INTEGER NOT NULL DEFAULT 0,
          observed_cache_read INTEGER NOT NULL DEFAULT 0, carried_cache_read INTEGER NOT NULL DEFAULT 0,
          observed_cache_write INTEGER NOT NULL DEFAULT 0, carried_cache_write INTEGER NOT NULL DEFAULT 0,
          observed_total INTEGER NOT NULL DEFAULT 0, carried_total INTEGER NOT NULL DEFAULT 0,
          closed INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
        );
        CREATE TABLE monthly_provider_usage (
          month TEXT NOT NULL, provider_id TEXT NOT NULL, provider_name TEXT NOT NULL,
          api_cost_usd REAL NOT NULL, priced_models INTEGER NOT NULL, missing_models INTEGER NOT NULL, steps INTEGER NOT NULL,
          input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, reasoning_tokens INTEGER NOT NULL,
          cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
          PRIMARY KEY (month, provider_id)
        );
        CREATE TABLE monthly_model_usage (
          month TEXT NOT NULL, provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
          api_cost_usd REAL NOT NULL, priced_models INTEGER NOT NULL, missing_models INTEGER NOT NULL, steps INTEGER NOT NULL,
          input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, reasoning_tokens INTEGER NOT NULL,
          cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
          observed_usd REAL NOT NULL DEFAULT 0, observed_priced INTEGER NOT NULL DEFAULT 0, observed_missing INTEGER NOT NULL DEFAULT 0,
          observed_steps INTEGER NOT NULL DEFAULT 0, observed_input INTEGER NOT NULL DEFAULT 0, observed_output INTEGER NOT NULL DEFAULT 0,
          observed_reasoning INTEGER NOT NULL DEFAULT 0, observed_cache_read INTEGER NOT NULL DEFAULT 0, observed_cache_write INTEGER NOT NULL DEFAULT 0,
          observed_total INTEGER NOT NULL DEFAULT 0, carried_usd REAL NOT NULL DEFAULT 0, carried_steps INTEGER NOT NULL DEFAULT 0,
          carried_input INTEGER NOT NULL DEFAULT 0, carried_output INTEGER NOT NULL DEFAULT 0, carried_reasoning INTEGER NOT NULL DEFAULT 0,
          carried_cache_read INTEGER NOT NULL DEFAULT 0, carried_cache_write INTEGER NOT NULL DEFAULT 0, carried_total INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (month, provider_id, model_id)
        );
      `)
      const dec = monthRange("2026-12")
      legacy.run(
        `INSERT INTO monthly_usage (
          month, period_start, period_end, api_cost_usd, priced_models, missing_models,
          sessions, subagents, prompts, steps, input_tokens, output_tokens, reasoning_tokens,
          cache_read_tokens, cache_write_tokens, total_tokens,
          observed_sessions, observed_steps, observed_usd, observed_input, observed_total,
          carried_usd, carried_input, carried_total, closed, updated_at
        ) VALUES ('2026-12', ?, ?, 6, 1, 0, 2, 0, 2, 3, 1500000, 0, 0, 0, 0, 1500000, 1, 2, 4, 1000000, 1000000, 2, 500000, 500000, 0, 1000)`,
        [dec.start, dec.end],
      )
      legacy.run(
        `INSERT INTO monthly_provider_usage VALUES ('2026-12', 'antigravity', 'Antigravity', 6, 1, 0, 3, 1500000, 0, 0, 0, 0, 1500000)`,
      )
      // 1M live observed + 500k previously carried from a deleted session = $6 total.
      legacy.run(
        `INSERT INTO monthly_model_usage (
          month, provider_id, model_id, api_cost_usd, priced_models, missing_models, steps,
          input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
          observed_usd, observed_priced, observed_missing, observed_steps, observed_input, observed_total,
          carried_usd, carried_steps, carried_input, carried_total
        ) VALUES ('2026-12', 'antigravity', 'claude-opus-5-5-high', 6, 1, 0, 3, 1500000, 0, 0, 0, 0, 1500000, 4, 1, 0, 2, 1000000, 1000000, 2, 1, 500000, 500000)`,
      )
      legacy.close()

      // Open with new store: schema migrates automatically.
      const store = openHistoryStore(dbPath)
      try {
        // First transcript-backed sync: parent (1M) + subagents (2M) logged under `claude-opus-5-5-medium` (3M = $12),
        // plus a new `gemini-4-carbon-high` subagent (1M = $4).
        const snap1 = buildMonthlySnapshot({
          month: "2026-12",
          stats: {
            sessions: 2,
            subagents: 5,
            prompts: 4,
            steps: 50,
            tokens: { input: 4_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            models: [
              {
                model: { providerID: "antigravity", id: "claude-opus-5-5-medium" },
                steps: 40,
                tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
              {
                model: { providerID: "antigravity", id: "gemini-4-carbon-high" },
                steps: 10,
                tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
            ],
          },
          catalog: agyCatalog,
          models: [],
          updatedAt: 2000,
        })

        const migrated = store.upsert(snap1, { antigravityFromTranscripts: true })
        // Expected: $2 preserved carried (claude-opus-5-5-high) + $12 live (claude-opus-5-5-medium) + $4 live (gemini-4-carbon-high) = $18!
        // Crucially NOT $22 (the old $4 observed on claude-opus-5-5-high was NOT double-counted).
        expect(migrated.usd).toBeCloseTo(18, 4)
        expect(migrated.tokens.total).toBe(4_500_000)
        expect(migrated.subagents).toBe(5)
        expect(formatMonthDetail(migrated)).toContain("Subagents: 5")

        // After migration, normal deletion protection applies: if a transcript is later deleted,
        // its spend IS carried forward rather than lost.
        const snap2 = buildMonthlySnapshot({
          month: "2026-12",
          stats: {
            sessions: 1,
            subagents: 1,
            prompts: 2,
            steps: 10,
            tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            models: [
              {
                model: { providerID: "antigravity", id: "gemini-4-carbon-high" },
                steps: 10,
                tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
            ],
          },
          catalog: agyCatalog,
          models: [],
          updatedAt: 3000,
        })
        const afterDelete = store.upsert(snap2, { antigravityFromTranscripts: true })
        expect(afterDelete.usd).toBeCloseTo(18, 4)
        expect(afterDelete.tokens.total).toBe(4_500_000)
      } finally {
        store.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("protects transcript-backed months from double-counting on transient RPC failures and catalog outages while growing", () => {
    const store = openHistoryStore(":memory:")
    const agyCatalog: Catalog = {
      anthropic: {
        models: {
          "claude-opus-5-5": { cost: { input: 4, output: 20, cache_read: 0.2 } },
        },
      },
      openai: {
        models: {
          "gpt-5": { cost: { input: 2, output: 8, cache_read: 0.5 } },
        },
      },
    }
    try {
      // Poll 1: transcript-backed month with 3M claude-opus-5-5-medium ($12) + 1M gpt-5 ($2) = $14.
      const snap1 = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 4,
          subagents: 5,
          prompts: 10,
          steps: 50,
          tokens: { input: 4_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            { model: { providerID: "antigravity", id: "claude-opus-5-5-medium" }, steps: 40, tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            { model: { providerID: "openai", id: "gpt-5" }, steps: 10, tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
          ],
        },
        catalog: agyCatalog,
        models: [],
        updatedAt: 1000,
      })
      expect(store.upsert(snap1, { antigravityFromTranscripts: true }).usd).toBeCloseTo(14, 4)

      // Poll 2: transient antigravityStats RPC failure! OpenCode-only fallback sends aliased/partial
      // claude-opus-5-5-high (1M = $4) while gpt-5 grew to 2M ($4).
      const rpcFallback = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 3,
          subagents: 0,
          prompts: 6,
          steps: 22,
          tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            { model: { providerID: "antigravity", id: "claude-opus-5-5-high" }, steps: 2, tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            { model: { providerID: "openai", id: "gpt-5" }, steps: 20, tokens: { input: 2_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
          ],
        },
        catalog: agyCatalog,
        models: [],
        updatedAt: 2000,
      })
      const duringOutage = store.upsert(rpcFallback, { antigravityFromTranscripts: false })
      // Must keep Antigravity at $12 (no duplicate claude-opus-5-5-high, no carry-forward) and update gpt-5 to $4 => $16!
      expect(duringOutage.usd).toBeCloseTo(16, 4)
      expect(duringOutage.tokens.total).toBe(5_000_000)
      expect(duringOutage.models.map((m) => `${m.providerID}/${m.modelID}`).sort()).toEqual([
        "antigravity/claude-opus-5-5-medium",
        "openai/gpt-5",
      ])

      // Poll 3: RPC recovers with +1M new claude-opus-5-5-medium (4M = $16) + 2M gpt-5 ($4) = $20.
      // Must NOT double-count!
      const recovered = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 5,
          subagents: 5,
          prompts: 12,
          steps: 65,
          tokens: { input: 6_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            { model: { providerID: "antigravity", id: "claude-opus-5-5-medium" }, steps: 45, tokens: { input: 4_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            { model: { providerID: "openai", id: "gpt-5" }, steps: 20, tokens: { input: 2_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
          ],
        },
        catalog: agyCatalog,
        models: [],
        updatedAt: 3000,
      })
      const afterRecovery = store.upsert(recovered, { antigravityFromTranscripts: true })
      expect(afterRecovery.usd).toBeCloseTo(20, 4)
      expect(afterRecovery.tokens.total).toBe(6_000_000)

      // Poll 4: price catalog outage while gpt-5 grows to 3M tokens — must keep prior $4 instead of dropping to $0!
      const catalogDownGrow = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 5,
          subagents: 5,
          prompts: 13,
          steps: 70,
          tokens: { input: 7_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            { model: { providerID: "antigravity", id: "claude-opus-5-5-medium" }, steps: 45, tokens: { input: 4_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            { model: { providerID: "openai", id: "gpt-5" }, steps: 25, tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
          ],
        },
        catalog: {},
        models: [],
        updatedAt: 4000,
      })
      const whileCatDown = store.upsert(catalogDownGrow, { antigravityFromTranscripts: true })
      expect(whileCatDown.usd).toBeCloseTo(20, 4)
      expect(whileCatDown.missing).toBeGreaterThan(0)

      // Poll 5: catalog recovers -> exact $22 ($16 + $6), missing === 0!
      const catalogBack = buildMonthlySnapshot({
        month: "2026-12",
        stats: {
          sessions: 5,
          subagents: 5,
          prompts: 13,
          steps: 70,
          tokens: { input: 7_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            { model: { providerID: "antigravity", id: "claude-opus-5-5-medium" }, steps: 45, tokens: { input: 4_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            { model: { providerID: "openai", id: "gpt-5" }, steps: 25, tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
          ],
        },
        catalog: agyCatalog,
        models: [],
        updatedAt: 5000,
      })
      const afterCatBack = store.upsert(catalogBack, { antigravityFromTranscripts: true })
      expect(afterCatBack.usd).toBeCloseTo(22, 4)
      expect(afterCatBack.missing).toBe(0)
    } finally {
      store.close()
    }
  })

  test("upgrades already-closed pre-transcript months once and ignores 0-token failed non-Antigravity models", () => {
    const store = openHistoryStore(":memory:")
    try {
      // Zero-token failed OpenRouter request must not mark the month as partial.
      const oct = buildMonthlySnapshot({
        month: "2026-10",
        stats: {
          sessions: 2,
          subagents: 0,
          prompts: 2,
          steps: 3,
          tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          models: [
            { model: { providerID: "openai", id: "gpt-5" }, steps: 2, tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            { model: { providerID: "openrouter", id: "unknown/failed:free" }, steps: 1, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
          ],
        },
        catalog: sampleCatalog,
        models: [],
        updatedAt: 1000,
      })
      expect(oct.missing).toBe(0)
      expect(oct.usd).toBeCloseTo(2, 4)
      store.upsert(oct, { closed: true })
      expect(store.unmigratedClosedMonths()).toEqual(["2026-10"])

      // Closed month upgraded with empty live stats preserves persisted data and marks migrated.
      const octUpgraded = store.upsert(
        buildMonthlySnapshot({ month: "2026-10", stats: emptyStats(), catalog: sampleCatalog, models: [], updatedAt: 2000 }),
        { closed: true, antigravityFromTranscripts: true },
      )
      expect(octUpgraded.usd).toBeCloseTo(2, 4)
      expect(store.unmigratedClosedMonths()).toEqual([])

      // Closed month with newly discovered Antigravity transcript usage gets upgraded cleanly.
      store.upsert(
        buildMonthlySnapshot({
          month: "2026-11",
          stats: {
            sessions: 1,
            subagents: 0,
            prompts: 1,
            steps: 1,
            tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            models: [
              { model: { providerID: "openai", id: "gpt-5" }, steps: 1, tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            ],
          },
          catalog: sampleCatalog,
          models: [],
          updatedAt: 1000,
        }),
        { closed: true },
      )
      expect(store.unmigratedClosedMonths()).toEqual(["2026-11"])

      const novUpgraded = store.upsert(
        buildMonthlySnapshot({
          month: "2026-11",
          stats: {
            sessions: 2,
            subagents: 1,
            prompts: 2,
            steps: 5,
            tokens: { input: 3_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            models: [
              { model: { providerID: "openai", id: "gpt-5" }, steps: 1, tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
              { model: { providerID: "antigravity", id: "gemini-2.5-pro-high" }, steps: 4, tokens: { input: 2_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            ],
          },
          catalog: sampleCatalog,
          models: [],
          updatedAt: 3000,
        }),
        { closed: true, antigravityFromTranscripts: true },
      )
      expect(novUpgraded.usd).toBeCloseTo(4.5, 4) // $2 openai + $2.50 gemini
      expect(novUpgraded.subagents).toBe(1)
      expect(store.unmigratedClosedMonths()).toEqual([])
    } finally {
      store.close()
    }
  })
})
