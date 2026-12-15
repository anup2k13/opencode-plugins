import type { ElicitationSchema, RequestPermissionRequest, ToolCallUpdate } from "@agentclientprotocol/sdk/unstable"
import { realpathSync } from "node:fs"
import { dirname, isAbsolute, relative, resolve } from "node:path"

const real = new Map<string, string>()
/** Resolves a path against the workspace, accepting the workspace's real path too (macOS /var vs /private/var). */
export function workspacePath(cwd: string, path: string) {
  const absolute = resolve(cwd, path)
  if (!real.has(cwd)) {
    try { real.set(cwd, realpathSync(cwd)) } catch { real.set(cwd, cwd) }
  }
  const root = real.get(cwd)!
  return root !== cwd && (absolute === root || absolute.startsWith(root + "/")) ? cwd + absolute.slice(root.length) : absolute
}

// Native modes the agent advertises. OpenCode's permission rules decide every request that reaches us.
export const modes = ["default", "accept-edits", "auto", "plan"] as const
export type Mode = typeof modes[number]

export function permissionMode(value: unknown): Mode {
  if (modes.includes(value as Mode)) return value as Mode
  throw new Error(`Unknown Antigravity permissionMode. Choose ${modes.join(", ")}.`)
}

/** One OpenCode permission check, in the same shape OpenCode's built-in tools use. */
export interface Check {
  action: string
  resources: string[]
  save?: string[]
}

const COMMAND_KEYS = ["CommandLine", "command_line", "commandLine", "command", "cmd"]
const PATH_KEYS = ["TargetFile", "target_file", "AbsolutePath", "absolute_path", "Path", "path", "File", "file",
  "DirectoryPath", "directory_path", "SearchPath", "search_path"]
const URL_KEYS = ["Url", "url", "URL", "uri"]
const QUERY_KEYS = ["Query", "query", "Pattern", "pattern", "SearchQuery"]
// Tools whose second word selects a subcommand, so "Allow always" saves `git status *` rather than `git *`.
const SUBCOMMANDS = new Set(["git", "npm", "pnpm", "yarn", "bun", "npx", "bunx", "cargo", "go", "docker", "kubectl",
  "gh", "brew", "pip", "pip3", "uv", "poetry", "make", "dotnet", "gradle", "mvn", "terraform", "gcloud", "aws", "az"])

function pick(input: unknown, keys: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
}

export function commandOf(call: Pick<ToolCallUpdate, "rawInput" | "rawOutput">) {
  return pick(call.rawInput, COMMAND_KEYS) ?? pick(call.rawOutput, ["commandLine", "command_line"])
}

/** Splits a shell line into simple commands so each one is matched like OpenCode's shell tool does. */
export function commands(line: string) {
  const parts: string[] = []
  let current = ""
  let quote: string | undefined
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = undefined
      else if (c === "\\" && quote === '"') current += c + (line[++i] ?? "")
      current += c === "\\" && quote === '"' ? "" : c
      continue
    }
    if (c === "'" || c === '"') { quote = c; current += c; continue }
    if (c === "\\") { current += c + (line[++i] ?? ""); continue }
    const two = line.slice(i, i + 2)
    if (two === "&&" || two === "||") { parts.push(current); current = ""; i++; continue }
    if (c === ";" || c === "|" || c === "\n") { parts.push(current); current = ""; continue }
    current += c
  }
  parts.push(current)
  return parts.map(p => p.trim()).filter(Boolean)
}

export function pattern(command: string) {
  const words = command.split(/\s+/).filter(w => !/^\w+=/.test(w))
  const [head, next] = words
  if (!head) return command
  return SUBCOMMANDS.has(head) && next && /^[a-z][\w:.-]*$/.test(next) ? `${head} ${next} *` : `${head} *`
}

function paths(call: ToolCallUpdate) {
  const found = (call.locations ?? []).map(l => l.path).filter(Boolean)
  const direct = pick(call.rawInput, PATH_KEYS)
  if (direct) found.push(direct)
  return [...new Set(found)]
}

function inside(cwd: string, path: string) {
  const local = relative(cwd, path)
  return !local.startsWith("..") && !isAbsolute(local)
}

/** Maps an Antigravity tool request to the permission checks OpenCode would run for its own tools. */
export function checks(call: ToolCallUpdate, cwd: string): Check[] {
  const command = commandOf(call)
  const kind = call.kind ?? (command ? "execute" : undefined)
  const absolute = paths(call).map(p => workspacePath(cwd, p))
  const external = absolute.filter(p => !inside(cwd, p))
  const outside: Check[] = external.length
    ? [{ action: "external_directory", resources: [...new Set(external.map(p => `${dirname(p)}/*`))] }] : []
  const shown = absolute.map(p => inside(cwd, p) ? relative(cwd, p) || "." : p)
  if (kind === "execute" && command) {
    const list = commands(command)
    return [...outside, { action: "shell", resources: list, save: [...new Set(list.map(pattern))] }]
  }
  if ((kind === "edit" || kind === "delete" || kind === "move") && shown.length) {
    return [...outside, { action: "edit", resources: shown, save: shown }]
  }
  if (kind === "read" && shown.length) return [...outside, { action: "read", resources: shown, save: shown }]
  const url = pick(call.rawInput, URL_KEYS)
  if (kind === "fetch" && url) {
    const site = URL.canParse(url) ? `${new URL(url).origin}/*` : url
    return [{ action: "webfetch", resources: [url], save: [site] }]
  }
  const query = pick(call.rawInput, QUERY_KEYS)
  if (kind === "search" && query) return [...outside, { action: "grep", resources: [query], save: ["*"] }]
  const title = (call.title || call.kind || "tool").replace(/\s+/g, " ").trim()
  return [...outside, { action: "antigravity", resources: [title], save: [title] }]
}

const plain = (text: string) => text.replace(/\s+/g, " ").trim()

/** Formats an agent question for the transcript. The person answers in their next message. */
export function questionText(title: string, choices: string[]) {
  const lines = [`**${plain(title) || "Antigravity has a question"}**`]
  if (choices.length) lines.push("", ...choices.map((c, i) => `${i + 1}. ${plain(c)}`))
  lines.push("", choices.length ? "_Reply with your choice to continue._" : "_Reply to continue._")
  return lines.join("\n")
}

export function permissionQuestion(request: RequestPermissionRequest) {
  return questionText(request.toolCall.title || "Antigravity has a question",
    request.options.map(o => o.name || o.optionId).filter(Boolean))
}

type Choices = { enum?: string[]; enumNames?: string[]; oneOf?: { const: string; title?: string }[] }
function labels(schema: Choices | undefined) {
  return schema?.oneOf?.map(o => o.title || o.const) ??
    schema?.enum?.map((value, i) => schema.enumNames?.[i] || value) ?? []
}

export function elicitationText(message: string, schema: ElicitationSchema) {
  const props = Object.entries(schema.properties ?? {})
  if (props.length <= 1) {
    const prop = props[0]?.[1] as (Choices & { items?: Choices; title?: string }) | undefined
    return questionText(message || String(prop?.title ?? ""), labels(prop?.items ?? prop))
  }
  const lines = [`**${plain(message) || "Antigravity needs a few details"}**`, ""]
  for (const [key, value] of props) {
    const prop = value as Choices & { items?: Choices; title?: string; description?: string }
    const options = labels(prop.items ?? prop)
    const label = plain(String(prop.title || prop.description || key))
    lines.push(`- ${label}${options.length ? `: ${options.join(" / ")}` : ""}`)
  }
  lines.push("", "_Reply with your answers to continue._")
  return lines.join("\n")
}
