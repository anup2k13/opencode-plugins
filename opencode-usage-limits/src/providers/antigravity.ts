import { Database } from "bun:sqlite"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { StatsLike, StatsModelRow } from "../monthly.ts"
import { isFiniteNumber, isRecord, parseTime, report, type UsageReport, type UsageWindow } from "../types.ts"

export interface TranscriptStep {
  readonly at: number
  readonly model: string
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

export interface ParsedTranscript {
  readonly steps: TranscriptStep[]
  readonly promptTimes: number[]
}

export interface AntigravityTranscriptStats extends StatsLike {
  /** True when the local Antigravity brain directory was readable on disk. */
  readonly available: boolean
}

export interface AntigravityTranscriptReader {
  readonly dataDir: string
  stats(from: number, to: number): AntigravityTranscriptStats
}

export function defaultAntigravityDataDir(): string {
  return join(homedir(), ".gemini", "antigravity-cli")
}

function nonNegInt(value: unknown): number {
  return isFiniteNumber(value) && value > 0 ? Math.round(value) : 0
}

function emptyStats(available: boolean): AntigravityTranscriptStats {
  return {
    available,
    sessions: 0,
    subagents: 0,
    prompts: 0,
    steps: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    models: [],
  }
}

const RAW_CONTROL_CHARS = /[\u0000-\u001f]/g
const STEP_RECORD_START = /^\{"step_index"\s*:/
const MAX_BROKEN_LINE_SPAN = 16

function parseJsonLine(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    if (!RAW_CONTROL_CHARS.test(text)) return undefined
    RAW_CONTROL_CHARS.lastIndex = 0
    try {
      return JSON.parse(text.replace(RAW_CONTROL_CHARS, " "))
    } catch {
      return undefined
    }
  }
}

/**
 * Parses one Antigravity CLI `transcript.jsonl` into per-step token records.
 *
 * `output_tokens` in Antigravity transcripts already includes thinking tokens
 * (matching ACP `outputTokens`), so `reasoning` is left at 0 to avoid double-counting.
 * Compaction (`CHECKPOINT`) entries omit `model` and inherit the conversation's active model.
 * Tolerates truncated trailing lines during active writes and unescaped newlines/control bytes
 * inside embedded tool outputs.
 */
export function parseAntigravityTranscript(text: string, fallbackTimeMs?: number): ParsedTranscript {
  interface RawStep {
    at: number | null
    model?: string
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
  }

  const promptTimes: number[] = []
  const promptIndexByStep = new Map<number, number>()
  const rawSteps: RawStep[] = []
  const indexByStep = new Map<number, number>()

  let seenModel: string | undefined
  let firstSeenModel: string | undefined
  let seenTime: number | null = null
  let firstSeenTime: number | null = null

  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const lines = clean.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (!line) continue

    let obj = parseJsonLine(line)
    // Recover a JSON object broken across lines by unescaped raw newlines in embedded content,
    // without swallowing the next `{"step_index":...}` record or a truncated EOF write.
    if (obj === undefined && line.startsWith("{") && i + 1 < lines.length) {
      let combined = line
      for (let j = i + 1; j < lines.length && j - i < MAX_BROKEN_LINE_SPAN; j++) {
        const nextTrimmed = lines[j]!.trim()
        if (STEP_RECORD_START.test(nextTrimmed)) break
        combined += "\\n" + lines[j]!
        const recovered = parseJsonLine(combined)
        if (recovered !== undefined) {
          obj = recovered
          i = j
          break
        }
      }
    }
    if (!isRecord(obj)) continue

    const at = parseTime(obj.created_at)
    if (at !== null) {
      seenTime = at
      if (firstSeenTime === null) firstSeenTime = at
    }
    const model = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : undefined
    if (model) {
      seenModel = model
      if (!firstSeenModel) firstSeenModel = model
    }

    const stepIndex = typeof obj.step_index === "number" && Number.isSafeInteger(obj.step_index) ? obj.step_index : null

    if (obj.type === "USER_INPUT" && at !== null) {
      if (stepIndex !== null && promptIndexByStep.has(stepIndex)) {
        promptTimes[promptIndexByStep.get(stepIndex)!] = at
      } else {
        if (stepIndex !== null) promptIndexByStep.set(stepIndex, promptTimes.length)
        promptTimes.push(at)
      }
    }

    const input = nonNegInt(obj.input_tokens)
    const output = nonNegInt(obj.output_tokens)
    const cacheRead = nonNegInt(obj.cache_read_tokens)
    const cacheWrite = nonNegInt(obj.cache_write_tokens)
    if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) continue

    const entry: RawStep = {
      at: at ?? seenTime,
      model: model ?? seenModel,
      input,
      output,
      cacheRead,
      cacheWrite,
    }

    if (stepIndex !== null && indexByStep.has(stepIndex)) {
      const idx = indexByStep.get(stepIndex)!
      const prev = rawSteps[idx]!
      rawSteps[idx] = {
        ...entry,
        at: entry.at ?? prev.at,
        model: entry.model ?? prev.model,
      }
    } else {
      if (stepIndex !== null) indexByStep.set(stepIndex, rawSteps.length)
      rawSteps.push(entry)
    }
  }

  const fallbackModel = firstSeenModel ?? rawSteps.find((s) => s.model)?.model
  const fallbackTime = firstSeenTime ?? rawSteps.find((s) => s.at !== null)?.at ?? (isFiniteNumber(fallbackTimeMs) ? fallbackTimeMs : null)

  let lastModel = fallbackModel
  let lastTime = fallbackTime
  const steps: TranscriptStep[] = []

  for (const s of rawSteps) {
    if (s.model) lastModel = s.model
    if (s.at !== null) lastTime = s.at
    const resolvedTime = s.at ?? lastTime
    if (resolvedTime === null) continue
    steps.push({
      at: resolvedTime,
      model: s.model ?? lastModel ?? "unknown",
      input: s.input,
      output: s.output,
      cacheRead: s.cacheRead,
      cacheWrite: s.cacheWrite,
    })
  }

  return { steps, promptTimes }
}

function safeStat(path: string): { ino: number; mtimeMs: number; size: number; isFile: boolean } | undefined {
  try {
    const st = statSync(path)
    return { ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, isFile: st.isFile() }
  } catch {
    return undefined
  }
}

function compareChunkNames(a: string, b: string): number {
  const na = Number.parseInt(a, 10)
  const nb = Number.parseInt(b, 10)
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb
  return a.localeCompare(b)
}

/**
 * Reads local Antigravity CLI transcripts (`~/.gemini/antigravity-cli/brain/.../transcript.jsonl`)
 * and caches parsed conversations by `(mtimeMs, size)`. Captures root sessions,
 * subagents (`invoke_subagent`), swarms, workflows, compaction checkpoints, and
 * standalone `agy` CLI usage.
 */
export function createAntigravityTranscriptReader(options?: { readonly dataDir?: string }): AntigravityTranscriptReader {
  const dataDir = options?.dataDir || defaultAntigravityDataDir()
  const brainDir = join(dataDir, "brain")
  const summaryDbPath = join(dataDir, "conversation_summaries.db")

  const transcriptCache = new Map<string, { sig: string; parsed: ParsedTranscript }>()
  let subagentCache: { sig: string; ids: Set<string> } | undefined

  function readSubagentIds(): Set<string> {
    const dbStat = safeStat(summaryDbPath)
    if (!dbStat?.isFile) {
      subagentCache = undefined
      return new Set()
    }
    const walStat = safeStat(`${summaryDbPath}-wal`)
    const sig = `${dbStat.ino}:${dbStat.mtimeMs}:${dbStat.size}|${walStat?.ino ?? 0}:${walStat?.mtimeMs ?? 0}:${walStat?.size ?? 0}`
    if (subagentCache?.sig === sig) return subagentCache.ids

    let db: Database | undefined
    try {
      db = new Database(summaryDbPath, { readonly: true })
      db.run("PRAGMA busy_timeout = 1000;")
      const ids = new Set<string>()
      try {
        const rows = db
          .query<{ conversation_id: string }, []>(
            "SELECT conversation_id FROM conversation_summaries WHERE parent_conversation_id != '' OR nesting_depth > 0",
          )
          .all()
        for (const row of rows) {
          if (row.conversation_id) ids.add(row.conversation_id)
        }
      } catch {}
      try {
        const parentRows = db.query<{ conversation_id: string }, []>("SELECT conversation_id FROM conversation_parents").all()
        for (const row of parentRows) {
          if (row.conversation_id) ids.add(row.conversation_id)
        }
      } catch {}
      subagentCache = { sig, ids }
      return ids
    } catch {
      return subagentCache?.ids ?? new Set()
    } finally {
      try {
        db?.close()
      } catch {}
    }
  }

  function readFileTranscript(cid: string, tag: string, filePath: string): ParsedTranscript | undefined {
    const st = safeStat(filePath)
    if (!st?.isFile || st.size === 0) return undefined
    const sig = `${tag}:${st.ino}:${st.mtimeMs}:${st.size}`
    const hit = transcriptCache.get(cid)
    if (hit?.sig === sig) return hit.parsed
    try {
      const parsed = parseAntigravityTranscript(readFileSync(filePath, "utf8"), st.mtimeMs)
      transcriptCache.set(cid, { sig, parsed })
      return parsed
    } catch {
      return hit?.parsed
    }
  }

  function readChunkedTranscript(cid: string, logsDir: string): ParsedTranscript | undefined {
    const chunksDir = join(logsDir, "chunks", "transcript")
    let chunkNames: string[]
    try {
      chunkNames = readdirSync(chunksDir)
        .filter((name) => name.endsWith(".jsonl"))
        .sort(compareChunkNames)
    } catch {
      return undefined
    }
    if (chunkNames.length === 0) return undefined

    const sigParts: string[] = ["chunks"]
    const files: string[] = []
    let latestMtime = 0
    for (const name of chunkNames) {
      const fullPath = join(chunksDir, name)
      const st = safeStat(fullPath)
      if (!st?.isFile) continue
      files.push(fullPath)
      sigParts.push(`${name}:${st.ino}:${st.mtimeMs}:${st.size}`)
      if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs
    }
    if (files.length === 0) return undefined
    const sig = sigParts.join("|")
    const hit = transcriptCache.get(cid)
    if (hit?.sig === sig) return hit.parsed

    try {
      // Chunk files are raw byte slices of `transcript.jsonl` (splitting mid-line and potentially mid-UTF-8),
      // so concatenate raw buffers before decoding rather than joining with newlines.
      const combined = Buffer.concat(files.map((p) => readFileSync(p))).toString("utf8")
      const parsed = parseAntigravityTranscript(combined, latestMtime || undefined)
      transcriptCache.set(cid, { sig, parsed })
      return parsed
    } catch {
      return hit?.parsed
    }
  }

  function readConversation(cid: string): ParsedTranscript | undefined {
    const logsDir = join(brainDir, cid, ".system_generated", "logs")
    const hit = transcriptCache.get(cid)

    const main = readFileTranscript(cid, "main", join(logsDir, "transcript.jsonl"))
    if (main && (main.steps.length > 0 || main.promptTimes.length > 0)) return main

    const chunked = readChunkedTranscript(cid, logsDir)
    if (chunked && (chunked.steps.length > 0 || chunked.promptTimes.length > 0)) return chunked

    const full = readFileTranscript(cid, "full", join(logsDir, "transcript_full.jsonl"))
    if (full && (full.steps.length > 0 || full.promptTimes.length > 0)) return full

    // Preserve any previously cached transcript while the conversation directory still exists,
    // guarding against brief atomic-replace or mid-write truncation windows.
    return main ?? chunked ?? full ?? hit?.parsed
  }

  function stats(from: number, to: number): AntigravityTranscriptStats {
    let entries
    try {
      entries = readdirSync(brainDir, { withFileTypes: true })
    } catch {
      return emptyStats(false)
    }
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return emptyStats(true)

    const subagentIds = readSubagentIds()
    const seen = new Set<string>()
    const byModel = new Map<string, { steps: number; input: number; output: number; cacheRead: number; cacheWrite: number }>()

    let sessions = 0
    let subagents = 0
    let prompts = 0
    let totalSteps = 0
    let totalInput = 0
    let totalOutput = 0
    let totalCacheRead = 0
    let totalCacheWrite = 0

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const cid = entry.name
      seen.add(cid)
      const parsed = readConversation(cid)
      if (!parsed) continue

      for (const pt of parsed.promptTimes) {
        if (pt >= from && pt <= to) prompts++
      }

      let activeInRange = false
      for (const step of parsed.steps) {
        if (step.at < from || step.at > to) continue
        activeInRange = true
        totalSteps++
        totalInput += step.input
        totalOutput += step.output
        totalCacheRead += step.cacheRead
        totalCacheWrite += step.cacheWrite

        const bucket = byModel.get(step.model)
        if (bucket) {
          bucket.steps++
          bucket.input += step.input
          bucket.output += step.output
          bucket.cacheRead += step.cacheRead
          bucket.cacheWrite += step.cacheWrite
        } else {
          byModel.set(step.model, {
            steps: 1,
            input: step.input,
            output: step.output,
            cacheRead: step.cacheRead,
            cacheWrite: step.cacheWrite,
          })
        }
      }

      if (activeInRange) {
        if (subagentIds.has(cid)) subagents++
        else sessions++
      }
    }

    for (const key of transcriptCache.keys()) {
      if (!seen.has(key)) transcriptCache.delete(key)
    }

    const models: StatsModelRow[] = []
    for (const [modelID, bucket] of byModel) {
      models.push({
        model: { providerID: "antigravity", id: modelID },
        steps: bucket.steps,
        tokens: {
          input: bucket.input,
          output: bucket.output,
          reasoning: 0,
          cache: { read: bucket.cacheRead, write: bucket.cacheWrite },
        },
      })
    }

    return {
      available: true,
      sessions,
      subagents,
      prompts,
      steps: totalSteps,
      tokens: {
        input: totalInput,
        output: totalOutput,
        reasoning: 0,
        cache: { read: totalCacheRead, write: totalCacheWrite },
      },
      models,
    }
  }

  return { dataDir, stats }
}

export function parseAntigravityUsage(payload: unknown): UsageReport {
  const command = isRecord(payload) && payload.status === "SUCCESS" ? payload.command : undefined
  const data = isRecord(command) && command.name === "usage" ? command.data : undefined
  const groups = isRecord(data) && Array.isArray(data.groups) ? data.groups : []
  const windows: UsageWindow[] = []
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue
    const name = typeof group.name === "string" && group.name.trim() ? group.name.trim() : "Antigravity"
    for (const bucket of group.buckets) {
      if (!isRecord(bucket)) continue
      const key = bucket.window === "5h" ? "five_hour" : bucket.window === "weekly" ? "weekly" : undefined
      const left = bucket.remaining_fraction
      if (!key || !isFiniteNumber(left) || left < 0 || left > 1) continue
      windows.push({ group: name, key, usedPercent: (1 - left) * 100, resetsAt: parseTime(bucket.reset_time), limited: left === 0 })
    }
  }
  return windows.length
    ? report("ok", "", { windows })
    : report("error", "No Antigravity limits found. Check `agy usage --json`.")
}

function parseJsonOutput(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf("{")
    const end = text.lastIndexOf("}")
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1))
    throw new Error("Invalid JSON output")
  }
}

export async function readAntigravityUsage(binary?: string): Promise<UsageReport> {
  const local = join(homedir(), ".local", "bin", "agy")
  const windows = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "agy", "bin", "agy.exe")
  const agy = binary ?? Bun.which("agy") ?? [local, windows].find((p) => existsSync(p)) ?? local
  let proc
  try {
    proc = Bun.spawn([agy, "usage", "--json"], {
      stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 15_000,
    })
  } catch {
    return report("error", "Antigravity isn't installed on this computer, or the antigravityBinary option is wrong.")
  }
  const [status, text] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  if (status !== 0) throw new Error("Couldn't read Antigravity usage. Check your sign-in with `agy login`.")
  try {
    return parseAntigravityUsage(parseJsonOutput(text))
  } catch {
    return report("error", "Unexpected Antigravity output. Check `agy usage --json`.")
  }
}
