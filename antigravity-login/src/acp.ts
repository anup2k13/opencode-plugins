import {
  client, ndJsonStream, type ContentBlock, type RequestPermissionRequest, type NewSessionResponse,
  type PromptResponse, type ElicitationSchema, type CreateElicitationResponse, type SessionUpdate,
  type McpServer, type InitializeResponse,
} from "@agentclientprotocol/sdk/unstable"
import type { Mode } from "./permissions"
import { relative, resolve } from "node:path"

export interface Turn {
  binary: string
  cwd: string
  previous?: string
  model: string
  mode: Mode
  compact?: boolean
  effort?: string
  authMethod?: string
  systemAppend?: string
  mcpServers?: McpServer[]
  prompt: ContentBlock[]
  recover?(): ContentBlock[]
  signal: AbortSignal
  remember(id: string): Promise<void>
  approve(request: RequestPermissionRequest): Promise<string | undefined>
  ask?(title: string, schema: ElicitationSchema): Promise<CreateElicitationResponse>
  write(text: string): void
  activity?(text: string): void
  finish?(reason: "length" | "content_filter"): void
  commands?(names: string[]): void
}

function spawnAgent(turn: Turn) {
  try {
    const args = [turn.binary, "acp"]
    if (turn.mode === "turbo") args.push("--dangerously-skip-permissions")
    return Bun.spawn(args, { cwd: turn.cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore" })
  } catch (cause) {
    throw new Error(`Cannot start ${turn.binary} acp. Install Antigravity CLI or set the plugin's binary option.`, { cause })
  }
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
      const title = (u.title || tools.get(u.toolCallId) || u.kind || "Tool")
        .replace(/(?:\.\.\/)+[^\s]+/g, path => {
          const local = relative(turn.cwd, resolve(turn.cwd, path))
          return local.startsWith("..") ? path : local
        }).replaceAll(turn.cwd + "/", "")
        .replace(/\s+/g, " ").trim().slice(0, 180)
      if (!tools.has(u.toolCallId)) {
        tools.set(u.toolCallId, title)
        separate = wroteText
        turn.activity?.(`\n${title}\n`)
      }
      if (u.status === "failed" && !reported.has(u.toolCallId)) {
        reported.add(u.toolCallId)
        turn.activity?.(`\n${title} failed\n`)
      }
      for (const part of u.content ?? []) {
        if (part.type === "diff" && !reported.has(`${u.toolCallId}:${part.path}`)) {
          reported.add(`${u.toolCallId}:${part.path}`)
          const before = part.oldText?.split("\n").length ?? 0
          turn.activity?.(`\n${part.path} · ${before} → ${part.newText.split("\n").length} lines\n`)
        }
      }
    }
  }
}

function compatible(init: InitializeResponse) {
  if (init.protocolVersion !== 1) throw new Error(`Unsupported Antigravity ACP protocol ${init.protocolVersion}. Expected v1.`)
  const v = /(\d+)\.(\d+)\.(\d+)/.exec(init.agentInfo?.version ?? "")
  if (v && (+v[1] < 1 || (+v[1] === 1 && (+v[2] < 5 || (+v[2] === 5 && +v[3] < 1))))) {
    throw new Error("Antigravity CLI 1.5.1 or newer is required. Run agy update.")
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
  let commands: string[] | undefined
  let available: NewSessionResponse["modes"]
  let ready: Promise<void> | undefined
  let recovering = false
  let originalModel: string | undefined
  let originalEffort: string | undefined
  let previousEffort: string | undefined
  let steering: Promise<PromptResponse> | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let waiting = 0
  const commandList = Promise.withResolvers<void>()
  function touch() {
    clearTimeout(watchdog)
    if (!waiting && active) watchdog = setTimeout(() => close(new Error("Antigravity was inactive for 15 minutes.")), 900_000)
  }
  async function review<T>(fn: () => Promise<T>) {
    waiting++
    touch()
    try { return await fn() } finally { waiting--; touch() }
  }
  const app = client()
  app.onNotification("session/update", ({ params }) => {
    if (sessionId && params.sessionId !== sessionId) return
    const u = params.update
    if (u.sessionUpdate === "available_commands_update") {
      commands = u.availableCommands.map(c => c.name)
      commandList.resolve()
    }
    if (!active || active.signal.aborted) return
    touch()
    update?.(u)
  })
  app.onRequest("session/request_permission", async ({ params }) => {
    const turn = active
    const question = params.toolCall.toolCallId.startsWith("interaction_")
    if (turn && params.sessionId === sessionId && !turn.signal.aborted && (turn.mode !== "plan" || question)) {
      const optionId = await review(() => turn.approve(params)).catch(() => undefined)
      if (active === turn && optionId && params.options.some(o => o.optionId === optionId) && !turn.signal.aborted) {
        return { outcome: { outcome: "selected", optionId } }
      }
    }
    if (turn && active === turn && params.sessionId === sessionId && !turn.signal.aborted && !question) {
      const deny = params.options.find(o => o.kind === "reject_once")
      if (deny) return { outcome: { outcome: "selected", optionId: deny.optionId } }
    }
    return { outcome: { outcome: "cancelled" } }
  })
  app.onRequest("elicitation/create", async ({ params }) => {
    const turn = active
    if (params.mode !== "form" || !turn?.ask || turn.signal.aborted || ("sessionId" in params && params.sessionId !== sessionId)) {
      return { action: "cancel" }
    }
    return await review(() => turn.ask!(params.message, params.requestedSchema as ElicitationSchema)).catch(() => ({ action: "cancel" }))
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
  function defaults(state?: NewSessionResponse & { models?: { currentModelId?: string } }) {
    available = state?.modes
    const model = state?.configOptions?.find(o => o.id === "model")
    originalModel = state?.models?.currentModelId ?? (model?.type === "select" ? model.currentValue : undefined)
    const effort = state?.configOptions?.find(o => o.id === "thought_level")
    if (effort?.type === "select") originalEffort = effort.currentValue
  }
  async function initialize(turn: Turn) {
    const init = await agent.request<InitializeResponse>("initialize", {
      protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } },
      clientInfo: { name: "opencode", version: "2.5.1" },
    })
    compatible(init)
    const methodId = turn.authMethod ?? "oauth-personal"
    try {
      await agent.request("authenticate", { methodId })
    } catch (cause) {
      throw new Error(`Antigravity authentication failed (${methodId}). Check agy login and your account settings.`, { cause })
    }
    const workspace = { cwd: turn.cwd, mcpServers: turn.mcpServers ?? [] }
    if (turn.previous) {
      sessionId = turn.previous
      try {
        const resumed = await agent.request<NewSessionResponse>("session/resume", { ...workspace, sessionId })
        defaults(resumed)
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
    const startup = setTimeout(() => close(new Error("ACP startup timed out. Check agy acp --login.")), 60_000)
    try {
      ready ??= initialize(turn)
      await ready
      if (!sessionId) throw new Error("Antigravity returned no session ID.")
      const modeId = turn.mode === "turbo" ? "default" : turn.mode
      if (available && !available.availableModes.some(m => m.id === modeId)) {
        throw new Error(`Antigravity doesn't offer ${modeId} here. Use /agy-mode to choose ${available.availableModes.map(m => m.id).join(", ")}.`)
      }
      await agent.request("session/set_mode", { sessionId, modeId })
      const modelId = turn.model === "default" ? originalModel : turn.model
      if (modelId) await agent.request("session/set_model", { sessionId, modelId })
      const effort = turn.effort ?? (previousEffort
        ? /-(low|medium|high|xhigh|max)$/.exec(turn.model)?.[1] ?? originalEffort : undefined)
      if (effort) await agent.request("session/set_config_option", { sessionId, configId: "thought_level", value: effort })
      previousEffort = turn.effort
      if (turn.compact && !commands) await Promise.race([commandList.promise, Bun.sleep(2000)])
      if (turn.compact && !commands?.includes("compact")) return
      clearTimeout(startup)
      turn.signal.throwIfAborted()
      active = turn
      update = render(turn)
      touch()
      const prompt = turn.compact ? [{ type: "text", text: "/compact" }] : recovering ? turn.recover!() : turn.prompt
      if (recovering) turn.write("The original CLI thread was unavailable. Continuing from the OpenCode transcript.\n\n")
      recovering = false
      let result = await agent.request<PromptResponse>("session/prompt", { sessionId, prompt })
      if (steering && !turn.signal.aborted) {
        const followup = await steering
        if (result.stopReason === "cancelled" || followup.stopReason !== "cancelled") result = followup
      }
      if (commands) turn.commands?.(commands)
      if (result.stopReason === "max_tokens" || result.stopReason === "max_turn_requests") turn.finish?.("length")
      else if (result.stopReason === "refusal") turn.finish?.("content_filter")
      else if (result.stopReason !== "end_turn") throw new Error(`Antigravity stopped: ${result.stopReason}`)
      return result.usage
    } catch (error) {
      close()
      throw error
    } finally {
      active = undefined
      steering = undefined
      update = undefined
      clearTimeout(startup)
      clearTimeout(grace)
      clearTimeout(watchdog)
      turn.signal.removeEventListener("abort", abort)
      if (!closed) idle = setTimeout(close, 30 * 60_000)
    }
  }
  const turbo = first.mode === "turbo"
  async function steer(text: string) {
    if (!text || !sessionId || !active || active.compact || active.signal.aborted) throw new Error("No active Antigravity prompt to steer.")
    if (steering) throw new Error("Guidance already sent for this turn.")
    steering = agent.request<PromptResponse>("session/prompt", { sessionId, prompt: [{ type: "text", text }] })
    void steering.catch(() => {})
    active.activity?.(`\nGuidance: ${text}\n`)
  }
  return { run, close, steer, closed: connection.closed, matches: (turn: Turn) =>
    !closed && sessionId === turn.previous && turbo === (turn.mode === "turbo") }
}

// A location owns a pool. Never share an ACP process across OpenCode threads.
export class Sessions {
  private sessions = new Map<string, ReturnType<typeof start>>()
  private running = new Set<string>()

  async run(key: string, turn: Turn) {
    turn.signal.throwIfAborted()
    if (this.running.has(key)) throw new Error("Antigravity is already running in this session.")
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

  async steer(key: string, text: string) {
    const session = this.sessions.get(key)
    if (!session) throw new Error("No active Antigravity prompt to steer.")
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
