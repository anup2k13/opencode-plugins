import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Command } from "./acp"

// Names OpenCode itself manages as session/UI commands. The agent's versions are not offered.
export const RESERVED = new Set([
  "compact", "new", "models", "model", "agents", "agent", "help", "init", "review", "share",
  "unshare", "undo", "redo", "exit", "quit", "sessions", "session", "themes", "theme", "editor", "export", "details",
  "reload", "connect", "status", "mcp", "mcps", "skills", "clear", "logout", "login", "settings", "config",
  "copy", "fork", "rename", "diff", "btw", "plugins", "timeline", "terminal", "worktrees", "stats",
  "variants", "cd", "open", "pair", "debug", "update", "highlights",
])

// Commands OpenCode already owns that Antigravity also has distinct implementations for.
// Both are offered: OpenCode keeps its name, Antigravity gets the `agy-` prefix (e.g. /agy-goal, /agy-usage).
export const NATIVE = ["goal", "automation", "usage"]
export const PREFIX = "agy-"

export const WORKFLOW_COMMANDS = new Set([
  "swarm", "plan", "grill-me", "goal", "schedule", "browser", "boost", "teamwork",
  "learn", "run-workflow", "usage", "antigravity-guide", "agy-customizations",
])

// Built-in Antigravity ACP commands shown immediately before the first conversation reports its own list.
export const STARTER: Command[] = [
  { name: "swarm", description: "Run a swarm of named workers on a shared board (or /swarm board to view)", hint: "task | board" },
  { name: "plan", description: "Explore the codebase and draft a reviewable implementation plan", hint: "task" },
  { name: "grill-me", description: "Interview you one question at a time to align on a plan", hint: "task" },
  { name: "goal", description: "Keep working autonomously until the objective is verified complete", hint: "objective" },
  { name: "schedule", description: "Schedule a one-shot timer or recurring cron wakeup", hint: "when and what" },
  { name: "browser", description: "Delegate web browsing, UI checks, and screenshots to a browser subagent", hint: "task" },
  { name: "boost", description: "Run multi-agent deep reasoning on hard bugs, race conditions, and algorithms", hint: "task" },
  { name: "teamwork", description: "Start a team of agents for multi-milestone projects and deep research", hint: "goal" },
  { name: "learn", description: "Capture session corrections as reusable Antigravity rules or skills", hint: "instruction" },
  { name: "run-workflow", description: "Write and run a Python workflow script orchestrating multiple agents", hint: "task" },
  { name: "usage", description: "Show live Antigravity session token usage and account quota" },
  { name: "antigravity-guide", description: "Ask how to use or configure Google Antigravity", hint: "question" },
  { name: "agy-customizations", description: "Create, fix, or explain Antigravity rules, skills, plugins, hooks, and MCP servers", hint: "request" },
]

/** Collapses multiline or verbose skill descriptions into a clean single-line slash menu label. */
export function formatDescription(raw: string | undefined, fallback: string, max = 110): string {
  const clean = (raw ?? "").replace(/\s+/g, " ").trim()
  if (!clean) return fallback
  if (clean.length <= max) return clean
  const sentence = /^(.{12,}?[.!?])(?:\s|$)/.exec(clean)?.[1]
  if (sentence && sentence.length <= max) return sentence
  const cut = clean.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  return (space > max * 0.55 ? cut.slice(0, space) : cut).replace(/[,;:\-]+$/, "") + "…"
}

/** The name each agent command is offered under, so it never replaces a command OpenCode already has. */
export function commandNames(list: Command[], taken: Iterable<string>) {
  const used = new Set(taken)
  const own = new Set(list.map(c => c.name))
  const seen = new Set<string>()
  return list.flatMap(command => {
    if (RESERVED.has(command.name) || seen.has(command.name)) return []
    seen.add(command.name)
    const name = used.has(command.name) ? PREFIX + command.name : command.name
    // Skip a prefixed name that is taken, or that the agent also reports as a command of its own.
    if (used.has(name) || (name !== command.name && own.has(name))) return []
    used.add(name)
    return [{ name, command }]
  })
}

/** Returns true when `/swarm <args>` should open the Swarm Board UI instead of starting a new swarm turn. */
export function isSwarmBoardInvocation(args: string, hasExistingSwarm: boolean): boolean {
  const trimmed = args.trim()
  if (!trimmed) return hasExistingSwarm
  return /^(board|status|panel|ui|view|open|show)(?:\s.*)?$/i.test(trimmed)
}

function parseSkillFrontmatter(content: string): { name?: string; description?: string; disabled?: boolean } | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)
  if (!match) return undefined
  const block = match[1]!
  const lines = block.split(/\r?\n/)
  let name: string | undefined
  let description: string | undefined
  let disabled = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!kv) continue
    const key = kv[1]!
    let value = kv[2]!.trim()
    if (value === ">" || value === ">-" || value === "|" || value === "|-") {
      const parts: string[] = []
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1]!)) {
        parts.push(lines[++i]!.trim())
      }
      value = parts.join(" ")
    } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key === "name" && value) name = value
    else if (key === "description" && value) description = value
    else if (key === "disable-slash-command" && /^true$/i.test(value)) disabled = true
  }
  return { name, description, disabled }
}

function scanSkillsDir(dir: string, out: Command[], seen: Set<string>) {
  if (!existsSync(dir)) return
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const skillFile = join(dir, entry.name, "SKILL.md")
    if (!existsSync(skillFile)) continue
    try {
      const parsed = parseSkillFrontmatter(readFileSync(skillFile, "utf8"))
      if (!parsed || parsed.disabled) continue
      const name = (parsed.name ?? entry.name).trim()
      if (!/^[\w-]+$/.test(name) || seen.has(name)) continue
      seen.add(name)
      out.push({ name, description: parsed.description })
    } catch {}
  }
}

/**
 * Discovers local user, plugin, and workspace Antigravity skills so slash commands
 * are populated before the first `agy acp` session emits `available_commands_update`.
 * CLI builtin skills (`agy-customizations`, `antigravity-guide`, `run-workflow`) are
 * already included in `STARTER`; App-only builtin skills under `builtin/skills` are skipped
 * because `agy acp` does not expose them as slash commands.
 */
export function discoverLocalSkills(configDir = join(homedir(), ".gemini", "config"), cwd?: string): Command[] {
  const out: Command[] = []
  const seen = new Set<string>()
  scanSkillsDir(join(configDir, "skills"), out, seen)
  const pluginsDir = join(configDir, "plugins")
  if (existsSync(pluginsDir)) {
    try {
      for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          scanSkillsDir(join(pluginsDir, entry.name, "skills"), out, seen)
        }
      }
    } catch {}
  }
  if (cwd) {
    scanSkillsDir(join(cwd, ".agents", "skills"), out, seen)
  }
  return out
}

/** Builds the initial command list from starter commands plus any locally installed Antigravity skills. */
export function initialCommands(cwd?: string, configDir?: string): Command[] {
  const out: Command[] = [...STARTER]
  const seen = new Set(out.map(c => c.name))
  for (const skill of discoverLocalSkills(configDir, cwd)) {
    if (!seen.has(skill.name)) {
      seen.add(skill.name)
      out.push(skill)
    }
  }
  return out
}
