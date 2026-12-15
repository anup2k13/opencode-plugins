import type { ContentBlock, PromptResponse } from "@agentclientprotocol/sdk/unstable"

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
  | { type: "file"; file: { filename: string; file_data: string } }
type Message = { role: string; content: string | Part[] }

// ACP retains earlier turns. Only send the pending user messages on resume.
export function prompt(messages: Message[], resume: boolean): ContentBlock[] {
  const last = messages.findLastIndex(m => m.role === "assistant")
  const blocks: ContentBlock[] = []
  if (!resume && last >= 0) {
    const transcript = messages.slice(0, last + 1)
      .filter(m => ["user", "assistant"].includes(m.role) && m.content)
      .map(m => `${m.role}: ${typeof m.content === "string" ? m.content : m.content.map(p => p.type === "text" ? p.text : "").join("\n")}`)
    blocks.push({ type: "text", text: `Previous conversation:\n${transcript.join("\n")}\n\nCurrent request:\n` })
  }
  const historyLength = blocks.length
  let bytes = 0
  for (const m of messages.slice(last + 1)) {
    if (m.role !== "user") continue
    if (typeof m.content === "string") blocks.push({ type: "text", text: m.content })
    else for (const p of m.content) {
      if (p.type === "text") blocks.push(p)
      else if (p.type === "file") {
        const data = /^data:application\/pdf;base64,(.+)$/.exec(p.file.file_data)?.[1]
        if (!data) throw new Error("Antigravity requires inline PDF data")
        bytes += Buffer.byteLength(data, "base64")
        const uri = `attachment:///${encodeURIComponent(p.file.filename)}`
        blocks.push({ type: "resource", resource: { uri, mimeType: "application/pdf", blob: data } })
      } else {
        const match = /^data:(image\/[^;]+);base64,(.+)$/.exec(p.image_url.url)
        if (!match) throw new Error("Antigravity requires inline image data")
        const size = Buffer.byteLength(match[2], "base64")
        if (size > 10 * 1024 * 1024) throw new Error("Antigravity images must be 10 MiB or smaller.")
        bytes += size
        blocks.push({ type: "image", mimeType: match[1], data: match[2] })
      }
      if (bytes > 50 * 1024 * 1024) throw new Error("Antigravity attachments exceed 50 MiB.")
    }
  }
  if (blocks.length === historyLength) throw new Error("No user prompt for Antigravity")
  return blocks
}

// agy reports cache separately from fresh input, but thoughts inside output.
// OpenCode expects inclusive totals plus their cached/reasoning subsets.
function chatUsage(usage: PromptResponse["usage"]) {
  if (!usage) return
  const { inputTokens, outputTokens, totalTokens } = usage
  const read = usage.cachedReadTokens ?? 0
  const write = usage.cachedWriteTokens ?? 0
  const thoughts = usage.thoughtTokens ?? 0
  if (![inputTokens, outputTokens, totalTokens, read, write, thoughts].every(n => Number.isSafeInteger(n) && n >= 0)) return
  const input = totalTokens - outputTokens
  if (thoughts > outputTokens || input < read + write || (input !== inputTokens + read + write && input !== inputTokens)) return
  return {
    prompt_tokens: input, completion_tokens: outputTokens, total_tokens: totalTokens,
    prompt_tokens_details: { cached_tokens: read, cache_write_tokens: write },
    completion_tokens_details: { reasoning_tokens: thoughts },
  }
}

// OpenCode stops reading a response that sends nothing for a while. Approvals and long tool runs can be silent
// for minutes, so an empty delta keeps the stream alive without adding content.
const KEEPALIVE = 15_000

// OpenCode's native compatible protocol consumes chat-completion SSE in-process.
export function stream(model: string, signal: AbortSignal, run: (write: (s: string) => void, signal: AbortSignal, activity: (s: string) => void, finish: (reason: string) => void) => Promise<PromptResponse["usage"]>, keepalive = KEEPALIVE) {
  const cancel = new AbortController()
  const combined = AbortSignal.any([signal, cancel.signal])
  const encoder = new TextEncoder()
  const id = `chatcmpl-${crypto.randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  let timer: ReturnType<typeof setInterval> | undefined
  return new Response(new ReadableStream({
    start(controller) {
      let last = Date.now()
      function send(delta: object, finish_reason: string | null = null, usage?: ReturnType<typeof chatUsage>) {
        if (combined.aborted) return
        last = Date.now()
        const chunk = { id, created, model, object: "chat.completion.chunk", usage, choices: [{ index: 0, delta, finish_reason }] }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      }
      send({ role: "assistant" })
      timer = setInterval(() => { if (Date.now() - last >= keepalive) send({}) }, Math.min(keepalive, 5000))
      let reason = "stop"
      void Promise.resolve().then(() => run(content => send({ content }), combined, reasoning_content => send({ reasoning_content }), value => { reason = value })).then(usage => {
        clearInterval(timer)
        if (cancel.signal.aborted) return
        send({}, reason, chatUsage(usage))
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      }, error => {
        clearInterval(timer)
        if (!cancel.signal.aborted) controller.error(error)
      })
    },
    cancel() { clearInterval(timer); cancel.abort() },
  }), { headers: { "content-type": "text/event-stream" } })
}
