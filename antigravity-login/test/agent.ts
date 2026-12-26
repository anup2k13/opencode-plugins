// A separate process exercises real NDJSON, including reverse requests and cancellation.
import { createInterface } from "node:readline"

if (process.argv.includes("models")) {
  console.log([
    "example-low\tExample Low",
    "gemini-helium-high\tGemini Helium (High)",
    "gemini-helium-xhigh\tGemini Helium (XHigh)",
    "gemini-helium-medium\tGemini Helium (Medium)",
    "gemini-helium-low\tGemini Helium (Low)",
    "orchestrator-neon\tOrchestrator (Neon)",
  ].join("\n"))
  process.exit(0)
}
if (process.argv.includes("changelog")) {
  console.log("1.6.1:\n· Added Swarm Board support\n")
  process.exit(0)
}
const sessionId = "saved-thread"
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }))
const notify = (update: object) => send({ method: "session/update", params: { sessionId, update } })
const text = (value: string) => notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } })
const permission = (toolCall: object, options: object[]) => send({
  id: "approve", method: "session/request_permission", params: { sessionId, toolCall, options },
})
const standard = [
  { optionId: "always", kind: "allow_always", name: "Always" },
  { optionId: "once", kind: "allow_once", name: "Once" },
  { optionId: "deny", kind: "reject_once", name: "Deny" },
]
let promptId: number | undefined
let resumed = false
let model: string | undefined
let mode = ""
let effort = ""
let count = 0
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result } = JSON.parse(line)
  const reply = (result: object) => send({ id, result })
  if (method === "initialize") reply({ protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "mock", version: "1.5.31" } })
  else if (method === "authenticate" && params.methodId === "oauth-personal") reply({})
  else if (method === "authenticate") send({ id, error: { code: -32000, message: "You are not logged into Antigravity." } })
  else if (method === "session/new") {
    const modeFlag = process.env.MOCK_ACP_MODEL_MODE
    const configOptions = modeFlag === "family"
      ? [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "gemini-helium",
            options: [
              { value: "gemini-helium", name: "Gemini Helium" },
              { value: "orchestrator-neon", name: "Orchestrator (Neon)" },
            ],
          },
          {
            id: "thinking_level",
            name: "Thinking Level",
            category: "thought_level",
            type: "select",
            currentValue: "high",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
              { value: "xhigh", name: "XHigh" },
            ],
          },
        ]
      : modeFlag === "combined-no-thought"
        ? [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: "gemini-helium-high",
              options: [
                { value: "gemini-helium-low", name: "Gemini Helium (Low)" },
                { value: "gemini-helium-high", name: "Gemini Helium (High)" },
                { value: "gemini-helium-xhigh", name: "Gemini Helium (XHigh)" },
              ],
            },
          ]
        : undefined
    reply({ sessionId, ...(configOptions ? { configOptions } : {}), _meta: { antigravity: { tier: { name: "Mock Plan" } } } })
    notify({ sessionUpdate: "available_commands_update", availableCommands: [
      { name: "compact", description: "Compact" },
      { name: "goal", description: "Set a goal", input: { hint: "objective" } },
      { name: "schedule", description: "Schedule work" },
      { name: "plan", description: "Draft an implementation plan" },
      { name: "swarm", description: "Run a multi-agent swarm" },
      { name: "usage", description: "Show session usage and quota" },
      { name: "boost", description: "Deep multi-agent reasoning" },
    ] })
  }
  else if (method === "session/resume" && params.sessionId === "missing") {
    send({ id, error: { code: -32002, message: "Session not found" } })
  } else if (method === "session/resume" && params.sessionId === sessionId) {
    resumed = true
    text("old content")
    reply({})
  } else if (method === "session/set_model") {
    model = params.modelId
    if (process.env.MOCK_ACP_MODEL_MODE === "family") {
      const configOptions = [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: model,
          options: [
            { value: "gemini-helium", name: "Gemini Helium" },
            { value: "orchestrator-neon", name: "Orchestrator (Neon)" },
          ],
        },
        ...(model === "gemini-helium"
          ? [{
              id: "thinking_level",
              name: "Thinking Level",
              category: "thought_level",
              type: "select",
              currentValue: effort || "high",
              options: [
                { value: "low", name: "Low" },
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" },
                { value: "xhigh", name: "XHigh" },
              ],
            }]
          : []),
      ]
      reply({ configOptions })
    } else {
      reply({})
    }
  } else if (method === "session/set_mode") {
    mode = params.modeId
    reply({})
  } else if (method === "session/set_config_option") {
    if (process.env.MOCK_ACP_MODEL_MODE === "combined-no-thought") {
      send({ id, error: { code: -32602, message: "thought_level is not supported" } })
      continue
    }
    if (process.env.MOCK_ACP_MODEL_MODE === "family" && (params.configId !== "thinking_level" || model !== "gemini-helium")) {
      send({ id, error: { code: -32602, message: `Unsupported config option ${params.configId} for ${model}` } })
      continue
    }
    effort = params.value
    reply({ configOptions: [] })
  }
  else if (method === "session/prompt") {
    const input = params.prompt[0].text
    if (promptId !== undefined && input !== "/compact") {
      // A second prompt during a turn is guidance: the first prompt ends and this one finishes the turn.
      send({ id: promptId, result: { stopReason: "end_turn", usage: {
        inputTokens: 1000, cachedReadTokens: 5000, outputTokens: 200, thoughtTokens: 100, totalTokens: 6200,
      } } })
      text(`steered:${input}`)
      promptId = undefined
      reply({ stopReason: "end_turn", usage: {
        inputTokens: 500, cachedReadTokens: 6000, outputTokens: 150, thoughtTokens: 50, totalTokens: 6650,
      } })
      continue
    }
    promptId = id
    count++
    const done = (extra: object = {}) => { send({ id: promptId, result: { stopReason: "end_turn", ...extra } }); promptId = undefined }
    if (input === "settings" || input === "/compact") {
      text(`${count}:${input}:${mode}:${effort}`)
      done()
      continue
    }
    if (input === "model-settings") {
      text(`${count}:${model}:${effort}`)
      done()
      continue
    }
    if (input === "activity") {
      for (const update of [
        { sessionUpdate: "tool_call", toolCallId: "read", title: "Read example.ts", kind: "read", locations: [{ path: `${process.cwd()}/src/example.ts` }] },
        { sessionUpdate: "tool_call_update", toolCallId: "read", status: "completed" },
        { sessionUpdate: "usage_update", used: 1200, size: 1048576 },
        { sessionUpdate: "session_info_update", title: "Agent title" },
      ]) notify(update)
      text("looked")
      done()
      continue
    }
    if (input === "silent") {
      await Bun.sleep(400)
      text("done")
      done()
      continue
    }
    if (input === "quota") {
      send({ id, error: { code: -32603, message: "Internal error", data: "RESOURCE_EXHAUSTED: quota exceeded. Resets in 2h 5m" } })
      promptId = undefined
      continue
    }
    if (input === "question") {
      send({ id: "query", method: "elicitation/create", params: {
        sessionId, mode: "form", message: "Which environment?",
        requestedSchema: { type: "object", properties: {
          choice: { type: "string", title: "Environment", enum: ["dev", "test"] },
        }, required: ["choice"] },
      } })
      continue
    }
    if (input === "interaction") {
      permission({ toolCallId: "interaction_1", title: "Continue with the migration?" }, [
        { optionId: "yes", kind: "allow_once", name: "Yes, migrate" }, { optionId: "no", kind: "reject_once", name: "No" },
      ])
      continue
    }
    text(`${model}:${resumed ? "resumed" : "new"}`)
    if (input === "wait") continue
    if (input === "fetch") {
      permission({ toolCallId: "web", title: "Fetch", kind: "fetch", rawInput: { Url: "https://example.com/a" } }, standard)
      continue
    }
    if (input === "command") {
      permission({ toolCallId: "cmd", title: "Run command", kind: "execute",
        rawInput: { CommandLine: "git status -sb && ls -la", WaitMsBeforeAsync: 5000, toolSummary: "Check" } }, standard)
      continue
    }
    permission({ toolCallId: "call", title: "Edit file", kind: "edit", locations: [{ path: `${process.cwd()}/example.ts` }] }, standard)
  } else if (id === "query") {
    // A cancelled question waits for session/cancel, like the real agent.
    if (result.action !== "cancel") { text(result.content?.choice); send({ id: promptId, result: { stopReason: "end_turn" } }); promptId = undefined }
  } else if (id === "approve") {
    if (result.outcome.outcome === "cancelled" || promptId === undefined) continue
    text(result.outcome.optionId)
    send({ id: promptId, result: { stopReason: "end_turn", usage: {
      inputTokens: 2441, cachedReadTokens: 8835, outputTokens: 13, thoughtTokens: 11, totalTokens: 11289,
    } } })
    promptId = undefined
  } else if (method === "session/cancel") {
    if (promptId !== undefined) send({ id: promptId, result: { stopReason: "cancelled" } })
    promptId = undefined
  } else if (method) send({ id, error: { code: -32601, message: "Unexpected request" } })
}
