/**
 * Sayso listening / attention state machine (spec §5.1).
 *
 * Pure clock-injected state machine governing mic activation, wake gating,
 * half-duplex speaking lockout, 8 s follow-up window, and immediate
 * invalidation of pending confirmations/countdowns on focus, ownership,
 * mic, or reload interruptions.
 */
import type { AttentionState, Clock, PolicyDecision, RouteResult, TimerHandle } from "./types.ts"

// Clock moved to types.ts (shared contract); re-exported so existing imports keep working.
export type { Clock, TimerHandle } from "./types.ts"

export const systemClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

export type RouteOutcome = "actions" | "confirm" | "countdown" | "clarify" | "ignore" | "unavailable"

export type GlobalWord = "cancel" | "stopReading" | "sleep" | "micOff" | "interrupt" | "help"

export type PauseReason = "mic_lost" | "focus_lost" | "ownership_lost" | "reload"

export type InvalidationReason =
  | PauseReason
  | "mic_off"
  | "sleep"
  | "cancelled"

export type AttentionEvent =
  | { readonly type: "micOn"; readonly continuous?: boolean }
  | { readonly type: "wake" }
  | { readonly type: "awaitSpeech" }
  | { readonly type: "speechOnset" }
  | { readonly type: "utteranceEnd"; readonly provenStopChannel?: boolean }
  | { readonly type: "routeResult"; readonly outcome: RouteOutcome }
  | { readonly type: "actionDone"; readonly outcome?: "done" | "confirm" | "countdown" }
  | { readonly type: "feedbackStart"; readonly nextState?: "followUp" | "confirming" | "countdown" | "asleep" }
  | { readonly type: "feedbackEnd" }
  | { readonly type: "followUpTimeout" }
  | { readonly type: "confirmSettled"; readonly outcome: "confirmed" | "denied" | "expired" | "cancelled"; readonly runAction?: boolean }
  | { readonly type: "countdownSettled"; readonly outcome: "fired" | "cancelled" | "expired" | "held" }
  | { readonly type: "globalCommand"; readonly command: GlobalWord; readonly provenStopChannel?: boolean }
  | { readonly type: "sleep" }
  | { readonly type: "cancel" }
  | { readonly type: "micOff" }
  | { readonly type: "micLost" }
  | { readonly type: "focusLost" }
  | { readonly type: "ownershipLost" }
  | { readonly type: "reload" }
  | { readonly type: "resume"; readonly continuous?: boolean }

export type AttentionEffect =
  | { readonly type: "invalidateConfirm"; readonly reason: InvalidationReason }
  | { readonly type: "invalidateCountdown"; readonly reason: InvalidationReason }
  | { readonly type: "discardTurn"; readonly reason: InvalidationReason }
  | { readonly type: "stopSpeaking"; readonly reason: string }
  | { readonly type: "globalAction"; readonly command: "interrupt" | "help" }
  | { readonly type: "followUpStarted"; readonly expiresAt: number; readonly durationMs: number }
  | { readonly type: "followUpExpired" }

export interface TransitionResult {
  readonly accepted: boolean
  readonly prev: AttentionState
  readonly next: AttentionState
  readonly ignored?: boolean
  readonly reason?: string
  readonly effects: readonly AttentionEffect[]
}

export interface AttentionSnapshot {
  readonly state: AttentionState
  readonly pauseReason?: PauseReason
  readonly afterSpeaking?: "followUp" | "confirming" | "countdown" | "asleep"
  readonly followUpExpiresAt?: number
  readonly continuous: boolean
}

export interface AttentionOptions {
  readonly clock?: Clock
  readonly initialState?: AttentionState
  /** Duration of the follow-up window after feedback ends (spec FR-A2: 8000 ms). */
  readonly followUpMs?: number
  /** Half-duplex stop-channel flag (default off until proven in Phase 0, FR-A7). */
  readonly allowProvenStopChannel?: boolean
  /** Stay in continuous listening instead of returning to wake-word asleep. */
  readonly continuous?: boolean
  readonly onTransition?: (result: TransitionResult) => void
  readonly onEffect?: (effect: AttentionEffect) => void
}

const DEFAULT_FOLLOW_UP_MS = 8_000

const ACTIVE_LISTENING_STATES: ReadonlySet<AttentionState> = new Set([
  "asleep",
  "listening",
  "thinking",
  "acting",
  "confirming",
  "countdown",
  "followUp",
  "speaking",
])

/** Maps router + policy decisions into the attention machine's route outcome. */
export function routeResultToOutcome(result: RouteResult, decision?: PolicyDecision): RouteOutcome {
  if (result.kind === "ignore") return "ignore"
  if (result.kind === "unavailable") return "unavailable"
  if (result.kind === "clarify") return "clarify"
  if (decision?.kind === "confirm") return "confirm"
  if (decision?.kind === "countdown") return "countdown"
  if (decision?.kind === "hold" || decision?.kind === "refuse") return "unavailable"
  return "actions"
}

export class AttentionMachine {
  private readonly clock: Clock
  private followUpMs: number
  private allowProvenStopChannel: boolean
  private readonly onTransition?: (result: TransitionResult) => void
  private readonly onEffect?: (effect: AttentionEffect) => void

  private currentState: AttentionState
  private pauseReason: PauseReason | undefined
  private afterSpeaking: "followUp" | "confirming" | "countdown" | "asleep" | undefined
  private followUpTimer: TimerHandle | undefined
  private followUpExpiresAt: number | undefined
  private continuous: boolean

  constructor(options: AttentionOptions = {}) {
    this.clock = options.clock ?? systemClock
    this.followUpMs = options.followUpMs ?? DEFAULT_FOLLOW_UP_MS
    this.allowProvenStopChannel = options.allowProvenStopChannel ?? false
    this.currentState = options.initialState ?? "off"
    this.continuous = options.continuous ?? false
    this.onTransition = options.onTransition
    this.onEffect = options.onEffect
  }

  get state(): AttentionState {
    return this.currentState
  }

  snapshot(): AttentionSnapshot {
    return {
      state: this.currentState,
      pauseReason: this.pauseReason,
      afterSpeaking: this.afterSpeaking,
      followUpExpiresAt: this.followUpExpiresAt,
      continuous: this.continuous,
    }
  }

  setAllowProvenStopChannel(enabled: boolean): void {
    this.allowProvenStopChannel = enabled
  }

  setContinuous(continuous: boolean): void {
    this.continuous = continuous
  }

  setFollowUpMs(ms: number): void {
    this.followUpMs = ms
  }

  send(event: AttentionEvent): TransitionResult {
    const prev = this.currentState
    const effects: AttentionEffect[] = []

    const finish = (
      accepted: boolean,
      next: AttentionState,
      extra?: { ignored?: boolean; reason?: string },
    ): TransitionResult => {
      const result: TransitionResult = {
        accepted,
        prev,
        next,
        ...(extra?.ignored !== undefined ? { ignored: extra.ignored } : {}),
        ...(extra?.reason !== undefined ? { reason: extra.reason } : {}),
        effects,
      }
      if (accepted || effects.length > 0) {
        this.onTransition?.(result)
      }
      for (const effect of effects) {
        this.onEffect?.(effect)
      }
      return result
    }

    const reject = (reason: string, ignored = false): TransitionResult =>
      finish(false, prev, { ignored, reason })

    const enterState = (
      next: AttentionState,
      opts?: { pauseReason?: PauseReason; afterSpeaking?: "followUp" | "confirming" | "countdown" | "asleep" },
    ) => {
      if (next !== "followUp") {
        this.clearFollowUpTimer()
      }
      if (next !== "paused") {
        this.pauseReason = undefined
      } else {
        this.pauseReason = opts?.pauseReason
      }
      if (next === "speaking") {
        this.afterSpeaking = opts?.afterSpeaking
      } else {
        this.afterSpeaking = undefined
      }
      this.currentState = next
      if (next === "followUp") {
        this.startFollowUpTimer(effects)
      }
    }

    const invalidateAll = (reason: InvalidationReason) => {
      effects.push(
        { type: "invalidateConfirm", reason },
        { type: "invalidateCountdown", reason },
        { type: "discardTurn", reason },
      )
      if (prev === "speaking") {
        effects.push({ type: "stopSpeaking", reason })
      }
    }

    switch (event.type) {
      case "micOn": {
        if (prev !== "off" && prev !== "paused") {
          return reject("already_active")
        }
        const useContinuous = event.continuous ?? this.continuous
        this.continuous = useContinuous
        enterState(useContinuous ? "listening" : "asleep")
        return finish(true, this.currentState)
      }

      case "resume": {
        if (prev !== "paused") {
          return reject("not_paused")
        }
        const useContinuous = event.continuous ?? this.continuous
        this.continuous = useContinuous
        enterState(useContinuous ? "listening" : "asleep")
        return finish(true, this.currentState)
      }

      case "awaitSpeech":
        if (prev !== "listening" && prev !== "confirming" && prev !== "thinking") return reject("illegal_transition")
        enterState("followUp")
        return finish(true, "followUp")
      case "wake": {
        if (prev === "asleep" || prev === "followUp" || prev === "listening") {
          enterState("listening")
          return finish(true, "listening")
        }
        if (prev === "countdown") {
          effects.push({ type: "invalidateCountdown", reason: "cancelled" })
          enterState("listening")
          return finish(true, "listening")
        }
        return reject(prev === "speaking" ? "half_duplex" : "illegal_transition", prev === "speaking")
      }

      case "speechOnset": {
        if (prev === "followUp") {
          enterState("listening")
          return finish(true, "listening")
        }
        if (prev === "countdown") {
          // Freeze/listen while keeping draft alive for the countdown consumer to freeze.
          enterState("listening")
          return finish(true, "listening")
        }
        if (prev === "speaking") {
          return reject("half_duplex", true)
        }
        return reject("illegal_transition")
      }

      case "utteranceEnd": {
        if (prev === "speaking") {
          if (this.allowProvenStopChannel && event.provenStopChannel) {
            const target = this.afterSpeaking ?? (this.continuous ? "listening" : "followUp")
            effects.push({ type: "stopSpeaking", reason: "proven_stop_channel" })
            enterState(target)
            return finish(true, this.currentState)
          }
          // Half-duplex: ignore utterances while TTS is speaking unless proven stop channel is enabled.
          return reject("half_duplex", true)
        }
        if (prev === "listening" || prev === "followUp" || prev === "confirming" || prev === "countdown") {
          enterState("thinking")
          return finish(true, "thinking")
        }
        return reject("illegal_transition", prev === "asleep")
      }

      case "routeResult": {
        if (prev !== "thinking") {
          return reject("illegal_transition")
        }
        switch (event.outcome) {
          case "actions":
            enterState("acting")
            return finish(true, "acting")
          case "confirm":
          case "clarify":
            enterState("confirming")
            return finish(true, "confirming")
          case "countdown":
            enterState("countdown")
            return finish(true, "countdown")
          case "ignore":
          case "unavailable":
            enterState(this.continuous ? "listening" : "followUp")
            return finish(true, this.currentState)
        }
      }

      case "actionDone": {
        if (prev !== "acting") {
          return reject("illegal_transition")
        }
        if (event.outcome === "confirm") {
          enterState("confirming")
          return finish(true, "confirming")
        }
        if (event.outcome === "countdown") {
          enterState("countdown")
          return finish(true, "countdown")
        }
        enterState(this.continuous ? "listening" : "followUp")
        return finish(true, this.currentState)
      }

      case "feedbackStart": {
        if (
          prev !== "acting" &&
          prev !== "thinking" &&
          prev !== "confirming" &&
          prev !== "countdown" &&
          prev !== "followUp" &&
          prev !== "listening" &&
          prev !== "asleep"
        ) {
          return reject("illegal_transition")
        }
        const defaultNext =
          prev === "confirming"
            ? "confirming"
            : prev === "countdown"
              ? "countdown"
              : prev === "asleep"
                ? "asleep"
                : "followUp"
        enterState("speaking", { afterSpeaking: event.nextState ?? defaultNext })
        return finish(true, "speaking")
      }

      case "feedbackEnd": {
        if (prev !== "speaking") {
          return reject("illegal_transition")
        }
        const next = this.afterSpeaking ?? (this.continuous ? "listening" : "followUp")
        const resolvedNext = next === "followUp" && this.continuous ? "listening" : next
        enterState(resolvedNext)
        return finish(true, this.currentState)
      }

      case "followUpTimeout": {
        if (prev !== "followUp") {
          return reject("illegal_transition")
        }
        this.clearFollowUpTimer()
        effects.push({ type: "followUpExpired" })
        enterState(this.continuous ? "listening" : "asleep")
        return finish(true, this.currentState)
      }

      case "confirmSettled": {
        if (prev !== "confirming" && prev !== "thinking") {
          return reject("illegal_transition")
        }
        if (event.outcome === "confirmed" && event.runAction !== false) {
          enterState("acting")
          return finish(true, "acting")
        }
        enterState(this.continuous ? "listening" : "followUp")
        return finish(true, this.currentState)
      }

      case "countdownSettled": {
        if (prev !== "countdown" && prev !== "thinking" && prev !== "listening") {
          return reject("illegal_transition")
        }
        if (event.outcome === "fired") {
          enterState("acting")
          return finish(true, "acting")
        }
        if (event.outcome === "held") {
          enterState("listening")
          return finish(true, "listening")
        }
        enterState(this.continuous ? "listening" : "followUp")
        return finish(true, this.currentState)
      }

      case "globalCommand": {
        if (!ACTIVE_LISTENING_STATES.has(prev)) {
          return reject("not_listening", true)
        }
        if (prev === "speaking" && !(this.allowProvenStopChannel && event.provenStopChannel)) {
          return reject("half_duplex", true)
        }
        return this.handleGlobalCommand(prev, event.command, effects, enterState, invalidateAll, finish)
      }

      case "cancel": {
        if (!ACTIVE_LISTENING_STATES.has(prev)) {
          return reject("illegal_transition")
        }
        invalidateAll("cancelled")
        const next: AttentionState = prev === "asleep" ? "asleep" : this.continuous ? "listening" : "followUp"
        enterState(next)
        return finish(true, this.currentState)
      }

      case "sleep": {
        if (!ACTIVE_LISTENING_STATES.has(prev)) {
          return reject("illegal_transition")
        }
        invalidateAll("sleep")
        enterState("asleep")
        return finish(true, "asleep")
      }

      case "micOff": {
        if (prev === "off") {
          return reject("already_off")
        }
        invalidateAll("mic_off")
        enterState("off")
        return finish(true, "off")
      }

      case "micLost":
        return this.handlePause("mic_lost", prev, effects, enterState, invalidateAll, finish, reject)

      case "focusLost":
        return this.handlePause("focus_lost", prev, effects, enterState, invalidateAll, finish, reject)

      case "ownershipLost":
        return this.handlePause("ownership_lost", prev, effects, enterState, invalidateAll, finish, reject)

      case "reload":
        return this.handlePause("reload", prev, effects, enterState, invalidateAll, finish, reject)
    }
  }

  dispose(): void {
    this.clearFollowUpTimer()
  }

  private handleGlobalCommand(
    prev: AttentionState,
    command: GlobalWord,
    effects: AttentionEffect[],
    enterState: (next: AttentionState) => void,
    invalidateAll: (reason: InvalidationReason) => void,
    finish: (accepted: boolean, next: AttentionState, extra?: { ignored?: boolean; reason?: string }) => TransitionResult,
  ): TransitionResult {
    switch (command) {
      case "cancel": {
        invalidateAll("cancelled")
        const next: AttentionState = prev === "asleep" ? "asleep" : this.continuous ? "listening" : "followUp"
        enterState(next)
        return finish(true, this.currentState)
      }
      case "sleep": {
        invalidateAll("sleep")
        enterState("asleep")
        return finish(true, "asleep")
      }
      case "stopReading": {
        effects.push({ type: "stopSpeaking", reason: "user_stop_reading" })
        if (prev === "speaking") {
          const target = this.afterSpeaking ?? (this.continuous ? "listening" : "followUp")
          enterState(target)
          return finish(true, this.currentState)
        }
        return finish(true, prev)
      }
      case "micOff": {
        invalidateAll("mic_off")
        enterState("off")
        return finish(true, "off")
      }
      case "interrupt":
      case "help": {
        effects.push({ type: "globalAction", command })
        return finish(true, prev)
      }
    }
  }

  private handlePause(
    reason: PauseReason,
    prev: AttentionState,
    effects: AttentionEffect[],
    enterState: (next: AttentionState, opts?: { pauseReason?: PauseReason }) => void,
    invalidateAll: (reason: InvalidationReason) => void,
    finish: (accepted: boolean, next: AttentionState) => TransitionResult,
    reject: (reason: string) => TransitionResult,
  ): TransitionResult {
    if (prev === "off") {
      return reject("already_off")
    }
    // Always emit invalidations on focus/ownership/mic loss or reload even if already paused,
    // so downstream consumers never keep stale pending confirmations or countdowns.
    invalidateAll(reason)
    if (prev === "paused" && this.pauseReason === reason) {
      return reject("already_paused")
    }
    enterState("paused", { pauseReason: reason })
    return finish(true, "paused")
  }

  private startFollowUpTimer(effects: AttentionEffect[]): void {
    this.clearFollowUpTimer()
    const durationMs = Math.max(0, this.followUpMs)
    const expiresAt = this.clock.now() + durationMs
    this.followUpExpiresAt = expiresAt
    effects.push({ type: "followUpStarted", expiresAt, durationMs })
    this.followUpTimer = this.clock.setTimeout(() => {
      this.followUpTimer = undefined
      if (this.currentState === "followUp") {
        this.send({ type: "followUpTimeout" })
      }
    }, durationMs)
  }

  private clearFollowUpTimer(): void {
    if (this.followUpTimer !== undefined) {
      this.clock.clearTimeout(this.followUpTimer)
      this.followUpTimer = undefined
    }
    this.followUpExpiresAt = undefined
  }
}
