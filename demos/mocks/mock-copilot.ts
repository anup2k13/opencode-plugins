/**
 * Sandboxed stand-in for the GitHub Copilot API used to record the opencode-copilot-fusion README demo.
 * Serves /models, /auto and /chat/completions with realistic streaming and Critique/Cascade routing.
 *
 *   BUN_BE_BUN=1 opencode demos/mocks/mock-copilot.ts <port> <log-file>
 */
import { appendFileSync, writeFileSync } from "node:fs"

const port = Number(process.argv[2] ?? 4141)
const log = process.argv[3] ?? "/tmp/mock-copilot.log"
writeFileSync(log, "")

const MODELS = [
  { id: "gpt-6-luna", name: "GPT-6 Luna", vendor: "OpenAI" },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", vendor: "OpenAI" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", vendor: "OpenAI" },
  { id: "claude-sonnet-5.5", name: "Claude Sonnet 5.5", vendor: "Anthropic" },
  { id: "claude-opus-5.5", name: "Claude Opus 5.5", vendor: "Anthropic" },
  { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", vendor: "Google" },
  { id: "gpt-5.3-codex", name: "GPT-5.3-Codex", vendor: "OpenAI", noAuto: true },
].map((m) => ({
  id: m.id,
  name: m.name,
  vendor: m.vendor,
  model_picker_enabled: true,
  capabilities: {
    type: "chat",
    family: m.id,
    limits: { max_context_window_tokens: 200000, max_prompt_tokens: 180000, max_output_tokens: 32000 },
    supports: { tool_calls: true, vision: true, streaming: true, reasoning_effort: ["low", "medium", "high"] },
  },
  policy: { state: "enabled" },
  billing: m.noAuto ? { multiplier: 1 } : { multiplier: 1, auto_discount: 0.1 },
  supported_endpoints: ["/chat/completions"],
}))

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function pick(prompt: string, tier: string): string {
  const p = prompt.toLowerCase()
  if (p.startsWith("critique this solution")) return "gpt-6.2-sol"
  if (p.startsWith("review this solution")) return "claude-sonnet-5.5"
  return tier === "hydrafusion-max" ? "claude-opus-5.5" : tier === "hydrafusion" ? "gpt-6.2-sol" : "gpt-6.1-terra"
}

function scores(prompt: string) {
  if (/root cause|deadlock|race condition/i.test(prompt)) {
    return { reasoning: 0.85, code_gen: 0.8, debugging: 0.9, tool_use: 0.65 }
  }
  if (/cache|refactor|endpoint/i.test(prompt)) {
    return { reasoning: 0.5, code_gen: 0.55, debugging: 0.35, tool_use: 0.45 }
  }
  return { reasoning: 0.2, code_gen: 0.2, debugging: 0.1, tool_use: 0.2 }
}

function streamSse(base: object, text: string, usage: object, delayMs = 20): Response {
  const encoder = new TextEncoder()
  const parts = text.match(/.{1,18}/gs) ?? [text]
  const body = new ReadableStream({
    async start(controller) {
      for (let i = 0; i < parts.length; i++) {
        const delta = i === 0 ? { role: "assistant", content: parts[i] } : { content: parts[i] }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`))
        await sleep(delayMs)
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`))
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } })
}

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url)
    if (req.headers.get("authorization") !== "Bearer test-token") return new Response("unauthorized", { status: 401 })
    if (url.pathname === "/models") return Response.json({ data: MODELS })

    if (url.pathname === "/auto") {
      const body = (await req.json()) as { prompt: string; tier?: string }
      const model = pick(body.prompt, body.tier ?? "balance")
      appendFileSync(log, JSON.stringify({ kind: "auto", tier: body.tier, model }) + "\n")
      return Response.json({
        session_token: `session-${model}`,
        expires_at: Math.floor(Date.now() / 1000) + 86400,
        selected_model: { id: model },
        hydra_scores: scores(body.prompt),
        discounted_costs: { [model]: 0.3 },
      })
    }

    if (url.pathname === "/chat/completions") {
      const body = (await req.json()) as { model: string; messages: { role: string; content: unknown }[]; stream?: boolean }
      const system = JSON.stringify(body.messages.filter((m) => m.role === "system"))
      const review = system.includes("review pass") || system.includes("You are critic")
      const revising = JSON.stringify(body.messages).includes("[Copilot Fusion review]")
      const isTitle = req.headers.get("x-interaction-type") === "conversation-background" || system.includes("title")

      const id = `chatcmpl-${Math.random().toString(36).slice(2)}`
      const base = { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model }
      const usage = { prompt_tokens: 1420, completion_tokens: 180, total_tokens: 1600 }

      if (isTitle && !review) {
        const title = "Pool deadlock root cause"
        return body.stream
          ? streamSse(base, title, usage, 5)
          : Response.json({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: title }, finish_reason: "stop" }], usage })
      }

      if (review) {
        await sleep(550)
        const verdict = system.includes("You are critic 1")
          ? JSON.stringify({
              assessment: "revise",
              score: 3,
              feedback: "Also guard the acquire timeout path.",
              defect: { target: "pool.ts", evidence: "waiter leaks on timeout" },
            })
          : JSON.stringify({ assessment: "approve", score: 5, feedback: "" })
        if (!body.stream) {
          return Response.json({
            ...base,
            object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: verdict }, finish_reason: "stop" }],
            usage,
          })
        }
        return streamSse(base, verdict, usage, 10)
      }

      await sleep(450)
      const text = revising
        ? "Fixed the deadlock in `pool.ts`:\n\n" +
          "1. Release the mutex before awaiting `waiter.ready` so queued connections can drain.\n" +
          "2. Remove timed-out waiters from the queue inside `finally` to prevent leaks under load."
        : "The deadlock happens because `acquire()` holds the pool lock while awaiting an idle connection."

      return streamSse(base, text, usage, 18)
    }

    return new Response("not found", { status: 404 })
  },
})

if (process.argv[4]) writeFileSync(process.argv[4], String(server.port))
console.log(`mock copilot on ${server.port}`)
