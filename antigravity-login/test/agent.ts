// A separate process exercises real NDJSON, including reverse requests and cancellation.
import { createInterface } from "node:readline"

if (process.argv.includes("models")) {
  console.log("example-low\tExample Low")
  process.exit(0)
}
const sessionId = "saved-thread"
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }))
const text = (value: string) => send({
  method: "session/update",
  params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } } },
})
let promptId: number | undefined
let resumed = false
let model: string | undefined
let mode = ""
let effort = ""
let count = 0
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result } = JSON.parse(line)
  const reply = (result: object) => send({ id, result })
  if (method === "initialize") reply({ protocolVersion: 1, agentCapabilities: {} })
  else if (method === "authenticate" && params.methodId === "oauth-personal") reply({})
  else if (method === "session/new") {
    reply({ sessionId })
    send({ method: "session/update", params: { sessionId, update: {
      sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "Compact" }],
    } } })
  }
  else if (method === "session/resume" && params.sessionId === "missing") {
    send({ id, error: { code: -32002, message: "Session not found" } })
  } else if (method === "session/resume" && params.sessionId === sessionId) {
    resumed = true
    text("old content")
    reply({})
  } else if (method === "session/set_model") {
    model = params.modelId
    reply({})
  } else if (method === "session/set_mode") {
    mode = params.modeId
    reply({})
  } else if (method === "session/set_config_option") {
    effort = params.value
    reply({ configOptions: [] })
  }
  else if (method === "session/prompt") {
    promptId = id
    count++
    const input = params.prompt[0].text
    if (input === "settings" || input === "/compact") {
      text(`${count}:${input}:${mode}:${effort}:${process.argv.includes("--dangerously-skip-permissions")}`)
      reply({ stopReason: "end_turn" })
      continue
    }
    if (input === "activity") {
      for (const update of [
        { sessionUpdate: "tool_call", toolCallId: "read", title: "Read example.ts" },
        { sessionUpdate: "tool_call_update", toolCallId: "read", status: "completed" },
      ]) send({ method: "session/update", params: { sessionId, update } })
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
    text(`${model}:${resumed ? "resumed" : "new"}`)
    if (params.prompt[0].text === "wait") continue
    send({
      id: "approve", method: "session/request_permission",
      params: {
        sessionId, toolCall: { toolCallId: "call", title: "Edit file", kind: "edit", rawInput: { path: "example.ts" } },
        options: [
          { optionId: "always", kind: "allow_always", name: "Always" },
          { optionId: "once", kind: "allow_once", name: "Once" },
          { optionId: "deny", kind: "reject_once", name: "Deny" },
        ],
      },
    })
  } else if (id === "query") {
    text(result.content?.choice || result.action)
    send({ id: promptId, result: { stopReason: "end_turn" } })
  } else if (id === "approve") {
    text(result.outcome.optionId ?? result.outcome.outcome)
    send({ id: promptId, result: { stopReason: "end_turn", usage: {
      inputTokens: 2441, cachedReadTokens: 8835, outputTokens: 13, thoughtTokens: 11, totalTokens: 11289,
    } } })
  } else if (method === "session/cancel") {
    send({ id: promptId, result: { stopReason: "cancelled" } })
  } else send({ id, error: { code: -32601, message: "Unexpected request" } })
}
