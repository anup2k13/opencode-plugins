import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { percent } from "../src/format.ts"
import { mergeAntigravityStats, type StatsLike } from "../src/monthly.ts"
import { antigravityBaseModel, estimate, inQuotaGroup, tokenCount } from "../src/pricing.ts"
import {
  createAntigravityTranscriptReader,
  parseAntigravityTranscript,
  parseAntigravityUsage,
} from "../src/providers/antigravity.ts"

const usage = (groups: unknown[]) => parseAntigravityUsage({
  status: "SUCCESS", command: { name: "usage", data: { groups } },
})

test("agy reports remaining fractions and separate reset times for each group", () => {
  const reset = "2026-12-15T18:48:57Z"
  const result = usage([
    { name: "Gemini Models", buckets: [
      { window: "weekly", remaining_fraction: 0.998444, reset_time: "2026-12-22T13:48:57Z" },
      { window: "5h", remaining_fraction: 0.75, reset_time: reset },
    ] },
    { name: "Second group", buckets: [{ window: "5h", remaining_fraction: 0 }] },
  ])
  expect(result.status).toBe("ok")
  expect(percent(result.windows[0]!.usedPercent)).toBe("0.2%")
  expect(result.windows[1]).toEqual({
    key: "five_hour", group: "Gemini Models", limited: false, usedPercent: 25, resetsAt: Date.parse(reset),
  })
  expect(result.windows[2]).toEqual({
    key: "five_hour", group: "Second group", limited: true, usedPercent: 100, resetsAt: null,
  })
})

test("unknown buckets, failed commands and invalid fractions do not create fake limits", () => {
  expect(usage([{ buckets: [{ window: "daily", remaining_fraction: 1 }, { window: "5h", remaining_fraction: -1 }] }]).status).toBe("error")
  expect(parseAntigravityUsage({ status: "ERROR" }).windows).toEqual([])
})

test("price Gemini effort variants only against the matching public model and quota group", () => {
  const model = { providerID: "antigravity", id: "gemini-4-hydrogen-xhigh" }
  const tokens = { input: 2441, output: 2, reasoning: 11, cache: { read: 8835, write: 0 } }
  const catalog = { google: { models: { "gemini-4-hydrogen": { cost: { input: 1.5, output: 7.5, cache_read: 0.075 } } } } }
  expect(tokenCount(tokens)).toBe(11289)
  expect(antigravityBaseModel("claude-opus-5-5-medium")).toBe("claude-opus-5-5")
  expect(antigravityBaseModel("gemini-4-neon-minimal")).toBe("gemini-4-neon")
  expect(inQuotaGroup(model, "antigravity", "Gemini Models")).toBe(true)
  expect(inQuotaGroup(model, "antigravity", "Claude models")).toBe(false)
  expect(inQuotaGroup({ providerID: "antigravity", id: "claude-opus-5-5-medium" }, "antigravity", "Claude and GPT models")).toBe(true)
  expect(inQuotaGroup({ providerID: "antigravity", id: "unknown" }, "antigravity", "Gemini Models")).toBe(false)
  expect(inQuotaGroup({ ...model, providerID: "google" }, "antigravity", "Gemini Models")).toBe(false)
  expect(estimate([{ model, tokens }], catalog, []).usd).toBeCloseTo(0.004421625, 9)
  expect(estimate([{ model: { ...model, id: "default" }, tokens }], catalog, []).missing).toBe(1)
  const empty = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  expect(estimate([{ model, tokens: empty }], catalog, []).missing).toBe(1)
})

test("parseAntigravityTranscript handles checkpoints, dedupes steps, and ignores partial writes", () => {
  const lines = [
    JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: "2026-12-20T06:00:00Z" }),
    JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:00:05Z", model: "gemini-4-neon-xhigh", input_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000 }),
    // Duplicate step_index update replaces earlier line rather than double-counting.
    JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:00:06Z", model: "gemini-4-neon-xhigh", input_tokens: 1200, output_tokens: 300, cache_read_tokens: 5000 }),
    // Compaction CHECKPOINT omits model and inherits the active conversation model.
    JSON.stringify({ step_index: 2, type: "CHECKPOINT", created_at: "2026-12-20T06:05:00Z", input_tokens: 2000, output_tokens: 500, cache_read_tokens: 10000 }),
    // Truncated trailing write from an active turn must be ignored cleanly.
    '{"step_index":3,"type":"PLANNER_RESPONSE","input_tok',
  ].join("\n")

  const parsed = parseAntigravityTranscript(lines)
  expect(parsed.promptTimes).toEqual([Date.parse("2026-12-20T06:00:00Z")])
  expect(parsed.steps).toEqual([
    { at: Date.parse("2026-12-20T06:00:06Z"), model: "gemini-4-neon-xhigh", input: 1200, output: 300, cacheRead: 5000, cacheWrite: 0 },
    { at: Date.parse("2026-12-20T06:05:00Z"), model: "gemini-4-neon-xhigh", input: 2000, output: 500, cacheRead: 10000, cacheWrite: 0 },
  ])
})

test("createAntigravityTranscriptReader captures root, subagent, nested subagent, and chunked transcripts", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-transcripts-"))
  try {
    const writeTranscript = (cid: string, lines: unknown[], chunked = false) => {
      const logs = join(dir, "brain", cid, ".system_generated", "logs")
      if (chunked) {
        const chunks = join(logs, "chunks", "transcript")
        mkdirSync(chunks, { recursive: true })
        writeFileSync(join(chunks, "00000000.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n")
      } else {
        mkdirSync(logs, { recursive: true })
        writeFileSync(join(logs, "transcript.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n")
      }
    }

    // Create conversation_summaries.db marking subagent and nested subagent.
    const db = new Database(join(dir, "conversation_summaries.db"), { create: true })
    db.run(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        nesting_depth INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO conversation_summaries VALUES ('root-1', '', 0);
      INSERT INTO conversation_summaries VALUES ('sub-carbon', 'root-1', 1);
      INSERT INTO conversation_summaries VALUES ('sub-opus', 'sub-carbon', 2);
    `)
    db.close()

    writeTranscript("root-1", [
      { step_index: 0, type: "USER_INPUT", created_at: "2026-12-20T06:00:00Z" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:00:10Z", model: "gemini-4-neon-xhigh", input_tokens: 10_000, output_tokens: 2_000, cache_read_tokens: 50_000 },
      // Outside query range (earlier day)
      { step_index: 2, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:00Z", model: "gemini-4-neon-xhigh", input_tokens: 99_999, output_tokens: 1_000, cache_read_tokens: 0 },
    ])
    writeTranscript("sub-carbon", [
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:10:00Z", model: "gemini-4-carbon-high", input_tokens: 50_000, output_tokens: 20_000, cache_read_tokens: 200_000 },
    ])
    // Nested subagent running Claude via chunked transcript fallback.
    writeTranscript("sub-opus", [
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:15:00Z", model: "claude-opus-5-5-medium", input_tokens: 30_000, output_tokens: 5_000, cache_read_tokens: 100_000 },
    ], true)

    const reader = createAntigravityTranscriptReader({ dataDir: dir })
    const from = Date.parse("2026-12-20T05:59:00Z")
    const to = Date.parse("2026-12-20T07:00:00Z")

    const first = reader.stats(from, to)
    expect(first.sessions).toBe(1)
    expect(first.subagents).toBe(2)
    expect(first.prompts).toBe(1)
    expect(first.steps).toBe(3)
    expect(first.tokens).toEqual({ input: 90_000, output: 27_000, reasoning: 0, cache: { read: 350_000, write: 0 } })
    expect(first.models.map((m) => m.model.id).sort()).toEqual([
      "claude-opus-5-5-medium",
      "gemini-4-carbon-high",
      "gemini-4-neon-xhigh",
    ])

    // Quota groups separate Gemini and Claude subagents cleanly.
    const geminiModels = first.models.filter((m) => inQuotaGroup(m.model, "antigravity", "Gemini Models"))
    const claudeModels = first.models.filter((m) => inQuotaGroup(m.model, "antigravity", "Claude and GPT models"))
    expect(geminiModels.map((m) => m.model.id).sort()).toEqual(["gemini-4-carbon-high", "gemini-4-neon-xhigh"])
    expect(claudeModels.map((m) => m.model.id)).toEqual(["claude-opus-5-5-medium"])

    // Appending a new step to an existing transcript invalidates its cache entry.
    const subPath = join(dir, "brain", "sub-carbon", ".system_generated", "logs", "transcript.jsonl")
    writeFileSync(
      subPath,
      [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:10:00Z", model: "gemini-4-carbon-high", input_tokens: 50_000, output_tokens: 20_000, cache_read_tokens: 200_000 }),
        JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:20:00Z", model: "gemini-4-carbon-high", input_tokens: 10_000, output_tokens: 5_000, cache_read_tokens: 40_000 }),
      ].join("\n") + "\n",
    )
    const future = new Date(Date.now() + 5000)
    utimesSync(subPath, future, future)

    const updated = reader.stats(from, to)
    expect(updated.steps).toBe(4)
    expect(updated.tokens.input).toBe(100_000)

    // Missing data directory fails closed to empty stats without throwing.
    const missing = createAntigravityTranscriptReader({ dataDir: join(dir, "does-not-exist") }).stats(from, to)
    expect(missing.models).toEqual([])
    expect(missing.steps).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("mergeAntigravityStats captures subagents without double-counting effort aliases or losing pruned transcripts", () => {
  const openCode: StatsLike = {
    sessions: 5,
    subagents: 1,
    prompts: 12,
    steps: 25,
    tokens: { input: 200_000, output: 50_000, reasoning: 10_000, cache: { read: 1_000_000, write: 0 } },
    models: [
      {
        model: { providerID: "openai", id: "gpt-5" },
        steps: 10,
        tokens: { input: 50_000, output: 10_000, reasoning: 0, cache: { read: 100_000, write: 0 } },
      },
      // OpenCode logged `claude-opus-5-5-high` (variant medium), while agy logged `claude-opus-5-5-medium` + 4 subagents.
      {
        model: { providerID: "antigravity", id: "claude-opus-5-5-high" },
        steps: 2,
        tokens: { input: 100_000, output: 30_000, reasoning: 0, cache: { read: 500_000, write: 0 } },
      },
      // Older model whose local transcripts were already cleaned up.
      {
        model: { providerID: "antigravity", id: "gemini-4-hydrogen-high" },
        steps: 13,
        tokens: { input: 50_000, output: 10_000, reasoning: 10_000, cache: { read: 400_000, write: 0 } },
      },
    ],
  }

  const transcripts: StatsLike = {
    sessions: 2,
    subagents: 5,
    prompts: 4,
    steps: 70,
    tokens: { input: 450_000, output: 120_000, reasoning: 0, cache: { read: 2_200_000, write: 0 } },
    models: [
      {
        model: { providerID: "antigravity", id: "claude-opus-5-5-medium" },
        steps: 60,
        tokens: { input: 400_000, output: 100_000, reasoning: 0, cache: { read: 2_000_000, write: 0 } },
      },
      {
        model: { providerID: "antigravity", id: "gemini-4-carbon-high" },
        steps: 10,
        tokens: { input: 50_000, output: 20_000, reasoning: 0, cache: { read: 200_000, write: 0 } },
      },
    ],
  }

  const merged = mergeAntigravityStats(openCode, transcripts)
  expect(merged.sessions).toBe(5)
  expect(merged.subagents).toBe(6) // 1 OpenCode subagent + 5 Antigravity internal subagents
  expect(merged.models.map((m) => `${m.model.providerID}/${m.model.id}`).sort()).toEqual([
    "antigravity/claude-opus-5-5-medium",
    "antigravity/gemini-4-carbon-high",
    "antigravity/gemini-4-hydrogen-high",
    "openai/gpt-5",
  ])
  // No double-counting of claude-opus-5-5-high alongside claude-opus-5-5-medium!
  const opusRows = merged.models.filter((m) => m.model.id.startsWith("claude-opus-5-5"))
  expect(opusRows).toHaveLength(1)
  expect(tokenCount(opusRows[0]!.tokens)).toBe(2_500_000)
  // Pruned hydrogen transcripts fell back to OpenCode's recorded usage.
  const hydrogen = merged.models.find((m) => m.model.id === "gemini-4-hydrogen-high")!
  expect(tokenCount(hydrogen.tokens)).toBe(470_000)
  // Non-Antigravity provider is untouched.
  expect(merged.models.find((m) => m.model.providerID === "openai")!.steps).toBe(10)
})

test("parseAntigravityTranscript handles BOM, duplicate USER_INPUT, raw newlines/control bytes, and model switches", () => {
  const brokenGeneric =
    '{"step_index":1,"type":"GENERIC","created_at":"2026-12-20T06:00:02Z","content":"cmd output\x00\nraw continuation"}'
  const brokenPlanner =
    '{"step_index":2,"type":"PLANNER_RESPONSE","created_at":"2026-12-20T06:00:05Z","model":"gemini-helium-high","input_tokens":1000,"output_tokens":200,"cache_read_tokens":5000,"content":"line1\nline2"}'
  const text = [
    "\uFEFF" + JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: "2026-12-20T06:00:00Z" }),
    // Duplicate USER_INPUT step_index update must not double-count prompt.
    JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: "2026-12-20T06:00:01Z" }),
    brokenGeneric,
    brokenPlanner,
    // Compaction CHECKPOINT inherits gemini-helium-high.
    JSON.stringify({ step_index: 3, type: "CHECKPOINT", created_at: "2026-12-20T06:05:00Z", input_tokens: 400, output_tokens: 100, cache_read_tokens: 3000 }),
    // 0-token step switching model before another checkpoint.
    JSON.stringify({ step_index: 4, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:10:00Z", model: "gemini-4-neon-high", input_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 5, type: "CHECKPOINT", input_tokens: 500, output_tokens: 150, cache_read_tokens: 2000 }),
  ].join("\n")

  const parsed = parseAntigravityTranscript(text)
  expect(parsed.promptTimes).toEqual([Date.parse("2026-12-20T06:00:01Z")])
  expect(parsed.steps).toEqual([
    { at: Date.parse("2026-12-20T06:00:05Z"), model: "gemini-helium-high", input: 1000, output: 200, cacheRead: 5000, cacheWrite: 0 },
    { at: Date.parse("2026-12-20T06:05:00Z"), model: "gemini-helium-high", input: 400, output: 100, cacheRead: 3000, cacheWrite: 0 },
    { at: Date.parse("2026-12-20T06:10:00Z"), model: "gemini-4-neon-high", input: 500, output: 150, cacheRead: 2000, cacheWrite: 0 },
  ])
})

test("createAntigravityTranscriptReader reassembles byte-sliced UTF-8 chunks, empty-main fallback, and preserves cache mid-write", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-chunks-"))
  try {
    // Construct a real transcript with multi-byte UTF-8 characters and slice it across raw byte boundaries
    // right through the middle of a JSON line AND a multi-byte UTF-8 emoji.
    const fullText = [
      JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: "2026-12-20T06:00:00Z", content: "🚀 multi-byte boundary" }),
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:00:10Z", model: "gemini-4-neon-xhigh", input_tokens: 12_345, output_tokens: 678, cache_read_tokens: 90_000, content: "héllo 🌍 world" }),
      JSON.stringify({ step_index: 2, type: "CHECKPOINT", created_at: "2026-12-20T06:05:00Z", input_tokens: 2_000, output_tokens: 500, cache_read_tokens: 100_000 }),
    ].join("\n") + "\n"
    const raw = Buffer.from(fullText, "utf8")

    // Slice mid-JSON-line and mid-UTF-8 emoji across 3 chunks (also testing numeric sorting 2 vs 10).
    const logs = join(dir, "brain", "conv-sliced", ".system_generated", "logs")
    const chunksDir = join(logs, "chunks", "transcript")
    mkdirSync(chunksDir, { recursive: true })
    // Empty transcript.jsonl should fall back to chunks rather than returning 0 steps.
    writeFileSync(join(logs, "transcript.jsonl"), "")
    const emojiOffset = raw.indexOf(Buffer.from("🌍"))
    writeFileSync(join(chunksDir, "00000001.jsonl"), raw.subarray(0, emojiOffset + 2))
    writeFileSync(join(chunksDir, "00000002.jsonl"), raw.subarray(emojiOffset + 2, emojiOffset + 40))
    writeFileSync(join(chunksDir, "00000010.jsonl"), raw.subarray(emojiOffset + 40))

    // Also test transcript_full.jsonl fallback when neither transcript.jsonl nor chunks exists.
    const fullLogs = join(dir, "brain", "conv-full-only", ".system_generated", "logs")
    mkdirSync(fullLogs, { recursive: true })
    writeFileSync(
      join(fullLogs, "transcript_full.jsonl"),
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T06:10:00Z", model: "gemini-4-carbon-high", input_tokens: 5_000, output_tokens: 1_000, cache_read_tokens: 20_000 }) + "\n",
    )

    const reader = createAntigravityTranscriptReader({ dataDir: dir })
    const from = Date.parse("2026-12-20T05:59:00Z")
    const to = Date.parse("2026-12-20T07:00:00Z")

    const res = reader.stats(from, to)
    expect(res.available).toBe(true)
    expect(res.sessions).toBe(2)
    expect(res.steps).toBe(3)
    expect(res.tokens).toEqual({ input: 19_345, output: 2_178, reasoning: 0, cache: { read: 210_000, write: 0 } })

    // Simulate a brief mid-write truncation of transcript_full.jsonl while directory still exists:
    // cached transcript must be preserved instead of dropping the conversation.
    writeFileSync(join(fullLogs, "transcript_full.jsonl"), "")
    const duringRewrite = reader.stats(from, to)
    expect(duringRewrite.steps).toBe(3)
    expect(duringRewrite.tokens.input).toBe(19_345)

    // Missing brain dir reports available: false.
    const unavailable = createAntigravityTranscriptReader({ dataDir: join(dir, "missing") }).stats(from, to)
    expect(unavailable.available).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("mergeAntigravityStats strips 0-token OpenCode ghost rows when transcripts are authoritative and handles interrupted/reverted/backfilled turns", () => {
  const catalog = {
    google: {
      models: {
        "gemini-4-neon": { cost: { input: 3, output: 15, cache_read: 0.15 } },
        "gemini-4-carbon": { cost: { input: 4, output: 20, cache_read: 0.2 } },
      },
    },
  }

  // OpenCode recorded completed turns + manual backfill + a 0-token aborted turn on carbon.
  const openCode: StatsLike = {
    sessions: 2,
    subagents: 1,
    prompts: 5,
    steps: 6,
    tokens: { input: 200_000, output: 40_000, reasoning: 50_000, cache: { read: 5_000_000, write: 0 } },
    models: [
      {
        model: { providerID: "antigravity", id: "gemini-4-neon-xhigh" },
        steps: 5,
        tokens: { input: 200_000, output: 40_000, reasoning: 50_000, cache: { read: 5_000_000, write: 0 } },
      },
      // Aborted/failed turn recorded with 0 tokens in OpenCode before any LLM step completed.
      {
        model: { providerID: "antigravity", id: "gemini-4-carbon-high" },
        steps: 1,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    ],
  }

  // Raw AGY transcript has exact tokens including interrupted, reverted, and checkpoint turns,
  // and confirms 0 tokens on carbon.
  const transcripts = {
    available: true,
    sessions: 1,
    subagents: 0,
    prompts: 8,
    steps: 45,
    tokens: { input: 234_629, output: 92_945, reasoning: 0, cache: { read: 5_279_758, write: 0 } },
    models: [
      {
        model: { providerID: "antigravity", id: "gemini-4-neon-xhigh" },
        steps: 45,
        tokens: { input: 234_629, output: 92_945, reasoning: 0, cache: { read: 5_279_758, write: 0 } },
      },
    ],
  }

  const merged = mergeAntigravityStats(openCode, transcripts)
  // Ghost 0-token carbon row is dropped, so pricing has missing === 0 (no bogus partial / n/a)!
  expect(merged.models).toHaveLength(1)
  expect(merged.models[0]!.tokens).toEqual({ input: 234_629, output: 92_945, reasoning: 0, cache: { read: 5_279_758, write: 0 } })
  const est = estimate(merged.models, catalog, [], true)
  expect(est.missing).toBe(0)
  expect(est.priced).toBe(1)

  // Stacked effort/thinking suffixes and non-finite tokens are handled safely.
  expect(antigravityBaseModel("claude-opus-4-5-thinking-high")).toBe("claude-opus-4-5")
  expect(inQuotaGroup({ providerID: "antigravity", id: "gpt-5-high" }, "antigravity", "GPT and Claude models")).toBe(true)
  expect(tokenCount({ input: Number.NaN, output: -5, reasoning: 10, cache: { read: Number.POSITIVE_INFINITY, write: 2 } })).toBe(12)
})
