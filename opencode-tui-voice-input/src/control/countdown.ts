/**
 * Balanced-mode auto-send countdown state machine.
 *
 * Guarantees that speech onset (even from buffered audio reported late),
 * capture gaps, late/stalled timers, target revisions, or owner-generation
 * changes never silently fire a prompt after expiry or uncertainty.
 */
import { systemClock, type Clock, type TimerHandle } from "./attention.ts"

export type { Clock, TimerHandle }

export type CountdownState =
  | "idle"
  | "armed"
  | "frozen"
  | "held"
  | "fired"
  | "cancelled"
  | "expired-unsent"

export type HoldReason = "wait" | "edit" | "continuation"

export type UnsentReason =
  | "late_timer"
  | "capture_gap"
  | "target_changed"
  | "owner_changed"
  | "focus_lost"
  | "mic_lost"
  | "mic_off"
  | "sleep"
  | "reload"

export interface CountdownBinding {
  readonly turn: number
  readonly preview: string
  readonly stateRevision: number
  readonly ownerGeneration: number
  readonly target?: string
  readonly durationMs?: number
}

export interface CountdownSnapshot {
  readonly state: CountdownState
  readonly presented: boolean
  readonly awaitingCaptureFlush: boolean
  readonly binding?: CountdownBinding
  readonly startedAt?: number
  readonly deadlineAt?: number
  readonly remainingMs: number
  readonly holdReason?: HoldReason
  readonly unsentReason?: UnsentReason
  readonly speechOnsetAt?: number
}

export interface CountdownCallbacks {
  /** Called whenever remaining time changes or on each HUD step. */
  readonly onRemaining?: (remainingMs: number, snapshot: CountdownSnapshot) => void
  /** Called once per spoken step ("3", "2", "1"). */
  readonly onSpokenCue?: (seconds: 3 | 2 | 1, snapshot: CountdownSnapshot) => void
  /** Called exactly once when the countdown commits cleanly. */
  readonly onFire?: (binding: CountdownBinding, snapshot: CountdownSnapshot) => void
  /** Called when speech onset freezes the countdown. */
  readonly onFreeze?: (speechOnsetAt: number, snapshot: CountdownSnapshot) => void
  /** Called when held ("wait", "edit", or continuation). */
  readonly onHold?: (reason: HoldReason, snapshot: CountdownSnapshot) => void
  /** Called when user enters correction ("edit"). */
  readonly onEdit?: (binding: CountdownBinding, snapshot: CountdownSnapshot) => void
  /** Called when user discards ("cancel"). */
  readonly onCancel?: (binding: CountdownBinding, snapshot: CountdownSnapshot) => void
  /** Called when countdown expires unsent (draft kept). */
  readonly onExpiredUnsent?: (reason: UnsentReason, binding: CountdownBinding, snapshot: CountdownSnapshot) => void
  /** Called on any state change. */
  readonly onStateChange?: (snapshot: CountdownSnapshot) => void
}

export interface BeforeCommitCheck {
  readonly ok: boolean
  readonly speechOnsetAt?: number
  readonly reason?: UnsentReason
}

export interface CountdownOptions {
  readonly clock?: Clock
  readonly durationMs?: number
  /** Maximum acceptable timer overshoot past deadline before treating as event-loop stall. */
  readonly maxStallMs?: number
  /** Require audio watermark >= deadlineAt before committing. Automatically enabled if watermarks are reported. */
  readonly requireCaptureWatermark?: boolean
  /** Max time to wait past deadline for buffered audio watermark flush before expiring unsent. */
  readonly captureFlushTimeoutMs?: number
  /** Optional synchronous final check right before committing a fire. */
  readonly onBeforeCommit?: (info: { deadlineAt: number; now: number }) => BeforeCommitCheck
  readonly callbacks?: CountdownCallbacks
}

const DEFAULT_DURATION_MS = 3_000
const DEFAULT_MAX_STALL_MS = 150
const DEFAULT_CAPTURE_FLUSH_TIMEOUT_MS = 250

export class AutoSendCountdown {
  private readonly clock: Clock
  private readonly defaultDurationMs: number
  private readonly maxStallMs: number
  private readonly requireCaptureWatermark: boolean
  private readonly captureFlushTimeoutMs: number
  private readonly onBeforeCommit?: (info: { deadlineAt: number; now: number }) => BeforeCommitCheck
  private readonly callbacks: CountdownCallbacks

  private currentState: CountdownState = "idle"
  private binding: CountdownBinding | undefined
  private durationMs = DEFAULT_DURATION_MS
  private presented = false
  private awaitingCaptureFlush = false
  private startedAt: number | undefined
  private deadlineAt: number | undefined
  private holdReason: HoldReason | undefined
  private unsentReason: UnsentReason | undefined
  private speechOnsetAt: number | undefined

  private captureWatermarkAt: number | undefined
  private watermarkObserved = false
  private lastCueSecond: number | undefined
  private stepTimer: TimerHandle | undefined
  private flushTimer: TimerHandle | undefined

  constructor(options: CountdownOptions = {}) {
    this.clock = options.clock ?? systemClock
    this.defaultDurationMs = options.durationMs ?? DEFAULT_DURATION_MS
    this.maxStallMs = options.maxStallMs ?? DEFAULT_MAX_STALL_MS
    // Fail closed: without proof that audio up to the deadline was scanned, a late-reported "wait" could
    // lose the race, so by default nothing fires until the audio layer reports a watermark.
    this.requireCaptureWatermark = options.requireCaptureWatermark ?? true
    this.captureFlushTimeoutMs = options.captureFlushTimeoutMs ?? DEFAULT_CAPTURE_FLUSH_TIMEOUT_MS
    this.onBeforeCommit = options.onBeforeCommit
    this.callbacks = options.callbacks ?? {}
  }

  get state(): CountdownState {
    return this.currentState
  }

  remainingMs(atNow = this.clock.now()): number {
    if (this.currentState === "idle" || this.currentState === "cancelled" || this.currentState === "expired-unsent") {
      return 0
    }
    if (this.currentState === "fired") return 0
    if (!this.presented || this.deadlineAt === undefined) {
      return this.durationMs
    }
    return Math.max(0, this.deadlineAt - atNow)
  }

  snapshot(): CountdownSnapshot {
    return {
      state: this.currentState,
      presented: this.presented,
      awaitingCaptureFlush: this.awaitingCaptureFlush,
      binding: this.binding,
      startedAt: this.startedAt,
      deadlineAt: this.deadlineAt,
      remainingMs: this.remainingMs(),
      holdReason: this.holdReason,
      unsentReason: this.unsentReason,
      speechOnsetAt: this.speechOnsetAt,
    }
  }

  /** Arms a new countdown without starting the clock until `present()` is called. */
  arm(binding: CountdownBinding): CountdownSnapshot {
    this.clearTimers()
    this.binding = { ...binding }
    this.durationMs = Math.max(0, binding.durationMs ?? this.defaultDurationMs)
    this.currentState = "armed"
    this.presented = false
    this.awaitingCaptureFlush = false
    this.startedAt = undefined
    this.deadlineAt = undefined
    this.holdReason = undefined
    this.unsentReason = undefined
    this.speechOnsetAt = undefined
    this.lastCueSecond = undefined
    this.captureWatermarkAt = undefined
    this.watermarkObserved = false

    const snap = this.snapshot()
    this.callbacks.onStateChange?.(snap)
    return snap
  }

  /** Starts the countdown clock once preview and send cue are presented to the user. */
  present(): CountdownSnapshot {
    if (this.currentState !== "armed" || this.presented || !this.binding) {
      return this.snapshot()
    }
    const now = this.clock.now()
    this.presented = true
    this.startedAt = now
    this.deadlineAt = now + this.durationMs
    this.lastCueSecond = undefined

    this.emitCueAndRemaining(now)
    this.scheduleNextTick(now)
    this.callbacks.onStateChange?.(this.snapshot())
    return this.snapshot()
  }

  /**
   * Advances the known capture-clock watermark (audio already scanned for speech).
   * Once called, commits will wait until audio up to the deadline has been checked.
   */
  onCaptureWatermark(capturedThroughMs: number): CountdownSnapshot {
    this.watermarkObserved = true
    if (this.captureWatermarkAt === undefined || capturedThroughMs > this.captureWatermarkAt) {
      this.captureWatermarkAt = capturedThroughMs
    }
    if (
      this.currentState === "armed" &&
      this.awaitingCaptureFlush &&
      this.deadlineAt !== undefined &&
      this.captureWatermarkAt >= this.deadlineAt
    ) {
      this.tryCommit(this.clock.now(), true)
    }
    return this.snapshot()
  }

  /**
   * Reports speech onset at `captureTimestamp`.
   * Uses capture time rather than delivery time so buffered speech whose onset
   * preceded or equaled the deadline still cancels sending even if reported late.
   */
  onSpeechOnset(captureTimestamp: number): CountdownSnapshot {
    if (this.currentState !== "armed") {
      return this.snapshot()
    }
    if (!this.presented || this.deadlineAt === undefined || captureTimestamp <= this.deadlineAt || this.awaitingCaptureFlush) {
      this.freeze(captureTimestamp)
    }
    return this.snapshot()
  }

  /** User said "wait": holds indefinitely; silence alone never restarts. */
  wait(): CountdownSnapshot {
    if (this.currentState !== "armed" && this.currentState !== "frozen") {
      return this.snapshot()
    }
    return this.enterHold("wait")
  }

  /** User said "edit": holds and opens correction. */
  edit(): CountdownSnapshot {
    if (this.currentState !== "armed" && this.currentState !== "frozen" && this.currentState !== "held") {
      return this.snapshot()
    }
    const snap = this.enterHold("edit")
    if (this.binding) {
      this.callbacks.onEdit?.(this.binding, snap)
    }
    return snap
  }

  /** Continuation speech revised the preview; holds until explicit `resume()`. */
  revise(preview: string, stateRevision?: number): CountdownSnapshot {
    if (this.currentState !== "armed" && this.currentState !== "frozen" && this.currentState !== "held") {
      return this.snapshot()
    }
    if (this.binding) {
      this.binding = {
        ...this.binding,
        preview,
        ...(stateRevision !== undefined ? { stateRevision } : {}),
      }
    }
    return this.enterHold("continuation")
  }

  /** Explicit user resume after freeze/hold; requires `present()` again unless `presentNow: true`. */
  resume(options: { readonly durationMs?: number; readonly presentNow?: boolean } = {}): CountdownSnapshot {
    if ((this.currentState !== "frozen" && this.currentState !== "held") || !this.binding) {
      return this.snapshot()
    }
    this.clearTimers()
    if (options.durationMs !== undefined) {
      this.durationMs = Math.max(0, options.durationMs)
    }
    this.currentState = "armed"
    this.presented = false
    this.awaitingCaptureFlush = false
    this.startedAt = undefined
    this.deadlineAt = undefined
    this.holdReason = undefined
    this.speechOnsetAt = undefined
    this.lastCueSecond = undefined
    this.callbacks.onStateChange?.(this.snapshot())
    if (options.presentNow) {
      return this.present()
    }
    return this.snapshot()
  }

  /** User said "cancel": discards the turn. */
  cancel(): CountdownSnapshot {
    if (this.currentState !== "armed" && this.currentState !== "frozen" && this.currentState !== "held") {
      return this.snapshot()
    }
    this.clearTimers()
    this.awaitingCaptureFlush = false
    this.currentState = "cancelled"
    const snap = this.snapshot()
    this.callbacks.onStateChange?.(snap)
    if (this.binding) {
      this.callbacks.onCancel?.(this.binding, snap)
    }
    return snap
  }

  /** Reports a capture gap or mic loss -> expired-unsent (draft kept). */
  onCaptureGap(): CountdownSnapshot {
    return this.expireUnsent("capture_gap")
  }

  /** Reports a host state revision change; expires unsent on mismatch (draft kept). */
  onStateRevision(revision: number): CountdownSnapshot {
    if (this.binding && revision !== this.binding.stateRevision) {
      return this.expireUnsent("target_changed")
    }
    return this.snapshot()
  }

  /** Reports a target identifier change -> expired-unsent (draft kept). */
  onTargetChanged(target?: string): CountdownSnapshot {
    if (this.binding && target !== this.binding.target) {
      return this.expireUnsent("target_changed")
    }
    return this.snapshot()
  }

  /** Reports an owner generation change; expires unsent on mismatch (draft kept). */
  onOwnerGeneration(generation: number): CountdownSnapshot {
    if (this.binding && generation !== this.binding.ownerGeneration) {
      return this.expireUnsent("owner_changed")
    }
    return this.snapshot()
  }

  /** Invalidates active countdown on external attention loss, leaving draft unsent. */
  expireUnsent(reason: UnsentReason): CountdownSnapshot {
    if (this.currentState !== "armed" && this.currentState !== "frozen" && this.currentState !== "held") {
      return this.snapshot()
    }
    this.clearTimers()
    this.awaitingCaptureFlush = false
    this.currentState = "expired-unsent"
    this.unsentReason = reason
    const snap = this.snapshot()
    this.callbacks.onStateChange?.(snap)
    if (this.binding) {
      this.callbacks.onExpiredUnsent?.(reason, this.binding, snap)
    }
    return snap
  }

  /** Resets to idle after terminal state (or clears active countdown cleanly). */
  reset(): void {
    this.clearTimers()
    this.currentState = "idle"
    this.binding = undefined
    this.presented = false
    this.awaitingCaptureFlush = false
    this.startedAt = undefined
    this.deadlineAt = undefined
    this.holdReason = undefined
    this.unsentReason = undefined
    this.speechOnsetAt = undefined
    this.lastCueSecond = undefined
    this.captureWatermarkAt = undefined
    this.watermarkObserved = false
  }

  dispose(): void {
    this.clearTimers()
  }

  private freeze(onsetAt: number): void {
    this.clearTimers()
    this.awaitingCaptureFlush = false
    this.currentState = "frozen"
    this.speechOnsetAt = onsetAt
    const snap = this.snapshot()
    this.callbacks.onStateChange?.(snap)
    this.callbacks.onFreeze?.(onsetAt, snap)
  }

  private enterHold(reason: HoldReason): CountdownSnapshot {
    this.clearTimers()
    this.awaitingCaptureFlush = false
    this.currentState = "held"
    this.holdReason = reason
    const snap = this.snapshot()
    this.callbacks.onStateChange?.(snap)
    this.callbacks.onHold?.(reason, snap)
    return snap
  }

  private scheduleNextTick(now: number): void {
    this.clearTimers()
    if (this.currentState !== "armed" || !this.presented || this.deadlineAt === undefined) return
    const remaining = this.deadlineAt - now
    if (remaining <= 0) {
      this.handleDeadline(now)
      return
    }
    // Schedule next second-boundary tick for HUD + "3, 2, 1" cues without drift.
    const currentWholeSec = Math.ceil(remaining / 1000)
    const nextBoundaryRemaining = Math.max(0, (currentWholeSec - 1) * 1000)
    const delay = Math.max(0, remaining - nextBoundaryRemaining)
    this.stepTimer = this.clock.setTimeout(() => {
      this.stepTimer = undefined
      this.onTick()
    }, delay)
  }

  private onTick(): void {
    if (this.currentState !== "armed" || !this.presented || this.deadlineAt === undefined) return
    const now = this.clock.now()
    // Any wakeup severely past the deadline means the event loop stalled: do not trust timing.
    if (now - this.deadlineAt > this.maxStallMs) {
      this.expireUnsent("late_timer")
      return
    }
    if (now >= this.deadlineAt) {
      this.handleDeadline(now)
      return
    }
    this.emitCueAndRemaining(now)
    this.scheduleNextTick(now)
  }

  private handleDeadline(now: number): void {
    if (this.currentState !== "armed" || !this.presented || this.deadlineAt === undefined) return
    if (now - this.deadlineAt > this.maxStallMs) {
      this.expireUnsent("late_timer")
      return
    }

    const needWatermark = this.requireCaptureWatermark || this.watermarkObserved
    if (needWatermark && (this.captureWatermarkAt === undefined || this.captureWatermarkAt < this.deadlineAt)) {
      // Buffered audio up to the deadline hasn't finished arriving/scanning yet:
      // hold commit briefly until the watermark reaches deadlineAt or expire unsent.
      this.awaitingCaptureFlush = true
      this.callbacks.onRemaining?.(0, this.snapshot())
      this.callbacks.onStateChange?.(this.snapshot())
      const flushWait = Math.max(0, this.captureFlushTimeoutMs)
      this.flushTimer = this.clock.setTimeout(() => {
        this.flushTimer = undefined
        if (this.currentState !== "armed" || !this.awaitingCaptureFlush || this.deadlineAt === undefined) return
        if (this.captureWatermarkAt === undefined || this.captureWatermarkAt < this.deadlineAt) {
          this.expireUnsent("capture_gap")
        } else {
          this.tryCommit(this.clock.now(), true)
        }
      }, flushWait)
      return
    }

    this.tryCommit(now, false)
  }

  private tryCommit(now: number, fromFlush: boolean): void {
    if (this.currentState !== "armed" || !this.presented || this.deadlineAt === undefined || !this.binding) return
    const stallBudget = fromFlush ? this.maxStallMs + this.captureFlushTimeoutMs : this.maxStallMs
    if (now - this.deadlineAt > stallBudget) {
      this.expireUnsent("late_timer")
      return
    }

    if (this.onBeforeCommit) {
      const check = this.onBeforeCommit({ deadlineAt: this.deadlineAt, now })
      if (!check.ok) {
        if (check.speechOnsetAt !== undefined && check.speechOnsetAt <= this.deadlineAt) {
          this.freeze(check.speechOnsetAt)
        } else {
          this.expireUnsent(check.reason ?? "capture_gap")
        }
        return
      }
    }

    this.clearTimers()
    this.awaitingCaptureFlush = false
    this.currentState = "fired"
    const snap = this.snapshot()
    this.callbacks.onRemaining?.(0, snap)
    this.callbacks.onStateChange?.(snap)
    this.callbacks.onFire?.(this.binding, snap)
  }

  private emitCueAndRemaining(now: number): void {
    if (this.deadlineAt === undefined) return
    const rem = Math.max(0, this.deadlineAt - now)
    const snap = this.snapshot()
    this.callbacks.onRemaining?.(rem, snap)
    if (rem <= 0) return
    const sec = Math.ceil(rem / 1000)
    if ((sec === 3 || sec === 2 || sec === 1) && sec !== this.lastCueSecond) {
      this.lastCueSecond = sec
      this.callbacks.onSpokenCue?.(sec, snap)
    }
  }

  private clearTimers(): void {
    if (this.stepTimer !== undefined) {
      this.clock.clearTimeout(this.stepTimer)
      this.stepTimer = undefined
    }
    if (this.flushTimer !== undefined) {
      this.clock.clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
  }
}
