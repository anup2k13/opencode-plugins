import {
  client, ndJsonStream, type ContentBlock, type RequestPermissionRequest, type NewSessionResponse,
  type PromptResponse, type ElicitationSchema, type SessionUpdate, type McpServer, type InitializeResponse,
} from "./vendor/acp-sdk.js"
import { workspacePath, type Mode } from "./permissions"
import { relative } from "node:path"
import { describeError } from "./errors"
import { splitEffort } from "./models"

/** How OpenCode answered a tool request. `stop` ends the turn, like rejecting a built-in tool. */
export type Decision = { allow: true } | { allow: false; stop?: boolean; feedback?: string }

export interface Turn {
  binary: string
  cwd: string
  previous?: string
  model: string
  /** Bare family ID when `model` came from a grouped effort-tiered family (e.g. `gemini-helium` for `gemini-helium-xhigh`). */
  modelFamily?: string
  mode: Mode
  compact?: boolean
  effort?: string
  authMethod?: string
  systemAppend?: string
  mcpServers?: McpServer[]
  clientVersion?: string
  prompt: ContentBlock[]
  recover?(): ContentBlock[]
  signal: AbortSignal
  remember(id: string): Promise<void>
  approve(request: RequestPermissionRequest): Promise<Decision | undefined>
  /** The agent asked the person something. The text is shown and the turn ends; the reply is the next message. */
  question?(text: string): void
  questionText?: { permission(request: RequestPermissionRequest): string; form(message: string, schema: ElicitationSchema): string }
  write(text: string): void
  activity?(text: string): void
  finish?(reason: "length" | "content_filter"): void
  commands?(list: Command[]): void
  context?(used: number, size: number): void
  title?(title: string): void
  account?(info: { tier?: string }): void
  onSession?(id: string): void
  onTool?(info: { toolCallId: string; title?: string; kind?: string; status?: string }): void
}

export interface Command { name: string; description?: string; hint?: string }

function spawnAgent(turn: Turn) {
  try {
    return Bun.spawn([turn.binary, "acp"], {
      cwd: turn.cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore",
      // Updates are applied outside a conversation; an in-place update must not race a running turn.
      env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "1" },
    })
  } catch (cause) {
    throw new Error("Antigravity isn't installed on this computer, or the plugin's `binary` option is wrong. " +
      "Install it from https://antigravity.google/download and try again.", { cause })
  }
}

const COMMAND_KEYS = ["CommandLine", "command_line", "commandLine", "command"]
const PATH_KEYS = ["TargetFile", "target_file", "AbsolutePath", "absolute_path", "Path", "File", "DirectoryPath"]
function field(input: unknown, keys: string[]) {
  if (!input || typeof input !== "object") return
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
}

function unquote(value: string) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed = JSON.parse(value)
      if (typeof parsed === "string") return parsed.trim()
    } catch {}
  }
  return value
}

function rawField(input: unknown, ...keys: string[]) {
  const value = field(input, keys)
  return value ? unquote(value) : undefined
}

function describeOrchestration(title: string | null | undefined, input: unknown): string | undefined {
  if (!input || typeof input !== "object") return
  const rec = input as Record<string, unknown>
  const normalized = (title ?? "").toLowerCase().trim()
  if (normalized === "run swarm" || normalized === "swarm") {
    const action = rawField(rec, "action")
    if (!action) return
    const name = rawField(rec, "name")
    const model = rawField(rec, "model")
    const ws = rawField(rec, "workspace")
    const swarmTitle = rawField(rec, "title")
    if (action === "title" && swarmTitle) return `Swarm title: ${swarmTitle}`
    if (action === "add") {
      const n = typeof rec.n === "number" && rec.n > 1 ? ` ×${rec.n}` : ""
      const tasks = Array.isArray(rec.tasks) && rec.tasks.length > 0 ? ` [${rec.tasks.length} tasks]` : ""
      const details = [model, ws && ws !== "inherit" ? ws : undefined].filter(Boolean).join(", ")
      return `Swarm add ${name ? `@${name}` : "worker"}${n}${tasks}${details ? ` (${details})` : ""}`
    }
    if (action === "kill" && name) return `Swarm kill @${name}`
    if (action === "model") return `Swarm model ${name ? `@${name}` : "coordinator"}${model ? ` → ${model}` : ""}`
    return `Swarm ${action}`
  }
  if (normalized === "run post_message" || normalized === "post_message") {
    const body = rawField(rec, "text", "message")
    return body ? `Board post: ${body}` : "Board post"
  }
  if (normalized === "run invoke_subagent" || normalized === "invoke_subagent") {
    const role = rawField(rec, "Role", "role")
    const typeName = rawField(rec, "TypeName", "typeName")
    const model = rawField(rec, "Model", "model")
    const label = [typeName, role].filter(Boolean).join(" · ") || "worker"
    return `Subagent ${label}${model && model !== "inherit" ? ` (${model})` : ""}`
  }
  if (normalized === "run manage_subagents" || normalized === "manage_subagents") {
    const action = rawField(rec, "Action", "action")
    return action ? `Subagents ${action}` : "Manage subagents"
  }
  if (normalized === "run define_subagent" || normalized === "define_subagent") {
    const name = rawField(rec, "Name", "name")
    return name ? `Define subagent ${name}` : "Define subagent"
  }
  if (normalized === "run send_message" || normalized === "send_message") {
    const msg = rawField(rec, "Message", "message")
    return msg ? `Message subagent: ${msg}` : "Message subagent"
  }
  if (normalized === "run schedule" || normalized === "schedule") {
    const cron = rawField(rec, "CronExpression", "cronExpression")
    const seconds = rec.DurationSeconds ?? rec.durationSeconds
    const prompt = rawField(rec, "Prompt", "prompt")
    const when = cron ? `cron ${cron}` : seconds != null ? `${seconds}s timer` : "schedule"
    return prompt ? `Schedule (${when}): ${prompt}` : `Schedule (${when})`
  }
  if (normalized === "run run_workflow" || normalized === "run_workflow") {
    const desc = rawField(rec, "Description", "description", "ScriptPath", "scriptPath")
    return desc ? `Workflow: ${desc}` : "Run workflow"
  }
  if (normalized === "run update_steps" || normalized === "update_steps") {
    const steps = Array.isArray(rec.steps) ? rec.steps : undefined
    if (steps) {
      const done = steps.filter(s => s && typeof s === "object" && (s as { status?: string }).status === "done").length
      return `Checklist (${done}/${steps.length} done)`
    }
    return "Update checklist"
  }
}

/** A short, path-relative description of a tool call, in the voice of OpenCode's own tool rows. */
export function describeTool(u: { title?: string | null; kind?: string | null; rawInput?: unknown; locations?: { path: string }[] | null }, cwd: string) {
  const local = (path: string) => {
    const rel = relative(cwd, workspacePath(cwd, path))
    return rel.startsWith("..") ? path : rel || "."
  }
  const orchestration = describeOrchestration(u.title, u.rawInput)
  const command = field(u.rawInput, COMMAND_KEYS)
  const path = u.locations?.[0]?.path ?? field(u.rawInput, PATH_KEYS)
  let text: string
  if (orchestration) text = orchestration
  else if (command) text = `$ ${command}`
  else if (path && (u.kind === "read" || u.kind === "edit" || u.kind === "delete" || u.kind === "move")) {
    text = `${{ read: "Read", edit: "Edit", delete: "Delete", move: "Move" }[u.kind]} ${local(path)}`
  } else if (/^Run [a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(u.title ?? "")) {
    // Internal tool names such as "Run ask_question" read as "Ask question".
    const words = u.title!.slice(4).split("_").join(" ")
    text = words[0].toUpperCase() + words.slice(1)
  } else text = (u.title || u.kind || "Tool").replace(/(?:\.\.\/)+[^\s]+|\/[^\s]+/g, p => p.startsWith("/") || p.startsWith("..") ? local(p) : p)
  text = text.replace(/\s+/g, " ").trim()
  return text.length > 160 ? text.slice(0, 157) + "…" : text
}

function render(turn: Turn) {
  const tools = new Map<string, string>()
  const reported = new Set<string>()
  let wroteText = false
  let separate = false
  let plan = ""
  return (u: SessionUpdate) => {
    if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text" && u.content.text) {
      turn.write((separate ? "\n\n" : "") + u.content.text)
      wroteText = true
      separate = false
    } else if (u.sessionUpdate === "agent_thought_chunk" && u.content.type === "text") {
      turn.activity?.(u.content.text)
    } else if (u.sessionUpdate === "plan") {
      const next = u.entries.map(e => `- [${e.status === "completed" ? "x" : " "}] ${e.content}`).join("\n")
      if (next && next !== plan) turn.activity?.(`\n${next}\n`)
      plan = next
    } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
      if (!tools.has(u.toolCallId) && u.toolCallId.startsWith("interaction_")) return
      const title = tools.get(u.toolCallId) ?? describeTool(u, turn.cwd)
      if (!tools.has(u.toolCallId)) {
        tools.set(u.toolCallId, title)
        separate = wroteText
        turn.activity?.(`\n${title}\n`)
      }
      turn.onTool?.({ toolCallId: u.toolCallId, title, kind: u.kind ?? undefined, status: u.status ?? undefined })
      if (u.status === "failed" && !reported.has(u.toolCallId)) {
        reported.add(u.toolCallId)
        turn.activity?.(`\n${title} — failed\n`)
      }
      for (const part of u.content ?? []) {
        if (part.type === "diff" && !reported.has(`${u.toolCallId}:${part.path}`)) {
          reported.add(`${u.toolCallId}:${part.path}`)
          const before = part.oldText?.split("\n").length ?? 0
          const local = relative(turn.cwd, workspacePath(turn.cwd, part.path))
          turn.activity?.(`\n${local.startsWith("..") ? part.path : local} · ${before} → ${part.newText.split("\n").length} lines\n`)
        }
      }
    } else if (u.sessionUpdate === "usage_update") {
      turn.context?.(u.used, u.size)
    } else if (u.sessionUpdate === "session_info_update" && u.title) {
      turn.title?.(u.title)
    }
  }
}

/** Combines token usage across a steered turn so earlier prompt steps are never discarded. */
export function sumUsage(a: PromptResponse["usage"], b: PromptResponse["usage"]): PromptResponse["usage"] {
  if (!a) return b
  if (!b) return a
  const add = (x?: number | null, y?: number | null) =>
    x == null && y == null ? undefined : (x ?? 0) + (y ?? 0)
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    cachedReadTokens: add(a.cachedReadTokens, b.cachedReadTokens),
    cachedWriteTokens: add(a.cachedWriteTokens, b.cachedWriteTokens),
    thoughtTokens: add(a.thoughtTokens, b.thoughtTokens),
  }
}

function compatible(init: InitializeResponse) {
  if (init.protocolVersion !== 1) {
    throw new Error("This version of Antigravity isn't supported yet. Update the antigravity-login plugin.")
  }
  const v = /(\d+)\.(\d+)\.(\d+)/.exec(init.agentInfo?.version ?? "")
  if (v && (+v[1] < 1 || (+v[1] === 1 && (+v[2] < 5 || (+v[2] === 5 && +v[3] < 1))))) {
    throw new Error("Antigravity 1.5.1 or newer is required. Run `agy update` in a terminal, then try again.")
  }
}

function start(first: Turn) {
  const child = spawnAgent(first)
  const output = new WritableStream<Uint8Array>({
    async write(data) {
      child.stdin.write(data)
      await child.stdin.flush()
    },
  })
  let sessionId: string | undefined
  let active: Turn | undefined
  let update: ReturnType<typeof render> | undefined
  let commands: Command[] | undefined
  let available: NewSessionResponse["modes"]
  let ready: Promise<void> | undefined
  let recovering = false
  let originalModel: string | undefined
  let originalEffort: string | undefined
  let previousEffort: string | undefined
  let listedModels = new Set<string>()
  let configModel: string | undefined
  let hasThoughtLevel: boolean | undefined
  let thoughtConfigId: string | undefined
  const defaultEffortByModel = new Map<string, string>()
  let steering: Promise<PromptResponse> | undefined
  let stopping = false
  let idle: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let waiting = 0
  let tier: string | undefined
  // A prompt can outlive one OpenCode step: when the person sends a message mid-turn, the current step ends and
  // the next step re-attaches to the same prompt, so the message lands where it was sent.
  let inflight: { done: boolean; result: Promise<PromptResponse> } | undefined
  let handoff: PromiseWithResolvers<void> | undefined
  let detached: { buffer: SessionUpdate[]; attached: PromiseWithResolvers<Turn | undefined>; timer: ReturnType<typeof setTimeout> } | undefined
  const commandList = Promise.withResolvers<void>()
  /** The turn that should handle a request, waiting briefly for the next step after a hand-off. */
  async function current() {
    if (active) return active
    if (detached) return detached.attached.promise
  }
  function touch() {
    clearTimeout(watchdog)
    if (!waiting && active) watchdog = setTimeout(() => close(new Error("Antigravity stopped responding for 15 minutes, so the turn was ended. Send your message again to continue.")), 900_000)
  }
  async function review<T>(fn: () => Promise<T>) {
    waiting++
    touch()
    try { return await fn() } finally { waiting--; touch() }
  }
  /** Ends the running prompt without an error, keeping what was already written. */
  function stop() {
    if (!active || stopping) return
    stopping = true
    void agent.notify("session/cancel", { sessionId }).catch(() => {})
  }
  const app = client()
  app.onNotification("session/update", ({ params }) => {
    if (sessionId && params.sessionId !== sessionId) return
    const u = params.update
    if (u.sessionUpdate === "available_commands_update") {
      commands = u.availableCommands.map(c => ({
        name: c.name, description: c.description || undefined,
        hint: c.input && "hint" in c.input ? c.input.hint || undefined : undefined,
      }))
      commandList.resolve()
    } else if (u.sessionUpdate === "config_option_update") {
      observeConfigOptions(u.configOptions)
    }
    if (!active && detached) return void detached.buffer.push(u)
    if (!active || active.signal.aborted) return
    touch()
    update?.(u)
  })
  app.onRequest("session/request_permission", async ({ params }) => {
    const turn = await current()
    if (!turn || params.sessionId !== sessionId || turn.signal.aborted || stopping) return { outcome: { outcome: "cancelled" } }
    if (params.toolCall.toolCallId.startsWith("interaction_")) {
      // OpenCode has no reliable in-turn picker, so the question goes to the transcript.
      turn.question?.(turn.questionText?.permission(params) ?? params.toolCall.title ?? "")
      stop()
      return { outcome: { outcome: "cancelled" } }
    }
    const decision = await review(() => turn.approve(params)).catch(() => undefined)
    const find = (...kinds: string[]) => kinds.map(k => params.options.find(o => o.kind === k)).find(Boolean)
    if (active === turn && !turn.signal.aborted && decision?.allow) {
      // OpenCode remembers "Always allow"; the agent's own profile is never changed.
      const allow = find("allow_once", "allow_always")
      if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } }
    }
    const reject = find("reject_once", "reject_always")
    if (active === turn && decision && !decision.allow) {
      if (decision.stop) stop()
      else if (decision.feedback) void steer(decision.feedback, false).catch(() => {})
    }
    return reject && active === turn ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } }
  })
  app.onRequest("elicitation/create", async ({ params }) => {
    const turn = await current()
    if (turn && !turn.signal.aborted && !stopping && (!("sessionId" in params) || params.sessionId === sessionId)) {
      const message = String(params.message ?? "")
      turn.question?.(params.mode === "form" && turn.questionText
        ? turn.questionText.form(message, params.requestedSchema as ElicitationSchema) : message)
      stop()
    }
    return { action: "cancel" }
  })
  const connection = app.connect(ndJsonStream(output, child.stdout))
  const { agent } = connection
  let closed = false
  function close(error?: Error) {
    if (closed) return
    closed = true
    clearTimeout(idle)
    clearTimeout(watchdog)
    connection.close(error)
    const kill = setTimeout(() => child.kill("SIGKILL"), 2000)
    void child.exited.finally(() => clearTimeout(kill))
    void Promise.resolve(child.stdin.end()).catch(() => {})
  }
  void connection.closed.then(() => close())
  function observeConfigOptions(configOptions?: NewSessionResponse["configOptions"], authoritative = false) {
    if (!configOptions) return
    const model = configOptions.find(o => o.type === "select" && (o.id === "model" || o.category === "model"))
    if (model?.type === "select") {
      listedModels = new Set(model.options.flatMap(entry => "value" in entry ? [entry.value] : entry.options.map(e => e.value)))
      if (model.currentValue) configModel = model.currentValue
    }
    const effort = configOptions.find(o => o.type === "select" && (o.category === "thought_level" || o.id === "thought_level"))
    if (effort?.type === "select") {
      hasThoughtLevel = true
      thoughtConfigId = effort.id
      if (authoritative) {
        originalEffort = effort.currentValue
        if (configModel) defaultEffortByModel.set(configModel, effort.currentValue)
      }
    } else if (configOptions.length > 0) {
      hasThoughtLevel = false
    }
  }
  function defaults(
    state?: NewSessionResponse & { models?: { currentModelId?: string; availableModels?: { modelId: string }[] } },
    authoritative = true,
  ) {
    available = state?.modes ?? available
    if (state?.models?.availableModels?.length) {
      for (const m of state.models.availableModels) listedModels.add(m.modelId)
    }
    observeConfigOptions(state?.configOptions, authoritative)
    const model = state?.configOptions?.find(o => o.type === "select" && (o.id === "model" || o.category === "model"))
    originalModel = state?.models?.currentModelId ?? (model?.type === "select" ? model.currentValue : undefined) ?? originalModel
    if (authoritative && originalModel && originalEffort && !defaultEffortByModel.has(originalModel)) {
      defaultEffortByModel.set(originalModel, originalEffort)
    }
    const meta = state?._meta?.antigravity as { tier?: { name?: string } } | undefined
    if (meta?.tier?.name) tier = meta.tier.name
  }
  async function initialize(turn: Turn) {
    const init = await agent.request<InitializeResponse>("initialize", {
      protocolVersion: 1, clientCapabilities: {},
      clientInfo: { name: "opencode", title: "OpenCode", version: turn.clientVersion ?? "0" },
    })
    compatible(init)
    const methodId = turn.authMethod ?? "oauth-personal"
    try {
      await agent.request("authenticate", { methodId })
    } catch (cause) {
      throw new Error(methodId === "oauth-personal"
        ? "You're not signed in to Google Antigravity. Run `agy login` in a terminal, then send your message again."
        : `Antigravity couldn't sign in with ${methodId}. Check the credentials for that sign-in method.`, { cause })
    }
    const workspace = { cwd: turn.cwd, mcpServers: turn.mcpServers ?? [] }
    if (turn.previous) {
      sessionId = turn.previous
      try {
        const resumed = await agent.request<NewSessionResponse>("session/resume", { ...workspace, sessionId })
        defaults(resumed, false)
        turn.onSession?.(sessionId)
      } catch (error) {
        // Only a definitive missing thread can trigger recovery. Never retry a submitted prompt.
        if ((error as { code?: number }).code !== -32002 || !turn.recover || turn.compact) throw error
        sessionId = undefined
        recovering = true
      }
    }
    if (!sessionId) {
      const ext = init.agentCapabilities?._meta?.antigravity as { systemPrompt?: { append?: boolean } } | undefined
      const _meta = turn.systemAppend && ext?.systemPrompt?.append
        ? { antigravity: { systemPrompt: { append: turn.systemAppend } } } : undefined
      const created = await agent.request<NewSessionResponse>("session/new", { ...workspace, _meta })
      sessionId = created.sessionId
      defaults(created)
      turn.onSession?.(sessionId)
      await turn.remember(sessionId)
    }
  }
  async function run(turn: Turn) {
    clearTimeout(idle)
    let grace: ReturnType<typeof setTimeout> | undefined
    const abort = () => {
      if (!active) return close(turn.signal.reason)
      void agent.notify("session/cancel", { sessionId }).catch(() => {})
      grace = setTimeout(() => close(turn.signal.reason), 2000)
    }
    turn.signal.addEventListener("abort", abort, { once: true })
    const startup = setTimeout(() => close(new Error("Antigravity took more than a minute to start. Check your connection and sign-in (`agy login`), then try again.")), 60_000)
    try {
      ready ??= initialize(turn)
      await ready
      if (!sessionId) throw new Error("Antigravity didn't start a conversation. Try again.")
      if (tier) turn.account?.({ tier })
      const modeId = available?.availableModes.some(m => m.id === turn.mode) === false ? "default" : turn.mode
      await agent.request("session/set_mode", { sessionId, modeId })
      const modelId = turn.model === "default"
        ? originalModel
        : listedModels.size > 0 && !listedModels.has(turn.model) && turn.modelFamily && listedModels.has(turn.modelFamily)
          ? turn.modelFamily
          : turn.model
      if (modelId) {
        const res = await agent.request<{ configOptions?: NewSessionResponse["configOptions"] }>("session/set_model", { sessionId, modelId })
        observeConfigOptions(res?.configOptions)
      }
      const fallbackEffort =
        (modelId ? defaultEffortByModel.get(modelId) : undefined) ??
        splitEffort(turn.model).effort ??
        (modelId === originalModel ? originalEffort : undefined)
      const effort = turn.effort ?? (previousEffort ? fallbackEffort : undefined)
      const modelEncodesEffort = !!modelId && !!effort && splitEffort(modelId).effort === effort
      const confirmedNoThoughtLevel = hasThoughtLevel === false && (configModel === modelId || modelEncodesEffort)
      if (effort && !confirmedNoThoughtLevel) {
        await agent.request("session/set_config_option", { sessionId, configId: thoughtConfigId ?? "thought_level", value: effort })
      }
      previousEffort = turn.effort
      if (turn.compact && !commands) await Promise.race([commandList.promise, Bun.sleep(2000)])
      if (commands) turn.commands?.(commands)
      if (turn.compact && !commands?.some(c => c.name === "compact")) return
      clearTimeout(startup)
      turn.signal.throwIfAborted()
      active = turn
      stopping = false
      update = render(turn)
      touch()
      if (detached) {
        // Pick up what the agent did between the two steps.
        const { buffer, attached, timer } = detached
        detached = undefined
        clearTimeout(timer)
        for (const u of buffer) update(u)
        attached.resolve(turn)
      }
      if (inflight && !inflight.done) {
        // The new message joins the running prompt as guidance.
        steering = agent.request<PromptResponse>("session/prompt", { sessionId, prompt: turn.prompt })
        void steering.catch(() => {})
      } else {
        const prompt = turn.compact ? [{ type: "text" as const, text: "/compact" }] : recovering ? turn.recover!() : turn.prompt
        if (recovering) turn.write("_The earlier Antigravity conversation wasn't available, so it continues from this transcript._\n\n")
        recovering = false
        const first = agent.request<PromptResponse>("session/prompt", { sessionId, prompt })
        const entry = { done: false, result: (async () => {
          let result = await first
          while (steering) {
            const next = steering
            steering = undefined
            const followup = await next
            const usage = sumUsage(result.usage, followup.usage)
            if (result.stopReason === "cancelled" || followup.stopReason !== "cancelled") result = { ...followup, usage }
            else result = { ...result, usage }
          }
          return result
        })().finally(() => { entry.done = true }) }
        inflight = entry
      }
      handoff = Promise.withResolvers<void>()
      const outcome = await Promise.race([inflight!.result.then(result => ({ result })), handoff.promise.then(() => undefined)])
      if (!outcome) {
        // End this step; the agent keeps working until the next step attaches.
        const attached = Promise.withResolvers<Turn | undefined>()
        detached = { buffer: [], attached, timer: setTimeout(() => {
          detached = undefined
          attached.resolve(undefined)
          void agent.notify("session/cancel", { sessionId }).catch(() => {})
        }, 120_000) }
        return undefined
      }
      inflight = undefined
      const { result } = outcome
      if (commands) turn.commands?.(commands)
      if (result.stopReason === "max_tokens" || result.stopReason === "max_turn_requests") turn.finish?.("length")
      else if (result.stopReason === "refusal") turn.finish?.("content_filter")
      else if (result.stopReason === "cancelled" && stopping && !turn.signal.aborted) return result.usage
      else if (result.stopReason !== "end_turn") throw new Error(`Antigravity stopped (${result.stopReason}).`)
      return result.usage
    } catch (error) {
      inflight = undefined
      close()
      throw describeError(error)
    } finally {
      active = undefined
      handoff = undefined
      if (!detached) steering = undefined
      update = undefined
      stopping = false
      clearTimeout(startup)
      clearTimeout(grace)
      clearTimeout(watchdog)
      turn.signal.removeEventListener("abort", abort)
      if (!closed && !detached) idle = setTimeout(close, 30 * 60_000)
    }
  }
  /** Ends the current OpenCode step so a message sent mid-turn becomes the next step. */
  function release() {
    if (!active || !handoff || active.compact || active.signal.aborted || stopping || waiting || steering || inflight?.done !== false) return false
    handoff.resolve()
    return true
  }
  async function steer(text: string, show = true) {
    if (!text || !sessionId || !active || active.compact || active.signal.aborted || stopping) throw new Error("Antigravity isn't working on anything right now.")
    if (steering) throw new Error("Guidance was already sent for this turn.")
    steering = agent.request<PromptResponse>("session/prompt", { sessionId, prompt: [{ type: "text", text }] })
    void steering.catch(() => {})
    if (show) active.activity?.(`\n↳ ${text.replace(/\s+/g, " ").slice(0, 160)}\n`)
  }
  return {
    run, close, steer, release, closed: connection.closed,
    busy: () => !!active && !active.compact && !active.signal.aborted && !stopping && !steering,
    matches: (turn: Turn) => !closed && sessionId === turn.previous,
  }
}

// A location owns a pool. Never share an agent process across OpenCode threads.
export class Sessions {
  private sessions = new Map<string, ReturnType<typeof start>>()
  private running = new Set<string>()

  async run(key: string, turn: Turn) {
    turn.signal.throwIfAborted()
    if (this.running.has(key)) throw new Error("Antigravity is already working in this session.")
    this.running.add(key)
    try {
      let session = this.sessions.get(key)
      if (!session?.matches(turn)) {
        session?.close()
        session = start(turn)
        this.sessions.set(key, session)
        void session.closed.then(() => {
          if (this.sessions.get(key) === session) this.sessions.delete(key)
        })
      }
      return await session.run(turn)
    } finally {
      this.running.delete(key)
    }
  }

  /** True while a turn is running for this session key (including waiting on approvals or steering). */
  active(key: string) {
    return this.running.has(key)
  }

  /** True while a prompt can still take guidance. */
  busy(key: string) {
    return this.running.has(key) && !!this.sessions.get(key)?.busy()
  }

  /** Ends the running step so the person's new message is delivered into the same agent turn. */
  release(key: string) {
    return this.running.has(key) && !!this.sessions.get(key)?.release()
  }

  async steer(key: string, text: string) {
    const session = this.sessions.get(key)
    if (!session) throw new Error("Antigravity isn't working on anything right now.")
    await session.steer(text)
  }

  closeIdle(key: string) {
    if (!this.running.has(key)) this.sessions.get(key)?.close()
  }

  close() {
    for (const session of this.sessions.values()) session.close()
  }
}

export async function runTurn(turn: Turn) {
  const sessions = new Sessions()
  try { return await sessions.run("single", turn) } finally { sessions.close() }
}
