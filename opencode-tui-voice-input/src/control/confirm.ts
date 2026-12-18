/**
 * Pending voice confirmations bound to turn, action digest, target, state
 * revision, and owner generation (spec §6.4, §8, Astra §B).
 *
 * Medium risk: bare "yes"/"no" within TTL starting after playback ends.
 * High risk: exact fresh phrase in a separate turn after playback ends (no fuzzy match).
 */
import { systemClock, type Clock, type TimerHandle } from "./attention.ts"
import type { RiskTier, Utterance } from "./types.ts"

export type { Clock, TimerHandle }

export type ConfirmCancelReason =
  | "superseded"
  | "expired"
  | "cancelled"
  | "denied"
  | "target_changed"
  | "owner_changed"
  | "focus_lost"
  | "ownership_lost"
  | "mic_lost"
  | "mic_off"
  | "sleep"
  | "reload"

export interface ConfirmRequest {
  readonly turn: number
  readonly tier: RiskTier
  readonly actionDigest: string
  readonly target: string
  readonly stateRevision: number
  readonly ownerGeneration: number
  readonly prompt: string
  /** Required exact challenge phrase when tier === "high" (e.g. "confirm delete"). */
  readonly phrase?: string
  readonly ttlMs?: number
  /** When true (default), TTL starts only after `onPlaybackEnded()` is called. */
  readonly playbackPending?: boolean
}

export interface PendingConfirmation {
  readonly id: number
  readonly turn: number
  readonly tier: "medium" | "high"
  readonly actionDigest: string
  readonly target: string
  readonly stateRevision: number
  readonly ownerGeneration: number
  readonly prompt: string
  readonly phrase?: string
  readonly ttlMs: number
  readonly phase: "awaiting_playback" | "active"
  readonly createdAt: number
  readonly playbackEndedAt?: number
  readonly expiresAt?: number
}

export interface ConfirmContext {
  readonly stateRevision: number
  readonly ownerGeneration: number
  readonly target?: string
}

export type ConfirmEvalResult =
  | { readonly status: "none" }
  | { readonly status: "confirmed"; readonly confirmation: PendingConfirmation }
  | { readonly status: "denied"; readonly reason: "denied" | "cancelled"; readonly confirmation: PendingConfirmation }
  | { readonly status: "invalidated"; readonly reason: ConfirmCancelReason; readonly confirmation: PendingConfirmation }
  | {
      readonly status: "rejected"
      readonly reason: "during_playback" | "stale_turn" | "partial" | "unaddressed" | "mismatch"
      readonly confirmation: PendingConfirmation
    }

export interface ConfirmCallbacks {
  readonly onCancelled?: (confirmation: PendingConfirmation, reason: ConfirmCancelReason) => void
  readonly onConfirmed?: (confirmation: PendingConfirmation) => void
}

export interface ConfirmOptions {
  readonly clock?: Clock
  readonly defaultMediumTtlMs?: number
  readonly defaultHighTtlMs?: number
  readonly callbacks?: ConfirmCallbacks
}

/**
 * Closed sets of whole-utterance answers for medium-risk questions. People rarely say a bare "yes", and
 * a closed list (never fuzzy, never a prefix match) keeps "yes, but first switch to Opus" from confirming.
 */
const AFFIRMATIVE = new Set([
  "yes", "yeah", "yep", "yup", "yes please", "sure", "ok", "okay", "do it", "go ahead", "confirm", "correct",
  "that's right", "thats right",
])
const NEGATIVE = new Set(["no", "nope", "no thanks", "don't", "dont", "do not", "never mind", "nevermind"])

const DEFAULT_MEDIUM_TTL_MS = 6_000
const DEFAULT_HIGH_TTL_MS = 10_000

/** Normalizes text strictly for exact phrase matching (no fuzzy matching). */
function normalizeExactPhrase(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[\s.,!?;:'"()-]+|[\s.,!?;:'"()-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

export class ConfirmationManager {
  private readonly clock: Clock
  private readonly defaultMediumTtlMs: number
  private readonly defaultHighTtlMs: number
  private readonly callbacks: ConfirmCallbacks

  private nextId = 1
  private current: PendingConfirmation | undefined
  private ttlTimer: TimerHandle | undefined

  constructor(options: ConfirmOptions = {}) {
    this.clock = options.clock ?? systemClock
    this.defaultMediumTtlMs = options.defaultMediumTtlMs ?? DEFAULT_MEDIUM_TTL_MS
    this.defaultHighTtlMs = options.defaultHighTtlMs ?? DEFAULT_HIGH_TTL_MS
    this.callbacks = options.callbacks ?? {}
  }

  get pending(): PendingConfirmation | undefined {
    return this.current
  }

  /**
   * Opens a new confirmation. Any existing pending confirmation is cancelled
   * immediately with reason `"superseded"`.
   */
  request(req: ConfirmRequest): { readonly pending: PendingConfirmation; readonly superseded?: PendingConfirmation } {
    if (req.tier === "low" || req.tier === "forbidden") {
      throw new Error(`Confirmation cannot be requested for risk tier "${req.tier}"`)
    }
    const normalizedChallenge = req.phrase !== undefined ? normalizeExactPhrase(req.phrase) : undefined
    if (req.tier === "high" && !normalizedChallenge) {
      throw new Error("High-risk confirmation requires a non-empty exact challenge phrase")
    }

    let superseded: PendingConfirmation | undefined
    if (this.current) {
      superseded = this.clearCurrent("superseded")
    }

    const now = this.clock.now()
    const ttlMs = Math.max(
      0,
      req.ttlMs ?? (req.tier === "high" ? this.defaultHighTtlMs : this.defaultMediumTtlMs),
    )
    const playbackPending = req.playbackPending ?? true

    const created: PendingConfirmation = {
      id: this.nextId++,
      turn: req.turn,
      tier: req.tier,
      actionDigest: req.actionDigest,
      target: req.target,
      stateRevision: req.stateRevision,
      ownerGeneration: req.ownerGeneration,
      prompt: req.prompt,
      ...(normalizedChallenge !== undefined ? { phrase: normalizedChallenge } : {}),
      ttlMs,
      phase: playbackPending ? "awaiting_playback" : "active",
      createdAt: now,
      ...(!playbackPending ? { playbackEndedAt: now, expiresAt: now + ttlMs } : {}),
    }

    this.current = created
    if (!playbackPending) {
      this.armTtlTimer(created)
    }

    return { pending: created, ...(superseded ? { superseded } : {}) }
  }

  /** Marks feedback playback as started/ongoing, pausing TTL until playback ends. */
  onPlaybackStarted(): PendingConfirmation | undefined {
    if (!this.current) return undefined
    this.clearTtlTimer()
    this.current = {
      id: this.current.id,
      turn: this.current.turn,
      tier: this.current.tier,
      actionDigest: this.current.actionDigest,
      target: this.current.target,
      stateRevision: this.current.stateRevision,
      ownerGeneration: this.current.ownerGeneration,
      prompt: this.current.prompt,
      ...(this.current.phrase !== undefined ? { phrase: this.current.phrase } : {}),
      ttlMs: this.current.ttlMs,
      phase: "awaiting_playback",
      createdAt: this.current.createdAt,
    }
    return this.current
  }

  /** Starts the confirmation TTL clock once feedback playback finishes. */
  onPlaybackEnded(): PendingConfirmation | undefined {
    if (!this.current) return undefined
    const now = this.clock.now()
    const updated: PendingConfirmation = {
      ...this.current,
      phase: "active",
      playbackEndedAt: now,
      expiresAt: now + this.current.ttlMs,
    }
    this.current = updated
    this.armTtlTimer(updated)
    return updated
  }

  /**
   * Evaluates a user utterance against the pending confirmation.
   * Rejects utterances from earlier/same turns, incomplete/partial speech,
   * speech whose capture began before playback ended, or mismatched bindings.
   */
  evaluate(
    utterance: Utterance,
    context: ConfirmContext,
    options: { readonly isPartial?: boolean } = {},
  ): ConfirmEvalResult {
    const active = this.current
    if (!active) return { status: "none" }

    // Always validate context bindings and TTL before inspecting words.
    const invalidReason = this.checkContextAndExpiry(active, context, this.clock.now())
    if (invalidReason) {
      const cancelled = this.clearCurrent(invalidReason)!
      return { status: "invalidated", reason: invalidReason, confirmation: cancelled }
    }

    if (active.phase !== "active" || active.playbackEndedAt === undefined) {
      return { status: "rejected", reason: "during_playback", confirmation: active }
    }
    if (utterance.startedAt < active.playbackEndedAt) {
      return { status: "rejected", reason: "during_playback", confirmation: active }
    }
    if (utterance.turn <= active.turn) {
      return { status: "rejected", reason: "stale_turn", confirmation: active }
    }
    if (options.isPartial || !utterance.complete) {
      return { status: "rejected", reason: "partial", confirmation: active }
    }
    if (!utterance.addressed) {
      return { status: "rejected", reason: "unaddressed", confirmation: active }
    }

    const spoken = normalizeExactPhrase(utterance.text)
    if (!spoken) {
      return { status: "rejected", reason: "mismatch", confirmation: active }
    }

    if (NEGATIVE.has(spoken) || spoken === "cancel") {
      const reason = spoken === "cancel" ? "cancelled" : "denied"
      const cleared = this.clearCurrent(reason)!
      return { status: "denied", reason, confirmation: cleared }
    }

    if (active.tier === "medium") {
      if (AFFIRMATIVE.has(spoken)) {
        const confirmed = this.consumeConfirmed()!
        return { status: "confirmed", confirmation: confirmed }
      }
      return { status: "rejected", reason: "mismatch", confirmation: active }
    }

    // High tier: exact challenge phrase only, never fuzzy or bare "yes".
    if (active.phrase !== undefined && spoken === active.phrase) {
      const confirmed = this.consumeConfirmed()!
      return { status: "confirmed", confirmation: confirmed }
    }
    return { status: "rejected", reason: "mismatch", confirmation: active }
  }

  /** Checks whether a previously confirmed record still matches the live host context right before execution. */
  isStillValid(confirmation: PendingConfirmation, context: ConfirmContext): boolean {
    if (context.ownerGeneration !== confirmation.ownerGeneration) return false
    if (context.stateRevision !== confirmation.stateRevision) return false
    if (context.target !== undefined && context.target !== confirmation.target) return false
    return true
  }

  /** Validates live context against the pending confirmation, cancelling it on drift. */
  reconcileContext(context: ConfirmContext): PendingConfirmation | undefined {
    const active = this.current
    if (!active) return undefined
    const reason = this.checkContextAndExpiry(active, context, this.clock.now())
    if (!reason) return undefined
    return this.clearCurrent(reason)
  }

  invalidate(reason: ConfirmCancelReason): PendingConfirmation | undefined {
    if (!this.current) return undefined
    return this.clearCurrent(reason)
  }

  cancel(): PendingConfirmation | undefined {
    return this.invalidate("cancelled")
  }

  dispose(): void {
    this.clearTtlTimer()
    this.current = undefined
  }

  private checkContextAndExpiry(
    pending: PendingConfirmation,
    context: ConfirmContext,
    now: number,
  ): ConfirmCancelReason | undefined {
    if (context.ownerGeneration !== pending.ownerGeneration) return "owner_changed"
    if (context.stateRevision !== pending.stateRevision) return "target_changed"
    if (context.target !== undefined && context.target !== pending.target) return "target_changed"
    if (pending.phase === "active" && pending.expiresAt !== undefined && now > pending.expiresAt) {
      return "expired"
    }
    return undefined
  }

  private armTtlTimer(pending: PendingConfirmation): void {
    this.clearTtlTimer()
    const id = pending.id
    this.ttlTimer = this.clock.setTimeout(() => {
      this.ttlTimer = undefined
      if (this.current?.id === id && this.current.phase === "active") {
        this.clearCurrent("expired")
      }
    }, pending.ttlMs)
  }

  private consumeConfirmed(): PendingConfirmation | undefined {
    const active = this.current
    if (!active) return undefined
    this.clearTtlTimer()
    this.current = undefined
    this.callbacks.onConfirmed?.(active)
    return active
  }

  private clearCurrent(reason: ConfirmCancelReason): PendingConfirmation | undefined {
    const active = this.current
    if (!active) return undefined
    this.clearTtlTimer()
    this.current = undefined
    this.callbacks.onCancelled?.(active, reason)
    return active
  }

  private clearTtlTimer(): void {
    if (this.ttlTimer !== undefined) {
      this.clock.clearTimeout(this.ttlTimer)
      this.ttlTimer = undefined
    }
  }
}
