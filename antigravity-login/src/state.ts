import { Database } from "bun:sqlite"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { workspacePath } from "./permissions"

export interface TokenSummary {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly total: number
}

export type SwarmMemberState = "working" | "waiting" | "idle" | "stopped" | "killed"
export type SubagentState = "running" | "alive" | "idle" | "done" | "error" | "killed"

export interface SwarmMember {
  readonly name: string
  readonly conversationId: string
  readonly role: "coordinator" | "worker"
  readonly state: SwarmMemberState
  readonly model: string
  readonly workspaceMode: string
  readonly taskSummary: string
  readonly threadTitle: string
  readonly lastPostSeq: number
  readonly lastPostTime: string
  readonly lastReadSeq: number
  readonly unreadCount: number
  readonly postCount: number
  readonly stepCount: number
  readonly tokens: TokenSummary
  readonly lastActivity: string
  readonly lastModified: number
}

export interface SwarmPost {
  readonly seq: number
  readonly agent: string
  readonly text: string
  readonly time: string
  readonly kind: "brief" | "post"
  readonly mentions: string[]
  readonly isDone: boolean
  readonly screenshots: { readonly path: string; readonly caption: string }[]
}

export interface SwarmThread {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly tasks: string[]
}

export interface SwarmPlan {
  readonly goalTitle: string
  readonly goalLine: string
  readonly tasks: Record<string, string>
  readonly threads: SwarmThread[]
}

export interface SwarmSnapshot {
  readonly id: string
  readonly title: string
  readonly backend: string
  readonly createdAt: string
  readonly plan: SwarmPlan | null
  readonly members: SwarmMember[]
  readonly posts: SwarmPost[]
  readonly totalPosts: number
  readonly activeWorkers: number
  readonly waitingWorkers: number
  readonly killedWorkers: number
}

export interface SubagentInfo {
  readonly conversationId: string
  readonly parentId: string
  readonly depth: number
  readonly typeName: string
  readonly role: string
  readonly agentName: string
  readonly state: SubagentState
  readonly model: string
  readonly stepCount: number
  readonly tokens: TokenSummary
  readonly spawnStepIndex: number
  readonly lastActivity: string
  readonly lastModified: number
  readonly isSwarmWorker: boolean
  readonly swarmMemberName: string
}

export interface TaskLogInfo {
  readonly id: string
  readonly name: string
  readonly size: number
  readonly updatedAt: number
  readonly preview: string
}

export interface AgentMessageInfo {
  readonly id: string
  readonly sender: string
  readonly recipient: string
  readonly title: string
  readonly content: string
  readonly timestamp: string
  readonly priority: string
  readonly unread: boolean
}

export interface ArtifactInfo {
  readonly name: string
  readonly path: string
  readonly ownerId: string
  readonly ownerLabel: string
  readonly summary: string
  readonly updatedAt: number
  readonly kind: "markdown" | "image" | "other"
  readonly size: number
  readonly userFacing: boolean
}

export interface SessionTotals {
  readonly coordinatorTokens: TokenSummary
  readonly subagentTokens: TokenSummary
  readonly totalTokens: TokenSummary
  readonly activeWorkers: number
  readonly totalWorkers: number
  readonly activeSubagents: number
  readonly totalSubagents: number
  readonly taskCount: number
  readonly artifactCount: number
}

export interface AntigravitySessionSnapshot {
  readonly available: boolean
  readonly sessionID: string
  readonly antigravityId: string
  readonly title: string
  readonly status: "running" | "idle" | "unknown"
  readonly activeTurn: boolean
  readonly model: string
  readonly contextUsed: number
  readonly contextSize: number
  readonly swarm: SwarmSnapshot | null
  readonly subagents: SubagentInfo[]
  readonly tasks: TaskLogInfo[]
  readonly messages: AgentMessageInfo[]
  readonly artifacts: ArtifactInfo[]
  readonly totals: SessionTotals
  readonly updatedAt: number
}

export interface SwarmListItem {
  readonly conversationId: string
  readonly openCodeSessionID: string
  readonly title: string
  readonly kind: "swarm" | "subagents"
  readonly workspace: string
  readonly matchesDirectory: boolean
  readonly active: boolean
  readonly activeCount: number
  readonly totalAgents: number
  readonly postCount: number
  readonly lastPostPreview: string
  readonly updatedAt: number
}

export interface TranscriptEntry {
  readonly stepIndex: number
  readonly at: string
  readonly kind: "user" | "assistant" | "thinking" | "tool" | "system" | "checkpoint"
  readonly model: string
  readonly title: string
  readonly text: string
  readonly tokens: number
}

export interface TranscriptResponse {
  readonly conversationId: string
  readonly title: string
  readonly role: string
  readonly model: string
  readonly status: string
  readonly tokens: TokenSummary
  readonly totalSteps: number
  readonly entries: TranscriptEntry[]
}

export interface FileReadResponse {
  readonly path: string
  readonly name: string
  readonly content: string
  readonly truncated: boolean
  readonly size: number
}

interface SummaryRow {
  conversation_id: string
  title: string
  preview: string
  step_count: number
  last_modified_time: string
  workspace_uris: string
  status: string
  agent_name: string
  parent_conversation_id: string
  nesting_depth: number
  not_fully_idle: number
  killed: number
}

interface TranscriptSummary {
  readonly stepCount: number
  readonly model: string
  readonly tokens: TokenSummary
  readonly lastActivity: string
  readonly lastModified: number
}

export interface SessionLink {
  readonly sessionID: string
  readonly directory: string
}

export interface SnapshotContext {
  readonly sessionID: string
  readonly antigravityId?: string
  readonly activeTurn?: boolean
  readonly contextUsed?: number
  readonly contextSize?: number
}

const VALID_ID = /^[A-Za-z0-9_-]{1,128}$/
const RAW_CONTROL_CHARS = /[\u0000-\u001f]/g
const STEP_RECORD_START = /^\{"step_index"\s*:/
const MAX_BROKEN_LINE_SPAN = 16
const MAX_FILE_READ_BYTES = 256 * 1024
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".heic", ".heif"])
const TEXT_EXTS = new Set([".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml", ".log", ".csv", ".ts", ".tsx", ".js", ".py", ".swift", ".go", ".rs", ".sh"])

export function defaultAntigravityDataDir(): string {
  return join(homedir(), ".gemini", "antigravity-cli")
}

export function emptyTokens(): TokenSummary {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
}

function addTokens(a: TokenSummary, b: TokenSummary): TokenSummary {
  const input = a.input + b.input
  const output = a.output + b.output
  const cacheRead = a.cacheRead + b.cacheRead
  const cacheWrite = a.cacheWrite + b.cacheWrite
  return { input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite }
}

function nonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function parseTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value !== "string" || !value.trim()) return 0
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}

function safeStat(filePath: string): { ino: number; mtimeMs: number; size: number; isFile: boolean } | undefined {
  try {
    const st = statSync(filePath)
    return { ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, isFile: st.isFile() }
  } catch {
    return undefined
  }
}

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

function parseJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"))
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

function compact(text: string, max = 140): string {
  const one = text.replace(/\s+/g, " ").trim()
  return one.length > max ? one.slice(0, max - 1) + "…" : one
}

function stripJsonString(value: unknown): string {
  if (typeof value !== "string") return ""
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed === "string") return parsed
    } catch {}
  }
  return trimmed
}

function formatToolCallSummary(tc: unknown): string {
  if (!isRecord(tc)) return ""
  const name = str(tc.name) || str(tc.tool_name) || "tool"
  const args = isRecord(tc.args) ? tc.args : isRecord(tc.arguments) ? tc.arguments : {}
  const arg = (...keys: string[]) => {
    for (const k of keys) {
      const v = stripJsonString(args[k])
      if (v) return v
    }
    return ""
  }
  if (name === "run_command") {
    const cmd = arg("CommandLine", "command_line", "command")
    return cmd ? `$ ${compact(cmd, 90)}` : "run_command"
  }
  if (name === "read_file" || name === "write_file" || name === "edit_file") {
    const path = arg("Path", "TargetFile", "AbsolutePath", "File")
    const verb = name === "read_file" ? "Read" : name === "write_file" ? "Write" : "Edit"
    return path ? `${verb} ${basename(path)}` : verb
  }
  if (name === "swarm") {
    const action = arg("action")
    const member = arg("name")
    const title = arg("title")
    if (action === "add" && member) return `Swarm add @${member}`
    if (action === "kill" && member) return `Swarm kill @${member}`
    if (action === "title" && title) return `Swarm title: ${compact(title, 60)}`
    if (action === "model" && member) return `Swarm model @${member}`
    return action ? `Swarm ${action}` : "Swarm"
  }
  if (name === "post_message") {
    const text = arg("text")
    return text ? `Post: ${compact(text, 80)}` : "Post to board"
  }
  if (name === "invoke_subagent") {
    const role = arg("Role", "role")
    const typeName = arg("TypeName", "typeName")
    return `Subagent ${role || typeName || "worker"}`
  }
  if (name === "send_message") {
    const msg = arg("Message", "message")
    return msg ? `Message: ${compact(msg, 80)}` : "Send message"
  }
  if (name === "schedule") {
    const cron = arg("CronExpression")
    const sec = arg("DurationSeconds")
    return cron ? `Schedule (${cron})` : sec ? `Timer (${sec}s)` : "Schedule"
  }
  if (name === "update_steps") return "Update checklist"
  if (name === "search_web") {
    const q = arg("query")
    return q ? `Search: ${compact(q, 70)}` : "Search web"
  }
  return name.replace(/_/g, " ")
}

export function extractMentions(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const pattern = /(?:^|[\s([{"'`])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})/g
  for (const match of text.matchAll(pattern)) {
    const name = match[1]!.toLowerCase()
    if (!seen.has(name)) {
      seen.add(name)
      found.push(name)
    }
  }
  return found
}

export function extractScreenshots(text: string): { readonly path: string; readonly caption: string }[] {
  const results: { readonly path: string; readonly caption: string }[] = []
  const pattern = /^Screenshot:\s*([^|\n]+?)(?:\s*\|\s*(.+))?$/gim
  for (const match of text.matchAll(pattern)) {
    const filePath = match[1]?.trim() ?? ""
    if (!filePath) continue
    results.push({ path: filePath, caption: match[2]?.trim() ?? "" })
  }
  return results
}

function parseJsonlRecords(text: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = []
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const lines = clean.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (!line) continue
    let obj = parseJsonLine(line)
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
    if (isRecord(obj)) records.push(obj)
  }
  return records
}

function uriToPath(uri: string): string {
  const trimmed = uri.trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("file://")) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      return decodeURIComponent(trimmed.slice("file://".length))
    }
  }
  return trimmed
}

function parseWorkspaceUris(raw: string): string[] {
  if (!raw) return []
  const trimmed = raw.trim()
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return parsed.map(u => uriToPath(String(u))).filter(Boolean)
    } catch {}
  }
  return trimmed.split(/[\s,]+/).map(uriToPath).filter(Boolean)
}

function matchesWorkspace(workspaces: string[], directory: string): boolean {
  if (!directory) return false
  const target = workspacePath(directory, directory).replace(/\/+$/, "")
  return workspaces.some(ws => {
    const norm = workspacePath(directory, ws).replace(/\/+$/, "")
    return norm === target || norm.startsWith(target + "/") || target.startsWith(norm + "/")
  })
}

export function parseBoardJsonl(text: string): SwarmPost[] {
  const posts: SwarmPost[] = []
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  for (const line of clean.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const obj = parseJsonLine(trimmed)
    if (!isRecord(obj)) continue
    const seq = typeof obj.seq === "number" && Number.isFinite(obj.seq) ? obj.seq : posts.length + 1
    const agent = str(obj.agent) || "unknown"
    const body = str(obj.text)
    const time = str(obj.time)
    const kind = obj.kind === "brief" ? "brief" : "post"
    posts.push({
      seq,
      agent,
      text: body,
      time,
      kind,
      mentions: extractMentions(body),
      isDone: /\[done\]/i.test(body),
      screenshots: extractScreenshots(body),
    })
  }
  return posts.sort((a, b) => a.seq - b.seq)
}

function parsePlanJson(raw: unknown): SwarmPlan | null {
  if (!isRecord(raw)) return null
  const goal = isRecord(raw.goal) ? raw.goal : {}
  const tasks: Record<string, string> = {}
  if (isRecord(raw.tasks)) {
    for (const [k, v] of Object.entries(raw.tasks)) {
      if (typeof v === "string") tasks[k] = v
    }
  }
  const threads: SwarmThread[] = []
  if (Array.isArray(raw.threads)) {
    for (const t of raw.threads) {
      if (!isRecord(t)) continue
      threads.push({
        id: str(t.id),
        title: str(t.title),
        goal: str(t.goal),
        tasks: Array.isArray(t.tasks) ? t.tasks.map(x => String(x)) : [],
      })
    }
  }
  return {
    goalTitle: str(goal.title),
    goalLine: str(goal.line),
    tasks,
    threads,
  }
}

export function deriveSwarmMemberState(
  raw: Record<string, unknown>,
  role: "coordinator" | "worker",
  summary: SummaryRow | undefined,
  subagentState: string,
  activeTurn: boolean,
): SwarmMemberState {
  const phase = str(raw.phase).toUpperCase()
  const desired = str(raw.desired_state).toUpperCase()
  const wake = str(raw.wake_mode).toLowerCase()
  if (
    raw.killed === true ||
    phase === "KILLED" ||
    desired === "KILLED" ||
    summary?.killed === 1 ||
    subagentState === "SUBAGENT_STATE_KILLED"
  ) {
    return "killed"
  }
  if (phase === "STOPPED" || desired === "STOPPED") return "stopped"
  if (role === "coordinator" && activeTurn) return "working"
  if (summary?.status === "CASCADE_RUN_STATUS_RUNNING" || phase === "WORKING") return "working"
  if (wake === "working" && (!summary || summary.not_fully_idle === 1)) return "working"
  if (role === "coordinator" && summary?.status === "CASCADE_RUN_STATUS_IDLE" && !activeTurn) return "idle"
  if (wake === "mentions" || phase === "WAITING" || phase === "RUNNING") return "waiting"
  return "idle"
}

export function deriveSubagentState(subagentState: string, summary: SummaryRow | undefined): SubagentState {
  if (subagentState === "SUBAGENT_STATE_KILLED" || summary?.killed === 1) return "killed"
  if (summary?.status === "CASCADE_RUN_STATUS_RUNNING" || summary?.not_fully_idle === 1) return "running"
  if (subagentState === "SUBAGENT_STATE_ERROR" || subagentState === "SUBAGENT_STATE_FAILED") return "error"
  if (subagentState === "SUBAGENT_STATE_DONE" || subagentState === "SUBAGENT_STATE_COMPLETED") return "done"
  if (subagentState === "SUBAGENT_STATE_ALIVE") {
    return summary?.status === "CASCADE_RUN_STATUS_IDLE" ? "idle" : "alive"
  }
  return summary?.status === "CASCADE_RUN_STATUS_IDLE" ? "done" : "idle"
}

export function parseTranscriptEntries(text: string, limit = 120): { entries: TranscriptEntry[]; summary: TranscriptSummary } {
  const records = parseJsonlRecords(text)
  const byStep = new Map<number, Record<string, unknown>>()
  const ordered: Record<string, unknown>[] = []
  let syntheticStep = -1

  for (const rec of records) {
    const idx = typeof rec.step_index === "number" && Number.isSafeInteger(rec.step_index) ? rec.step_index : syntheticStep--
    if (byStep.has(idx)) {
      const existing = byStep.get(idx)!
      Object.assign(existing, rec)
    } else {
      byStep.set(idx, rec)
      ordered.push(rec)
    }
  }

  let latestModel = ""
  let lastActivity = ""
  let lastModified = 0
  let totalInput = 0
  let totalOutput = 0
  let totalCacheRead = 0
  let totalCacheWrite = 0
  const allEntries: TranscriptEntry[] = []

  for (const rec of ordered) {
    const stepIndex = typeof rec.step_index === "number" && Number.isSafeInteger(rec.step_index) ? rec.step_index : allEntries.length
    const at = str(rec.created_at)
    const atMs = parseTimestamp(at)
    if (atMs > lastModified) lastModified = atMs
    const model = str(rec.model).trim()
    if (model) latestModel = model

    const input = nonNegInt(rec.input_tokens)
    const output = nonNegInt(rec.output_tokens)
    const cacheRead = nonNegInt(rec.cache_read_tokens)
    const cacheWrite = nonNegInt(rec.cache_write_tokens)
    totalInput += input
    totalOutput += output
    totalCacheRead += cacheRead
    totalCacheWrite += cacheWrite
    const stepTokens = input + output + cacheRead + cacheWrite

    const type = str(rec.type).toUpperCase()
    const content = str(rec.content)
    const response = str(rec.response)
    const thinking = str(rec.thinking)
    const toolCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []

    if (type === "USER_INPUT") {
      const clean = content.replace(/<\/?USER_REQUEST>/g, "").trim()
      if (clean) {
        allEntries.push({
          stepIndex,
          at,
          kind: "user",
          model: latestModel,
          title: "User",
          text: clean.slice(0, 4000),
          tokens: stepTokens,
        })
      }
      continue
    }

    if (type === "CHECKPOINT") {
      allEntries.push({
        stepIndex,
        at,
        kind: "checkpoint",
        model: latestModel,
        title: "Compaction checkpoint",
        text: compact(content || "Conversation compacted", 300),
        tokens: stepTokens,
      })
      continue
    }

    if (type === "SYSTEM_MESSAGE") {
      const clean = content
        .replace(/^The following is a <SYSTEM_MESSAGE>.*?<\/SYSTEM_MESSAGE>\s*/s, "")
        .replace(/^The following is a <SYSTEM_MESSAGE>[^\n]*\n?/i, "")
        .trim()
      if (clean) {
        allEntries.push({
          stepIndex,
          at,
          kind: "system",
          model: latestModel,
          title: "System",
          text: clean.slice(0, 1200),
          tokens: stepTokens,
        })
      }
      continue
    }

    if (type === "PLANNER_RESPONSE") {
      if (toolCalls.length > 0) {
        const summaries = toolCalls.map(formatToolCallSummary).filter(Boolean)
        const title = summaries.join(" · ") || "Tool call"
        lastActivity = compact(summaries[summaries.length - 1] ?? title, 120)
        const detail = [
          thinking ? `Thinking: ${compact(thinking, 300)}` : "",
          ...summaries.map(s => `• ${s}`),
          response ? `\n${response.slice(0, 2000)}` : "",
        ].filter(Boolean).join("\n")
        allEntries.push({
          stepIndex,
          at,
          kind: "tool",
          model: latestModel,
          title: compact(title, 120),
          text: detail.slice(0, 4000),
          tokens: stepTokens,
        })
      } else if (response || content) {
        const body = (response || content).trim()
        lastActivity = compact(body, 120)
        allEntries.push({
          stepIndex,
          at,
          kind: "assistant",
          model: latestModel,
          title: "Reply",
          text: body.slice(0, 4000),
          tokens: stepTokens,
        })
      } else if (thinking) {
        lastActivity = compact(thinking, 120)
        allEntries.push({
          stepIndex,
          at,
          kind: "thinking",
          model: latestModel,
          title: "Thinking",
          text: thinking.slice(0, 2000),
          tokens: stepTokens,
        })
      }
      continue
    }

    if (type === "GENERIC" && content) {
      const cleaned = content
        .replace(/^Created At:.*\n/m, "")
        .replace(/^Completed At:.*\n/m, "")
        .trim()
      if (cleaned) {
        allEntries.push({
          stepIndex,
          at,
          kind: "tool",
          model: latestModel,
          title: "Tool output",
          text: cleaned.slice(0, 1600),
          tokens: stepTokens,
        })
      }
    }
  }

  const tokens: TokenSummary = {
    input: totalInput,
    output: totalOutput,
    cacheRead: totalCacheRead,
    cacheWrite: totalCacheWrite,
    total: totalInput + totalOutput + totalCacheRead + totalCacheWrite,
  }
  const entries = limit > 0 && allEntries.length > limit ? allEntries.slice(-limit) : allEntries
  return {
    entries,
    summary: {
      stepCount: ordered.length,
      model: latestModel,
      tokens,
      lastActivity,
      lastModified,
    },
  }
}

export interface AntigravityStateInspector {
  readonly dataDir: string
  snapshot(ctx: SnapshotContext): AntigravitySessionSnapshot
  listSwarms(options?: { readonly directory?: string; readonly limit?: number; readonly links?: Map<string, SessionLink> }): SwarmListItem[]
  transcript(conversationId: string, limit?: number): TranscriptResponse | null
  readFile(conversationId: string, kind: "task" | "artifact", name: string): FileReadResponse | null
}

export function createAntigravityStateInspector(options?: { readonly dataDir?: string }): AntigravityStateInspector {
  const dataDir = options?.dataDir || defaultAntigravityDataDir()
  const brainDir = join(dataDir, "brain")
  const summaryDbPath = join(dataDir, "conversation_summaries.db")

  const summaryCache = new Map<string, { sig: string; summary: TranscriptSummary }>()
  let dbCache: { sig: string; byId: Map<string, SummaryRow>; childrenOf: Map<string, string[]> } | undefined

  function validId(id: string): boolean {
    return VALID_ID.test(id)
  }

  function readSummaryDb(): { byId: Map<string, SummaryRow>; childrenOf: Map<string, string[]> } {
    const dbStat = safeStat(summaryDbPath)
    if (!dbStat?.isFile) {
      dbCache = undefined
      return { byId: new Map(), childrenOf: new Map() }
    }
    const walStat = safeStat(`${summaryDbPath}-wal`)
    const sig = `${dbStat.ino}:${dbStat.mtimeMs}:${dbStat.size}|${walStat?.ino ?? 0}:${walStat?.mtimeMs ?? 0}:${walStat?.size ?? 0}`
    if (dbCache?.sig === sig) return dbCache

    let db: Database | undefined
    try {
      db = new Database(summaryDbPath, { readonly: true })
      db.run("PRAGMA busy_timeout = 2000;")
      const byId = new Map<string, SummaryRow>()
      const childrenOf = new Map<string, string[]>()
      const addEdge = (parentId: string, childId: string) => {
        if (!parentId || !childId || parentId === childId) return
        const list = childrenOf.get(parentId)
        if (list) {
          if (!list.includes(childId)) list.push(childId)
        } else {
          childrenOf.set(parentId, [childId])
        }
      }
      // Let query errors (e.g. SQLITE_BUSY during concurrent writes) throw to the outer catch
      // so we fall back to the previous valid cache instead of poisoning dbCache with empty maps.
      const rows = db.query<SummaryRow, []>(
        `SELECT conversation_id, title, preview, step_count, last_modified_time,
                workspace_uris, status, agent_name, parent_conversation_id,
                nesting_depth, not_fully_idle, killed
         FROM conversation_summaries`,
      ).all()
      for (const row of rows) {
        if (!row.conversation_id) continue
        byId.set(row.conversation_id, row)
        if (row.parent_conversation_id) addEdge(row.parent_conversation_id, row.conversation_id)
      }
      try {
        const edges = db.query<{ conversation_id: string; parent_id: string }, []>(
          "SELECT conversation_id, parent_id FROM conversation_parents",
        ).all()
        for (const edge of edges) addEdge(edge.parent_id, edge.conversation_id)
      } catch {}
      dbCache = { sig, byId, childrenOf }
      return dbCache
    } catch {
      return dbCache ?? { byId: new Map(), childrenOf: new Map() }
    } finally {
      try { db?.close() } catch {}
    }
  }

  function readTranscriptRaw(cid: string): { sig: string; text: string; mtimeMs: number } | undefined {
    if (!validId(cid)) return undefined
    const logsDir = join(brainDir, cid, ".system_generated", "logs")
    const mainPath = join(logsDir, "transcript.jsonl")
    const mainStat = safeStat(mainPath)
    if (mainStat?.isFile && mainStat.size > 0) {
      try {
        return {
          sig: `main:${mainStat.ino}:${mainStat.mtimeMs}:${mainStat.size}`,
          text: readFileSync(mainPath, "utf8"),
          mtimeMs: mainStat.mtimeMs,
        }
      } catch {}
    }
    const chunksDir = join(logsDir, "chunks", "transcript")
    try {
      const names = readdirSync(chunksDir).filter(n => n.endsWith(".jsonl")).sort(compareChunkNames)
      if (names.length > 0) {
        const sigParts = ["chunks"]
        const files: string[] = []
        let latestMtime = 0
        for (const name of names) {
          const fullPath = join(chunksDir, name)
          const st = safeStat(fullPath)
          if (!st?.isFile) continue
          files.push(fullPath)
          sigParts.push(`${name}:${st.ino}:${st.mtimeMs}:${st.size}`)
          if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs
        }
        if (files.length > 0) {
          return {
            sig: sigParts.join("|"),
            text: Buffer.concat(files.map(f => readFileSync(f))).toString("utf8"),
            mtimeMs: latestMtime,
          }
        }
      }
    } catch {}
    const fullPath = join(logsDir, "transcript_full.jsonl")
    const fullStat = safeStat(fullPath)
    if (fullStat?.isFile && fullStat.size > 0) {
      try {
        return {
          sig: `full:${fullStat.ino}:${fullStat.mtimeMs}:${fullStat.size}`,
          text: readFileSync(fullPath, "utf8"),
          mtimeMs: fullStat.mtimeMs,
        }
      } catch {}
    }
    return undefined
  }

  function summarizeConversation(cid: string): TranscriptSummary {
    const raw = readTranscriptRaw(cid)
    if (!raw) return { stepCount: 0, model: "", tokens: emptyTokens(), lastActivity: "", lastModified: 0 }
    const hit = summaryCache.get(cid)
    if (hit?.sig === raw.sig) return hit.summary
    const { summary } = parseTranscriptEntries(raw.text, 0)
    const resolved: TranscriptSummary = {
      ...summary,
      lastModified: summary.lastModified || raw.mtimeMs,
    }
    summaryCache.set(cid, { sig: raw.sig, summary: resolved })
    return resolved
  }

  function readSubagentMetaMap(parentCid: string): Map<string, { typeName: string; role: string; state: string; spawnStepIndex: number; workspaces: string[] }> {
    const map = new Map<string, { typeName: string; role: string; state: string; spawnStepIndex: number; workspaces: string[] }>()
    if (!validId(parentCid)) return map
    const dir = join(brainDir, parentCid, ".system_generated", "subagents")
    let files: string[]
    try {
      files = readdirSync(dir).filter(f => f.endsWith(".json"))
    } catch {
      return map
    }
    for (const file of files) {
      const data = parseJsonFile(join(dir, file))
      if (!isRecord(data)) continue
      const cid = str(data.conversationId) || file.replace(/\.json$/, "")
      if (!validId(cid)) continue
      const desc = isRecord(data.subagentDescriptor) ? data.subagentDescriptor : {}
      const workspaces = Array.isArray(data.workspaceUris) ? data.workspaceUris.map(u => uriToPath(String(u))).filter(Boolean) : []
      map.set(cid, {
        typeName: str(desc.typeName),
        role: str(desc.role),
        state: str(data.state),
        spawnStepIndex: typeof data.spawnStepIndex === "number" ? data.spawnStepIndex : 0,
        workspaces,
      })
    }
    return map
  }

  function readTasks(cid: string): TaskLogInfo[] {
    if (!validId(cid)) return []
    const dir = join(brainDir, cid, ".system_generated", "tasks")
    let files: string[]
    try {
      files = readdirSync(dir).filter(f => f.endsWith(".log"))
    } catch {
      return []
    }
    const items: TaskLogInfo[] = []
    for (const name of files) {
      const fullPath = join(dir, name)
      const st = safeStat(fullPath)
      if (!st?.isFile) continue
      let preview = ""
      try {
        const text = readFileSync(fullPath, "utf8")
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
        preview = lines.slice(-3).join(" · ")
      } catch {}
      items.push({
        id: name.replace(/\.log$/, ""),
        name,
        size: st.size,
        updatedAt: Math.round(st.mtimeMs),
        preview: compact(preview, 180),
      })
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  function readMessages(cid: string): AgentMessageInfo[] {
    if (!validId(cid)) return []
    const dir = join(brainDir, cid, ".system_generated", "messages")
    let files: string[]
    try {
      files = readdirSync(dir).filter(f => f.endsWith(".json") && f !== "read.json")
    } catch {
      return []
    }
    const readIds = new Set<string>()
    const readRaw = parseJsonFile(join(dir, "read.json"))
    if (Array.isArray(readRaw)) {
      for (const item of readRaw) if (typeof item === "string") readIds.add(item)
    } else if (isRecord(readRaw)) {
      for (const key of Object.keys(readRaw)) readIds.add(key)
    }
    const messages: AgentMessageInfo[] = []
    for (const file of files) {
      const obj = parseJsonFile(join(dir, file))
      if (!isRecord(obj)) continue
      const id = str(obj.id) || file.replace(/\.json$/, "")
      const renderDetails = isRecord(obj.renderDetails) ? obj.renderDetails : {}
      messages.push({
        id,
        sender: str(obj.sender),
        recipient: str(obj.recipient),
        title: str(renderDetails.messageTitle) || str(obj.sender) || "Message",
        content: str(obj.content),
        timestamp: str(obj.timestamp),
        priority: str(obj.priority),
        unread: readIds.size > 0 ? !readIds.has(id) : false,
      })
    }
    return messages.sort((a, b) => parseTimestamp(b.timestamp) - parseTimestamp(a.timestamp))
  }

  function readArtifactsFor(cid: string, ownerLabel: string): ArtifactInfo[] {
    if (!validId(cid)) return []
    const dir = join(brainDir, cid)
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const items: ArtifactInfo[] = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const name = entry.name
      if (name.startsWith(".") || name.endsWith(".metadata.json")) continue
      const fullPath = join(dir, name)
      const st = safeStat(fullPath)
      if (!st?.isFile) continue
      const ext = extname(name).toLowerCase()
      const kind: ArtifactInfo["kind"] =
        ext === ".md" || ext === ".markdown" ? "markdown" : IMAGE_EXTS.has(ext) ? "image" : "other"
      const meta = parseJsonFile(`${fullPath}.metadata.json`)
      const summary = isRecord(meta) ? str(meta.summary) : ""
      const updatedAt = (isRecord(meta) ? parseTimestamp(meta.updatedAt) : 0) || Math.round(st.mtimeMs)
      const userFacing = isRecord(meta) && typeof meta.userFacing === "boolean" ? meta.userFacing : true
      items.push({
        name,
        path: fullPath,
        ownerId: cid,
        ownerLabel,
        summary: compact(summary, 240),
        updatedAt,
        kind,
        size: st.size,
        userFacing,
      })
    }
    return items
  }

  function readSwarm(
    cid: string,
    db: { byId: Map<string, SummaryRow>; childrenOf: Map<string, string[]> },
    subagentMeta: Map<string, { typeName: string; role: string; state: string; spawnStepIndex: number; workspaces: string[] }>,
    activeTurn: boolean,
  ): { swarm: SwarmSnapshot | null; workerByCid: Map<string, string> } {
    const workerByCid = new Map<string, string>()
    if (!validId(cid)) return { swarm: null, workerByCid }
    const swarmDir = join(brainDir, cid, ".system_generated", "swarm")
    if (!existsSync(swarmDir)) return { swarm: null, workerByCid }

    const meta = parseJsonFile(join(swarmDir, "swarm.json"))
    const membersRaw = parseJsonFile(join(swarmDir, "members.json"))
    const planRaw = parseJsonFile(join(swarmDir, "plan.json"))
    const plan = parsePlanJson(planRaw)
    let posts: SwarmPost[] = []
    try {
      posts = parseBoardJsonl(readFileSync(join(swarmDir, "board.jsonl"), "utf8"))
    } catch {}

    const latestSeq = posts.length > 0 ? posts[posts.length - 1]!.seq : 0
    const postStats = new Map<string, { count: number; lastSeq: number; lastTime: string }>()
    for (const post of posts) {
      const prev = postStats.get(post.agent)
      postStats.set(post.agent, {
        count: (prev?.count ?? 0) + 1,
        lastSeq: post.seq,
        lastTime: post.time,
      })
    }

    const threadByTask = new Map<string, string>()
    for (const thread of plan?.threads ?? []) {
      for (const task of thread.tasks) threadByTask.set(task, thread.title)
    }

    const membersObj = isRecord(membersRaw) && isRecord(membersRaw.members) ? membersRaw.members : {}
    const members: SwarmMember[] = []
    for (const [name, rawVal] of Object.entries(membersObj)) {
      if (!isRecord(rawVal)) continue
      const memberCid = str(rawVal.conversation_id)
      const role = str(rawVal.role) === "coordinator" || name === "coordinator" ? "coordinator" : "worker"
      if (memberCid && role === "worker") workerByCid.set(memberCid, name)
      const dbRow = memberCid ? db.byId.get(memberCid) : undefined
      const subMeta = memberCid ? subagentMeta.get(memberCid) : undefined
      const transcript = memberCid ? summarizeConversation(memberCid) : { stepCount: 0, model: "", tokens: emptyTokens(), lastActivity: "", lastModified: 0 }
      const state = deriveSwarmMemberState(rawVal, role, dbRow, subMeta?.state ?? "", activeTurn)
      const pstat = postStats.get(name)
      const lastReadSeq = typeof rawVal.last_read_seq === "number" ? rawVal.last_read_seq : 0
      const unreadCount = state === "killed" ? 0 : Math.max(0, latestSeq - lastReadSeq)
      const model = str(rawVal.applied_model) || str(rawVal.desired_model) || str(rawVal.model) || transcript.model
      const lastModified = Math.max(transcript.lastModified, parseTimestamp(dbRow?.last_modified_time))
      members.push({
        name,
        conversationId: memberCid,
        role,
        state,
        model,
        workspaceMode: str(rawVal.workspace_mode) || "inherit",
        taskSummary: plan?.tasks[name] ?? "",
        threadTitle: threadByTask.get(name) ?? "",
        lastPostSeq: pstat?.lastSeq ?? 0,
        lastPostTime: pstat?.lastTime ?? "",
        lastReadSeq,
        unreadCount,
        postCount: pstat?.count ?? 0,
        stepCount: Math.max(transcript.stepCount, dbRow?.step_count ?? 0),
        tokens: transcript.tokens,
        lastActivity: transcript.lastActivity,
        lastModified,
      })
    }

    const order = (m: SwarmMember) =>
      m.role === "coordinator" ? 0 : m.state === "working" ? 1 : m.state === "waiting" ? 2 : m.state === "idle" ? 3 : m.state === "stopped" ? 4 : 5
    members.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name))

    const workers = members.filter(m => m.role === "worker")
    const title =
      (isRecord(membersRaw) ? str(membersRaw.title) : "") ||
      plan?.goalTitle ||
      db.byId.get(cid)?.title ||
      "Antigravity Swarm"

    return {
      swarm: {
        id: (isRecord(meta) ? str(meta.swarm_id) : "") || cid,
        title,
        backend: (isRecord(meta) ? str(meta.backend) : "") || "local",
        createdAt: isRecord(meta) ? str(meta.created_at) : "",
        plan,
        members,
        posts,
        totalPosts: posts.length,
        activeWorkers: workers.filter(w => w.state === "working").length,
        waitingWorkers: workers.filter(w => w.state === "waiting").length,
        killedWorkers: workers.filter(w => w.state === "killed").length,
      },
      workerByCid,
    }
  }

  function snapshot(ctx: SnapshotContext): AntigravitySessionSnapshot {
    const available = existsSync(brainDir)
    const cid = ctx.antigravityId && validId(ctx.antigravityId) ? ctx.antigravityId : ""
    const empty: AntigravitySessionSnapshot = {
      available,
      sessionID: ctx.sessionID,
      antigravityId: cid,
      title: "",
      status: ctx.activeTurn ? "running" : "unknown",
      activeTurn: !!ctx.activeTurn,
      model: "",
      contextUsed: ctx.contextUsed ?? 0,
      contextSize: ctx.contextSize ?? 0,
      swarm: null,
      subagents: [],
      tasks: [],
      messages: [],
      artifacts: [],
      totals: {
        coordinatorTokens: emptyTokens(),
        subagentTokens: emptyTokens(),
        totalTokens: emptyTokens(),
        activeWorkers: 0,
        totalWorkers: 0,
        activeSubagents: 0,
        totalSubagents: 0,
        taskCount: 0,
        artifactCount: 0,
      },
      updatedAt: Date.now(),
    }
    if (!available || !cid) return empty

    const db = readSummaryDb()
    // If inspecting a worker conversation directly, also check if its parent owns the swarm.
    const ownRow = db.byId.get(cid)
    const rootCid =
      !existsSync(join(brainDir, cid, ".system_generated", "swarm")) &&
      ownRow?.parent_conversation_id &&
      validId(ownRow.parent_conversation_id) &&
      existsSync(join(brainDir, ownRow.parent_conversation_id, ".system_generated", "swarm"))
        ? ownRow.parent_conversation_id
        : cid

    const rootRow = db.byId.get(rootCid)
    const rootTranscript = summarizeConversation(rootCid)
    const rootSubagentMeta = readSubagentMetaMap(rootCid)
    const { swarm, workerByCid } = readSwarm(rootCid, db, rootSubagentMeta, !!ctx.activeTurn)

    // Walk all direct and nested subagents (BFS to avoid cycles).
    const visited = new Set<string>([rootCid])
    const queue: { parentId: string; cid: string; depth: number; meta?: { typeName: string; role: string; state: string; spawnStepIndex: number } }[] = []

    const enqueueChildren = (parentId: string, depth: number, metaMap: Map<string, { typeName: string; role: string; state: string; spawnStepIndex: number }>) => {
      const childIds = new Set<string>([...metaMap.keys(), ...(db.childrenOf.get(parentId) ?? [])])
      if (parentId === rootCid) {
        for (const workerCid of workerByCid.keys()) childIds.add(workerCid)
      }
      for (const childId of childIds) {
        if (!validId(childId) || visited.has(childId)) continue
        visited.add(childId)
        queue.push({ parentId, cid: childId, depth, meta: metaMap.get(childId) })
      }
    }

    enqueueChildren(rootCid, 1, rootSubagentMeta)

    const subagents: SubagentInfo[] = []
    let subagentTokens = emptyTokens()
    const artifacts: ArtifactInfo[] = [...readArtifactsFor(rootCid, swarm ? "coordinator" : "main")]

    while (queue.length > 0) {
      const item = queue.shift()!
      const row = db.byId.get(item.cid)
      const transcript = summarizeConversation(item.cid)
      const swarmMemberName = workerByCid.get(item.cid) ?? ""
      const isSwarmWorker = !!swarmMemberName
      const swarmMember = swarm?.members.find(m => m.conversationId === item.cid)
      const state = isSwarmWorker && swarmMember
        ? (swarmMember.state === "working" ? "running" : swarmMember.state === "killed" ? "killed" : "idle")
        : deriveSubagentState(item.meta?.state ?? "", row)
      const role = item.meta?.role || (swarmMemberName ? `Swarm Worker (${swarmMemberName})` : row?.agent_name || row?.title || "Subagent")
      const typeName = item.meta?.typeName || (isSwarmWorker ? "worker" : row?.agent_name || "subagent")
      const model = swarmMember?.model || transcript.model
      subagentTokens = addTokens(subagentTokens, transcript.tokens)
      subagents.push({
        conversationId: item.cid,
        parentId: item.parentId,
        depth: item.depth,
        typeName,
        role,
        agentName: row?.agent_name || swarmMemberName || typeName,
        state,
        model,
        stepCount: Math.max(transcript.stepCount, row?.step_count ?? 0),
        tokens: transcript.tokens,
        spawnStepIndex: item.meta?.spawnStepIndex ?? 0,
        lastActivity: transcript.lastActivity,
        lastModified: Math.max(transcript.lastModified, parseTimestamp(row?.last_modified_time)),
        isSwarmWorker,
        swarmMemberName,
      })
      artifacts.push(...readArtifactsFor(item.cid, swarmMemberName ? `@${swarmMemberName}` : role))
      if (item.depth < 4) {
        enqueueChildren(item.cid, item.depth + 1, readSubagentMetaMap(item.cid))
      }
    }

    const subOrder = (s: SubagentInfo) =>
      s.state === "running" ? 0 : s.state === "alive" ? 1 : s.state === "idle" ? 2 : s.state === "done" ? 3 : s.state === "error" ? 4 : 5
    subagents.sort((a, b) => a.depth - b.depth || subOrder(a) - subOrder(b) || b.lastModified - a.lastModified)
    artifacts.sort((a, b) => b.updatedAt - a.updatedAt)

    const tasks = readTasks(rootCid)
    const messages = readMessages(rootCid)
    const status: AntigravitySessionSnapshot["status"] =
      ctx.activeTurn || rootRow?.status === "CASCADE_RUN_STATUS_RUNNING" || subagents.some(s => s.state === "running")
        ? "running"
        : rootRow?.status === "CASCADE_RUN_STATUS_IDLE" || rootTranscript.stepCount > 0 || !!swarm
          ? "idle"
          : "unknown"

    const standalone = subagents.filter(s => !s.isSwarmWorker)
    const workers = swarm ? swarm.members.filter(m => m.role === "worker") : []

    return {
      available: true,
      sessionID: ctx.sessionID,
      antigravityId: rootCid,
      title: swarm?.title || rootRow?.title || "",
      status,
      activeTurn: !!ctx.activeTurn,
      model: rootTranscript.model,
      contextUsed: ctx.contextUsed ?? 0,
      contextSize: ctx.contextSize ?? 0,
      swarm,
      subagents,
      tasks,
      messages,
      artifacts,
      totals: {
        coordinatorTokens: rootTranscript.tokens,
        subagentTokens,
        totalTokens: addTokens(rootTranscript.tokens, subagentTokens),
        activeWorkers: workers.filter(w => w.state === "working").length,
        totalWorkers: workers.length,
        activeSubagents: standalone.filter(s => s.state === "running").length,
        totalSubagents: standalone.length,
        taskCount: tasks.length,
        artifactCount: artifacts.length,
      },
      updatedAt: Date.now(),
    }
  }

  function listSwarms(opts?: { readonly directory?: string; readonly limit?: number; readonly links?: Map<string, SessionLink> }): SwarmListItem[] {
    if (!existsSync(brainDir)) return []
    const db = readSummaryDb()
    const directory = opts?.directory ?? ""
    const limit = opts?.limit ?? 30
    const links = opts?.links
    let dirs
    try {
      dirs = readdirSync(brainDir, { withFileTypes: true })
    } catch {
      return []
    }
    const items: SwarmListItem[] = []
    for (const entry of dirs) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const cid = entry.name
      if (!validId(cid)) continue
      const sysDir = join(brainDir, cid, ".system_generated")
      const swarmDir = join(sysDir, "swarm")
      const subDir = join(sysDir, "subagents")
      const hasSwarm = existsSync(join(swarmDir, "swarm.json")) || existsSync(join(swarmDir, "members.json"))
      let subCount = 0
      if (!hasSwarm && existsSync(subDir)) {
        try { subCount = readdirSync(subDir).filter(f => f.endsWith(".json")).length } catch {}
      }
      if (!hasSwarm && subCount === 0) continue

      const row = db.byId.get(cid)
      // Nested subagents/workers are already rolled up under their root conversation.
      if (!hasSwarm && (row?.parent_conversation_id || (row?.nesting_depth ?? 0) > 0)) continue
      const link = links?.get(cid)
      const workspaces = [
        ...(link?.directory ? [link.directory] : []),
        ...parseWorkspaceUris(row?.workspace_uris ?? ""),
      ]
      const matchesDirectory = directory ? matchesWorkspace(workspaces, directory) : false

      if (hasSwarm) {
        const subMeta = readSubagentMetaMap(cid)
        const { swarm } = readSwarm(cid, db, subMeta, false)
        if (!swarm) continue
        const swarmWorkspaces = [...workspaces]
        for (const meta of subMeta.values()) swarmWorkspaces.push(...meta.workspaces)
        const workers = swarm.members.filter(m => m.role === "worker")
        const activeCount = workers.filter(w => w.state === "working").length
        const active = activeCount > 0 || row?.status === "CASCADE_RUN_STATUS_RUNNING"
        const lastPost = swarm.posts[swarm.posts.length - 1]
        const updatedAt = Math.max(
          parseTimestamp(row?.last_modified_time),
          parseTimestamp(swarm.createdAt),
          ...swarm.members.map(m => m.lastModified),
          safeStat(join(swarmDir, "board.jsonl"))?.mtimeMs ?? 0,
          safeStat(join(swarmDir, "members.json"))?.mtimeMs ?? 0,
        )
        items.push({
          conversationId: cid,
          openCodeSessionID: link?.sessionID ?? "",
          title: swarm.title,
          kind: "swarm",
          workspace: swarmWorkspaces[0] ?? "",
          matchesDirectory: directory ? matchesWorkspace(swarmWorkspaces, directory) : false,
          active,
          activeCount,
          totalAgents: workers.length,
          postCount: swarm.totalPosts,
          lastPostPreview: lastPost ? `@${lastPost.agent}: ${compact(lastPost.text, 80)}` : "",
          updatedAt: Math.round(updatedAt),
        })
      } else {
        const subMeta = readSubagentMetaMap(cid)
        let activeCount = 0
        let latest = parseTimestamp(row?.last_modified_time)
        const workspacesAll = [...workspaces]
        for (const [childId, meta] of subMeta) {
          const childRow = db.byId.get(childId)
          if (deriveSubagentState(meta.state, childRow) === "running") activeCount++
          const ts = parseTimestamp(childRow?.last_modified_time)
          if (ts > latest) latest = ts
          workspacesAll.push(...meta.workspaces)
        }
        items.push({
          conversationId: cid,
          openCodeSessionID: link?.sessionID ?? "",
          title: row?.title || `Subagents (${subCount})`,
          kind: "subagents",
          workspace: workspacesAll[0] ?? "",
          matchesDirectory: directory ? matchesWorkspace(workspacesAll, directory) : false,
          active: activeCount > 0 || row?.status === "CASCADE_RUN_STATUS_RUNNING",
          activeCount,
          totalAgents: subCount,
          postCount: 0,
          lastPostPreview: [...subMeta.values()].map(m => m.role || m.typeName).filter(Boolean).slice(0, 3).join(", "),
          updatedAt: Math.round(latest || safeStat(subDir)?.mtimeMs || 0),
        })
      }
    }

    items.sort((a, b) =>
      Number(b.active) - Number(a.active) ||
      Number(b.kind === "swarm") - Number(a.kind === "swarm") ||
      Number(b.matchesDirectory) - Number(a.matchesDirectory) ||
      b.updatedAt - a.updatedAt,
    )
    return limit > 0 ? items.slice(0, limit) : items
  }

  function transcript(conversationId: string, limit = 120): TranscriptResponse | null {
    if (!validId(conversationId)) return null
    const raw = readTranscriptRaw(conversationId)
    const db = readSummaryDb()
    const row = db.byId.get(conversationId)
    if (!raw && !row) return null
    const parsed = raw
      ? parseTranscriptEntries(raw.text, limit)
      : { entries: [], summary: { stepCount: row?.step_count ?? 0, model: "", tokens: emptyTokens(), lastActivity: "", lastModified: 0 } }
    let role = row?.agent_name || ""
    if (!role && row?.parent_conversation_id && validId(row.parent_conversation_id)) {
      const parentMeta = readSubagentMetaMap(row.parent_conversation_id).get(conversationId)
      role = parentMeta?.role || parentMeta?.typeName || ""
    }
    const status = row?.killed === 1
      ? "killed"
      : row?.status === "CASCADE_RUN_STATUS_RUNNING"
        ? "running"
        : "idle"
    return {
      conversationId,
      title: row?.title || role || conversationId.slice(0, 8),
      role,
      model: parsed.summary.model,
      status,
      tokens: parsed.summary.tokens,
      totalSteps: Math.max(parsed.summary.stepCount, row?.step_count ?? 0),
      entries: parsed.entries,
    }
  }

  function readFile(conversationId: string, kind: "task" | "artifact", name: string): FileReadResponse | null {
    if (!validId(conversationId)) return null
    if (!name || name.includes("/") || name.includes("\\") || name.includes("\0") || name === "." || name === "..") return null
    const baseDir = kind === "task"
      ? resolve(brainDir, conversationId, ".system_generated", "tasks")
      : resolve(brainDir, conversationId)
    const target = resolve(baseDir, name)
    if (!target.startsWith(baseDir + "/") || target.endsWith(".metadata.json")) return null
    const st = safeStat(target)
    if (!st?.isFile) return null
    const ext = extname(name).toLowerCase()
    if (kind === "artifact" && IMAGE_EXTS.has(ext)) {
      return {
        path: target,
        name,
        content: `Image artifact (${Math.round(st.size / 1024)} KB)\nPath: ${target}`,
        truncated: false,
        size: st.size,
      }
    }
    if (kind === "artifact" && ext && !TEXT_EXTS.has(ext) && st.size > MAX_FILE_READ_BYTES) {
      return {
        path: target,
        name,
        content: `Binary or large artifact (${Math.round(st.size / 1024)} KB)\nPath: ${target}`,
        truncated: true,
        size: st.size,
      }
    }
    try {
      const buf = readFileSync(target)
      const truncated = buf.length > MAX_FILE_READ_BYTES
      const slice = truncated ? buf.subarray(buf.length - MAX_FILE_READ_BYTES) : buf
      return {
        path: target,
        name,
        content: slice.toString("utf8"),
        truncated,
        size: st.size,
      }
    } catch {
      return null
    }
  }

  return { dataDir, snapshot, listSwarms, transcript, readFile }
}
