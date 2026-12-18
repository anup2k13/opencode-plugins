/**
 * Host adapter: the one place that knows how OpenCode's plugin context is shaped.
 *
 * The SDK typings we compile against (2.5.1) and the running host (2.6.3) disagree on several method paths,
 * as WP1 recorded by introspecting the live `context.client`. Permissions live at `client.permission.*`, not
 * `client.session.permission.*`; messages at `client.message.list`; speech under `client.experimental.generate`.
 * Rather than guessing, every call is looked up at runtime. A missing method yields an explicit
 * `HostUnsupported` error, so the executor can say "not available in this OpenCode version" instead of
 * silently trying a different path.
 *
 * The executor depends only on the `HostApi` interface, which keeps it testable with an in-memory fake.
 */

export interface ModelRef {
  readonly providerID: string
  readonly modelID: string
  readonly variant?: string
}

export type Delivery = "steer" | "queue"

export interface PromptFile {
  /** `file:` URI (with optional `?start=N&end=M`), `data:` or `media:` URL. */
  readonly url: string
  readonly mime?: string
  readonly filename?: string
}

export interface PermissionView {
  readonly id: string
  readonly sessionID: string
  /** Tool or action name, e.g. "shell", "edit", "read". */
  readonly action: string
  /** Human-readable targets (commands, paths). Untrusted text: never interpret it. */
  readonly resources: readonly string[]
  readonly title?: string
}

export interface FormFieldOption {
  readonly value: string
  readonly label: string
  readonly description?: string
}

export interface FormFieldView {
  readonly key: string
  readonly type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external"
  readonly title?: string
  readonly description?: string
  readonly required: boolean
  readonly hidden: boolean
  readonly options: readonly FormFieldOption[]
  readonly minItems?: number
  readonly maxItems?: number
  readonly url?: string
}

export interface FormView {
  readonly id: string
  readonly sessionID: string
  readonly title: string
  readonly fields: readonly FormFieldView[]
}

export type FormAnswerValue = string | number | boolean | readonly string[]

export class HostUnsupported extends Error {
  constructor(readonly capability: string) {
    super(`This OpenCode version does not support ${capability}`)
    this.name = "HostUnsupported"
  }
}

/** Everything Sayso asks of OpenCode. Each method maps to one verified 2.6.3 path. */
export interface HostApi {
  directory?(): string | undefined
  ready?(sid: string): boolean
  syncTarget?(sid: string): Promise<void>
  findFiles?(query: string): Promise<string[]>
  readonly version: string

  // Commands
  /** True when the command is registered and enabled right now (dispatch is a silent no-op otherwise). */
  isReachable(commandID: string): boolean
  /** Dispatches a reachable command. Returns false without dispatching when it isn't reachable. */
  dispatch(commandID: string, input?: string): boolean
  mode(): string

  // Navigation
  route(): { readonly type: "home" } | { readonly type: "session"; readonly sessionID: string } | { readonly type: "plugin"; readonly name: string }
  openSession(sessionID: string): void
  goHome(): void
  tabsEnabled(): boolean
  tabs(): readonly { readonly sessionID: string; readonly active: boolean; readonly busy: boolean }[]
  focusTab(sessionID: string): boolean
  closeTab(sessionID?: string): boolean

  // Sessions
  createSession(input: { readonly title?: string; readonly agent?: string; readonly model?: ModelRef; readonly id?: string }): Promise<{ readonly id: string }>
  sessionStatus(sessionID: string): "idle" | "running"
  sessionFamily(sessionID: string): readonly string[]
  sessionTitle(sessionID: string): string | undefined
  sessionCost(sessionID: string): number
  /** Sends a prompt with an explicit delivery (never rely on the host default). `id` makes retries idempotent. */
  prompt(sessionID: string, input: { readonly id: string; readonly text: string; readonly delivery: Delivery; readonly files?: readonly PromptFile[] }): Promise<{ readonly id: string }>
  interrupt(sessionID: string): Promise<{ readonly interrupted: boolean }>
  background(sessionID: string): Promise<void>
  compact(sessionID: string): Promise<void>
  switchModel(sessionID: string, model: ModelRef): Promise<void>
  switchAgent(sessionID: string, agent: string): Promise<void>
  runCommand(sessionID: string, name: string, args: string, delivery: Delivery): Promise<void>
  /** Runs one shell command in the session's directory (`session.shell`); output lands in the session. */
  shell(sessionID: string, input: { readonly id: string; readonly command: string }): Promise<void>
  /** Connects or disconnects an MCP server at runtime (2.6.3: `experimental.mcp.connect|disconnect`). */
  mcp(name: string, op: "connect" | "disconnect"): Promise<void>
  lastAssistantText(sessionID: string): string | undefined

  // Permissions and forms (scanned over the session family: a child's request takes over the parent prompt)
  pendingPermissions(sessionID: string): readonly PermissionView[]
  /** "always" is deliberately not representable: persistent grants are never made by voice. */
  replyPermission(sessionID: string, requestID: string, decision: "once" | "reject", message?: string): Promise<void>
  pendingForms(sessionID: string): readonly FormView[]
  replyForm(sessionID: string, formID: string, answer: Readonly<Record<string, FormAnswerValue>>): Promise<void>
  cancelForm(sessionID: string, formID: string): Promise<void>

  // Model and variant of the prompt
  currentModel(): ModelRef | undefined
  variants(): readonly string[]
  setVariant(variant: string | undefined): boolean

  // Text generation for the planner and summaries
  generateText(input: { readonly prompt: string; readonly model: ModelRef; readonly signal?: AbortSignal }): Promise<string>
}

// ---------------------------------------------------------------------------------------------
// Adapter over the live plugin context
// ---------------------------------------------------------------------------------------------

type Fn = (...args: unknown[]) => unknown

/** Resolves `a.b.c` on an object and returns a bound function, or undefined when any link is missing. */
export function resolveMethod(root: unknown, path: string): Fn | undefined {
  const parts = path.split(".")
  let owner: unknown = undefined
  let cur: unknown = root
  for (const part of parts) {
    if (cur === null || (typeof cur !== "object" && typeof cur !== "function")) return undefined
    owner = cur
    cur = (cur as Record<string, unknown>)[part]
  }
  return typeof cur === "function" ? (cur as Fn).bind(owner) : undefined
}

/** First path that resolves to a function wins. Lists newest host shape first. */
function pick(root: unknown, capability: string, ...paths: string[]): Fn {
  for (const p of paths) {
    const fn = resolveMethod(root, p)
    if (fn) return fn
  }
  throw new HostUnsupported(capability)
}

/** Unwraps `{ data }` responses from the generated client; passes plain values through. */
function unwrap<T>(value: unknown): T {
  if (value && typeof value === "object" && "data" in value && Object.keys(value as object).length <= 3) {
    return (value as { data: T }).data
  }
  return value as T
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined
}

function toPermissionView(raw: unknown, fallbackSession: string): PermissionView | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const r = raw as Record<string, unknown>
  const id = asString(r.id)
  if (!id) return undefined
  const resources: string[] = []
  const pushAll = (v: unknown) => {
    if (typeof v === "string") resources.push(v)
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") resources.push(x)
  }
  pushAll(r.resource)
  pushAll(r.resources)
  pushAll(r.patterns)
  pushAll(r.pattern)
  return {
    id,
    sessionID: asString(r.sessionID) ?? fallbackSession,
    action: asString(r.action) ?? asString(r.permission) ?? asString(r.type) ?? "tool",
    resources,
    title: asString(r.title),
  }
}

function toFormView(raw: unknown, fallbackSession: string): FormView | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const r = raw as Record<string, unknown>
  const id = asString(r.id)
  if (!id || !Array.isArray(r.fields)) return undefined
  const fields: FormFieldView[] = []
  for (const f of r.fields as unknown[]) {
    if (!f || typeof f !== "object") continue
    const x = f as Record<string, unknown>
    const type = asString(x.type)
    const key = asString(x.key)
    if (!key || !type) continue
    if (!["string", "number", "integer", "boolean", "multiselect", "external"].includes(type)) continue
    const options: FormFieldOption[] = Array.isArray(x.options)
      ? (x.options as unknown[]).flatMap((o) => {
          const oo = o as Record<string, unknown>
          const value = asString(oo?.value)
          const label = asString(oo?.label)
          return value !== undefined && label !== undefined ? [{ value, label, description: asString(oo.description) }] : []
        })
      : []
    fields.push({
      key,
      type: type as FormFieldView["type"],
      title: asString(x.title),
      description: asString(x.description),
      required: x.required === true,
      hidden: x.hidden === true,
      options,
      minItems: typeof x.minItems === "number" ? x.minItems : undefined,
      maxItems: typeof x.maxItems === "number" ? x.maxItems : undefined,
      url: asString(x.url),
    })
  }
  return { id, sessionID: asString(r.sessionID) ?? fallbackSession, title: asString(r.title) ?? "Question", fields }
}

/** Text of the newest assistant message, joined from its text parts. */
function extractLastAssistantText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Record<string, unknown> | undefined
    if (!m) continue
    const role = asString(m.role) ?? asString((m.info as Record<string, unknown> | undefined)?.role) ?? asString(m.type)
    if (role !== "assistant") continue
    const parts = (m.parts ?? m.content) as unknown
    if (typeof parts === "string") return parts
    if (Array.isArray(parts)) {
      const text = parts
        .map((p) => {
          const pp = p as Record<string, unknown>
          return pp && (pp.type === "text" || pp.type === undefined) ? asString(pp.text) ?? "" : ""
        })
        .filter(Boolean)
        .join("\n")
      if (text) return text
    }
    const text = asString(m.text)
    if (text) return text
  }
  return undefined
}

/**
 * The minimal structural view of the plugin context this adapter touches. Declared loosely on purpose:
 * the compiled-against typings lag the running host.
 */
export interface PluginContextLike {
  readonly app: { readonly version: string }
  readonly client: unknown
  readonly data: unknown
  readonly keymap: {
    commands(): readonly { readonly id?: string; readonly enabled?: boolean | (() => boolean) }[]
    dispatch(id: string, input?: string): void
    readonly mode: { current(): string }
  }
  readonly ui: unknown
  readonly location?: unknown
}

export function createHostApi(context: PluginContextLike): HostApi {
  const { client, data, ui, keymap } = context
  const location = () => context.location ?? resolveMethod(data, "location.default")?.()

  const isReachable = (commandID: string): boolean => {
    for (const c of keymap.commands()) {
      if (c.id !== commandID) continue
      const enabled = typeof c.enabled === "function" ? c.enabled() : c.enabled
      return enabled !== false
    }
    return false
  }

  const permissionsOf = (sid: string): unknown[] => {
    const list = resolveMethod(data, "session.permission.list")?.(sid)
    return Array.isArray(list) ? list : []
  }
  const formsOf = (sid: string): unknown[] => {
    const list = resolveMethod(data, "session.form.list")?.(sid, location())
    return Array.isArray(list) ? list : []
  }
  const family = (sid: string): readonly string[] => {
    const fam = resolveMethod(data, "session.family")?.(sid)
    const ids = Array.isArray(fam) ? fam.filter((x): x is string => typeof x === "string") : []
    return ids.includes(sid) ? ids : [sid, ...ids]
  }

  return {
    version: context.app.version,
    directory: () => asString((location() as {directory?: string} | undefined)?.directory),
    async findFiles(query) {
      const directory = this.directory?.()
      if (!directory) throw new HostUnsupported("a verified project directory")
      const result = unwrap<unknown>(await pick(client, "project file search", "file.find")(
        { query, type: "file", limit: 60, location: { directory } }, { signal: AbortSignal.timeout(3000) }))
      if (!Array.isArray(result)) return []
      return result.flatMap(entry => entry?.type === "file" && typeof entry.path === "string" ? [entry.path] : [])
    },
    async syncTarget(sid) {
      await Promise.all([
        resolveMethod(data, "session.permission.sync")?.(sid),
        resolveMethod(data, "session.form.sync")?.(sid, location()),
      ])
    },
    ready(sid) {
      if (!this.directory?.()) return false
      const status = resolveMethod(data, "session.status")?.(sid)
      return (status === "idle" || status === "running") && family(sid).every(id =>
        Array.isArray(resolveMethod(data, "session.permission.list")?.(id)) &&
        Array.isArray(resolveMethod(data, "session.form.list")?.(id, location())))
    },

    isReachable,
    dispatch(commandID, input) {
      if (!isReachable(commandID)) return false
      keymap.dispatch(commandID, input)
      return true
    },
    mode: () => keymap.mode.current(),

    route() {
      const r = resolveMethod(ui, "router.current")?.() as Record<string, unknown> | undefined
      if (r?.type === "session" && typeof r.sessionID === "string") return { type: "session", sessionID: r.sessionID }
      if (r?.type === "plugin") return { type: "plugin", name: asString(r.name) ?? "" }
      return r?.type === "home" ? { type: "home" } : { type: "plugin", name: "unknown" }
    },
    openSession(sessionID) {
      pick(ui, "navigation", "router.navigate")({ type: "session", sessionID })
    },
    goHome() {
      pick(ui, "navigation", "router.navigate")({ type: "home" })
    },
    tabsEnabled: () => resolveMethod(ui, "tabs.enabled")?.() === true,
    tabs() {
      const list = resolveMethod(ui, "tabs.list")?.()
      return Array.isArray(list) ? (list as { sessionID: string; active: boolean; busy: boolean }[]) : []
    },
    focusTab: (sessionID) => resolveMethod(ui, "tabs.focus")?.(sessionID) === true,
    closeTab: (sessionID) => resolveMethod(ui, "tabs.close")?.(sessionID) === true,

    async createSession(input) {
      const fn = pick(client, "creating sessions", "session.create")
      const directory = this.directory?.()
      if (!directory) throw new HostUnsupported("a verified project directory")
      const res = unwrap<Record<string, unknown>>(
        await fn({
          location: { directory },
          ...(input.id ? { id: input.id } : {}),
          ...(input.title ? { title: input.title } : {}),
          ...(input.agent ? { agent: input.agent } : {}),
          ...(input.model
            ? { model: { providerID: input.model.providerID, id: input.model.modelID, ...(input.model.variant ? { variant: input.model.variant } : {}) } }
            : {}),
        }),
      )
      const id = asString(res?.id)
      if (!id) throw new Error("OpenCode did not return a session ID")
      return { id }
    },
    sessionStatus: (sid) => (resolveMethod(data, "session.status")?.(sid) === "running" ? "running" : "idle"),
    sessionFamily: family,
    sessionTitle: (sid) => asString((resolveMethod(data, "session.get")?.(sid) as Record<string, unknown> | undefined)?.title),
    sessionCost: (sid) => {
      const c = resolveMethod(data, "session.cost")?.(sid)
      return typeof c === "number" ? c : 0
    },
    async prompt(sessionID, input) {
      const fn = pick(client, "sending prompts", "session.prompt")
      const res = unwrap<Record<string, unknown>>(
        await fn({
          sessionID,
          id: input.id,
          text: input.text,
          delivery: input.delivery,
          ...(input.files?.length ? { files: input.files.map(f => ({ uri: f.url, name: f.filename })) } : {}),
        }),
      )
      return { id: asString(res?.id) ?? input.id }
    },
    async interrupt(sessionID) {
      const fn = pick(client, "interrupting", "session.interrupt")
      const res = unwrap<Record<string, unknown>>(await fn({ sessionID }))
      return { interrupted: res?.interrupted === true }
    },
    async background(sessionID) {
      await pick(client, "backgrounding tools", "session.background")({ sessionID })
    },
    async compact(sessionID) {
      await pick(client, "compacting", "session.compact")({ sessionID })
    },
    async switchModel(sessionID, model) {
      await pick(client, "switching models", "session.switchModel")({
        sessionID,
        model: { providerID: model.providerID, id: model.modelID, ...(model.variant ? { variant: model.variant } : {}) },
      })
    },
    async switchAgent(sessionID, agent) {
      await pick(client, "switching agents", "session.switchAgent")({ sessionID, agent })
    },
    async runCommand(sessionID, name, args, delivery) {
      await pick(client, "running commands", "session.command")({ sessionID, name, text: args, delivery })
    },
    async shell(sessionID, input) {
      await pick(client, "shell commands", "session.shell")({ sessionID, id: input.id, command: input.command })
    },
    async mcp(name, op) {
      await pick(client, "MCP connections", `experimental.mcp.${op}`, `mcp.${op}`)({ server: name })
    },
    lastAssistantText(sessionID) {
      return extractLastAssistantText(resolveMethod(data, "session.message.list")?.(sessionID))
    },

    pendingPermissions(sessionID) {
      return family(sessionID).flatMap((sid) =>
        permissionsOf(sid).flatMap((p) => {
          const v = toPermissionView(p, sid)
          return v ? [v] : []
        }),
      )
    },
    async replyPermission(sessionID, requestID, decision, message) {
      // 2.6.3: client.permission.reply; data.session.permission.reply exists too but is untyped.
      const fn = pick(client, "answering permissions", "permission.reply", "session.permission.reply")
      await fn({ sessionID, requestID, decision, ...(message ? { message } : {}) })
    },
    pendingForms(sessionID) {
      return family(sessionID).flatMap((sid) =>
        formsOf(sid).flatMap((f) => {
          const v = toFormView(f, sid)
          return v ? [v] : []
        }),
      )
    },
    async replyForm(sessionID, formID, answer) {
      const viaData = resolveMethod(data, "session.form.reply")
      if (viaData) return void (await viaData({ sessionID, formID, answer }, location()))
      await pick(client, "answering questions", "session.form.reply")({ sessionID, formID, answer })
    },
    async cancelForm(sessionID, formID) {
      const viaData = resolveMethod(data, "session.form.cancel")
      if (viaData) return void (await viaData({ sessionID, formID }, location()))
      await pick(client, "cancelling questions", "session.form.cancel")({ sessionID, formID })
    },

    currentModel() {
      const m = resolveMethod(ui, "model.current")?.() as Record<string, unknown> | undefined
      const providerID = asString(m?.providerID)
      const modelID = asString(m?.modelID)
      return providerID && modelID ? { providerID, modelID, variant: asString(m?.variant) } : undefined
    },
    variants() {
      const v = resolveMethod(ui, "model.variant.list")?.()
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
    },
    setVariant: (variant) => resolveMethod(ui, "model.variant.set")?.(variant) === true,

    async generateText({ prompt, model, signal }) {
      const fn = pick(client, "text generation", "experimental.generate.text", "generate.text")
      const res = await fn({ prompt, model: { providerID: model.providerID, id: model.modelID } }, signal ? { signal } : undefined)
      const value = unwrap<unknown>(res)
      if (typeof value === "string") return value
      const text = asString((value as Record<string, unknown> | undefined)?.text)
      if (text === undefined) throw new Error("Text generation returned no text")
      return text
    },
  }
}
