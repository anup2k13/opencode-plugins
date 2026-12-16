import { Model, Plugin, Provider } from "@opencode/plugin"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Sessions, type Command, type Turn } from "./acp"
import { prompt, stream } from "./bridge"
import { checks, elicitationText, permissionMode, permissionQuestion } from "./permissions"

const providerID = Provider.ID.make("antigravity")
// Effort variants of one model share its context window.
const family = (id: string) => id.replace(/-(low|medium|high|xhigh|max|minimal)$/, "")
const scope = { providerID }

// Names OpenCode or its common plugins already use for managing the session itself. The agent's versions are not offered.
const RESERVED = new Set(["compact", "new", "models", "model", "agents", "agent", "help", "init", "review", "share",
  "unshare", "undo", "redo", "exit", "quit", "sessions", "session", "themes", "theme", "editor", "export", "details",
  "reload", "connect", "status", "mcp", "skills", "usage", "plan", "clear", "logout", "login", "settings", "config"])
// OpenCode's own commands that the agent also has. Both are offered; the agent's gets a prefix, like /agy-goal.
// Commands OpenCode reports at startup are added to these.
const NATIVE = ["goal", "automation"]
const PREFIX = "agy-"
// Shown before the first conversation reports its own list.
const STARTER: Command[] = [
  { name: "goal", description: "Set an objective and keep working until it is met", hint: "objective" },
  { name: "schedule", description: "Schedule work to run later", hint: "when and what" },
]

/** The name each agent command is offered under, so it never replaces a command OpenCode already has. */
export function commandNames(list: Command[], taken: Iterable<string>) {
  const used = new Set(taken)
  const own = new Set(list.map(c => c.name))
  const seen = new Set<string>()
  return list.flatMap(command => {
    if (RESERVED.has(command.name) || seen.has(command.name)) return []
    seen.add(command.name)
    const name = used.has(command.name) ? PREFIX + command.name : command.name
    // Skip a prefixed name that is taken, or that the agent also reports as a command of its own.
    if (used.has(name) || (name !== command.name && own.has(name))) return []
    used.add(name)
    return [{ name, command }]
  })
}

async function discover(binary: string): Promise<{ id: string; name: string }[]> {
  const proc = Bun.spawn([binary, "models"], { stdout: "pipe", stderr: "ignore", timeout: 15000 })
  const text = await new Response(proc.stdout).text()
  if (await proc.exited) return []
  return text.trim().split(/\r?\n/).flatMap(line => {
    const [id, name] = line.split("\t")
    return id && name ? [{ id, name }] : []
  })
}

/** A short title from the person's first message, like OpenCode's own. */
export function titleFrom(text: string | undefined) {
  const lines = (text ?? "").split("\n").map(l => l.trim())
    // Title requests wrap the message in a preamble; skip it and any fences.
    .filter(l => l && !/^(here is|here's) the (first )?message/i.test(l) && !l.startsWith("```") && !/^<\/?[\w-]+>$/.test(l))
  const line = (lines[0] ?? "").replace(/^[#>*\-\s]+/, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim()
  if (line.length <= 60) return line
  const cut = line.slice(0, 60)
  return cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 60).replace(/[,.;:!?-]+$/, "") + "…"
}

export default Plugin.define({
  id: "antigravity-login",
  async setup(ctx) {
    const local = join(homedir(), ".local", "bin", "agy")
    const windows = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "agy", "bin", "agy.exe")
    const binary = typeof ctx.options.binary === "string" ? ctx.options.binary :
      Bun.which("agy") ?? [local, windows].find(p => existsSync(p)) ?? "agy"
    const version = await Bun.file(new URL("../package.json", import.meta.url)).json()
      .then(p => String(p.version), () => "0")
    const inventory: { id: string; name: string }[] = await discover(binary).catch(() => [])
    if (!inventory.length) inventory.push({ id: "default", name: "Antigravity (default model)" })
    const shutdown = new AbortController()
    const sessions = new Sessions()
    const authMethod = String(ctx.options.authMethod ?? "oauth-personal")
    if (!["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"].includes(authMethod)) {
      throw new Error("Unsupported Antigravity authMethod.")
    }
    const common = {
      binary, authMethod, clientVersion: version,
      systemAppend: typeof ctx.options.systemAppend === "string" ? ctx.options.systemAppend : undefined,
      mcpServers: Array.isArray(ctx.options.mcpServers) ? ctx.options.mcpServers as Turn["mcpServers"] : undefined,
    }
    const baseMode = permissionMode(ctx.options.permissionMode ?? "default")
    const threadKey = (sessionID: string, directory: string) =>
      `session:${sessionID}:${directory}` + (authMethod === "oauth-personal" ? "" : `:${authMethod}`)
    const thread = async (sessionID: string) => {
      const { location } = await ctx.session.get({ sessionID })
      const key = threadKey(sessionID, location.directory)
      const stored = await ctx.storage.get(key)
      return { key, cwd: location.directory, previous: typeof stored === "string" ? stored : undefined }
    }

    // Context windows and slash commands are learned from real conversations and kept across restarts.
    const contexts = (await ctx.storage.get("contexts") ?? {}) as Record<string, number>
    const stored = await ctx.storage.get("commands")
    let commandList: Command[] = Array.isArray(stored) ? stored as unknown as Command[] : STARTER
    const learnContext = (model: string, size: number) => {
      if (!Number.isSafeInteger(size) || size <= 0 || contexts[family(model)] === size) return
      contexts[family(model)] = size
      void ctx.storage.set("contexts", contexts).then(() => ctx.provider.reload()).catch(() => {})
    }
    const learnCommands = (list: Command[]) => {
      const next = list.filter(c => /^[\w-]+$/.test(c.name))
      if (JSON.stringify(next) === JSON.stringify(commandList)) return
      commandList = next
      void ctx.storage.set("commands", next as never).then(() => ctx.command.reload()).catch(() => {})
    }

    const titles = new Map<string, string>()
    const cleanup = async () => {
      for await (const event of ctx.event.subscribe({ types: ["session.deleted", "session.archived"], signal: shutdown.signal })) {
        if (event.location?.directory !== ctx.location.directory) continue
        const id = event.data.sessionID
        const key = threadKey(id, event.location.directory)
        sessions.closeIdle(key)
        titles.delete(id)
        if (event.type === "session.deleted") await ctx.storage.remove(key)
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
          agent.description = `Delegate a self-contained task to ${model.name} (Google Antigravity). It uses its own tools; approvals follow your OpenCode permissions.`
          agent.permissions.push({ action: "subagent", resource: "*", effect: "deny" })
        })
      }
    })

    // Commands registered before this plugin, such as OpenCode's own /goal. Ours are added under another name.
    const taken = new Set(NATIVE)
    try {
      for (const { name } of (await ctx.command.list()).data) taken.add(name)
    } catch {}
    await ctx.command.transform(editor => {
      for (const { name, command } of commandNames(commandList, taken)) {
        editor.add({
          name,
          description: `${command.description ?? command.name} (Antigravity)`,
          async execute({ sessionID, prompt, delivery }) {
            const { model } = await ctx.session.get({ sessionID })
            if (model?.providerID !== providerID) throw new Error(`/${name} needs an Antigravity model. Choose one with /models.`)
            const args = prompt.text.trim()
            await ctx.session.prompt({ sessionID, ...prompt, text: `/${command.name}${args ? " " + args : ""}`, delivery })
          },
        })
      }
    })

    await ctx.provider.transform(editor => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: "Antigravity",
          activation: "enabled",
          package: "@opencode/ai/providers/openai-compatible",
          // The request hook supplies the response; use a blocked port as a fail-closed fallback.
          settings: { baseURL: "http://127.0.0.1:1/v1", apiKey: "local-acp" },
        },
        models: inventory.map(({ id, name }) => {
          const base = Model.Info.default(providerID, Model.ID.make(id))
          const context = contexts[family(id)] ?? contexts[id]
          return {
            ...base, name,
            capabilities: { ...Model.Capabilities.default(), input: ["text", "image", "pdf"] },
            limit: context ? { ...base.limit, context } : base.limit,
            variants: inventory.filter(m => /-(low|medium|high|xhigh|max|minimal)$/.test(m.id) &&
              m.id.replace(/-[^-]+$/, "") === id.replace(/-[^-]+$/, ""))
              .map(m => ({ id: Model.VariantID.make(m.id.slice(m.id.lastIndexOf("-") + 1)) })),
          }
        }),
      })
    })

    await ctx.session.hook("title", event => {
      const part = event.messages.find(m => m.role === "user")?.content.find(p => p.type === "text")
      const title = titleFrom(part?.text) || "New conversation"
      titles.set(event.sessionID, title)
      event.result = title
    }, scope)
    await ctx.session.hook("context", event => { event.tools = {} }, scope)

    // OpenCode delivers a steering message at the next step boundary. Antigravity runs a whole turn in one step,
    // so end the step now; the next step re-attaches to the running turn and hands the message over.
    await ctx.session.hook("prompt", async event => {
      if (event.delivery !== "steer") return
      try {
        sessions.release((await thread(event.sessionID)).key)
      } catch {}
    })

    await ctx.session.hook("compaction", async event => {
      const { key, cwd, previous } = await thread(event.sessionID)
      // The agent keeps its own compacted history. OpenCode gets a bounded text handoff for forks and model switches.
      const recent = event.messages.flatMap(m => {
        const text = m.content.flatMap(p => p.type === "text" ? [p.text] : []).join("\n")
        return text ? [`${m.role}: ${text.slice(0, 1500)}`] : []
      }).slice(-8).join("\n\n")
      let note = "Conversation compacted."
      if (previous) {
        try {
          await sessions.run(key, {
            ...common, cwd, previous, mode: "default", model: event.model.id, compact: true,
            prompt: [], signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(300_000)]),
            async remember() {}, async approve() { return undefined }, write() {},
          })
        } catch {
          shutdown.signal.throwIfAborted()
          note = "Conversation compacted. Recent messages are kept below."
        }
      }
      event.result = { summary: `${note}\n\n${recent}` }
    }, scope)
    await ctx.session.hook("retry", event => { event.decision = { retry: false } }, scope)

    await ctx.session.hook("http.request", async event => {
      // Google's terms forbid using the agent as a raw model backend, so OpenCode's helper calls are refused.
      if (event.kind !== "primary") {
        event.response = Response.json({ error: { message: `Antigravity doesn't do ${event.kind} requests.` } }, { status: 400 })
        return
      }
      const { sessionID, agent, request } = event
      const { key, cwd, previous } = await thread(sessionID)
      const { data: definition } = await ctx.agent.get({ agentID: agent })
      const session = await ctx.session.get({ sessionID })
      const parent = session.parentID ? await ctx.session.get({ sessionID: session.parentID }) : undefined
      const readOnly = agent === "plan" || agent === "explore" || parent?.agent === "plan" ||
        [...definition.permissions, ...session.permissions ?? []].some(rule =>
          rule.effect === "deny" && ["edit", "*"].includes(rule.action) && rule.resource === "*")
      const mode = readOnly ? "plan" : baseMode
      const instructions = [common.systemAppend, definition.mode === "subagent" ? definition.system : undefined,
        typeof definition.instructions === "string" ? definition.instructions : definition.instructions?.selected].filter(Boolean).join("\n\n")
      const body = await request.json() as { messages: Parameters<typeof prompt>[0] }

      const messages = body.messages
      event.response = stream(event.model.id, AbortSignal.any([shutdown.signal, request.signal]), (write, signal, activity, finish) =>
        sessions.run(key, {
          ...common, systemAppend: instructions, cwd, previous, mode, model: event.model.id,
          effort: event.model.variant === "default" ? undefined : event.model.variant,
          prompt: prompt(messages, !!previous), recover: () => prompt(messages, false), write, signal, activity, finish,
          remember: id => ctx.storage.set(key, id),
          commands: learnCommands,
          context: (_used, size) => learnContext(event.model.id, size),
          question: text => write(`\n\n${text}`),
          questionText: { permission: permissionQuestion, form: elicitationText },
          title: async title => {
            // Use the agent's own title once, unless the person renamed the conversation.
            const current = await ctx.session.get({ sessionID }).catch(() => undefined)
            const ours = titles.get(sessionID)
            if (!current || session.parentID || (current.title && ours !== undefined && current.title !== ours)) return
            if (ours === undefined && current.title && !/^(New session|New conversation)/i.test(current.title)) return
            titles.set(sessionID, title)
            await ctx.session.update({ sessionID, title }).catch(() => {})
          },
          async approve(request) {
            // Ask exactly as OpenCode asks for its own tools, so rules, "Always allow" and `--auto` apply.
            try {
              for (const check of checks(request.toolCall, cwd)) {
                await ctx.permission.assert({
                  sessionID, agent, action: check.action, resources: check.resources,
                  ...check.save && { save: check.save },
                  metadata: { title: request.toolCall.title ?? undefined, provider: "antigravity" },
                })
              }
              return { allow: true }
            } catch (error) {
              if (signal.aborted) return undefined
              // Same outcomes as a built-in tool: a plain rejection stops the turn, a deny rule lets the agent
              // continue without it, and rejection feedback reaches the agent as guidance.
              const name = (error as { name?: string })?.name ?? ""
              const message = error instanceof Error ? error.message.trim() : ""
              if (name.includes("Declined")) return { allow: false, stop: true }
              if (!name.includes("Tool") || !message || /^Permission denied\b/i.test(message)) return { allow: false }
              return { allow: false, feedback: message }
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
