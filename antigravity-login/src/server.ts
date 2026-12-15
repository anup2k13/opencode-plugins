import { Model, Plugin, Provider } from "@opencode/plugin"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Sessions, type Turn } from "./acp"
import { prompt, stream } from "./bridge"
import { approvalChoices, ask, choose, modes, permissionMode } from "./permissions"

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
    const sessions = new Sessions()
    const commands = new Map<string, string[]>()
    const authMethod = String(ctx.options.authMethod ?? "oauth-personal")
    if (!["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"].includes(authMethod)) {
      throw new Error("Unsupported Antigravity authMethod.")
    }
    const common = {
      binary, authMethod,
      systemAppend: typeof ctx.options.systemAppend === "string" ? ctx.options.systemAppend : undefined,
      mcpServers: Array.isArray(ctx.options.mcpServers) ? ctx.options.mcpServers as Turn["mcpServers"] : undefined,
    }
    const defaultMode = permissionMode(ctx.options.permissionMode ?? "default")
    if (defaultMode === "turbo") throw new Error("Enable Turbo per session with /agy-mode.")
    const modeKey = (id: string) => `mode:${id}`
    const currentMode = async (id: string) => permissionMode(await ctx.storage.get(modeKey(id)) ?? defaultMode)
    const threadKey = (sessionID: string, directory: string) =>
      `session:${sessionID}:${directory}` + (authMethod === "oauth-personal" ? "" : `:${authMethod}`)
    const thread = async (sessionID: string) => {
      const { location } = await ctx.session.get({ sessionID })
      const key = threadKey(sessionID, location.directory)
      const stored = await ctx.storage.get(key)
      return { key, cwd: location.directory, previous: typeof stored === "string" ? stored : undefined }
    }
    const cleanup = async () => {
      for await (const event of ctx.event.subscribe({ types: ["session.deleted", "session.archived"], signal: shutdown.signal })) {
        if (event.location?.directory !== ctx.location.directory) continue
        const id = event.data.sessionID
        const key = threadKey(id, event.location.directory)
        sessions.closeIdle(key)
        commands.delete(key)
        if (event.type === "session.deleted") {
          await ctx.storage.remove(key)
          await ctx.storage.remove(modeKey(id))
        }
      }
    }
    void cleanup().catch(error => {
      if (!shutdown.signal.aborted) console.warn("Antigravity session cleanup stopped:", error)
    })
    if (ctx.options.subagents !== false) await ctx.agent.transform(editor => {
      const preferred = inventory.find(m => m.id === ctx.options.subagentModel) ?? inventory[0]
      for (const [id, model] of [
        ["antigravity", preferred],
        ...inventory.map(m => [`antigravity-${m.id}`, m] as const),
      ] as const) {
        if (editor.get(id)) continue
        editor.update(id, agent => {
          agent.mode = "subagent"
          agent.model = { providerID, id: Model.ID.make(model.id) }
          agent.description = `Delegate a self-contained task to ${model.name} via Antigravity CLI. Uses its own tools and CLI permissions.`
          agent.permissions.push({ action: "subagent", resource: "*", effect: "deny" })
        })
      }
    })
    await ctx.command.transform(editor => {
      editor.add({
        name: "agy-mode",
        description: "Select Antigravity permissions for this session",
        async execute({ sessionID }) {
          const current = await currentMode(sessionID)
          const mode = await choose(ctx, sessionID, shutdown.signal, "Antigravity permissions", modes,
            `Current: ${current}. Applies from the next turn. OpenCode Plan takes precedence.`, current)
          if (mode && mode !== current) {
            await ctx.storage.set(modeKey(sessionID), permissionMode(mode))
            sessions.closeIdle((await thread(sessionID)).key)
          }
        },
      })
      editor.add({
        name: "agy-steer", description: "Send guidance to a running Antigravity turn",
        async execute({ sessionID, prompt }) {
          await sessions.steer((await thread(sessionID)).key, prompt.text.trim())
        },
      })
      editor.add({
        name: "agy-status", description: "Show Antigravity session settings and available commands",
        async execute({ sessionID }) {
          const { key, previous } = await thread(sessionID)
          const mode = await currentMode(sessionID)
          const list = commands.get(key)?.map(c => `/${c}`).join(" · ")
          const status = [previous ? "Linked thread" : "New thread", `Mode: ${mode}`, `Login: ${authMethod}`,
            `CLI: ${binary}`, `Models: ${inventory.map(m => m.name).join(", ")}`, list].filter(Boolean).join("\n")
          await choose(ctx, sessionID, shutdown.signal, "Antigravity CLI", [{ value: "ok", label: "Close" }], status)
        },
      })
      editor.add({
        name: "agy", description: "Send an Antigravity command, e.g. /agy goal <objective>",
        async execute({ sessionID, prompt, delivery }) {
          const value = prompt.text.trim().replace(/^\//, "")
          if (!value) throw new Error("Pass a CLI command. Use /agy-status to see available commands.")
          const { model } = await ctx.session.get({ sessionID })
          if (model?.providerID !== providerID) throw new Error("Select an Antigravity CLI model first.")
          await ctx.session.prompt({ sessionID, ...prompt, text: `/${value}`, delivery })
        },
      })
    })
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
          capabilities: { ...Model.Capabilities.default(), input: ["text", "image", "pdf"] },
          variants: inventory.filter(m => /-(low|medium|high|xhigh|max|minimal)$/.test(m.id) &&
            m.id.replace(/-[^-]+$/, "") === id.replace(/-[^-]+$/, ""))
            .map(m => ({ id: Model.VariantID.make(m.id.slice(m.id.lastIndexOf("-") + 1)) })),
        })),
      })
    })
    // Ask with the CLI's exact choices after OpenCode has applied configured denies.
    const reviews = new Map<string, () => Promise<boolean>>()
    await ctx.permission.hook("evaluate", async event => {
      if (event.action !== "antigravity" || event.effect === "deny") return
      const review = reviews.get(String(event.metadata?.review))
      if (review) event.effect = await review() ? "allow" : "deny"
    })
    await ctx.session.hook("title", event => {
      const part = event.messages.find(m => m.role === "user")?.content.find(p => p.type === "text")
      event.result = part?.text.trim().split("\n")[0].slice(0, 80) || "Antigravity"
    }, scope)
    await ctx.session.hook("context", event => { event.tools = {} }, scope)
    await ctx.session.hook("compaction", async event => {
      const { key, cwd, previous } = await thread(event.sessionID)
      // The CLI stores its checkpoint in the thread, not in the assistant reply.
      // Keep a bounded text handoff for OpenCode forks and provider switches.
      const recent = event.messages.flatMap(m => {
        const text = m.content.flatMap(p => p.type === "text" ? [p.text] : []).join("\n")
        return text ? [`${m.role}: ${text.slice(0, 1500)}`] : []
      }).slice(-8).join("\n\n")
      let note = "OpenCode checkpoint. Antigravity manages its own conversation history."
      if (previous) {
        try {
          await sessions.run(key, {
            ...common, cwd, previous, mode: "default", model: event.model.id, compact: true,
            prompt: [], signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(300_000)]),
            async remember() {}, async approve() { return undefined }, write() {},
          })
        } catch {
          shutdown.signal.throwIfAborted()
          note = "OpenCode checkpoint. Native Antigravity compaction was unavailable."
        }
      }
      event.result = { summary: `${note}\n\n${recent}` }
    }, scope)
    await ctx.session.hook("retry", event => { event.decision = { retry: false } }, scope)
    await ctx.session.hook("http.request", async event => {
      if (event.kind !== "primary") {
        event.response = Response.json({ error: { message: `Antigravity does not support ${event.kind}` } }, { status: 400 })
        return
      }
      const { sessionID, agent, request } = event
      const { key, cwd, previous } = await thread(sessionID)
      const { data: definition } = await ctx.agent.get({ agentID: agent })
      const session = await ctx.session.get({ sessionID })
      const parent = session.parentID ? await ctx.session.get({ sessionID: session.parentID }) : undefined
      const readOnly = agent === "plan" || agent === "explore" || parent?.agent === "plan" ||
        (parent && await currentMode(parent.id) === "plan") ||
        [...definition.permissions, ...session.permissions ?? []].some(rule =>
          rule.effect === "deny" && ["edit", "*"].includes(rule.action) && rule.resource === "*")
      const mode = readOnly ? "plan" : await currentMode(sessionID)
      const instructions = [common.systemAppend, definition.mode === "subagent" ? definition.system : undefined,
        typeof definition.instructions === "string" ? definition.instructions : definition.instructions?.selected].filter(Boolean).join("\n\n")
      const body = await request.json() as { messages: Parameters<typeof prompt>[0] }
      event.response = stream(event.model.id, AbortSignal.any([shutdown.signal, request.signal]), (write, signal, activity, finish) =>
        sessions.run(key, {
          ...common, systemAppend: instructions, cwd, previous, mode, model: event.model.id,
          effort: event.model.variant === "default" ? undefined : event.model.variant,
          commands: names => commands.set(key, names),
          ask: (title, schema) => ask(ctx, sessionID, signal, title, schema),
          prompt: prompt(body.messages, !!previous), recover: () => prompt(body.messages, false), write, signal, activity, finish,
          remember: id => ctx.storage.set(key, id),
          async approve(request) {
            const call = request.toolCall
            const title = call.title || call.kind || "Antigravity tool"
            const options = approvalChoices(request)
            if (call.toolCallId.startsWith("interaction_")) return choose(ctx, sessionID, signal, title, options)
            const details = JSON.stringify(call.rawInput ?? call.locations ?? {}, null, 2)
            const review = crypto.randomUUID()
            let selected: string | undefined
            reviews.set(review, async () => {
              selected = await choose(ctx, sessionID, signal, title, options, details)
              return selected !== undefined
            })
            try {
              await ctx.permission.assert({
                sessionID, agent, action: "antigravity", resources: [title, details], metadata: { review },
              })
              return selected
            } finally {
              reviews.delete(review)
            }
          },
        }))
    }, scope)
    return () => {
      shutdown.abort()
      sessions.close()
    }
  },
})
