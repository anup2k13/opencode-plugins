import { Model, Plugin, Provider } from "@opencode/plugin"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { runTurn } from "./acp"
import { prompt, stream } from "./bridge"

const providerID = Provider.ID.make("antigravity")
const scope = { providerID }

async function discover(binary: string): Promise<{ id: string; name: string }[]> {
  const proc = Bun.spawn([binary, "models"], { stdout: "pipe", stderr: "ignore", timeout: 10000 })
  const text = await new Response(proc.stdout).text()
  if (await proc.exited) return []
  return text.trim().split(/\r?\n/).flatMap(line => {
    const [id, name] = line.split("\t")
    return id && name ? [{ id, name }] : []
  })
}

export default Plugin.define({
  id: "antigravity-login",
  async setup(ctx) {
    const local = join(homedir(), ".local", "bin", "agy")
    const binary = typeof ctx.options.binary === "string" ? ctx.options.binary :
      Bun.which("agy") ?? (existsSync(local) ? local : "agy")
    const inventory: { id: string; name: string }[] = await discover(binary).catch(() => [])
    if (!inventory.length) inventory.push({ id: "default", name: "Antigravity (CLI default)" })
    const shutdown = new AbortController()
    await ctx.provider.transform(editor => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: "Antigravity CLI",
          activation: "enabled",
          package: "@opencode/ai/providers/openai-compatible",
          // The request hook supplies the response; use a blocked port as a fail-closed fallback.
          settings: { baseURL: "http://127.0.0.1:1/v1", apiKey: "local-acp" },
        },
        models: inventory.map(({ id, name }) => ({
          ...Model.Info.default(providerID, Model.ID.make(id)), name,
        })),
      })
    })
    await ctx.permission.hook("evaluate", event => {
      if (event.action === "antigravity" && event.effect === "allow") event.effect = "ask"
    })
    await ctx.session.hook("title", event => {
      const part = event.messages.find(m => m.role === "user")?.content.find(p => p.type === "text")
      event.result = part?.text.trim().split("\n")[0].slice(0, 80) || "Antigravity"
    }, scope)
    await ctx.session.hook("context", event => { event.tools = {} }, scope)
    await ctx.session.hook("retry", event => { event.decision = { retry: false } }, scope)
    await ctx.session.hook("http.request", async event => {
      if (event.kind !== "primary") {
        event.response = Response.json({ error: { message: `Antigravity does not support ${event.kind}` } }, { status: 400 })
        return
      }
      const { sessionID, agent, request } = event
      const { location } = await ctx.session.get({ sessionID })
      const key = `session:${sessionID}:${location.directory}`
      const stored = await ctx.storage.get(key)
      const previous = typeof stored === "string" ? stored : undefined
      const body = await request.json() as { messages: Parameters<typeof prompt>[0] }
      event.response = stream(event.model.id, AbortSignal.any([shutdown.signal, request.signal]), (write, signal) =>
        runTurn({
          binary, cwd: location.directory, previous, plan: agent === "plan", model: event.model.id,
          prompt: prompt(body.messages, !!previous), write, signal,
          remember: id => ctx.storage.set(key, id),
          async approve(call) {
            await ctx.permission.assert({
              sessionID, agent, action: "antigravity",
              resources: [call.title || call.kind || "Antigravity tool", JSON.stringify(call.rawInput ?? {})],
            })
          },
        }))
    }, scope)
    return () => shutdown.abort()
  },
})
