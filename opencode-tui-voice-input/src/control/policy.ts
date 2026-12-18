/**
 * Local safety and auto-send policy for Sayso voice control.
 *
 * Every candidate action — whether from local grammar, fuzzy matching or the AI
 * planner — passes through `decide()` immediately before execution. Enforces
 * SPEC section 8 risk tiers, Astra's round-2 auto-send rules, permission safety
 * ("always" unrepresentable, session-wide reject warning) and target binding.
 */

import { promptMayAutoSend } from "./gates.ts"
import { normalizeUtterance } from "./normalize.ts"
import { analyzeUIControlSignal, COMMAND_RISK_BY_ID, HIGH_CONFIRM_PHRASE_BY_COMMAND } from "./phrases/en.ts"
import type { Action, CatalogEntry, PolicyDecision, PolicySettings, RiskTier, RouteSource, UIState } from "./types.ts"

export interface PolicyContext {
  /** True when wake phrase or follow-up window authorized this turn. */
  readonly addressed: boolean
  /** False when audio capture was interrupted, clipped or forced. */
  readonly complete: boolean
  /** False when multiple interpretations competed or confidence was weak. */
  readonly unambiguous?: boolean
  /** False on capture gaps or degraded audio. */
  readonly audioCertain?: boolean
  /** Routing source that produced the action. */
  readonly source?: RouteSource
  /** True when the voice draft has file attachments awaiting confirmation. */
  readonly pendingAttachments?: boolean
  /** True when both voice draft and another draft conflict. */
  readonly competingDraft?: boolean
  /** Origin of the matched catalog entry (for untrusted plugin/project checks). */
  readonly origin?: CatalogEntry["origin"]
  /** True when the user explicitly marked a non-builtin command trusted. */
  readonly trustedOrigin?: boolean
  /** Whether `session.undo` / `session.redo` will revert/restore files on disk. */
  readonly filesWillChange?: boolean
  /** Optional read-back details for pending permission prompts. */
  readonly permissionSummary?: {
    readonly count?: number
    readonly tool: string
    readonly target?: string
    readonly sessionTitle?: string
  }
  /** Override for verified default target check (defaults to `surface.kind === "session"`). */
  readonly defaultTargetVerified?: boolean
  /** Session ID captured at speech onset; triggers hold/refuse if session changed. */
  readonly boundSessionID?: string
}

const SESSION_SCOPED_DISPATCH_PREFIXES = ["session.", "diff.", "prompt.", "messages.", "composer."]

const FORBIDDEN_COMMAND_PREFIXES = ["auth.", "credential.", "secret.", "config.edit"]

function isForbiddenCommand(commandID: string): boolean {
  if (/^(?:permission\.|(?:input|prompt)\.submit$|dialog\..*submit$|voice\.)/.test(commandID)) return true
  if (COMMAND_RISK_BY_ID[commandID] === "forbidden") return true
  return FORBIDDEN_COMMAND_PREFIXES.some((prefix) => commandID.startsWith(prefix))
}

function isSessionScopedDispatch(commandID: string): boolean {
  if (commandID === "session.new" || commandID === "session.list" || commandID === "session.cd") return false
  return SESSION_SCOPED_DISPATCH_PREFIXES.some((p) => commandID.startsWith(p))
}

/** Computes the effective `RiskTier` of an `Action` in the current `UIState`. */
export function riskTierOf(action: Action, state: UIState, ctx: Partial<PolicyContext> = {}): RiskTier {
  switch (action.type) {
    case "shell":
      return "high"

    case "permission": {
      const reply = action.reply as string
      if (reply !== "once" && reply !== "reject") return "forbidden"
      if (reply === "reject") return "high"
      return "medium"
    }

    case "dispatch": {
      if (isForbiddenCommand(action.commandID)) return "forbidden"
      if ((action.commandID === "session.undo" || action.commandID === "session.redo") && ctx.filesWillChange === false) {
        return "medium"
      }
      return COMMAND_RISK_BY_ID[action.commandID] ?? "low"
    }

    case "attach":
    case "prompt":
    case "send":
    case "switchModel":
    case "switchAgent":
    case "switchVariant":
    case "formAnswer":
    case "serverCommand":
    case "useSkill":
    case "mcp":
      return "medium"

    case "tab":
      return action.op === "close" ? "medium" : "low"

    case "voice":
      return action.op === "micOff" ? "medium" : "low"

    case "stage":
    case "draftEdit":
    case "newSession":
    case "openSession":
    case "interrupt":
    case "background":
    case "openVoiceList":
    case "voiceListPick":
    case "voiceListPage":
    case "voiceListFilter":
    case "status":
    case "read":
      return "low"
  }
}

function highConfirmDetails(action: Action, state: UIState, ctx: PolicyContext): { readonly prompt: string; readonly phrase: string } {
  if (action.type === "shell") {
    return {
      prompt: `Run shell command \`${action.command}\`? Say "confirm shell" to run it.`,
      phrase: "confirm shell",
    }
  }
  if (action.type === "permission" && action.reply === "reject") {
    const count = ctx.permissionSummary?.count ?? state.pendingPermissions.length
    return {
      prompt: `${permissionReadBack(action, ctx)} This rejects all ${count} pending permissions in that session. Say "reject all" or "cancel".`,
      phrase: "reject all",
    }
  }
  if (action.type === "dispatch") {
    const phrase = HIGH_CONFIRM_PHRASE_BY_COMMAND[action.commandID] ?? "confirm action"
    switch (action.commandID) {
      case "session.delete":
        return { prompt: `Delete this session and its child sessions? Say "${phrase}" to proceed.`, phrase }
      case "session.undo":
        return { prompt: `Undo the last message and revert file changes? Say "${phrase}" to proceed.`, phrase }
      case "session.redo":
        return { prompt: `Redo the reverted message and restore changes? Say "${phrase}" to proceed.`, phrase }
      case "app.exit":
        return { prompt: `Exit OpenCode? Say "${phrase}" to proceed.`, phrase }
      case "service.restart":
        return { prompt: `Restart the OpenCode service? Say "${phrase}" to proceed.`, phrase }
      case "plugins.toggle":
        return { prompt: `Enable or disable plugin? Say "${phrase}" to proceed.`, phrase }
      case "dialog.move_session.delete":
        return { prompt: `Delete worktree? Say "${phrase}" to proceed.`, phrase }
      case "composer.shell.kill":
        return { prompt: `Kill running shell process? Say "${phrase}" to proceed.`, phrase }
      default:
        return { prompt: `Run high-impact command ${action.commandID}? Say "${phrase}" to proceed.`, phrase }
    }
  }
  return { prompt: `Confirm high-impact action? Say "confirm action" to proceed.`, phrase: "confirm action" }
}

function permissionReadBack(action: Extract<Action, { type: "permission" }>, ctx: PolicyContext): string {
  const summary = ctx.permissionSummary
  if (summary) {
    const targetPart = summary.target ? ` on ${summary.target}` : ""
    const sessionPart = summary.sessionTitle ? ` in session ${summary.sessionTitle}` : ""
    const verb = action.reply === "once" ? "Allow once" : "Reject"
    return `${summary.tool}${targetPart}${sessionPart}. ${verb}?`
  }
  return action.reply === "once"
    ? `Allow permission request ${action.requestID} once?`
    : `Reject permission request ${action.requestID}?`
}

function autoSendBlockReason(
  action: Extract<Action, { type: "prompt" | "send" }>,
  state: UIState,
  ctx: PolicyContext,
): string | undefined {
  if (!ctx.complete) return "Incomplete utterance kept as draft."
  if (ctx.unambiguous === false) return "Ambiguous request kept as draft."
  if (ctx.audioCertain === false) return "Uncertain audio kept as draft."
  const startsNewSession = (action.type === "prompt" && action.target === "new" && (state.surface.kind === "home" || state.surface.kind === "session")) ||
    (action.type === "send" && ctx.source === "prefix" && state.surface.kind === "home")
  if (!startsNewSession && (state.surface.kind !== "session" || ctx.defaultTargetVerified === false)) {
    return "No verified active session to send to."
  }
  if (!startsNewSession && ctx.boundSessionID !== undefined && state.surface.kind === "session" && state.surface.sessionID !== ctx.boundSessionID) {
    return "Active session changed before sending."
  }
  if (state.overlay.kind !== "none") {
    return `Cannot auto-send while ${state.overlay.kind} overlay is open.`
  }
  if (!state.promptReachable) return "The prompt is unavailable."
  if (state.promptMode !== "normal") {
    return `Cannot auto-send in ${state.promptMode} prompt mode.`
  }
  if (state.stagedRevert) {
    return "Session has a staged revert; sending would accept it."
  }
  if (state.pendingPermissions.length > 0) {
    return "Pending permission request requires attention before sending."
  }
  if (state.pendingForms.length > 0) {
    return "Pending agent question requires attention before sending."
  }
  if (state.nativeDraftDirty) {
    return "Native prompt holds unsent text."
  }
  if (ctx.competingDraft) {
    return "Competing draft exists; keeping text unsent."
  }
  if (ctx.pendingAttachments) {
    return "Attachments are awaiting confirmation."
  }
  if (action.type === "prompt" && /^\s*[!/]/.test(action.text)) {
    return "Slash commands and shell operations never auto-send."
  }
  // Only auto delivery is re-checked: an explicit "steer:"/"queue:" is the user's own decision to send.
  if (
    action.type === "prompt" &&
    (action.target === "current" || action.target === "new") &&
    action.delivery === "auto" &&
    (ctx.source === undefined || ctx.source === "default")
  ) {
    const norm = normalizeUtterance(action.text)
    const uiSignal = analyzeUIControlSignal(norm, state.overlay.kind)
    if (!promptMayAutoSend(norm, uiSignal)) {
      return uiSignal.uiLikely
        ? "Prompt mentions OpenCode UI controls without clear coding context; kept for confirmation."
        : "That didn't sound like a complete request, so I kept it as a draft."
    }
  }
  if (state.busy && action.delivery === "auto") {
    return "Session is busy. Steer now or queue for later?"
  }
  return undefined
}

function decidePromptOrSend(
  action: Extract<Action, { type: "prompt" | "send" }>,
  state: UIState,
  settings: PolicySettings,
  ctx: PolicyContext,
): PolicyDecision {
  const blocked = autoSendBlockReason(action, state, ctx)
  if (blocked) return { kind: "hold", reason: blocked }

  // Explicit "send it" / "queue it" / "steer it" executes the user's explicit send instruction.
  if (action.type === "send") return { kind: "run" }

  switch (settings.sendMode) {
    case "cautious":
      return { kind: "hold", reason: "Cautious mode: kept as draft until you say 'send'." }
    case "balanced":
      return { kind: "countdown", ms: settings.countdownMs }
    case "autonomous":
      return { kind: "run" }
  }
}

/**
 * Evaluates a single `Action` against `UIState`, `PolicySettings` and `PolicyContext`,
 * returning whether to run, countdown, confirm, hold or refuse.
 */
export function decide(
  action: Action,
  state: UIState,
  settings: PolicySettings,
  ctx: PolicyContext,
): PolicyDecision {
  if (!ctx.addressed) {
    return { kind: "refuse", reason: "Utterance was not addressed to OpenCode." }
  }

  // `stage` always preserves text as an unsent draft and never executes an effect.
  if (action.type === "stage") {
    return {
      kind: "hold",
      reason: ctx.complete ? "Kept in unsent voice draft." : "Incomplete utterance staged as draft.",
    }
  }

  if (!ctx.complete) {
    return { kind: "hold", reason: "Incomplete utterance cannot execute." }
  }

  const tier = riskTierOf(action, state, ctx)
  if (action.type === "attach") {
    if (state.surface.kind !== "session" || state.overlay.kind !== "none" || !state.promptReachable ||
        state.pendingPermissions.length || state.pendingForms.length || settings.sharedRoom || ctx.source === "planner") {
      return { kind: "refuse", reason: "Attach files from an active private session." }
    }
    return { kind: "confirm", tier: "medium", prompt: `Attach ${action.path} to the voice draft? Say yes to confirm.`, ttlMs: settings.mediumConfirmMs }
  }
  if (action.type === "permission" && !state.pendingPermissions.includes(action.requestID)) {
    return { kind: "refuse", reason: "No matching pending permission request." }
  }
  if (action.type === "dispatch" && (["plugins.toggle", "dialog.move_session.delete", "dialog.integration.delete", "composer.shell.kill"].includes(action.commandID) ||
      (action.commandID === "session.delete" && (state.surface.kind !== "session" || state.overlay.kind !== "none")))) {
    return { kind: "refuse", reason: "Select and confirm the target on screen." }
  }
  if (ctx.source === "planner" && (action.type === "send" || action.type === "prompt")) {
    return { kind: "refuse", reason: "Sending requires a local voice instruction." }
  }

  if (tier === "forbidden") {
    return {
      kind: "refuse",
      reason:
        action.type === "permission"
          ? '"Always allow" permissions are disabled by voice for safety.'
          : "This action cannot be run by voice.",
    }
  }

  // Target session stability check for session-bound actions.
  if (ctx.boundSessionID !== undefined && state.surface.kind === "session" && state.surface.sessionID !== ctx.boundSessionID) {
    return { kind: "hold", reason: "Active session changed before execution." }
  }

  // High-impact actions: blocked in shared-room or when disabled, otherwise require fresh specific phrase.
  if (tier === "high") {
    if (settings.sharedRoom) {
      return { kind: "refuse", reason: "High-impact actions are disabled in shared-room mode." }
    }
    if (!settings.allowHighImpact) {
      return { kind: "refuse", reason: "High-impact voice actions are disabled in settings." }
    }
    const { prompt, phrase } = highConfirmDetails(action, state, ctx)
    return {
      kind: "confirm",
      tier: "high",
      prompt,
      phrase,
      ttlMs: settings.highConfirmMs,
    }
  }

  // Prompt / send: subject to strict auto-send rules and D2 mode.
  if (action.type === "prompt" || action.type === "send") {
    return decidePromptOrSend(action, state, settings, ctx)
  }

  // Permissions (`once` or single `reject`) always read back and confirm at medium risk.
  if (action.type === "permission") {
    if (!state.pendingPermissions.includes(action.requestID)) {
      return { kind: "refuse", reason: "No matching pending permission request." }
    }
    return {
      kind: "confirm",
      tier: "medium",
      prompt: permissionReadBack(action, ctx),
      ttlMs: settings.mediumConfirmMs,
    }
  }

  // Stale voice list check.
  if (action.type === "voiceListPick") {
    if (
      state.overlay.kind !== "voiceList" ||
      state.overlay.listID !== action.listID ||
      state.overlay.revision !== action.revision
    ) {
      return { kind: "refuse", reason: "That voice list is no longer active." }
    }
  }

  // Form answer check.
  if (action.type === "formAnswer" && !state.pendingForms.includes(action.formID)) {
    return { kind: "refuse", reason: "No matching pending question." }
  }

  // Session-only actions cannot run from `home` (never silently create a session).
  if (
    state.surface.kind === "home" &&
    (action.type === "switchModel" ||
      action.type === "switchAgent" ||
      action.type === "switchVariant" ||
      action.type === "interrupt" ||
      action.type === "background" ||
      (action.type === "dispatch" && isSessionScopedDispatch(action.commandID)))
  ) {
    return { kind: "refuse", reason: "Open a session first to run that command." }
  }

  // Mic-off warns so the user knows wake phrase will stop listening.
  if (action.type === "voice" && action.op === "micOff") {
    return {
      kind: "confirm",
      tier: "medium",
      prompt: "Turn off microphone? You will need a keyboard shortcut to turn voice back on. Say yes to confirm.",
      ttlMs: settings.mediumConfirmMs,
    }
  }

  // Connecting or disconnecting an MCP server changes which tools the agent has: always confirm.
  if (action.type === "mcp") {
    return {
      kind: "confirm",
      tier: "medium",
      prompt: `${action.op === "connect" ? "Connect" : "Disconnect"} the ${action.name} MCP server? Say yes to confirm.`,
      ttlMs: settings.mediumConfirmMs,
    }
  }

  // Untrusted plugin/project commands, custom server commands and skills always confirm at medium risk.
  if (
    (action.type === "serverCommand" ||
      action.type === "useSkill" ||
      (action.type === "dispatch" && ctx.origin && ctx.origin !== "builtin")) &&
    !ctx.trustedOrigin
  ) {
    const label = action.type === "serverCommand" || action.type === "useSkill" ? `/${action.name}` : action.commandID
    return {
      kind: "confirm",
      tier: "medium",
      prompt: `Run custom command ${label}? Say yes to confirm.`,
      ttlMs: settings.mediumConfirmMs,
    }
  }

  // Fuzzy or planner-proposed medium-risk actions require confirmation (not exact match).
  if (tier === "medium" && (ctx.source === "fuzzy" || ctx.source === "planner" || ctx.unambiguous === false)) {
    return {
      kind: "confirm",
      tier: "medium",
      prompt: "Run this command? Say yes to confirm.",
      ttlMs: settings.mediumConfirmMs,
    }
  }

  return { kind: "run" }
}
