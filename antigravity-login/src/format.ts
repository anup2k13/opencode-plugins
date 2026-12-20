import type {
  AntigravitySessionSnapshot,
  SubagentState,
  SwarmMember,
  SwarmMemberState,
  SwarmPost,
} from "./state"

export function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0"
  if (count < 1_000) return String(Math.round(count))
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}k`
  return `${(count / 1_000_000).toFixed(count >= 100_000_000 ? 0 : 1)}M`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function shortModel(model: string): string {
  const clean = model.trim()
  if (!clean) return ""
  return clean
    .replace(/^gemini-4-/, "")
    .replace(/^gemini-pro-/, "")
    .replace(/^gemini-/, "")
    .replace(/^claude-/, "")
    .replace(/-(\d+)-(\d+)(?=-|$)/, "-$1.$2")
}

export function shortTime(value: string | number): string {
  if (typeof value === "string") {
    const match = /\b(\d{2}:\d{2}:\d{2})\b/.exec(value)
    if (match) return match[1]!
    const ms = Date.parse(value)
    if (Number.isFinite(ms)) return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
    return value
  }
  if (!Number.isFinite(value) || value <= 0) return ""
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
}

export function ago(ms: number, now = Date.now()): string {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  const diff = Math.max(0, Math.floor((now - ms) / 1000))
  if (diff < 60) return `${diff}s ago`
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  return `${Math.floor(diff / 86400)}d ago`
}

export function oneLine(text: string, max = 100): string {
  const clean = text.replace(/\s+/g, " ").trim()
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean
}

export function stateGlyph(state: SwarmMemberState | SubagentState): string {
  switch (state) {
    case "working":
    case "running":
      return "●"
    case "waiting":
    case "alive":
      return "◐"
    case "error":
      return "✗"
    case "killed":
    case "stopped":
      return "×"
    case "idle":
    case "done":
    default:
      return "○"
  }
}

export function stateTone(state: SwarmMemberState | SubagentState): "success" | "warning" | "error" | "muted" | "faint" {
  switch (state) {
    case "working":
    case "running":
      return "success"
    case "waiting":
    case "alive":
      return "warning"
    case "error":
      return "error"
    case "killed":
    case "stopped":
      return "faint"
    default:
      return "muted"
  }
}

export function filterSwarmPosts(posts: readonly SwarmPost[], member: string | undefined): SwarmPost[] {
  if (!member) return [...posts]
  const target = member.toLowerCase()
  return posts.filter(p => p.agent.toLowerCase() === target || p.mentions.includes(target))
}

export function swarmStatusSummary(members: readonly SwarmMember[]): string {
  const workers = members.filter(m => m.role === "worker")
  const working = workers.filter(w => w.state === "working").length
  const waiting = workers.filter(w => w.state === "waiting").length
  const killed = workers.filter(w => w.state === "killed").length
  const parts: string[] = []
  if (working > 0) parts.push(`${working} working`)
  if (waiting > 0) parts.push(`${waiting} waiting`)
  if (killed > 0 && working === 0 && waiting === 0) parts.push(`${workers.length} ${workers.length === 1 ? "worker" : "workers"} · finished`)
  else if (parts.length === 0) parts.push(`${workers.length} ${workers.length === 1 ? "worker" : "workers"}`)
  return parts.join(" · ")
}

export function formatContextSummary(snapshot: AntigravitySessionSnapshot): string {
  const lines: string[] = []
  lines.push(`Conversation: ${snapshot.antigravityId || "not started yet"}`)
  if (snapshot.title) lines.push(`Title:        ${snapshot.title}`)
  if (snapshot.model) lines.push(`Model:        ${snapshot.model}`)
  lines.push(`Status:       ${snapshot.status}${snapshot.activeTurn ? " (active turn)" : ""}`)
  if (snapshot.contextSize > 0) {
    const pct = Math.min(100, Math.round((snapshot.contextUsed / snapshot.contextSize) * 100))
    lines.push(`Context:      ${formatTokens(snapshot.contextUsed)} / ${formatTokens(snapshot.contextSize)} (${pct}%)`)
  }
  lines.push("")
  lines.push("Token usage (from Antigravity transcripts):")
  lines.push(`  Coordinator: ${formatTokens(snapshot.totals.coordinatorTokens.total)} (in ${formatTokens(snapshot.totals.coordinatorTokens.input)} · out ${formatTokens(snapshot.totals.coordinatorTokens.output)} · cache ${formatTokens(snapshot.totals.coordinatorTokens.cacheRead)})`)
  if (snapshot.totals.subagentTokens.total > 0) {
    lines.push(`  Subagents:   ${formatTokens(snapshot.totals.subagentTokens.total)} (in ${formatTokens(snapshot.totals.subagentTokens.input)} · out ${formatTokens(snapshot.totals.subagentTokens.output)} · cache ${formatTokens(snapshot.totals.subagentTokens.cacheRead)})`)
    lines.push(`  Combined:    ${formatTokens(snapshot.totals.totalTokens.total)}`)
  }
  if (snapshot.swarm) {
    lines.push("")
    lines.push(`Swarm:        ${snapshot.swarm.title}`)
    lines.push(`  Members:    ${snapshot.swarm.members.length} (${swarmStatusSummary(snapshot.swarm.members)})`)
    lines.push(`  Board:      ${snapshot.swarm.totalPosts} posts`)
  }
  if (snapshot.subagents.length > 0) {
    lines.push(`Subagents:    ${snapshot.subagents.length} total (${snapshot.subagents.filter(s => s.state === "running").length} running)`)
  }
  if (snapshot.tasks.length > 0) lines.push(`Tasks:        ${snapshot.tasks.length} background logs`)
  if (snapshot.artifacts.length > 0) lines.push(`Artifacts:    ${snapshot.artifacts.length} files`)
  return lines.join("\n")
}
