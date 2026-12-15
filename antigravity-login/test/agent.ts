// A separate process exercises real NDJSON, including reverse requests and cancellation.
import { createInterface } from "node:readline"

const sessionId = "saved-thread"
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }))
const text = (value: string) => send({
  method: "session/update",
  params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } } },
})
let promptId: number | undefined
let resumed = false
let model: string | undefined
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result } = JSON.parse(line)
  const reply = (result: object) => send({ id, result })
  if (method === "initialize") reply({ protocolVersion: 1, agentCapabilities: {} })
  else if (method === "authenticate" && params.methodId === "oauth-personal") reply({})
  else if (method === "session/new") reply({ sessionId })
  else if (method === "session/resume" && params.sessionId === sessionId) {
    resumed = true
    text("old content")
    reply({})
  } else if (method === "session/set_model") {
    model = params.modelId
    reply({})
  } else if (method === "session/set_mode") reply({})
  else if (method === "session/prompt") {
    promptId = id
    text(`${model}:${resumed ? "resumed" : "new"}`)
    if (params.prompt[0].text === "wait") continue
    send({
      id: "approve", method: "session/request_permission",
      params: {
        sessionId, toolCall: { toolCallId: "call", title: "Edit file", kind: "edit" },
        options: [
          { optionId: "always", kind: "allow_always", name: "Always" },
          { optionId: "once", kind: "allow_once", name: "Once" },
        ],
      },
    })
  } else if (id === "approve") {
    text(result.outcome.optionId ?? result.outcome.outcome)
    send({ id: promptId, result: { stopReason: "end_turn", usage: {
      inputTokens: 2441, cachedReadTokens: 8835, outputTokens: 13, thoughtTokens: 11, totalTokens: 11289,
    } } })
  } else if (method === "session/cancel") {
    send({ id: promptId, result: { stopReason: "cancelled" } })
  } else send({ id, error: { code: -32601, message: "Unexpected request" } })
}
