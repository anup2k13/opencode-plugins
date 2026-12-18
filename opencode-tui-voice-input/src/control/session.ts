/**
 * The voice-control session: one place where a finished utterance becomes (at most) one effect.
 *
 *   utterance ─▶ pending question? (countdown words, confirmation, clarification, steer-or-queue)
 *             ─▶ router (+ optional planner) ─▶ policy per step ─▶ run | confirm | countdown | hold | refuse
 *             ─▶ executor ─▶ feedback (status strip, earcons, optional speech)
 *
 * The attention machine owns listening state; this class drives it with events and follows its effects
 * (follow-up window, invalidations). Everything time-based uses the injected clock, and every host call goes
 * through ports, so the whole flow runs in tests with a fake host and fake clock.
 */
import { AttentionMachine, type AttentionEffect } from "./attention.ts"
import type { CatalogIndex } from "./catalog.ts"
import { ConfirmationManager, type PendingConfirmation } from "./confirm.ts"
import { AutoSendCountdown, type CountdownSnapshot } from "./countdown.ts"
import { VoiceDraft } from "./draft.ts"
import { projectFile } from "./files.ts"
import { Executor, type ExecResult, type StatusPort } from "./executor.ts"
import type { HostApi } from "./compat.ts"
import { normalizeUtterance } from "./normalize.ts"
import { planAndMerge, type PlannerModelCall } from "./planner.ts"
import { decide, type PolicyContext } from "./policy.ts"
import { route, type InputMode, type RouterResult } from "./router.ts"
import type { Action, AttentionState, Clock, Delivery, PolicyDecision, PolicySettings, RouteSource, UIState, Utterance, VoiceOp } from "./types.ts"
import type { OpenList, VoiceLists } from "./voicelist.ts"

export interface VoiceControlSettings extends PolicySettings {
  readonly spokenFeedback: boolean
  readonly plannerEnabled: boolean
  readonly plannerDeadlineMs: number
  readonly customPhrases?: Readonly<Record<string, string>>
}

export type Earcon = "wake" | "accepted" | "done" | "confirm" | "error"

export interface HudModel {
  readonly attention: AttentionState
  readonly waking: boolean
  readonly decoding: boolean
  /** Last thing heard (raw), for the user to see what was understood. */
  readonly heard?: string
  readonly message?: string
  readonly tone: "info" | "success" | "warning" | "error"
  readonly countdown?: { readonly remainingMs: number; readonly preview: string; readonly state: CountdownSnapshot["state"] }
  readonly confirm?: { readonly prompt: string; readonly phrase?: string }
  readonly clarify?: { readonly question: string; readonly options: readonly string[] }
  readonly list?: OpenList
  readonly draft?: string
  readonly attachments?: readonly string[]
  readonly inputMode: InputMode
}

export interface FeedbackPort {
  hud(model: HudModel): void
  earcon(kind: Earcon): void
  /** Speaks text aloud; resolves when finished. Only called when spoken feedback is on. */
  speak(text: string): Promise<void>
  stopSpeaking(): void
}

export interface AudioControl {
  setListening(on: boolean): void
  setDictation(on: boolean): void
  setMuted(on: boolean): void
}

export interface VoiceSessionDeps {
  readonly clock: Clock
  /** Listening window after each reply (ms). */
  readonly followUpMs?: number
  /** Fresh host state (the session overlays its own voice list and draft revision). */
  state(): UIState
  catalog(): CatalogIndex
  readonly host: HostApi
  readonly lists: VoiceLists
  readonly feedback: FeedbackPort
  readonly audio: AudioControl
  readonly status: StatusPort
  ownerGeneration(): number
  settings(): VoiceControlSettings
  /** Calls the planner model; undefined when no planner model is configured. */
  readonly planner?: PlannerModelCall
  /** "mic off": the plugin releases the microphone (needs a key to come back). */
  onMicOff?(): void
  /** "voice settings". */
  onOpenSettings?(): void
  /** "shared room on/off". */
  onSharedRoom?(on: boolean): Promise<void> | undefined
  onRate?(delta: number): Promise<void>
  log?(message: string, extra?: Record<string, unknown>): void
  /** Injected for tests. */
  readonly executor?: Executor
}

type Pending =
  | { readonly kind: "confirm"; readonly steps: readonly Action[]; readonly source: RouteSource; readonly confirmation: PendingConfirmation }
  | { readonly kind: "clarify"; readonly options: readonly Action[]; readonly question: string; readonly text: string; readonly turn: number }
  | { readonly kind: "deliveryChoice"; readonly steps: readonly Action[]; readonly turn: number }

const SEND_NOW = new Set(["send", "send it", "send now", "send it now", "go", "go ahead and send", "yes send", "yes send it", "ship it"])
const HOLD = new Set(["wait", "hold", "hold on", "hold it", "wait a second", "hang on", "pause", "not yet"])
const EDIT = new Set(["edit", "edit it", "change it", "let me edit", "correction"])
const DISCARD = new Set(["cancel", "cancel it", "don't send", "do not send", "no", "discard", "discard it", "forget it", "never mind", "stop"])
const STEER = new Set(["steer", "steer now", "steer it", "send now", "now", "interrupt and send"])
const QUEUE = new Set(["queue", "queue it", "queue for later", "later", "send later", "add to queue"])
const ORDINAL_WORDS: Record<string, number> = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4, five: 5, fifth: 5, six: 6, sixth: 6,
  seven: 7, seventh: 7, eight: 8, eighth: 8, nine: 9, ninth: 9,
}

/** "2", "two", "the second one", "number 2", "option two" → 2. */
export function ordinalOf(words: string): number | undefined {
  const m = /^(?:(?:pick|choose|select)\s+)?(?:the\s+)?(?:number|option|row|item)?\s*([a-z]+|\d+)(?:\s+one)?$/.exec(words)
  if (!m) return undefined
  const token = m[1]!
  const n = /^\d+$/.test(token) ? Number(token) : ORDINAL_WORDS[token]
  return n !== undefined && n >= 1 && n <= 9 ? n : undefined
}

const RESTORE = new Set(["undo", "undo that", "bring it back", "bring the draft back", "restore the draft", "restore it"])

const DECISION_RANK: Record<PolicyDecision["kind"], number> = { refuse: 5, confirm: 4, hold: 3, countdown: 2, run: 1 }

function plain(text: string): string {
  return text.toLowerCase().replace(/[.,!?;:"]/g, "").replace(/\s+/g, " ").trim()
}

export class VoiceSession {
  readonly attention: AttentionMachine
  private readonly drafts = new Map<string, VoiceDraft>()
  private readonly attachments = new WeakMap<VoiceDraft, string[]>()
  get draft(): VoiceDraft {
    const key = this.targetOf(this.deps.state())
    let draft = this.drafts.get(key)
    if (!draft) {
      draft = new VoiceDraft()
      this.drafts.set(key, draft)
    }
    return draft
  }
  readonly executor: Executor
  private readonly confirm: ConfirmationManager
  private readonly countdown: AutoSendCountdown
  private pending: Pending | undefined
  /** Steps waiting on the countdown (the prompt text comes from the draft when it fires). */
  private countdownSteps: readonly Action[] | undefined
  private turn = 0
  private work: Promise<void> = Promise.resolve()
  private inputMode: InputMode = "command"
  private lastSpoken = ""
  private hudModel: HudModel
  private disposed = false
  private onsetRevision?: number
  private epoch = 0
  private history: string[] = []
  private readonly owner: number
  /** The previous turn discarded the voice draft: an immediate "undo" restores it. */
  private draftRestorable = false

  constructor(private readonly deps: VoiceSessionDeps) {
    const { clock } = deps
    this.owner = deps.ownerGeneration()
    this.hudModel = { attention: "off", waking: false, decoding: false, tone: "info", inputMode: "command" }
    this.attention = new AttentionMachine({
      clock,
      followUpMs: deps.followUpMs,
      onTransition: (t) => {
        this.syncListening(t.next)
        this.patch({ attention: t.next })
      },
      onEffect: (e) => this.onAttentionEffect(e),
    })
    this.confirm = new ConfirmationManager({
      clock,
      defaultMediumTtlMs: deps.settings().mediumConfirmMs,
      defaultHighTtlMs: deps.settings().highConfirmMs,
      callbacks: {
        onCancelled: (_c, reason) => {
          // Only the TTL running out arrives here unprompted; every other cancel is ours and already handled.
          if (reason !== "expired" || this.pending?.kind !== "confirm") return
          this.pending = undefined
          this.patch({ confirm: undefined, message: "No answer, so I did nothing.", tone: "info" })
          if (this.attention.state === "confirming") this.attention.send({ type: "confirmSettled", outcome: "expired" })
        },
      },
    })
    this.countdown = new AutoSendCountdown({
      clock,
      durationMs: deps.settings().countdownMs,
      requireCaptureWatermark: true,
      callbacks: {
        onRemaining: (ms, snap) => this.patch({ countdown: { remainingMs: ms, preview: snap.binding?.preview ?? "", state: snap.state } }),
        onFire: () => this.enqueue(() => this.fireCountdown()),
        onFreeze: () => this.patch({ message: "Paused. Say send, wait, edit or cancel.", tone: "info" }),
        onExpiredUnsent: (reason) => {
          this.countdownSteps = undefined
          this.patch({ countdown: undefined, message: `Not sent (${reason.replace(/_/g, " ")}). It's kept as a draft.`, tone: "warning" })
          this.settleCountdown("expired")
        },
        onCancel: () => {
          this.countdownSteps = undefined
          this.patch({ countdown: undefined })
        },
        onStateChange: (snap) => {
          if (snap.state === "held" || snap.state === "frozen") {
            this.patch({ countdown: { remainingMs: snap.remainingMs, preview: snap.binding?.preview ?? "", state: snap.state } })
          }
        },
      },
    })
    this.executor =
      deps.executor ??
      new Executor({
        host: deps.host,
        draft: {
          files: () => (this.attachments.get(this.draft) ?? []).map(name => {
            const file = projectFile(deps.host.directory?.(), name)
            if (!file || deps.settings().sharedRoom) throw new Error("Attachment unavailable. Review the draft and attachments.")
            return file
          }),
          captureClear: () => {
            const original = this.draft
            const revision = original.snapshot().revision
            return () => {
              if (original.snapshot().revision !== revision) return
              original.deleteLast("all")
              this.attachments.delete(original)
              if (this.draft === original) this.patch({ draft: undefined, attachments: undefined })
            }
          },
          text: () => this.draft.snapshot().text,
          stage: (text) => {
            this.draft.insert(text)
            this.patch({ draft: this.draft.snapshot().text })
          },
          clear: () => {
            this.draft.deleteLast("all")
            this.patch({ draft: undefined })
          },
        },
        lists: {
          open: (kind, filter) => this.listResult(deps.lists.show(kind, filter)),
          pick: async (listID, revision, row) => {
            const picked = deps.lists.pick(listID, revision, row)
            if (!picked.ok) return { status: "unavailable", message: picked.message }
            deps.lists.close()
            this.patch({ list: undefined })
            return this.runWithPolicy([picked.action], "grammar", this.turn)
          },
          page: (listID, revision, dir) => this.listResult(deps.lists.page(listID, revision, dir)),
          filter: (listID, revision, f) => this.listResult(deps.lists.filter(listID, revision, f)),
        },
        voice: { run: (op) => this.voiceOp(op) },
        status: deps.status,
      })
  }

  // ---------------------------------------------------------------------------------------------
  // Inputs from the audio pipeline and the host
  // ---------------------------------------------------------------------------------------------

  /** Microphone armed: asleep, waiting for the wake phrase. */
  micOn(): void {
    this.attention.send({ type: "micOn" })
  }

  /** Released the microphone (mic off, ownership lost, disable). Pending work is invalidated. */
  micOff(): void {
    this.attention.send({ type: "micOff" })
  }

  pause(reason: "mic_lost" | "focus_lost" | "ownership_lost" | "reload"): void {
    const event = { mic_lost: "micLost", focus_lost: "focusLost", ownership_lost: "ownershipLost", reload: "reload" } as const
    this.attention.send({ type: event[reason] })
  }

  resume(): void {
    this.attention.send({ type: "resume" })
  }

  onWakeCandidate(): void {
    this.patch({ waking: true })
  }

  onWakeRejected(): void {
    this.patch({ waking: false })
    if (this.attention.state === "listening") this.attention.send({ type: "awaitSpeech" })
  }

  onDecoding(active: boolean): void {
    this.patch({ decoding: active })
  }

  onSpeechOnset(captureMs: number): void {
    this.onsetRevision = this.deps.state().revision
    this.countdown.onSpeechOnset(captureMs)
    this.attention.send({ type: "speechOnset" })
  }

  onWatermark(captureMs: number): void {
    this.countdown.onCaptureWatermark(captureMs)
  }

  onCaptureGap(): void {
    if (this.countdown.snapshot().state === "armed") this.countdown.onCaptureGap()
  }

  /** Host state changed (route, busy, permissions…): bound confirmations and countdowns re-check. */
  onStateRevision(revision: number): void {
    this.patch({ draft: this.draft.snapshot().text || undefined, attachments: this.attachments.get(this.draft) })
    this.countdown.onStateRevision(revision)
    if (this.pending && this.pending.kind !== "confirm") {
      this.pending = undefined
      this.patch({ clarify: undefined })
    }
    const p = this.pending
    if (p?.kind === "confirm") {
      const invalid = this.confirm.reconcileContext(this.confirmContext())
      if (invalid) {
        this.pending = undefined
        this.attention.send({ type: "confirmSettled", outcome: "cancelled" })
        this.patch({ confirm: undefined, message: "The screen changed, so I cancelled that question.", tone: "warning" })
      }
    }
  }

  /** One finished utterance from the pipeline. */
  onUtterance(input: { readonly text: string; readonly startedAt: number; readonly endedAt: number; readonly complete: boolean; readonly viaWake: boolean; readonly wakeOnly: boolean }): void {
    this.patch({ waking: false })
    const revision = this.onsetRevision ?? this.deps.state().revision
    this.onsetRevision = undefined
    if (input.viaWake && this.attention.state !== "confirming") {
      const r = this.attention.send({ type: "wake" })
      if (!r.accepted) return
      if (input.wakeOnly) {
        this.deps.feedback.earcon("wake")
        this.attention.send({ type: "awaitSpeech" })
        this.patch({ message: "Listening…", tone: "info" })
        return
      }
    }
    const end = this.attention.send({ type: "utteranceEnd" })
    if (!end.accepted) return
    const utterance: Utterance = {
      turn: ++this.turn,
      text: input.text,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      addressed: true,
      complete: input.complete,
    }
    this.patch({ heard: input.text })
    const epoch = this.epoch
    this.enqueue(async () => {
      if (!this.valid(epoch, revision)) return
      await this.handle(utterance)
    })
  }

  private valid(epoch: number, revision: number): boolean {
    if (this.disposed || this.epoch !== epoch || !this.owner || this.deps.ownerGeneration() !== this.owner) return false
    if (this.deps.state().revision === revision) return true
    this.cancelQuestions()
    this.attention.send({ type: "routeResult", outcome: "unavailable" })
    this.patch({ message: "The screen changed. Please repeat the request.", tone: "warning" })
    return false
  }

  private cancelQuestions(): void {
    this.pending = undefined
    this.confirm.cancel()
    this.countdown.cancel()
    this.patch({ confirm: undefined, clarify: undefined, countdown: undefined })
  }

  dispose(): void {
    this.disposed = true
    this.deps.feedback.stopSpeaking()
    this.countdown.dispose()
    this.confirm.dispose()
    this.attention.dispose()
  }

  /** Waits for queued work (tests). */
  idle(): Promise<void> {
    return this.work
  }

  get hud(): HudModel {
    return this.hudModel
  }

  announce(message: string): void {
    this.enqueue(async () => {
      if (!this.disposed && ["asleep", "followUp"].includes(this.attention.state)) await this.say(message, "info")
    })
  }

  /** The state the router and policy see: host state plus voice-owned overlay and draft revision. */
  snapshot(): UIState {
    const host = this.deps.state()
    const list = this.deps.lists.open
    const overlay = list && host.overlay.kind === "none" ? { kind: "voiceList" as const, listID: list.listID, revision: list.revision } : host.overlay
    return { ...host, overlay, draftRevision: this.draft.snapshot().revision }
  }

  // ---------------------------------------------------------------------------------------------
  // Turn handling
  // ---------------------------------------------------------------------------------------------

  private async handle(utt: Utterance): Promise<void> {
    if (this.disposed) return
    const words = plain(utt.text)
    if (!utt.complete) {
      this.cancelQuestions()
      this.stage(utt.text)
      this.attention.send({ type: "routeResult", outcome: "unavailable" })
      await this.say("Cut off. Kept as a draft.", "warning")
      return
    }

    // 0. "undo" right after a discard brings the draft back (otherwise "undo" means the host's undo).
    const restorable = this.draftRestorable
    this.draftRestorable = false
    if (restorable && RESTORE.has(words)) {
      this.draft.undo()
      this.patch({ draft: this.draft.snapshot().text || undefined })
      this.attention.send({ type: "routeResult", outcome: "ignore" })
      await this.say("Draft restored.", "success")
      return
    }

    // 1. A live countdown owns its own words.
    const cd = this.countdown.snapshot()
    if (cd.state === "armed" || cd.state === "frozen" || cd.state === "held") {
      if (await this.handleCountdownWords(words, utt)) return
    }

    // 2. A pending question owns its answers.
    if (this.pending && (await this.handlePending(words, utt))) return

    // 3. Route.
    const state = this.snapshot()
    if (this.inputMode === "command" && state.surface.kind === "home" && state.overlay.kind === "none" &&
        this.draft.snapshot().text.trim() && /^(send|send it|send now|send it now)$/.test(words)) {
      await this.decideAndRun([{ type: "send", delivery: "auto" }], "prefix", utt, state)
      return
    }
    const catalog = this.deps.catalog()
    if (this.inputMode === "command" && state.surface.kind === "session" && !state.pendingPermissions.length && state.pendingForms.length) {
      const form = this.deps.host.pendingForms(state.surface.sessionID)[0]
      const picks = words.split(/\s+and\s+/).map(ordinalOf)
      const label = form?.fields.flatMap(f => f.hidden ? [] : f.options).find(o => o.label.toLowerCase() === words)
      const answer = label?.label ?? (picks.length > 1 && picks.every(Boolean) ? picks : undefined)
      if (form && answer) {
        await this.decideAndRun([{ type: "formAnswer", formID: form.id, answer }], "grammar", utt, state)
        return
      }
    }
    const local = route(utt, state, catalog, {
      inputMode: this.inputMode,
      voiceListItems: this.deps.lists.routerItems(),
      customPhrases: this.deps.settings().customPhrases,
    }) as RouterResult
    let result: RouterResult = local
    const settings = this.deps.settings()
    if (this.inputMode === "command" && settings.plannerEnabled && this.deps.planner) {
      const epoch = this.epoch
      const outcome = await planAndMerge(utt, local, state, catalog, settings, this.policyContext(utt, "default"), this.deps.planner, {
        enabled: true,
        deadlineMs: settings.plannerDeadlineMs,
      })
      if (!this.valid(epoch, state.revision)) return
      if (outcome.usedPlanner) result = outcome.routeResult as RouterResult
    }
    await this.dispatchResult(result, utt, state)
  }

  private async dispatchResult(result: RouterResult, utt: Utterance, state: UIState): Promise<void> {
    switch (result.kind) {
      case "ignore":
        this.attention.send({ type: "routeResult", outcome: "ignore" })
        return
      case "unavailable":
        this.attention.send({ type: "routeResult", outcome: "unavailable" })
        this.deps.feedback.earcon("error")
        await this.say(result.reason, "warning")
        return
      case "clarify": {
        this.attention.send({ type: "awaitSpeech" })
        this.pending = { kind: "clarify", options: result.options, question: result.question, text: utt.text, turn: utt.turn }
        const labels = result.options.map((a, i) => `${i + 1}. ${describeAction(a)}`)
        this.patch({ clarify: { question: result.question, options: labels } })
        this.deps.feedback.earcon("confirm")
        await this.say(result.question, "info")
        return
      }
      case "actions":
        await this.decideAndRun(result.steps, result.source, utt, state)
    }
  }

  /** Applies policy to every step; the strictest decision governs the whole chain. */
  private async decideAndRun(input: readonly Action[], source: RouteSource, utt: Utterance, state: UIState): Promise<void> {
    // On the home screen there is no current session: a request starts one, as typing it there would.
    const steps = state.surface.kind === "home" ? input.map((s) => (s.type === "prompt" && s.target === "current" ? { ...s, target: "new" as const } : s)) : input
    const ctx = this.policyContext(utt, source)
    let decision: PolicyDecision = { kind: "run" }
    for (const step of steps) {
      const permission = step.type === "permission" && state.surface.kind === "session"
        ? this.deps.host.pendingPermissions(state.surface.sessionID).find(p => p.id === step.requestID) : undefined
      const d = decide(step, state, this.deps.settings(), { ...ctx, origin: this.originOf(step),
        pendingAttachments: step.type === "prompt" && !!this.attachments.get(this.draft)?.length,
        permissionSummary: permission && { tool: permission.action, target: permission.resources?.join(", "),
          count: this.deps.host.pendingPermissions(permission.sessionID).filter(p => p.sessionID === permission.sessionID).length,
          sessionTitle: this.deps.host.sessionTitle(permission.sessionID) ?? permission.sessionID } })
      if (steps.length > 1 && (d.kind === "confirm" || d.kind === "hold")) {
        this.attention.send({ type: "routeResult", outcome: "unavailable" })
        await this.say("Please make those requests one at a time.", "warning")
        return
      }
      if (DECISION_RANK[d.kind] > DECISION_RANK[decision.kind]) decision = d
    }

    switch (decision.kind) {
      case "refuse":
        this.attention.send({ type: "routeResult", outcome: "unavailable" })
        this.deps.feedback.earcon("error")
        await this.say(decision.reason, "warning")
        return

      case "hold": {
        this.attention.send({ type: "routeResult", outcome: "unavailable" })
        const prompt = steps.find((s): s is Extract<Action, { type: "prompt" }> => s.type === "prompt")
        const stage = steps.find((s): s is Extract<Action, { type: "stage" }> => s.type === "stage")
        const text = prompt?.text ?? stage?.text
        const hadDraft = !!this.draft.snapshot().text.trim()
        if (text) this.stage(text)
        if (!hadDraft && !this.attachments.has(this.draft) && prompt && state.busy && prompt.delivery === "auto") {
          this.pending = { kind: "deliveryChoice", steps, turn: utt.turn }
          this.deps.feedback.earcon("confirm")
          await this.say("It's still working. Steer now, or queue it?", "info")
          return
        }
        await this.say(stage ? "Kept as a draft. Say send when ready." : decision.reason, "info")
        return
      }

      case "confirm": {
        this.attention.send({ type: "routeResult", outcome: "confirm" })
        const { pending } = this.confirm.request({
          turn: utt.turn,
          tier: decision.tier,
          actionDigest: JSON.stringify(steps),
          target: this.targetOf(state),
          stateRevision: state.revision,
          ownerGeneration: this.deps.ownerGeneration(),
          prompt: decision.prompt,
          phrase: decision.phrase,
          ttlMs: decision.ttlMs,
          playbackPending: true,
        })
        this.pending = { kind: "confirm", steps, source, confirmation: pending }
        this.patch({ confirm: { prompt: decision.prompt, phrase: decision.phrase } })
        this.deps.feedback.earcon("confirm")
        this.confirm.onPlaybackStarted()
        await this.say(decision.prompt, "info")
        this.confirm.onPlaybackEnded()
        return
      }

      case "countdown": {
        this.attention.send({ type: "routeResult", outcome: "countdown" })
        const prompt = steps.find((s): s is Extract<Action, { type: "prompt" }> => s.type === "prompt")
        if (prompt && this.draft.snapshot().text.trim()) {
          this.stage(prompt.text)
          this.settleCountdown("cancelled")
          await this.say("Added to your unsent draft. Say send when ready.", "info")
          return
        }
        if (prompt) this.stage(prompt.text)
        this.countdownSteps = steps
        this.countdown.arm({
          turn: utt.turn,
          preview: this.draft.snapshot().text,
          stateRevision: state.revision,
          ownerGeneration: this.deps.ownerGeneration(),
          target: this.targetOf(state),
          durationMs: decision.ms,
        })
        this.patch({ message: `Sending in ${Math.round(decision.ms / 1000)}.`, tone: "info" })
        this.countdown.present()
        return
      }

      case "run": {
        this.attention.send({ type: "routeResult", outcome: "actions" })
        const result = await this.execute(steps)
        this.attention.send({ type: "actionDone" })
        await this.report(result)
      }
    }
  }

  /** Runs steps that have already passed policy. Chains fold into one session-creating call. */
  private async execute(steps: readonly Action[]): Promise<ExecResult> {
    try {
      if (this.disposed || !this.owner || this.deps.ownerGeneration() !== this.owner) return { status: "unavailable", message: "Microphone ownership changed." }
      const first = steps[0]
      if (first?.type === "openVoiceList" && first.list === "files" && steps.length === 1) {
        const { host } = this.deps
        const directory = host.directory?.()
        const state = this.snapshot()
        if (!directory || !host.findFiles || state.surface.kind !== "session" || this.deps.settings().sharedRoom) {
          return { status: "unavailable", message: "Open a private project session to attach files." }
        }
        const epoch = this.epoch
        const paths = await host.findFiles(first.filter ?? "")
        if (!this.valid(epoch, state.revision) || host.directory?.() !== directory) return { status: "unavailable", message: "Project changed." }
        const rows = paths.filter(name => projectFile(directory, name)).map(path => ({
          label: path, action: { type: "attach" as const, directory, path },
        }))
        if (rows.length === 1 && first.filter) return this.runWithPolicy([rows[0]!.action], "grammar", this.turn)
        return this.listResult(this.deps.lists.show("files", undefined, rows))
      }
      if (first?.type === "attach" && steps.length === 1) {
        if (this.deps.host.directory?.() !== first.directory || !projectFile(first.directory, first.path)) {
          return { status: "unavailable", message: "That project file is no longer available." }
        }
        const names = [...new Set([...(this.attachments.get(this.draft) ?? []), first.path])]
        this.attachments.set(this.draft, names)
        this.patch({ attachments: names })
        return { status: "done", message: `Attached ${first.path}. Say send when the draft is ready.` }
      }
      if (first?.type === "status" && first.topic === "history") {
        return { status: "done", message: this.history.slice(-5).join(". ") || "No recent voice actions." }
      }
      this.history = [...this.history.slice(-19), steps.map(s => s.type).join(", ")]
      if (first?.type === "draftEdit" && steps.length === 1) {
        const edit = this.draft.apply(first.op)
        this.patch({ draft: edit.text || undefined })
        return { status: "done", message: edit.changed ? "Draft updated." : "No change." }
      }
      if (steps.length === 1) return await this.executor.run(steps[0]!)
      const chain = await this.executor.runChain(steps)
      const failed = chain.results.find((r) => r.status !== "done" && r.status !== "requested")
      if (failed) {
        const prefix = chain.completed > 0 ? `Did ${chain.completed} of ${steps.length} steps, then stopped: ` : ""
        return { ...failed, message: `${prefix}${failed.message}`.trim() }
      }
      const messages = chain.results.map((r) => r.message).filter(Boolean)
      return { status: "done", message: messages.join(" "), sessionID: chain.results.at(-1)?.sessionID }
    } catch (error) {
      return { status: "failed", message: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Re-applies policy to steps chosen from a list or clarification, then runs or asks. */
  private async runWithPolicy(steps: readonly Action[], source: RouteSource, turn: number): Promise<ExecResult> {
    const state = this.snapshot()
    const utt: Utterance = { turn, text: "", startedAt: 0, endedAt: 0, addressed: true, complete: true }
    const ctx = this.policyContext(utt, source)
    for (const step of steps) {
      const d = decide(step, state, this.deps.settings(), { ...ctx, origin: this.originOf(step) })
      if (d.kind !== "run") {
        // Needs a question or countdown: hand it to the normal flow on the next tick.
        const epoch = this.epoch
        queueMicrotask(() => this.enqueue(() => this.decideAndRunFromPick(steps, source, utt, state, epoch)))
        return { status: "requested", message: "" }
      }
    }
    return this.execute(steps)
  }

  private async decideAndRunFromPick(steps: readonly Action[], source: RouteSource, utt: Utterance, state: UIState, epoch: number): Promise<void> {
    if (this.disposed || this.epoch !== epoch || state.revision !== this.deps.state().revision) return
    if (this.attention.state === "acting") this.attention.send({ type: "actionDone", outcome: "done" })
    if (this.attention.state === "followUp" || this.attention.state === "listening") {
      this.attention.send({ type: "utteranceEnd" })
    }
    if (this.attention.state !== "thinking") return
    await this.decideAndRun(steps, source, utt, state)
  }

  private async handleCountdownWords(words: string, utt: Utterance): Promise<boolean> {
    if (SEND_NOW.has(words)) {
      this.settleCountdown("fired")
      await this.sendDraftNow()
      return true
    }
    if (HOLD.has(words)) {
      this.countdown.wait()
      this.settleCountdown("held")
      await this.say("Holding. Say send when ready.", "info")
      return true
    }
    if (EDIT.has(words)) {
      this.countdown.edit()
      this.settleCountdown("held")
      await this.say("Editing. Say what to change, then send.", "info")
      return true
    }
    if (DISCARD.has(words)) {
      this.countdown.cancel()
      this.draft.deleteLast("all")
      this.draftRestorable = true
      this.patch({ draft: undefined, countdown: undefined })
      this.settleCountdown("cancelled")
      await this.say("Discarded. Say undo to bring it back.", "info")
      return true
    }
    // Anything else: draft edits and continued dictation revise the draft; a command holds the countdown.
    const state = this.snapshot()
    const routed = route(utt, state, this.deps.catalog(), { inputMode: "command" }) as RouterResult
    if (routed.kind === "actions" && routed.steps.length === 1 && routed.steps[0]!.type === "draftEdit") {
      const op = (routed.steps[0] as Extract<Action, { type: "draftEdit" }>).op
      this.draft.apply(op)
      this.patch({ draft: this.draft.snapshot().text })
      this.countdown.revise(this.draft.snapshot().text, state.revision)
      this.settleCountdown("held")
      await this.say("Changed. Say send when ready.", "info")
      return true
    }
    if (routed.kind === "actions" && routed.steps.every((s) => s.type === "prompt" || s.type === "stage")) {
      this.draft.insert(utt.text)
      this.patch({ draft: this.draft.snapshot().text })
      this.countdown.revise(this.draft.snapshot().text, state.revision)
      this.settleCountdown("held")
      await this.say("Updated. Say send when ready.", "info")
      return true
    }
    // A command: hold the draft and let the command run normally.
    this.countdown.cancel()
    this.patch({ message: "Draft kept. Say send when ready.", tone: "info" })
    return false
  }

  private settleCountdown(outcome: "fired" | "cancelled" | "expired" | "held"): void {
    const s = this.attention.state
    if (s === "countdown" || s === "thinking" || s === "listening") this.attention.send({ type: "countdownSettled", outcome })
    if (outcome === "held") this.attention.send({ type: "awaitSpeech" })
  }

  private async fireCountdown(): Promise<void> {
    this.settleCountdown("fired")
    await this.sendDraftNow()
  }

  /** Sends the voice draft (folding any pending chain), then reports. */
  private async sendDraftNow(): Promise<void> {
    const binding = this.countdown.snapshot().binding
    const state = this.snapshot()
    const pending = this.countdownSteps
    const prompt = pending?.find(s => s.type === "prompt")
    const allowed = prompt && decide(prompt, state, this.deps.settings(), {
      addressed: true,
      complete: true,
      source: "prefix",
      pendingAttachments: !!this.attachments.get(this.draft)?.length,
    })
    this.countdown.cancel()
    if (!pending || !binding || binding.ownerGeneration !== this.deps.ownerGeneration() ||
        binding.stateRevision !== state.revision || binding.target !== this.targetOf(state) ||
        binding.preview !== this.draft.snapshot().text || !allowed || !["countdown","run"].includes(allowed.kind)) {
      this.attention.send({ type: "actionDone" })
      await this.say("Send conditions changed. Draft kept.", "warning")
      return
    }
    const text = this.draft.snapshot().text.trim()
    const steps = pending.map((s) =>
      s.type === "prompt" ? { ...s, text } : s,
    )
    this.countdownSteps = undefined
    this.patch({ countdown: undefined })
    if (!text) {
      if (this.attention.state === "acting") this.attention.send({ type: "actionDone" })
      await this.say("There's nothing to send.", "warning")
      return
    }
    const sending = this.draft
    const result = await this.execute(steps)
    if (result.status === "done" || result.status === "requested") {
      sending.deleteLast("all")
      this.patch({ draft: undefined })
    }
    if (this.attention.state === "acting") this.attention.send({ type: "actionDone" })
    await this.report(result)
  }

  private async handlePending(words: string, utt: Utterance): Promise<boolean> {
    const p = this.pending!
    if (p.kind === "confirm") {
      const res = this.confirm.evaluate(utt, this.confirmContext())
      switch (res.status) {
        case "confirmed": {
          this.pending = undefined
          this.patch({ confirm: undefined })
          this.attention.send({ type: "confirmSettled", outcome: "confirmed" })
          const allowed = p.steps.every(step => decide(step, this.snapshot(), this.deps.settings(),
            { ...this.policyContext(utt, p.source), origin: this.originOf(step) }).kind === "confirm")
          const result = allowed ? await this.execute(p.steps) : { status: "unavailable" as const, message: "Conditions changed. Action cancelled." }
          this.attention.send({ type: "actionDone" })
          await this.report(result)
          return true
        }
        case "denied":
          this.pending = undefined
          this.patch({ confirm: undefined })
          this.attention.send({ type: "confirmSettled", outcome: res.reason === "cancelled" ? "cancelled" : "denied" })
          await this.say("Okay, I won't.", "info")
          return true
        case "invalidated":
          this.pending = undefined
          this.patch({ confirm: undefined })
          this.attention.send({ type: "confirmSettled", outcome: "expired" })
          await this.say("That question expired, so I did nothing.", "warning")
          return true
        case "rejected":
          if (res.reason === "mismatch") {
            // Something else was said: drop the question and treat it as a new request.
            this.confirm.cancel()
            this.pending = undefined
            this.patch({ confirm: undefined })
            return false
          }
          // Spoken over the question, cut off, or stale: the question stays open, waiting for a fresh answer.
          this.attention.send({ type: "routeResult", outcome: "confirm" })
          if (res.reason === "during_playback") this.patch({ message: "Please answer after the question.", tone: "info" })
          return true
        case "none":
          this.pending = undefined
          return false
      }
    }

    if (p.kind === "clarify") {
      this.pending = undefined
      this.patch({ clarify: undefined })
      const n = ordinalOf(words)
      if (n !== undefined && p.options[n - 1]) {
        await this.decideAndRun([p.options[n - 1]!], "fuzzy", utt, this.snapshot())
        return true
      }
      if (DISCARD.has(words)) {
        this.attention.send({ type: "routeResult", outcome: "ignore" })
        await this.say("Okay.", "info")
        return true
      }
      if (/^(?:send|send it|send it to the agent|ask the agent|to the agent)$/.test(words)) {
        const text = p.text
        const prompt = p.options.find((o) => o.type === "prompt") ?? (text ? ({ type: "prompt", text, delivery: "auto", target: "current" } as Action) : undefined)
        if (prompt) {
          await this.decideAndRun([prompt], "prefix", utt, this.snapshot())
          return true
        }
      }
      return false
    }

    // deliveryChoice
    const delivery: Delivery | undefined = STEER.has(words) ? "steer" : QUEUE.has(words) ? "queue" : undefined
    this.pending = undefined
    if (!delivery) return false
    const text = this.draft.snapshot().text.trim()
    const steps = p.steps.map((s) => (s.type === "prompt" ? { ...s, text: text || s.text, delivery } : s))
    // The text now travels in the steps; a countdown re-stages it, a direct run sends it.
    if (text) {
      this.draft.deleteLast("all")
      this.patch({ draft: undefined })
    }
    await this.decideAndRun(steps, "prefix", utt, this.snapshot())
    return true
  }

  // ---------------------------------------------------------------------------------------------
  // Voice ops, lists, feedback
  // ---------------------------------------------------------------------------------------------

  private async voiceOp(op: VoiceOp): Promise<ExecResult> {
    const ok = (message: string): ExecResult => ({ status: "done", message })
    switch (op) {
      case "codeOn":
        this.setInputMode("code")
        return ok("Code mode. Say voice control, code mode off to finish.")
      case "codeOff":
        this.setInputMode("command")
        return ok("Command mode.")
      case "clearHistory":
        this.history = []
        this.lastSpoken = ""
        return ok("Voice history cleared.")
      case "clearFiles":
        this.attachments.delete(this.draft)
        this.patch({ attachments: undefined })
        return ok("Voice attachments removed.")
      case "cancel": {
        const hadDraft = this.cancelEverything()
        return ok(hadDraft ? "Cancelled. Say undo to bring the draft back." : "Cancelled.")
      }
      case "sleep":
        queueMicrotask(() => this.attention.send({ type: "sleep" }))
        return ok("Going to sleep. Say Hey OpenCode when you need me.")
      case "stopReading":
        this.deps.feedback.stopSpeaking()
        return ok("")
      case "micOff":
        queueMicrotask(() => this.deps.onMicOff?.())
        return ok("Microphone off.")
      case "help":
        return ok(this.helpText())
      case "undo": {
        const r = this.draft.undo()
        this.patch({ draft: r.text || undefined })
        return ok(r.changed ? "Undone." : "Nothing to undo.")
      }
      case "repeat":
        return ok(this.lastSpoken || "I haven't said anything yet.")
      case "dictationOn":
        this.setInputMode("dictation")
        return ok("Dictation mode. Everything goes into the draft.")
      case "dictationOff":
        this.setInputMode("command")
        return ok("Command mode.")
      case "spellingOn":
        this.setInputMode("spelling")
        return ok("Spelling mode.")
      case "spellingOff":
        this.setInputMode("command")
        return ok("Spelling off.")
      case "sharedRoomOn":
      case "sharedRoomOff":
        if (op === "sharedRoomOff" || !this.deps.onSharedRoom) return { status: "unavailable", message: "Change shared room protection in /voice-control." }
        await this.deps.onSharedRoom(true)
        return ok("Shared room mode on.")
      case "settings":
        queueMicrotask(() => this.deps.onOpenSettings?.())
        return ok("")
      case "slower":
      case "faster":
        await this.deps.onRate?.(op === "slower" ? -20 : 20)
        return ok("Speech rate changed.")
    }
  }

  /** Cancels whatever is pending, including an unsent voice draft (recoverable with "undo"). */
  private cancelEverything(): boolean {
    this.countdown.cancel()
    this.countdownSteps = undefined
    this.confirm.cancel()
    this.pending = undefined
    this.deps.lists.close()
    const hadDraft = this.draft.snapshot().text.trim().length > 0
    this.attachments.delete(this.draft)
    if (hadDraft) {
      this.draft.deleteLast("all")
      this.draftRestorable = true
    }
    this.patch({ confirm: undefined, clarify: undefined, list: undefined, countdown: undefined, draft: undefined, attachments: undefined })
    return hadDraft
  }

  private setInputMode(mode: InputMode): void {
    this.inputMode = mode
    this.deps.audio.setDictation(mode === "dictation" || mode === "code")
    this.patch({ inputMode: mode })
  }

  private listResult(r: ReturnType<VoiceLists["show"]>): ExecResult {
    if (!r.ok) return { status: "unavailable", message: r.message }
    this.patch({ list: r.list })
    return { status: "done", message: r.message }
  }

  private helpText(): string {
    return 'Try: "new session", "switch to opus", "show my sessions", "stop", "scroll up", "what\'s it doing", "read the last reply", or just say what you want the agent to do. Say "cancel" any time.'
  }

  private stage(text: string): void {
    this.draft.insert(text)
    this.patch({ draft: this.draft.snapshot().text })
  }

  private async report(result: ExecResult): Promise<void> {
    const tone = result.status === "done" || result.status === "requested" ? "success" : result.status === "failed" ? "error" : "warning"
    this.deps.feedback.earcon(tone === "success" ? "done" : "error")
    if (result.message) await this.say(result.message, tone)
  }

  /** Shows a message and, if spoken feedback is on, says it (half duplex: the mic is muted meanwhile). */
  private async say(text: string, tone: HudModel["tone"]): Promise<void> {
    this.patch({ message: text, tone })
    if (!text || !this.deps.settings().spokenFeedback) return
    this.lastSpoken = text
    const r = this.attention.send({ type: "feedbackStart" })
    if (!r.accepted) return
    this.deps.audio.setMuted(true)
    try {
      await this.deps.feedback.speak(text)
    } catch {
      // speech is best effort
    } finally {
      // Tail guard: the room echo of our own voice must not be captured.
      await new Promise<void>((resolve) => this.deps.clock.setTimeout(resolve, 250))
      this.deps.audio.setMuted(false)
      if (this.attention.state === "speaking") this.attention.send({ type: "feedbackEnd" })
    }
  }

  private onAttentionEffect(effect: AttentionEffect): void {
    switch (effect.type) {
      case "invalidateConfirm":
        if (this.pending?.kind === "confirm") {
          this.confirm.invalidate(effect.reason === "cancelled" ? "cancelled" : "mic_lost")
          this.pending = undefined
          this.patch({ confirm: undefined })
        }
        return
      case "invalidateCountdown": {
        const s = this.countdown.snapshot().state
        if (s === "armed" || s === "frozen" || s === "held") {
          if (effect.reason === "cancelled") this.countdown.cancel()
          else this.countdown.expireUnsent(effect.reason === "mic_lost" ? "mic_lost" : effect.reason === "mic_off" ? "mic_off" : effect.reason === "sleep" ? "sleep" : effect.reason === "reload" ? "reload" : effect.reason === "focus_lost" ? "focus_lost" : "owner_changed")
        }
        return
      }
      case "discardTurn":
        this.epoch++
        this.pending = undefined
        this.patch({ clarify: undefined })
        return
      case "stopSpeaking":
        this.deps.feedback.stopSpeaking()
        return
      case "followUpExpired":
        this.pending = undefined
        this.patch({ clarify: undefined })
        this.deps.lists.close()
        this.patch({ list: undefined, message: undefined, heard: undefined })
        return
      default:
        return
    }
  }

  private syncListening(state: AttentionState): void {
    const listening = state === "listening" || state === "followUp" || state === "confirming" || state === "countdown" || state === "thinking" || state === "acting"
    this.deps.audio.setListening(listening)
  }

  private policyContext(utt: Utterance, source: RouteSource): PolicyContext {
    return { addressed: utt.addressed, complete: utt.complete, unambiguous: true, audioCertain: true, source }
  }

  private originOf(step: Action): PolicyContext["origin"] {
    if (step.type !== "dispatch") return undefined
    const catalog = this.deps.catalog()
    for (const meta of catalog.metaByKey.values()) {
      if (meta.entry.commandID === step.commandID) return meta.entry.origin
    }
    return undefined
  }

  private targetOf(state: UIState): string {
    return JSON.stringify([this.deps.host.directory?.(), state.surface])
  }

  private confirmContext() {
    const state = this.snapshot()
    return { stateRevision: state.revision, ownerGeneration: this.deps.ownerGeneration(), target: this.targetOf(state) }
  }

  private patch(update: Partial<HudModel>): void {
    this.hudModel = { ...this.hudModel, ...update }
    this.deps.feedback.hud(this.hudModel)
  }

  private enqueue(task: () => Promise<void>): void {
    this.work = this.work.then(task).catch((error) => {
      this.deps.log?.("voice turn failed", { error: error instanceof Error ? error.message : String(error) })
      this.patch({ message: "Something went wrong with that request.", tone: "error" })
      // Never leave the attention machine stuck mid-turn.
      const s = this.attention.state
      if (s === "thinking") this.attention.send({ type: "routeResult", outcome: "unavailable" })
      else if (s === "acting") this.attention.send({ type: "actionDone" })
    })
  }
}

/** Short spoken/visible label for a candidate action. */
export function describeAction(action: Action): string {
  switch (action.type) {
    case "dispatch":
      return action.commandID.replace(/[._]/g, " ")
    case "prompt":
      return `Send to the agent: "${action.text.length > 40 ? `${action.text.slice(0, 39)}…` : action.text}"`
    case "stage":
      return "Keep as a draft"
    case "newSession":
      return "New session"
    case "openSession":
      return "Open that session"
    case "switchModel":
      return `Use ${action.modelID}`
    case "switchAgent":
      return `${action.agent} agent`
    case "switchVariant":
      return action.variant ? `${action.variant} effort` : "Default effort"
    case "serverCommand":
      return `/${action.name}`
    case "useSkill":
      return `${action.name} skill`
    case "openVoiceList":
      return `Show ${action.list}`
    case "interrupt":
      return "Stop the agent"
    case "voice":
      return action.op
    default:
      return action.type
  }
}

// Re-exported for the plugin wiring.
export { normalizeUtterance }
