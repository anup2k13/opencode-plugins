/**
 * Sayso voice control: shared contracts.
 *
 * Every module in src/control/ builds on these types. They are deliberately free of any OpenCode or
 * OpenTUI import so the router, policy and state machines stay pure and unit-testable. Host adapters
 * (tui.tsx, executor) translate between these types and the plugin API.
 *
 * Change this file only by agreement: it is the seam between parallel workstreams.
 */

// ---------------------------------------------------------------------------------------------
// Speech in
// ---------------------------------------------------------------------------------------------

/** One finished, addressed stretch of speech, as handed to the router. */
export interface Utterance {
  /** Monotonic ID for this voice turn. Effects, confirmations and countdowns are bound to it. */
  readonly turn: number
  /** Raw final recogniser text, before any dictation cleanup. Route from this, never from polished text. */
  readonly text: string
  /** Capture-clock milliseconds (not wall clock) of speech onset and end. */
  readonly startedAt: number
  readonly endedAt: number
  /** True when the utterance followed the wake phrase or arrived inside the follow-up window. */
  readonly addressed: boolean
  /**
   * False when capture was interrupted, clipped, the mic was lost or the endpoint was forced.
   * An incomplete utterance may be staged as text but must never cause an effect.
   */
  readonly complete: boolean
  /** Recogniser confidence 0–1 when the engine reports one; undefined otherwise. */
  readonly confidence?: number
}

// ---------------------------------------------------------------------------------------------
// What the UI looks like right now
// ---------------------------------------------------------------------------------------------

/** Where the user is. Mirrors the plugin Route plus voice-owned surfaces. */
export type Surface =
  | { readonly kind: "home" }
  | { readonly kind: "session"; readonly sessionID: string }
  | { readonly kind: "plugin"; readonly name: string }
  | { readonly kind: "unknown" }

/**
 * Overlays that change what words mean. `nativeModal` is a built-in dialog we cannot read. `menu`, `composer`
 * and `form` mirror the host keymap modes of the same name (2.6.3): a menu or composer is open, or a question form
 * has taken the prompt's place.
 */
export type Overlay =
  | { readonly kind: "none" }
  | { readonly kind: "nativeModal"; readonly hint?: string }
  | { readonly kind: "menu" }
  | { readonly kind: "composer" }
  | { readonly kind: "form"; readonly formID?: string }
  | { readonly kind: "autocomplete" }
  | { readonly kind: "diff" }
  | { readonly kind: "voiceList"; readonly listID: string; readonly revision: number }
  | { readonly kind: "unknown" }

/** Immutable snapshot of host state captured at speech onset and refreshed before every effect. */
export interface UIState {
  readonly surface: Surface
  readonly overlay: Overlay
  /** Raw keymap mode string, for diagnostics only (e.g. "base", "modal", "autocomplete"). */
  readonly mode: string
  /**
   * The native prompt can take input right now: its footer slot is mounted, `prompt.submit` is reachable and the
   * keymap mode is "base". A permission or form (including a child session's) unmounts the footer while mode can
   * still read "base", so every send or prompt edit is gated on this, not on `mode` alone.
   */
  readonly promptReachable: boolean
  /** Session busy state, when in a session. */
  readonly busy: boolean
  /** Prompt mode when known. */
  readonly promptMode: "normal" | "shell" | "unknown"
  /**
   * Pending permission request IDs for the current session family, oldest first. Collected over
   * `data.session.family(sessionID)`: a child session's request takes over the parent's prompt.
   */
  readonly pendingPermissions: readonly string[]
  /** Pending form (question) IDs for the current session family, oldest first. */
  readonly pendingForms: readonly string[]
  /** Whether the session has a staged (uncommitted) revert. A send would accept it. */
  readonly stagedRevert: boolean
  /** Revision of the voice draft; bumps on every edit. */
  readonly draftRevision: number
  /** Whether the native prompt holds text the voice draft does not know about. */
  readonly nativeDraftDirty: boolean
  readonly model?: { readonly providerID: string; readonly modelID: string; readonly variant?: string }
  readonly agent?: string
  /** Monotonic counter bumped whenever any of the above changes. */
  readonly revision: number
}

// ---------------------------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------------------------

/** One thing the user can name: a host command, a server command, or an entity. */
export interface CatalogEntry {
  /** Stable key, e.g. "cmd:session.new", "slash:review", "model:anthropic/claude-opus-5-5". */
  readonly key: string
  readonly kind: "command" | "serverCommand" | "skill" | "agent" | "model" | "session" | "mcp" | "other"
  /** Display title, e.g. "Create a new session". */
  readonly title: string
  /** Spoken aliases, lower case, already normalised. */
  readonly aliases: readonly string[]
  /** Built-in host command (trusted), or contributed by a plugin, project or user config. */
  readonly origin: "builtin" | "plugin" | "project" | "user" | "unknown"
  /** Host keymap command ID when dispatchable. */
  readonly commandID?: string
  readonly description?: string
}

// ---------------------------------------------------------------------------------------------
// Actions: the only things the executor will ever do
// ---------------------------------------------------------------------------------------------

export type Delivery = "auto" | "steer" | "queue"

export type Action =
  | { readonly type: "attach"; readonly path: string; readonly directory: string }
  /** Run a reachable host keymap command by ID (no free-form input unless the command takes it). */
  | { readonly type: "dispatch"; readonly commandID: string; readonly input?: string }
  /** Send text to the agent in a session (new or current). */
  | { readonly type: "prompt"; readonly text: string; readonly delivery: Delivery; readonly target: "current" | "new" }
  /** Put text into the voice draft without sending. */
  | { readonly type: "stage"; readonly text: string }
  /** Edit the voice draft. */
  | { readonly type: "draftEdit"; readonly op: DraftOp }
  | { readonly type: "send"; readonly delivery: Delivery }
  | { readonly type: "newSession" }
  | { readonly type: "openSession"; readonly sessionID: string }
  /** `select` jumps to the 1-based `index`; the other ops ignore it. */
  | { readonly type: "tab"; readonly op: "next" | "previous" | "close" | "reopen" | "nextUnread" | "select"; readonly index?: number }
  | { readonly type: "interrupt" }
  | { readonly type: "background" }
  | { readonly type: "switchModel"; readonly providerID: string; readonly modelID: string; readonly variant?: string }
  | { readonly type: "switchVariant"; readonly variant: string | undefined }
  | { readonly type: "switchAgent"; readonly agent: string }
  | { readonly type: "permission"; readonly requestID: string; readonly reply: "once" | "reject" }
  | { readonly type: "formAnswer"; readonly formID: string; readonly answer: unknown }
  | { readonly type: "serverCommand"; readonly name: string; readonly args?: string }
  | { readonly type: "shell"; readonly command: string }
  | { readonly type: "openVoiceList"; readonly list: VoiceListKind; readonly filter?: string }
  | { readonly type: "voiceListPick"; readonly listID: string; readonly revision: number; readonly row: number }
  | { readonly type: "voiceListPage"; readonly listID: string; readonly revision: number; readonly dir: "next" | "previous" }
  | { readonly type: "voiceListFilter"; readonly listID: string; readonly revision: number; readonly filter: string }
  /** Run a skill in the current session (optionally with a request for it). */
  | { readonly type: "useSkill"; readonly name: string; readonly args?: string }
  /** Connect or disconnect an MCP server. */
  | { readonly type: "mcp"; readonly name: string; readonly op: "connect" | "disconnect" }
  | { readonly type: "status"; readonly topic: "activity" | "cost" | "usage" | "changes" | "help" | "history" }
  | { readonly type: "read"; readonly what: "lastReply" | "summary" | "draft" | "permission" | "form"; readonly verbatim?: boolean }
  | { readonly type: "voice"; readonly op: VoiceOp }

export type VoiceListKind = "sessions" | "models" | "agents" | "variants" | "commands" | "skills" | "mcp" | "tabs" | "files"

export type VoiceOp =
  | "clearFiles" | "clearHistory" | "codeOn" | "codeOff"
  | "sleep" | "cancel" | "stopReading" | "micOff" | "help" | "undo" | "repeat"
  | "dictationOn" | "dictationOff" | "spellingOn" | "spellingOff" | "sharedRoomOn" | "sharedRoomOff"
  | "slower" | "faster" | "settings"

export type DraftOp =
  | { readonly kind: "deleteLast"; readonly unit: "word" | "sentence" | "phrase" | "all" }
  | { readonly kind: "replace"; readonly find: string; readonly replace: string; readonly occurrence?: number }
  | { readonly kind: "insert"; readonly text: string; readonly literal?: boolean }
  | { readonly kind: "newline"; readonly paragraph?: boolean }
  | { readonly kind: "undo" }
  | { readonly kind: "redo" }

// ---------------------------------------------------------------------------------------------
// Routing and policy
// ---------------------------------------------------------------------------------------------

export type RiskTier = "low" | "medium" | "high" | "forbidden"

/** What the router concluded for one utterance. */
export type RouteResult =
  /** Exactly one action, ready for policy. `steps` > 1 means a bounded chain (Phase 2). */
  | { readonly kind: "actions"; readonly steps: readonly Action[]; readonly source: RouteSource; readonly confidence: number }
  /** Ask a short clarifying question; `options` are the candidate interpretations. */
  | { readonly kind: "clarify"; readonly question: string; readonly options: readonly Action[] }
  /** Nothing to do (not addressed, empty, noise). */
  | { readonly kind: "ignore"; readonly reason: string }
  /** Recognised as a command but cannot run here; tell the user why. */
  | { readonly kind: "unavailable"; readonly reason: string }

export type RouteSource = "prefix" | "control" | "grammar" | "fuzzy" | "planner" | "default"

/** Policy decision for one action at execution time. */
export type PolicyDecision =
  | { readonly kind: "run" }
  /** Ask the user. `phrase` is the exact confirmation for high risk; undefined means a bare yes is enough. */
  | { readonly kind: "confirm"; readonly tier: RiskTier; readonly prompt: string; readonly phrase?: string; readonly ttlMs: number }
  /** Auto-send countdown (balanced mode). */
  | { readonly kind: "countdown"; readonly ms: number }
  /** Keep the text as an unsent draft and say why. */
  | { readonly kind: "hold"; readonly reason: string }
  | { readonly kind: "refuse"; readonly reason: string }

export type SendMode = "cautious" | "balanced" | "autonomous"

export interface PolicySettings {
  readonly sendMode: SendMode
  readonly countdownMs: number
  readonly sharedRoom: boolean
  readonly allowHighImpact: boolean
  readonly mediumConfirmMs: number
  readonly highConfirmMs: number
}

// ---------------------------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------------------------

export type TimerHandle = unknown

/** Injected clock shared by every timer-driven module, so tests run on a fake clock. */
export interface Clock {
  /** Monotonic milliseconds shared with audio capture timestamps. */
  now(): number
  setTimeout(fn: () => void, ms: number): TimerHandle
  clearTimeout(handle: TimerHandle): void
}

// ---------------------------------------------------------------------------------------------
// Attention (listening) state
// ---------------------------------------------------------------------------------------------

export type AttentionState =
  | "off"
  | "asleep"
  | "listening"
  | "thinking"
  | "acting"
  | "confirming"
  | "countdown"
  | "followUp"
  | "speaking"
  | "paused"
