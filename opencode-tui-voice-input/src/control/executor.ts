/**
 * Executor: turns policy-approved Actions into host calls and reports honestly what happened.
 *
 * Rules (spec §6.3, Astra §A, WP1 findings):
 * - Prefer direct APIs with observable results; fall back to `dispatch` only for UI-only commands, and only
 *   after checking the command is reachable (dispatch is a silent no-op otherwise).
 * - Never retry an uncertain effect and never fall through to a second mechanism after a first one ran.
 * - Distinguish "done" (verified), "requested" (sent, not observable) and "failed"/"unsupported".
 * - Prompts carry an explicit delivery and a fresh idempotency ID per attempt; IDs are never reused after a
 *   cancel because the host does not deduplicate a replayed ID once its item was cancelled.
 * - The voice draft is owned by Sayso and sent through `session.prompt`; the native prompt is never rewritten.
 */
import { HostUnsupported, type Delivery as HostDelivery, type HostApi, type ModelRef } from "./compat.ts"
import type { Action, Delivery, VoiceListKind, VoiceOp } from "./types.ts"

export type ExecStatus = "done" | "requested" | "failed" | "unsupported" | "unavailable"

export interface ExecResult {
  readonly status: ExecStatus
  /** Short, speakable outcome ("New session.", "Queued."). */
  readonly message: string
  /** Session the action ended up targeting, when relevant (chains use it). */
  readonly sessionID?: string
}

/** The plugin-owned voice draft as the executor needs it. */
export interface DraftPort {
  files?(): readonly import("./compat.ts").PromptFile[]
  captureClear?(): () => void
  text(): string
  stage(text: string): void
  clear(): void
}

export interface VoiceListPort {
  open(kind: VoiceListKind, filter?: string): ExecResult
  pick(listID: string, revision: number, row: number): Promise<ExecResult>
  page(listID: string, revision: number, dir: "next" | "previous"): ExecResult
  filter(listID: string, revision: number, filter: string): ExecResult
}

import { Questions } from "./questions.ts"

export interface VoiceOpsPort {
  run(op: VoiceOp): ExecResult | Promise<ExecResult>
}

export interface StatusPort {
  describe(topic: "activity" | "cost" | "usage" | "changes" | "help" | "history", sessionID: string | undefined): Promise<string>
}

export interface ExecutorDeps {
  readonly host: HostApi
  readonly draft: DraftPort
  readonly lists: VoiceListPort
  readonly voice: VoiceOpsPort
  readonly status: StatusPort
  /** Generates unique message IDs for prompt idempotency (default: random). */
  readonly newMessageID?: () => string
  /** Waits one host tick so reactive state can settle before verifying (default: macrotask). */
  readonly settle?: () => Promise<void>
}

const done = (message: string, sessionID?: string): ExecResult => ({ status: "done", message, sessionID })
const requested = (message: string, sessionID?: string): ExecResult => ({ status: "requested", message, sessionID })
const failed = (message: string): ExecResult => ({ status: "failed", message })
const unavailable = (message: string): ExecResult => ({ status: "unavailable", message })

function randomMessageID(): string {
  // Session.Message.ID values are prefixed "msg_"; the suffix only needs to be unique.
  return `msg_sayso_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

const TAB_COMMAND: Record<string, string> = {
  next: "session.tab.next",
  previous: "session.tab.previous",
  close: "session.tab.close",
  reopen: "session.tab.reopen",
  nextUnread: "session.tab.next_unread",
}

export class Executor {
  private readonly questions = new Questions()
  private readonly newMessageID: () => string
  private readonly settle: () => Promise<void>

  constructor(private readonly deps: ExecutorDeps) {
    this.newMessageID = deps.newMessageID ?? randomMessageID
    this.settle = deps.settle ?? (() => new Promise((resolve) => setTimeout(resolve, 0)))
  }

  private currentSession(): string | undefined {
    const r = this.deps.host.route()
    return r.type === "session" ? r.sessionID : undefined
  }

  /** Runs one action. Never throws: host errors become `failed`/`unsupported` results. */
  async run(action: Action): Promise<ExecResult> {
    try {
      return await this.runUnsafe(action)
    } catch (err) {
      if (err instanceof HostUnsupported) return { status: "unsupported", message: `Not available in this OpenCode version (${err.capability}).` }
      return failed(`That didn't work: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * Runs a bounded chain (≤ 4 steps). A leading `newSession` followed by model/agent switches and a prompt is
   * folded into one `session.create` with model and agent, because the native "new session" command opens a
   * blank composer without a session ID (WP1), so later steps would have nothing to target.
   * Stops at the first step that isn't done/requested and reports what completed.
   */
  async runChain(steps: readonly Action[]): Promise<{ readonly results: readonly ExecResult[]; readonly completed: number }> {
    const results: ExecResult[] = []
    const directory = this.deps.host.directory?.()
    let bound = this.currentSession()
    let rest = steps
    if (steps[0]?.type === "newSession" && steps.length > 1) {
      const folded = await this.createFoldedSession(steps)
      results.push(folded.result)
      if (folded.result.status !== "done") return { results, completed: 0 }
      rest = folded.remaining
      bound = folded.result.sessionID
    }
    for (const step of rest) {
      if (this.currentSession() !== bound || directory !== this.deps.host.directory?.()) {
        results.push(unavailable("Session changed. Remaining steps cancelled."))
        break
      }
      const r = await this.run(step)
      results.push(r)
      if (r.status !== "done") {
        if (r.status === "requested" && step !== rest.at(-1)) results.push(unavailable("Waiting for OpenCode. Remaining steps cancelled."))
        break
      }
    }
    const completed = results.filter((r) => r.status === "done" || r.status === "requested").length
    return { results, completed }
  }

  private async createFoldedSession(steps: readonly Action[]): Promise<{ result: ExecResult; remaining: readonly Action[] }> {
    let model: ModelRef | undefined = this.deps.host.currentModel()
    let agent: string | undefined
    let i = 1
    for (; i < steps.length; i++) {
      const s = steps[i]!
      if (s.type === "switchModel") model = { providerID: s.providerID, modelID: s.modelID, variant: s.variant }
      else if (s.type === "switchAgent") agent = s.agent
      else break
    }
    const original = this.currentSession()
    const directory = this.deps.host.directory?.()
    const { id } = await this.deps.host.createSession({ model, agent })
    if (this.currentSession() !== original || directory !== this.deps.host.directory?.()) {
      return { result: unavailable("Session created, but the target changed."), remaining: [] }
    }
    this.deps.host.openSession(id)
    await this.settle()
    await this.deps.host.syncTarget?.(id)
    if (this.currentSession() !== id || directory !== this.deps.host.directory?.() || this.deps.host.ready?.(id) === false) {
      return { result: unavailable("Could not verify the new session."), remaining: [] }
    }
    const remaining = steps.slice(i).map((s) => (s.type === "prompt" && s.target === "new" ? { ...s, target: "current" as const } : s))
    const parts = ["New session", model ? `with ${model.modelID}` : "", agent ? `in ${agent} mode` : ""].filter(Boolean).join(" ")
    return { result: done(`${parts}.`, id), remaining }
  }

  private async runUnsafe(action: Action): Promise<ExecResult> {
    const { host } = this.deps
    switch (action.type) {
      case "attach":
        return unavailable("Files must be attached to the active voice draft.")
      case "dispatch": {
        if (!host.dispatch(action.commandID, action.input)) return unavailable("That command isn't available right now.")
        return requested("Requested.")
      }

      case "newSession": {
        // Plain "new session": the native command keeps the old session's draft and opens a blank composer.
        if (host.dispatch("session.new")) return requested("New session.")
        const { id } = await host.createSession({})
        host.openSession(id)
        return done("New session.", id)
      }

      case "openSession": {
        host.openSession(action.sessionID)
        await this.settle()
        const r = host.route()
        if (r.type === "session" && r.sessionID === action.sessionID) {
          return done(`Opened ${host.sessionTitle(action.sessionID) ?? "the session"}.`, action.sessionID)
        }
        return failed("I couldn't open that session.")
      }

      case "tab": {
        if (action.op === "select" || action.index !== undefined) {
          if (action.index === undefined) return unavailable("Which tab?")
          const id = `session.tab.select.${action.index}`
          return host.dispatch(id) ? requested(`Tab ${action.index}.`) : unavailable(`There's no tab ${action.index}.`)
        }
        const id = TAB_COMMAND[action.op]
        if (!id) return unavailable("I can't do that with tabs.")
        return host.dispatch(id) ? requested("Done.") : unavailable("Tabs aren't available right now.")
      }

      case "interrupt": {
        const sid = this.currentSession()
        if (!sid) return unavailable("Nothing is running here.")
        const { interrupted } = await host.interrupt(sid)
        return interrupted ? done("Stopped.", sid) : done("It wasn't running.", sid)
      }

      case "background": {
        const sid = this.currentSession()
        if (!sid) return unavailable("Open a session first.")
        await host.background(sid)
        return requested("Sent to the background.", sid)
      }

      case "switchModel": {
        const sid = this.currentSession()
        if (!sid) return unavailable("Open a session first to switch models.")
        await host.switchModel(sid, { providerID: action.providerID, modelID: action.modelID, variant: action.variant })
        return requested(`Switched to ${action.modelID}. It applies from the next reply.`, sid)
      }

      case "switchVariant": {
        if (action.variant !== undefined && !host.variants().includes(action.variant)) {
          return unavailable(`This model has no ${action.variant} setting.`)
        }
        return host.setVariant(action.variant) ? done(action.variant ? `${action.variant}.` : "Default effort.") : failed("I couldn't change that.")
      }

      case "switchAgent": {
        const sid = this.currentSession()
        if (!sid) return unavailable("Open a session first to switch agents.")
        await host.switchAgent(sid, action.agent)
        return requested(`${action.agent} agent.`, sid)
      }

      case "permission": {
        const sid = this.currentSession()
        if (!sid) return unavailable("There's no session here.")
        const request = host.pendingPermissions(sid).find((p) => p.id === action.requestID)
        if (!request) return unavailable("That request is no longer waiting.")
        await host.replyPermission(request.sessionID, request.id, action.reply)
        return done(action.reply === "once" ? "Allowed once." : "Rejected.", request.sessionID)
      }

      case "formAnswer": {
        const sid = this.currentSession()
        if (!sid) return unavailable("There's no session here.")
        const form = host.pendingForms(sid).find((f) => f.id === action.formID)
        if (!form) return unavailable("That question is no longer open.")
        if ((action.answer as { op?: string } | null)?.op === "cancel") {
          await host.cancelForm(form.sessionID, form.id)
          return done("Question cancelled.")
        }
        const answer = this.questions.answer(form, action.answer)
        if (typeof answer === "string") return done(answer)
        await host.replyForm(form.sessionID, form.id, answer)
        return done("Answered.", form.sessionID)
      }

      case "serverCommand": {
        const sid = this.currentSession()
        if (!sid) return unavailable("Open a session first.")
        await host.runCommand(sid, action.name, action.args ?? "", "steer")
        return requested(`Running /${action.name}.`, sid)
      }

      case "shell": {
        // Reaches here only after policy's high-risk "confirm shell" challenge. `session.shell` takes an
        // idempotency ID and records output in the session, leaving the native draft untouched.
        const sid = this.currentSession()
        if (!sid) return unavailable("Open a session first.")
        await host.shell(sid, { id: this.newMessageID(), command: action.command })
        return requested("Running it.", sid)
      }

      case "prompt":
        return this.sendText(action.text, action.delivery, action.target)

      case "send": {
        const text = this.deps.draft.text().trim()
        if (!text) return unavailable("There's nothing to send.")
        const clear = this.deps.draft.captureClear?.() ?? (() => this.deps.draft.clear())
        const r = await this.sendText(text, action.delivery, "current", this.deps.draft.files?.())
        if (r.status === "done" || r.status === "requested") clear()
        return r
      }

      case "stage":
        this.deps.draft.stage(action.text)
        return done("Draft ready.")

      case "draftEdit":
        // Draft edits are applied by the VoiceDraft owner (draft.ts) before reaching the executor.
        return unavailable("Draft edits are handled by the draft.")

      case "openVoiceList":
        return this.deps.lists.open(action.list, action.filter)

      case "voiceListPick":
        return this.deps.lists.pick(action.listID, action.revision, action.row)

      case "voiceListPage":
        return this.deps.lists.page(action.listID, action.revision, action.dir)

      case "voiceListFilter":
        return this.deps.lists.filter(action.listID, action.revision, action.filter)

      case "useSkill": {
        // Skills are listed as slash commands (catalog kind "skill") and run through the same command route.
        const sid = this.currentSession()
        if (!sid) return unavailable("Open a session first.")
        await host.runCommand(sid, action.name, action.args ?? "", "steer")
        return requested(`Using the ${action.name} skill.`, sid)
      }

      case "mcp": {
        await host.mcp(action.name, action.op)
        return requested(action.op === "connect" ? `Connecting ${action.name}.` : `Disconnected ${action.name}.`)
      }

      case "status":
        return done(await this.deps.status.describe(action.topic, this.currentSession()))

      case "read":
        return this.read(action.what)

      case "voice":
        return this.deps.voice.run(action.op)
    }
  }

  /**
   * Sends text to the agent. `auto` delivery is only legal on an idle session (policy holds it otherwise),
   * and is sent as `steer`, which starts an idle session immediately. If the session turned busy in between,
   * `auto` degrades to `queue` so it never cuts into running work unasked.
   */
  private async sendText(text: string, delivery: Delivery, target: "current" | "new", files?: readonly import("./compat.ts").PromptFile[]): Promise<ExecResult> {
    const { host } = this.deps
    let sid = target === "current" ? this.currentSession() : undefined
    if (!sid) {
      if (target === "current" && host.route().type !== "home") return unavailable("No active session.")
      const original = JSON.stringify(host.route())
      const directory = host.directory?.()
      // A new session takes the model picked in the prompt (the home prompt shows it), like typing would.
      const model = host.currentModel()
      const created = await host.createSession(model ? { model } : {})
      if (original !== JSON.stringify(host.route()) || directory !== host.directory?.()) return unavailable("Session created, but the target changed.")
      host.openSession(created.id)
      await this.settle()
      await host.syncTarget?.(created.id)
      if (this.currentSession() !== created.id || directory !== host.directory?.()) return unavailable("Could not verify the new session.")
      sid = created.id
    }
    if (host.ready?.(sid) === false || host.pendingPermissions(sid).length || host.pendingForms(sid).length) {
      return unavailable("Session is not ready. Draft kept.")
    }
    const hostDelivery: HostDelivery =
      delivery === "queue" ? "queue" : delivery === "steer" ? "steer" : host.sessionStatus(sid) === "running" ? "queue" : "steer"
    await host.prompt(sid, { id: this.newMessageID(), text, delivery: hostDelivery, ...(files?.length ? { files } : {}) })
    const verb = hostDelivery === "queue" && delivery !== "auto" ? "Queued." : hostDelivery === "queue" ? "Queued: it was busy." : "Sent."
    return requested(verb, sid)
  }

  private read(what: "lastReply" | "summary" | "draft" | "permission" | "form"): ExecResult {
    const { host } = this.deps
    const sid = this.currentSession()
    switch (what) {
      case "draft": {
        const t = this.deps.draft.text()
        return t ? done(t) : done("The draft is empty.")
      }
      case "lastReply":
      case "summary": {
        if (!sid) return unavailable("Open a session first.")
        const t = host.lastAssistantText(sid)
        return t ? done(t, sid) : done("There's no reply yet.", sid)
      }
      case "permission": {
        if (!sid) return unavailable("There's no session here.")
        const p = host.pendingPermissions(sid)
        if (p.length === 0) return done("Nothing is waiting for permission.", sid)
        const first = p[0]!
        const what = first.resources.length ? `${first.action}: ${first.resources.join(", ")}` : first.action
        const more = p.length > 1 ? ` And ${p.length - 1} more.` : ""
        return done(`It wants to run ${what}.${more}`, sid)
      }
      case "form": {
        if (!sid) return unavailable("There's no session here.")
        const f = host.pendingForms(sid)[0]
        return f ? done(this.questions.describe(f), sid) : done("No questions are waiting.", sid)
      }
    }
  }
}

function isAnswerRecord(v: unknown): v is Record<string, string | number | boolean | readonly string[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false
  return Object.values(v).every(
    (x) => typeof x === "string" || typeof x === "number" || typeof x === "boolean" || (Array.isArray(x) && x.every((s) => typeof s === "string")),
  )
}
