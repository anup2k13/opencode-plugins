import { client, ndJsonStream, type ContentBlock, type RequestPermissionRequest, type NewSessionResponse, type PromptResponse } from "@agentclientprotocol/sdk/unstable"

export interface Turn {
  binary: string
  cwd: string
  previous?: string
  model: string
  plan: boolean
  prompt: ContentBlock[]
  signal: AbortSignal
  remember(id: string): Promise<void>
  approve(call: RequestPermissionRequest["toolCall"]): Promise<void>
  write(text: string): void
}

export async function runTurn(turn: Turn) {
  turn.signal.throwIfAborted()
  const child = spawnAgent(turn.binary, turn.cwd)
  const output = new WritableStream<Uint8Array>({
    async write(data) {
      child.stdin.write(data)
      await child.stdin.flush()
    },
  })
  let sessionId: string | undefined
  let prompting = false
  const app = client()
  app.onNotification("session/update", ({ params }) => {
    if (!prompting || params.sessionId !== sessionId || turn.signal.aborted) return
    const u = params.update
    if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") turn.write(u.content.text)
    if (u.sessionUpdate === "tool_call") turn.write(`\n\n**Antigravity:** ${u.title.replace(/[\\`*_[\]<>]/g, "\\$&")}\n\n`)
  })
  app.onRequest("session/request_permission", async ({ params }) => {
    const once = params.options.find(o => o.kind === "allow_once")
    if (once && prompting && params.sessionId === sessionId && !turn.signal.aborted && !turn.plan) {
      try {
        await turn.approve(params.toolCall)
        if (!turn.signal.aborted) return { outcome: { outcome: "selected", optionId: once.optionId } }
      } catch {
        // Rejections and permission service failures both leave the action unapproved.
      }
    }
    return { outcome: { outcome: "cancelled" } }
  })
  const connection = app.connect(ndJsonStream(output, child.stdout))
  const { agent } = connection
  let grace: ReturnType<typeof setTimeout> | undefined
  const abort = () => {
    if (!prompting) return connection.close(turn.signal.reason)
    void agent.notify("session/cancel", { sessionId }).catch(() => {})
    grace = setTimeout(() => connection.close(turn.signal.reason), 2000)
  }
  turn.signal.addEventListener("abort", abort, { once: true })
  const startup = setTimeout(() => connection.close(new Error("ACP startup timed out. Run agy acp --login.")), 60000)
  try {
    const init = await agent.request("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "opencode", version: "2.5.1" },
    })
    if (init.protocolVersion !== 1) throw new Error("Expected Antigravity ACP v1. Update agy and retry.")
    try {
      await agent.request("authenticate", { methodId: "oauth-personal" })
    } catch (cause) {
      throw new Error("Antigravity authentication failed. Run agy acp --login in a terminal.", { cause })
    }
    const workspace = { cwd: turn.cwd, mcpServers: [] }
    if (turn.previous) {
      sessionId = turn.previous
      await agent.request("session/resume", { ...workspace, sessionId })
    } else {
      sessionId = (await agent.request<NewSessionResponse>("session/new", workspace)).sessionId
      await turn.remember(sessionId)
    }
    // agy accepts combined model/effort IDs from `agy models` via this legacy ACP method.
    if (turn.model !== "default") await agent.request("session/set_model", { sessionId, modelId: turn.model })
    await agent.request("session/set_mode", { sessionId, modeId: turn.plan ? "plan" : "default" })
    clearTimeout(startup)
    turn.signal.throwIfAborted()
    prompting = true
    const result = await agent.request<PromptResponse>("session/prompt", { sessionId, prompt: turn.prompt })
    if (result.stopReason !== "end_turn") throw new Error(`Antigravity stopped: ${result.stopReason}`)
    return result.usage
  } finally {
    prompting = false
    clearTimeout(startup)
    clearTimeout(grace)
    turn.signal.removeEventListener("abort", abort)
    connection.close()
    await child.stdin.end()
    const kill = setTimeout(() => child.kill("SIGKILL"), 2000)
    await child.exited
    clearTimeout(kill)
  }
}

function spawnAgent(binary: string, cwd: string) {
  try {
    return Bun.spawn([binary, "acp"], { cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore" })
  } catch (cause) {
    throw new Error(`Cannot start ${binary} acp. Install Antigravity CLI or set the plugin's binary option.`, { cause })
  }
}
