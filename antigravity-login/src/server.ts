import { Model, Plugin, Provider } from "@opencode/plugin"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Sessions, type Command, type Turn } from "./acp"
import { prompt, stream } from "./bridge"
import {
  NATIVE,
  WORKFLOW_COMMANDS,
  commandNames,
  formatDescription,
  initialCommands,
  isSwarmBoardInvocation,
} from "./commands"
import { buildModelCatalog, family } from "./models"
import { checks, elicitationText, permissionMode, permissionQuestion } from "./permissions"
import { AntigravityRpc } from "./rpc"
import { createAntigravityStateInspector, type SessionLink } from "./state"

export { commandNames } from "./commands"
export { buildModelCatalog, family, splitEffort, stripEffortFromName } from "./models"

const providerID = Provider.ID.make("antigravity")
const scope = { providerID }
const ORCHESTRATION_RE = /^(Swarm|Board|Subagent|Message|Schedule|Workflow|Checklist)\b/

async function discover(binary: string): Promise<{ id: string; name: string }[]> {
  const proc = Bun.spawn([binary, "models"], { stdout: "pipe", stderr: "ignore", timeout: 15000 })
  const text = await new Response(proc.stdout).text()
  if (await proc.exited) return []
  return text.trim().split(/\r?\n/).flatMap(line => {
    const [id, name] = line.split("\t")
    return id && name ? [{ id, name }] : []
  })
}

async function readChangelog(binary: string): Promise<string> {
  try {
    const proc = Bun.spawn([binary, "changelog"], { stdout: "pipe", stderr: "ignore", timeout: 15000 })
    const text = await new Response(proc.stdout).text()
    if (await proc.exited) return ""
    return text.trim()
  } catch {
    return ""
  }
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
    const catalog = buildModelCatalog(inventory)
    const shutdown = new AbortController()
    const sessions = new Sessions()
    const dataDir = typeof ctx.options.dataDir === "string" && ctx.options.dataDir ? ctx.options.dataDir : undefined
    const inspector = createAntigravityStateInspector({ dataDir })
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

    const linksByAgyId = new Map<string, SessionLink>()
    const sessionContext = new Map<string, { used: number; size: number }>()
    const rememberLink = (sessionID: string, directory: string, antigravityId: string) => {
      if (antigravityId) linksByAgyId.set(antigravityId, { sessionID, directory })
    }

    const thread = async (sessionID: string, fallbackDirectory?: string) => {
      let cwd = fallbackDirectory ?? ctx.location.directory
      try {
        const { location } = await ctx.session.get({ sessionID })
        if (location?.directory) cwd = location.directory
      } catch {}
      const key = threadKey(sessionID, cwd)
      const stored = await ctx.storage.get(key)
      const previous = typeof stored === "string" ? stored : undefined
      if (previous) rememberLink(sessionID, cwd, previous)
      return { key, cwd, previous }
    }

    // Context windows and slash commands are learned from real conversations and kept across restarts.
    const contexts = (await ctx.storage.get("contexts") ?? {}) as Record<string, number>
    const stored = await ctx.storage.get("commands")
    let commandList: Command[] = Array.isArray(stored) && stored.length > 0
      ? stored as unknown as Command[]
      : initialCommands(ctx.location.directory)
    const learnContext = (sessionID: string, model: string, used: number, size: number) => {
      if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(size) && size > 0) {
        sessionContext.set(sessionID, { used, size })
      }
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

    // Commands registered before this plugin, such as OpenCode's own /goal. Ours are added under another name.
    const taken = new Set(NATIVE)
    try {
      for (const { name } of (await ctx.command.list()).data) taken.add(name)
    } catch {}

    let changelogCache: { at: number; text: string } | undefined
    const rpc = await ctx.rpc.register(AntigravityRpc, {
      snapshot: async (raw) => {
        const input = raw as { sessionID: string; directory?: string; conversationId?: string }
        const info = await thread(input.sessionID, input.directory)
        const antigravityId = input.conversationId || info.previous
        const usage = sessionContext.get(input.sessionID)
        return inspector.snapshot({
          sessionID: input.sessionID,
          antigravityId,
          activeTurn: sessions.active(info.key),
          contextUsed: usage?.used ?? 0,
          contextSize: usage?.size ?? 0,
        })
      },
      listSwarms: async (raw) => {
        const input = (raw ?? {}) as { directory?: string; limit?: number }
        const directory = input.directory ?? ctx.location.directory
        // Best-effort populate OpenCode session links for this workspace.
        try {
          const page = await ctx.session.list({ directory, archived: false, parentID: null, limit: 50 })
          for (const s of page.data) {
            if (s.model?.providerID !== providerID) continue
            const id = await ctx.storage.get(threadKey(s.id, directory))
            if (typeof id === "string" && id) rememberLink(s.id, directory, id)
          }
        } catch {}
        return {
          items: inspector.listSwarms({
            directory,
            limit: input.limit ?? 30,
            links: linksByAgyId,
          }),
        }
      },
      transcript: async (raw) => {
        const input = raw as { conversationId: string; limit?: number }
        return inspector.transcript(input.conversationId, input.limit ?? 120)
      },
      readFile: async (raw) => {
        const input = raw as { conversationId: string; kind: "task" | "artifact"; name: string }
        return inspector.readFile(input.conversationId, input.kind, input.name)
      },
      commands: async () => ({
        items: commandNames(commandList, taken).map(({ name, command }) => ({
          name,
          target: command.name,
          description: formatDescription(command.description, command.name),
          hint: command.hint ?? "",
          category: (WORKFLOW_COMMANDS.has(command.name) ? "workflow" : "skill") as "workflow" | "skill",
        })),
      }),
      changelog: async (raw) => {
        const input = (raw ?? {}) as { limit?: number }
        const now = Date.now()
        if (!changelogCache || now - changelogCache.at > 10 * 60_000) {
          changelogCache = { at: now, text: await readChangelog(binary) }
        }
        const limit = input.limit ?? 180
        const lines = changelogCache.text.split(/\r?\n/)
        const text = limit > 0 && lines.length > limit ? lines.slice(0, limit).join("\n") + "\n…" : changelogCache.text
        return { text }
      },
    })

    const lastEmit = new Map<string, number>()
    const emitActivity = (sessionID: string, antigravityId: string | undefined, reason: string, immediate = false) => {
      const now = Date.now()
      const prev = lastEmit.get(sessionID) ?? 0
      if (!immediate && now - prev < 500) return
      lastEmit.set(sessionID, now)
      void rpc.events.emit("activity", {
        sessionID,
        ...(antigravityId ? { antigravityId } : {}),
        reason,
      }).catch(() => {})
    }

    const titles = new Map<string, string>()
    const cleanup = async () => {
      for await (const event of ctx.event.subscribe({ types: ["session.deleted", "session.archived"], signal: shutdown.signal })) {
        if (event.location?.directory !== ctx.location.directory) continue
        const id = event.data.sessionID
        const key = threadKey(id, event.location.directory)
        sessions.closeIdle(key)
        titles.delete(id)
        sessionContext.delete(id)
        lastEmit.delete(id)
        if (event.type === "session.deleted") await ctx.storage.remove(key)
      }
    }
    void cleanup().catch(error => {
      if (!shutdown.signal.aborted) console.warn("Antigravity session cleanup stopped:", error)
    })

    if (ctx.options.subagents !== false) await ctx.agent.transform(editor => {
      const preferred = catalog.resolveSubagentModel(
        typeof ctx.options.subagentModel === "string" ? ctx.options.subagentModel : undefined,
      )
      const entries: readonly (readonly [string, { readonly id: string; readonly name: string }, string | undefined])[] = [
        ...(preferred ? [["antigravity", preferred.model, preferred.variant] as const] : []),
        ...catalog.models.map(m => [`antigravity-${m.id}`, m, undefined] as const),
      ]
      for (const [id, model, variant] of entries) {
        if (editor.get(id)) continue
        editor.update(id, agent => {
          agent.mode = "subagent"
          agent.model = {
            providerID,
            id: Model.ID.make(model.id),
            ...(variant ? { variant: Model.VariantID.make(variant) } : {}),
          }
          agent.description = `Delegate a self-contained task to ${model.name} (Google Antigravity). It uses its own tools; approvals follow your OpenCode permissions.`
          agent.permissions.push({ action: "subagent", resource: "*", effect: "deny" })
        })
      }
    })

    await ctx.command.transform(editor => {
      for (const { name, command } of commandNames(commandList, taken)) {
        editor.add({
          name,
          description: `${formatDescription(command.description, command.name)} (Antigravity)`,
          async execute({ sessionID, prompt, delivery }) {
            const args = prompt.text.trim()
            if (command.name === "swarm") {
              const info = await thread(sessionID)
              const hasSwarm = info.previous
                ? !!inspector.snapshot({ sessionID, antigravityId: info.previous }).swarm
                : false
              if (isSwarmBoardInvocation(args, hasSwarm)) {
                await rpc.events.emit("openPanel", {
                  sessionID,
                  view: "board",
                  ...(hasSwarm && info.previous ? { conversationId: info.previous } : {}),
                })
                return
              }
            }
            const { model } = await ctx.session.get({ sessionID })
            if (model?.providerID !== providerID) throw new Error(`/${name} needs an Antigravity model. Choose one with /models.`)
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
        models: catalog.models.map(({ id, name, variants }) => {
          const base = Model.Info.default(providerID, Model.ID.make(id))
          const context = contexts[family(id)] ?? contexts[id]
          return {
            ...base, name,
            capabilities: { ...Model.Capabilities.default(), input: ["text", "image", "pdf"] },
            limit: context ? { ...base.limit, context } : base.limit,
            variants: variants.map(v => ({ id: Model.VariantID.make(v) })),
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
    // Also migrate legacy effort-suffixed session model IDs (e.g. `gemini-helium-high`) to the grouped model + variant.
    await ctx.session.hook("prompt", async event => {
      try {
        const session = await ctx.session.get({ sessionID: event.sessionID })
        if (session.model?.providerID === providerID) {
          const migrated = catalog.migrateModel(session.model.id, session.model.variant)
          if (migrated) {
            await ctx.session.switchModel({
              sessionID: event.sessionID,
              model: {
                providerID,
                id: Model.ID.make(migrated.id),
                variant: Model.VariantID.make(migrated.variant),
              },
            })
          }
        }
        if (event.delivery === "steer") {
          const cwd = session.location?.directory ?? ctx.location.directory
          sessions.release(threadKey(event.sessionID, cwd))
        }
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
          const resolved = catalog.resolve(event.model.id, event.model.variant)
          await sessions.run(key, {
            ...common, cwd, previous, mode: "default",
            model: resolved.rawModel, modelFamily: resolved.familyModel, compact: true,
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
      const resolved = catalog.resolve(event.model.id, event.model.variant)
      let activeAgyId = previous
      emitActivity(sessionID, activeAgyId, "turn.start", true)
      event.response = stream(event.model.id, AbortSignal.any([shutdown.signal, request.signal]), (write, signal, activity, finish) =>
        sessions.run(key, {
          ...common, systemAppend: instructions, cwd, previous, mode,
          model: resolved.rawModel, modelFamily: resolved.familyModel, effort: resolved.effort,
          prompt: prompt(messages, !!previous), recover: () => prompt(messages, false), write, signal, activity, finish,
          onSession: id => {
            activeAgyId = id
            rememberLink(sessionID, cwd, id)
            emitActivity(sessionID, id, "session.linked", true)
          },
          remember: async id => {
            activeAgyId = id
            rememberLink(sessionID, cwd, id)
            await ctx.storage.set(key, id)
          },
          onTool: info => {
            if (info.title && ORCHESTRATION_RE.test(info.title)) {
              emitActivity(sessionID, activeAgyId, "orchestration", true)
            } else {
              emitActivity(sessionID, activeAgyId, "tool", false)
            }
          },
          commands: learnCommands,
          context: (used, size) => learnContext(sessionID, event.model.id, used, size),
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
        }).finally(() => {
          emitActivity(sessionID, activeAgyId, "turn.end", true)
        }))
    }, scope)

    return async () => {
      shutdown.abort()
      sessions.close()
      await Promise.allSettled([rpc.dispose()])
    }
  },
})
