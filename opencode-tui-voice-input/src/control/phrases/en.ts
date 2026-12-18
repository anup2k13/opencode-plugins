/**
 * Curated English phrase table and slot grammars for OpenCode 2.6.3 commands,
 * voice operations, draft editing, status/reading and permission/form replies.
 *
 * Every entry carries a default RiskTier per SPEC section 8 and optional UI
 * context constraints so context-dependent words ("next", "second one") never
 * fire in the wrong overlay or surface.
 */

import { normalizeText } from "../normalize.ts"
import type { Action, Overlay, RiskTier, Surface, VoiceListKind } from "../types.ts"

export interface PhraseContext {
  readonly overlay?: Overlay["kind"] | readonly Overlay["kind"][]
  readonly surface?: Surface["kind"] | readonly Surface["kind"][]
}

export interface PhraseEntry {
  /** Unique entry ID (matches commandID for host commands, or semantic op key). */
  readonly id: string
  /** OpenCode host keymap command ID when applicable. */
  readonly commandID?: string
  /** Human-readable label for clarify prompts, read-backs and catalog merging. */
  readonly title: string
  /** Command group matching OpenCode docs / SPEC section 7. */
  readonly group: string
  /** Default risk tier per SPEC section 8. */
  readonly risk: RiskTier
  /** Typed Action emitted on an exact match, or null when forbidden. */
  readonly action: Action | null
  /** Explanation returned when `risk === "forbidden"`. */
  readonly forbiddenReason?: string
  /** Required UI context; matching outside this context reports `unavailable`. */
  readonly context?: PhraseContext
  /** Natural English spoken phrasings (normalised at load time). */
  readonly phrases: readonly string[]
  /** Preferred route source when matched directly. */
  readonly source?: "control" | "grammar"
}

export type SlotPatternKind =
  | "switchModel"
  | "switchAgent"
  | "openSession"
  | "tabSelect"
  | "quickSwitch"
  | "renameSession"
  | "sessionFind"
  | "sessionCd"
  | "sessionMove"
  | "sideQuestion"
  | "selectNumber"
  | "listFilter"
  | "replaceDraft"
  | "runSlash"
  | "useSkill"
  | "rejectPermissionIndex"
  | "confirmExpired"

export interface SlotGrammarSpec {
  readonly id: string
  readonly kind: SlotPatternKind
  readonly title: string
  readonly group: string
  readonly risk: RiskTier
  /** Prefix phrases before the slot (normalised token sequences), matched longest-first. */
  readonly prefixes?: readonly string[]
  /** Human description of template for diagnostics / docs. */
  readonly template: string
}

/**
 * Built-in OpenCode keybind command IDs.
 * Used by `catalog.ts` to distinguish trusted `builtin` host commands from `plugin`/`unknown` entries.
 */
export const BUILTIN_COMMAND_IDS: ReadonlySet<string> = new Set([
  // Application (15 + leader)
  "leader",
  "app.exit",
  "app.debug",
  "app.console",
  "app.scrap",
  "app.toggle.animations",
  "app.toggle.file_context",
  "app.toggle.diffwrap",
  "app.toggle.paste_summary",
  "command.palette.show",
  "help.show",
  "docs.open",
  "opencode.settings",
  "server.pair",
  "service.restart",
  "location.reload",
  // Mini (1)
  "app.clear",
  // Diff viewer (21)
  "diff.open",
  "diff.close",
  "diff.down",
  "diff.up",
  "diff.page.down",
  "diff.page.up",
  "diff.half_page.down",
  "diff.half_page.up",
  "diff.first",
  "diff.last",
  "diff.next_hunk",
  "diff.previous_hunk",
  "diff.next_file",
  "diff.previous_file",
  "diff.toggle_file_tree",
  "diff.single_patch",
  "diff.switch_source",
  "diff.toggle_view",
  "diff.toggle_fullscreen",
  "diff.mark_reviewed",
  "diff.help",
  // Appearance and navigation (13)
  "prompt.editor",
  "theme.switch",
  "theme.switch_mode",
  "theme.mode.lock",
  "session.sidebar.toggle",
  "pane.focus.left",
  "pane.focus.right",
  "terminal.select",
  "terminal.toggle",
  "terminal.close",
  "session.toggle.scrollbar",
  "opencode.status",
  "opencode.debug",
  // Sessions (54)
  "session.export",
  "session.copy",
  "session.copy.id",
  "session.move",
  "session.new",
  "session.list",
  "open.menu",
  "session.tab.next",
  "session.tab.previous",
  "session.tab.history.back",
  "session.tab.history.forward",
  "session.tab.next_unread",
  "session.tab.previous_unread",
  "session.tab.close",
  "session.tab.reopen",
  "session.timeline",
  "session.find",
  "session.fork",
  "session.rename",
  "session.delete",
  "session.interrupt",
  "session.background",
  "session.compact",
  "session.aside",
  "session.cd",
  "session.queued_prompts",
  "queued_prompt.undo",
  "queued_prompt.delete",
  "session.toggle.exploration_grouping",
  "session.verbosity.cycle",
  "session.child.first",
  "session.child.next",
  "session.child.previous",
  "session.parent",
  "session.pin.toggle",
  "session.quick_switch.1",
  "session.quick_switch.2",
  "session.quick_switch.3",
  "session.quick_switch.4",
  "session.quick_switch.5",
  "session.quick_switch.6",
  "session.quick_switch.7",
  "session.quick_switch.8",
  "session.quick_switch.9",
  "session.tab.select.1",
  "session.tab.select.2",
  "session.tab.select.3",
  "session.tab.select.4",
  "session.tab.select.5",
  "session.tab.select.6",
  "session.tab.select.7",
  "session.tab.select.8",
  "session.tab.select.9",
  "session.tab.select.10",
  // Models and agents (17)
  "stash.delete",
  "model.dialog.provider",
  "model.dialog.favorite",
  "model.dialog.usage",
  "model.list",
  "model.cycle_recent",
  "model.cycle_recent_reverse",
  "model.cycle_favorite",
  "model.cycle_favorite_reverse",
  "mcp.list",
  "usage.show",
  "provider.connect",
  "agent.list",
  "agent.cycle",
  "agent.cycle.reverse",
  "variant.cycle",
  "variant.list",
  // Session navigation (17)
  "session.page.up",
  "session.page.down",
  "session.line.up",
  "session.line.down",
  "session.half.page.up",
  "session.half.page.down",
  "session.first",
  "session.last",
  "session.message.next",
  "session.message.previous",
  "session.message.user.next",
  "session.message.user.previous",
  "session.messages_last_user",
  "messages.copy",
  "session.undo",
  "session.redo",
  "session.toggle.thinking",
  // Prompt commands (8)
  "prompt.submit",
  "prompt.queue",
  "prompt.editor_context.clear",
  "prompt.images.view",
  "prompt.skills",
  "prompt.stash",
  "prompt.stash.pop",
  "prompt.stash.list",
  // Input editing (40)
  "prompt.clear",
  "prompt.paste",
  "input.submit",
  "input.newline",
  "input.move.left",
  "input.move.right",
  "input.move.up",
  "input.move.down",
  "input.select.left",
  "input.select.right",
  "input.select.up",
  "input.select.down",
  "input.line.home",
  "input.line.end",
  "input.select.line.home",
  "input.select.line.end",
  "input.visual.line.home",
  "input.visual.line.end",
  "input.select.visual.line.home",
  "input.select.visual.line.end",
  "input.buffer.home",
  "input.buffer.end",
  "input.select.buffer.home",
  "input.select.buffer.end",
  "input.delete.line",
  "input.delete.to.line.end",
  "input.delete.to.line.start",
  "input.backspace",
  "input.delete",
  "input.undo",
  "input.redo",
  "input.word.forward",
  "input.word.backward",
  "input.select.word.forward",
  "input.select.word.backward",
  "input.delete.word.forward",
  "input.delete.word.backward",
  "input.select.all",
  "prompt.history.previous",
  "prompt.history.next",
  // Composer (11)
  "composer.subagent.up",
  "composer.subagent.down",
  "composer.subagent.select",
  "composer.subagent.interrupt",
  "composer.shell.up",
  "composer.shell.down",
  "composer.shell.select",
  "composer.shell.kill",
  "composer.terminal.up",
  "composer.terminal.down",
  "composer.terminal.select",
  // Dialogs and autocomplete (27)
  "dialog.select.prev",
  "dialog.select.next",
  "dialog.select.page_up",
  "dialog.select.page_down",
  "dialog.select.home",
  "dialog.select.end",
  "dialog.select.submit",
  "dialog.prompt.submit",
  "dialog.integration.rename",
  "dialog.integration.delete",
  "dialog.integration.copy",
  "dialog.worktree.generate",
  "dialog.move_session.new",
  "dialog.move_session.move",
  "dialog.move_session.delete",
  "dialog.move_session.refresh",
  "prompt.autocomplete.prev",
  "prompt.autocomplete.next",
  "prompt.autocomplete.hide",
  "prompt.autocomplete.select",
  "prompt.autocomplete.complete",
  "permission.prompt.fullscreen",
  "plugins.toggle",
  "dialog.mcp.toggle",
  "dialog.plugins.error",
  "dialog.plugins.update",
  "dialog.plugins.check",
  // Terminal and plugins (3)
  "terminal.suspend",
  "terminal.title.toggle",
  "plugins.list",
  // Which-Key (11)
  "which-key.toggle",
  "which-key.layout.toggle",
  "which-key.pending.toggle",
  "which-key.group.previous",
  "which-key.group.next",
  "which-key.scroll.up",
  "which-key.scroll.down",
  "which-key.page.up",
  "which-key.page.down",
  "which-key.home",
  "which-key.end",
])

/** Built-in slash command names from OpenCode TUI docs. */
export const BUILTIN_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  "new",
  "sessions",
  "models",
  "agents",
  "undo",
  "redo",
  "editor",
  "btw",
  "highlights",
  "voice",
  "voice-control",
  "voice-doctor",
])

/** Shipped built-in agent IDs from OpenCode permissions docs. */
export const BUILTIN_AGENT_IDS: ReadonlySet<string> = new Set([
  "build",
  "plan",
  "general",
  "explore",
  "title",
  "summary",
  "compaction",
])

/** Default RiskTier per built-in commandID (shared with `policy.ts` and `catalog.ts`). */
export const COMMAND_RISK_BY_ID: Readonly<Record<string, RiskTier>> = {
  "app.exit": "high",
  "service.restart": "high",
  "session.delete": "high",
  "session.undo": "high",
  "session.redo": "high",
  "composer.shell.kill": "high",
  "dialog.integration.delete": "high",
  "dialog.move_session.delete": "high",
  "plugins.toggle": "high",
  "terminal.suspend": "forbidden",

  "server.pair": "medium",
  "location.reload": "medium",
  "prompt.editor": "medium",
  "session.export": "medium",
  "session.move": "medium",
  "session.fork": "medium",
  "session.tab.close": "medium",
  "session.compact": "medium",
  "session.aside": "medium",
  "session.cd": "medium",
  "queued_prompt.delete": "medium",
  "stash.delete": "medium",
  "model.cycle_recent": "medium",
  "model.cycle_recent_reverse": "medium",
  "model.cycle_favorite": "medium",
  "model.cycle_favorite_reverse": "medium",
  "provider.connect": "medium",
  "agent.cycle": "medium",
  "agent.cycle.reverse": "medium",
  "prompt.submit": "medium",
  "prompt.queue": "medium",
  "input.submit": "medium",
  "composer.subagent.interrupt": "medium",
  "dialog.prompt.submit": "medium",
  "dialog.integration.rename": "medium",
  "dialog.move_session.new": "medium",
  "dialog.move_session.move": "medium",
  "dialog.mcp.toggle": "medium",
  "dialog.plugins.update": "medium",
}

/** Confirmation challenge phrases for high-impact dispatch commands. */
export const HIGH_CONFIRM_PHRASE_BY_COMMAND: Readonly<Record<string, string>> = {
  "session.delete": "confirm delete",
  "session.undo": "confirm revert",
  "session.redo": "confirm redo",
  "app.exit": "confirm exit",
  "service.restart": "confirm restart",
  "plugins.toggle": "confirm toggle plugin",
  "dialog.move_session.delete": "confirm remove worktree",
  "dialog.integration.delete": "confirm delete account",
  "composer.shell.kill": "confirm kill shell",
}

function dispatchEntry(
  commandID: string,
  title: string,
  group: string,
  phrases: readonly string[],
  options: { risk?: RiskTier; context?: PhraseContext; forbiddenReason?: string } = {},
): PhraseEntry {
  const risk = options.risk ?? COMMAND_RISK_BY_ID[commandID] ?? "low"
  return {
    id: commandID,
    commandID,
    title,
    group,
    risk,
    action: risk === "forbidden" ? null : { type: "dispatch", commandID },
    forbiddenReason: options.forbiddenReason,
    context: options.context,
    phrases: phrases.map(normalizeText).filter(Boolean),
    source: "grammar",
  }
}

function actionEntry(
  id: string,
  title: string,
  group: string,
  risk: RiskTier,
  action: Action | null,
  phrases: readonly string[],
  options: {
    commandID?: string
    context?: PhraseContext
    forbiddenReason?: string
    source?: "control" | "grammar"
  } = {},
): PhraseEntry {
  return {
    id,
    commandID: options.commandID,
    title,
    group,
    risk,
    action,
    forbiddenReason: options.forbiddenReason,
    context: options.context,
    phrases: phrases.map(normalizeText).filter(Boolean),
    source: options.source ?? "grammar",
  }
}

/**
 * Curated English phrases for every voice-usable OpenCode command ID, voice operation,
 * draft editing action, status/readback request, and permission/form reply.
 */
export const PHRASE_TABLE: readonly PhraseEntry[] = [
  // ---------------------------------------------------------------------------
  // Voice control operations (always-available control words & voice settings)
  // ---------------------------------------------------------------------------
  actionEntry(
    "voice.cancel",
    "Cancel voice turn",
    "Voice",
    "low",
    { type: "voice", op: "cancel" },
    ["cancel", "cancel that", "never mind", "abort voice", "forget it"],
    { source: "control" },
  ),
  actionEntry(
    "voice.sleep",
    "Go to sleep",
    "Voice",
    "low",
    { type: "voice", op: "sleep" },
    ["go to sleep", "sleep", "sleep now", "stop listening", "stand by", "standby"],
    { source: "control" },
  ),
  actionEntry(
    "voice.stopReading",
    "Stop reading",
    "Voice",
    "low",
    { type: "voice", op: "stopReading" },
    ["stop reading", "quiet", "be quiet", "hush", "stop speaking", "stop talking", "mute speech"],
    { source: "control" },
  ),
  actionEntry(
    "voice.micOff",
    "Turn microphone off",
    "Voice",
    "medium",
    { type: "voice", op: "micOff" },
    ["mic off", "turn off mic", "turn off the mic", "microphone off", "turn off microphone", "disable microphone"],
    { source: "control" },
  ),
  actionEntry(
    "voice.help",
    "What can I say?",
    "Voice",
    "low",
    { type: "voice", op: "help" },
    ["what can i say", "what can i say now", "voice help", "what commands can i say", "what works here"],
    { source: "control" },
  ),
  actionEntry(
    "voice.undo",
    "Undo last voice action",
    "Voice",
    "low",
    { type: "voice", op: "undo" },
    ["undo that", "undo last action", "undo last voice action"],
    { source: "control" },
  ),
  actionEntry(
    "voice.repeat",
    "Repeat last spoken output",
    "Voice",
    "low",
    { type: "voice", op: "repeat" },
    ["repeat", "repeat that", "say that again", "say again"],
    { source: "control" },
  ),
  actionEntry(
    "voice.dictationOn",
    "Turn on dictation mode",
    "Voice",
    "low",
    { type: "voice", op: "dictationOn" },
    ["dictation on", "dictation mode", "start dictation", "enter dictation mode", "turn on dictation"],
    { source: "control" },
  ),
  actionEntry(
    "voice.dictationOff",
    "Turn off dictation mode",
    "Voice",
    "low",
    { type: "voice", op: "dictationOff" },
    ["dictation off", "exit dictation", "exit dictation mode", "stop dictation", "turn off dictation", "command mode"],
    { source: "control" },
  ),
  actionEntry(
    "voice.spellingOn",
    "Turn on spelling mode",
    "Voice",
    "low",
    { type: "voice", op: "spellingOn" },
    ["spelling on", "spelling mode", "start spelling", "enter spelling mode", "turn on spelling"],
    { source: "control" },
  ),
  actionEntry(
    "voice.spellingOff",
    "Turn off spelling mode",
    "Voice",
    "low",
    { type: "voice", op: "spellingOff" },
    ["spelling off", "exit spelling", "exit spelling mode", "stop spelling", "turn off spelling"],
    { source: "control" },
  ),
  actionEntry(
    "voice.sharedRoomOn",
    "Enable shared-room safety profile",
    "Voice",
    "low",
    { type: "voice", op: "sharedRoomOn" },
    ["shared room on", "shared room mode", "enable shared room", "turn on shared room", "public room mode"],
    { source: "control" },
  ),
  actionEntry(
    "voice.sharedRoomOff",
    "Disable shared-room safety profile",
    "Voice",
    "low",
    { type: "voice", op: "sharedRoomOff" },
    ["shared room off", "disable shared room", "turn off shared room", "private room mode"],
    { source: "control" },
  ),
  actionEntry(
    "voice.slower",
    "Speak slower",
    "Voice",
    "low",
    { type: "voice", op: "slower" },
    ["slower", "speak slower", "talk slower", "slow down", "read slower"],
    { source: "control" },
  ),
  actionEntry(
    "voice.faster",
    "Speak faster",
    "Voice",
    "low",
    { type: "voice", op: "faster" },
    ["faster", "speak faster", "talk faster", "speed up", "read faster"],
    { source: "control" },
  ),
  actionEntry(
    "voice.settings",
    "Open voice settings",
    "Voice",
    "low",
    { type: "voice", op: "settings" },
    ["voice settings", "open voice settings", "voice control settings"],
    { source: "control" },
  ),

  // ---------------------------------------------------------------------------
  // Permissions (forbidden "always allow" + once / reject)
  // ---------------------------------------------------------------------------
  actionEntry(
    "permission.once",
    "Allow pending permission once",
    "Permissions",
    "medium",
    { type: "permission", requestID: "", reply: "once" },
    ["allow once", "allow it once", "approve once", "permit once", "yes allow once"],
  ),
  actionEntry(
    "permission.reject",
    "Reject pending permission(s)",
    "Permissions",
    "medium",
    { type: "permission", requestID: "", reply: "reject" },
    ["reject", "reject it", "reject permission", "deny", "deny it", "reject all"],
  ),
  actionEntry(
    "permission.always",
    "Always allow permission (disabled)",
    "Permissions",
    "forbidden",
    null,
    [
      "always allow",
      "allow always",
      "always permit",
      "always approve",
      "allow every time",
      "always allow this",
      "remember this permission",
    ],
    {
      forbiddenReason: '"Always allow" permissions are disabled by voice for safety. Say "allow once" or use the keyboard.',
    },
  ),

  // ---------------------------------------------------------------------------
  // Status and reading
  // ---------------------------------------------------------------------------
  actionEntry(
    "status.activity",
    "Check session activity",
    "Status",
    "low",
    { type: "status", topic: "activity" },
    ["what is it doing", "what is happening", "what is running", "is it done", "are you done", "check activity", "activity status"],
  ),
  actionEntry(
    "status.cost",
    "Check session cost",
    "Status",
    "low",
    { type: "status", topic: "cost" },
    ["how much has this cost", "how much did this cost", "session cost", "what is the cost", "cost"],
  ),
  actionEntry(
    "status.usage",
    "Check usage status",
    "Status",
    "low",
    { type: "status", topic: "usage" },
    ["token usage", "what is my usage", "usage stats"],
  ),
  actionEntry(
    "status.changes",
    "Read diff summary",
    "Status",
    "low",
    { type: "status", topic: "changes" },
    ["what changed", "show what changed", "diff summary", "summarize changes", "summarise changes"],
  ),
  actionEntry(
    "status.history",
    "Read voice action history",
    "Status",
    "low",
    { type: "status", topic: "history" },
    ["what did you just do", "voice history", "action history", "what did i just do"],
  ),
  actionEntry(
    "read.lastReply",
    "Read last reply",
    "Read",
    "low",
    { type: "read", what: "lastReply", verbatim: true },
    ["read last reply", "read the last reply", "read last reply verbatim", "read the response", "read response"],
  ),
  actionEntry(
    "read.summary",
    "Summarise last reply",
    "Read",
    "low",
    { type: "read", what: "summary" },
    ["summarize last reply", "summarise last reply", "summarize the last reply", "summarise the last reply", "summarise response"],
  ),
  actionEntry(
    "read.draft",
    "Read voice draft back",
    "Read",
    "low",
    { type: "read", what: "draft" },
    ["read it back", "read back", "read the draft", "read my draft", "what is in the draft"],
  ),
  actionEntry(
    "read.permission",
    "Read pending permission",
    "Read",
    "low",
    { type: "read", what: "permission" },
    ["what does it want", "read permission", "read the permission", "what is the permission asking"],
  ),
  actionEntry(
    "read.form",
    "Read pending question",
    "Read",
    "low",
    { type: "read", what: "form" },
    ["read the question", "read question", "what is it asking", "read the form"],
  ),

  // ---------------------------------------------------------------------------
  // Sessions
  // ---------------------------------------------------------------------------
  actionEntry(
    "session.new",
    "Create a new session",
    "Sessions",
    "low",
    { type: "newSession" },
    [
      "new session",
      "open a new session",
      "open new session",
      "start a new session",
      "start new session",
      "create a new session",
      "create new session",
      "start fresh",
      "new chat",
      "fresh session",
      "fresh chat",
      "new conversation",
    ],
    { commandID: "session.new" },
  ),
  actionEntry(
    "session.list",
    "Show sessions",
    "Sessions",
    "low",
    { type: "openVoiceList", list: "sessions" },
    ["show sessions", "list sessions", "list all sessions", "open sessions", "switch session", "pick a session", "choose a session", "open session list"],
    { commandID: "session.list" },
  ),
  dispatchEntry("open.menu", "Open recent sessions and projects", "Sessions", [
    "open menu",
    "recent sessions and projects",
    "recent projects",
    "show projects",
  ]),
  actionEntry(
    "session.interrupt",
    "Interrupt current session",
    "Sessions",
    "low",
    { type: "interrupt" },
    ["stop", "interrupt", "interrupt agent", "interrupt session", "stop the agent", "abort", "halt", "stop generating"],
    { commandID: "session.interrupt", context: { surface: "session" }, source: "control" },
  ),
  actionEntry(
    "session.background",
    "Background blocking tools",
    "Sessions",
    "low",
    { type: "background" },
    ["background", "send to background", "send it to background", "run in background", "move to background"],
    { commandID: "session.background", context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.compact",
    "Compact the session",
    "Sessions",
    ["compact", "compact session", "compact the session", "compact this session", "summarize and compact"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.fork",
    "Fork session",
    "Sessions",
    ["fork session", "fork from here", "fork this session", "branch session"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.rename",
    "Rename session",
    "Sessions",
    ["rename session", "rename this session", "rename current session"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.delete",
    "Delete session",
    "Sessions",
    ["delete session", "delete this session", "remove session", "remove this session", "delete current session"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.timeline",
    "Show session timeline",
    "Sessions",
    ["timeline", "show timeline", "session timeline", "open timeline"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.find",
    "Find in session",
    "Sessions",
    ["find in session", "search session", "search messages"],
    { context: { surface: "session" } },
  ),
  dispatchEntry("session.aside", "Ask a side question", "Sessions", ["ask a side question", "side question"], {
    context: { surface: "session" },
  }),
  dispatchEntry("session.cd", "Change working directory", "Sessions", ["change directory", "change working directory"]),
  dispatchEntry("session.move", "Move session", "Sessions", ["move session"], { context: { surface: "session" } }),
  dispatchEntry(
    "session.export",
    "Export session to editor",
    "Sessions",
    ["export session", "export transcript"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.copy",
    "Copy session transcript",
    "Sessions",
    ["copy transcript", "copy session transcript"],
    { context: { surface: "session" } },
  ),
  dispatchEntry("session.copy.id", "Copy session ID", "Sessions", ["copy session id"], {
    context: { surface: "session" },
  }),
  dispatchEntry(
    "session.queued_prompts",
    "Manage queued prompts",
    "Sessions",
    ["manage queued prompts", "show queue", "queued prompts", "list queue"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "queued_prompt.undo",
    "Undo queued prompt",
    "Sessions",
    ["undo queued prompt", "unqueue last prompt", "undo queue"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "queued_prompt.delete",
    "Delete queued prompt",
    "Sessions",
    ["delete queued prompt", "remove queued prompt", "clear queue"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.toggle.exploration_grouping",
    "Toggle tool call grouping",
    "Sessions",
    ["toggle exploration grouping", "toggle tool grouping", "group tool calls"],
  ),
  dispatchEntry("session.verbosity.cycle", "Cycle transcript verbosity", "Sessions", [
    "cycle verbosity",
    "change verbosity",
    "toggle verbosity",
  ]),
  dispatchEntry(
    "session.child.first",
    "Show subagents",
    "Sessions",
    ["show subagents", "list subagents", "subagents", "toggle subagent picker"],
    { context: { surface: "session" } },
  ),
  dispatchEntry("session.child.next", "Next subagent", "Sessions", ["next subagent", "next child session"], {
    context: { surface: "session" },
  }),
  dispatchEntry(
    "session.child.previous",
    "Previous subagent",
    "Sessions",
    ["previous subagent", "prev subagent", "previous child session"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.parent",
    "Go to parent session",
    "Sessions",
    ["parent session", "back to parent", "go to parent", "go to parent session", "up to parent"],
    { context: { surface: "session" } },
  ),
  dispatchEntry("session.pin.toggle", "Pin or unpin session", "Sessions", [
    "pin session",
    "unpin session",
    "toggle pin",
  ]),

  // ---------------------------------------------------------------------------
  // Tabs
  // ---------------------------------------------------------------------------
  actionEntry("session.tab.next", "Next session tab", "Tabs", "low", { type: "tab", op: "next" }, [
    "next tab",
    "switch to next tab",
    "next session tab",
    "tab right",
  ], { commandID: "session.tab.next" }),
  actionEntry("session.tab.previous", "Previous session tab", "Tabs", "low", { type: "tab", op: "previous" }, [
    "previous tab",
    "prev tab",
    "previous session tab",
    "tab left",
  ], { commandID: "session.tab.previous" }),
  actionEntry("session.tab.close", "Close current session tab", "Tabs", "medium", { type: "tab", op: "close" }, [
    "close tab",
    "close the tab",
    "close this tab",
    "close current tab",
    "close session tab",
  ], { commandID: "session.tab.close" }),
  actionEntry("session.tab.reopen", "Reopen closed session tab", "Tabs", "low", { type: "tab", op: "reopen" }, [
    "reopen tab",
    "reopen closed tab",
    "reopen last tab",
    "reopen last closed tab",
    "undo close tab",
  ], { commandID: "session.tab.reopen" }),
  actionEntry("session.tab.next_unread", "Next unread tab", "Tabs", "low", { type: "tab", op: "nextUnread" }, [
    "next unread",
    "next unread tab",
    "switch to next unread tab",
  ], { commandID: "session.tab.next_unread" }),
  dispatchEntry("session.tab.history.back", "Back in tab history", "Tabs", [
    "tab back",
    "back in tab history",
    "previous tab in history",
  ]),
  dispatchEntry("session.tab.history.forward", "Forward in tab history", "Tabs", [
    "tab forward",
    "forward in tab history",
    "next tab in history",
  ]),
  dispatchEntry("session.tab.previous_unread", "Previous unread tab", "Tabs", [
    "previous unread",
    "previous unread tab",
  ]),
  actionEntry("voiceList.tabs", "Show tabs", "Tabs", "low", { type: "openVoiceList", list: "tabs" }, [
    "show tabs",
    "list tabs",
    "open tabs",
  ]),
  actionEntry("voiceList.files", "Show files", "Files", "low", { type: "openVoiceList", list: "files" }, [
    "show files",
    "list files",
    "open files",
  ]),

  // ---------------------------------------------------------------------------
  // Diff viewer (open/close + context-bound navigation)
  // ---------------------------------------------------------------------------
  dispatchEntry(
    "diff.open",
    "Open diff viewer",
    "Diff viewer",
    ["open diff", "open the diff", "show diff", "view diff", "diff viewer", "open diff viewer", "show changes"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "diff.close",
    "Close diff viewer",
    "Diff viewer",
    ["close diff", "close the diff", "close diff viewer", "exit diff", "leave diff"],
    { context: { overlay: "diff" } },
  ),
  {
    ...dispatchEntry("diff.close", "Close diff viewer", "Diff viewer", ["close"], { context: { overlay: "diff" } }),
    id: "diff.close.context",
  },
  dispatchEntry("diff.next_file", "Next diff file", "Diff viewer", ["next file", "next diff file", "jump to next diff file"], {
    context: { overlay: "diff" },
  }),
  {
    ...dispatchEntry("diff.next_file", "Next diff file", "Diff viewer", ["next"], { context: { overlay: "diff" } }),
    id: "diff.next_file.context",
  },
  dispatchEntry(
    "diff.previous_file",
    "Previous diff file",
    "Diff viewer",
    ["previous file", "prev file", "previous diff file", "jump to previous diff file"],
    { context: { overlay: "diff" } },
  ),
  {
    ...dispatchEntry("diff.previous_file", "Previous diff file", "Diff viewer", ["previous", "back"], {
      context: { overlay: "diff" },
    }),
    id: "diff.previous_file.context",
  },
  dispatchEntry("diff.next_hunk", "Next diff hunk", "Diff viewer", ["next hunk", "next change", "jump to next hunk"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry(
    "diff.previous_hunk",
    "Previous diff hunk",
    "Diff viewer",
    ["previous hunk", "prev hunk", "previous change", "jump to previous hunk"],
    { context: { overlay: "diff" } },
  ),
  dispatchEntry("diff.down", "Scroll diff down", "Diff viewer", ["diff down", "scroll down", "move down", "down"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry("diff.up", "Scroll diff up", "Diff viewer", ["diff up", "scroll up", "move up", "up"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry("diff.page.down", "Page diff down", "Diff viewer", ["diff page down", "page down"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry("diff.page.up", "Page diff up", "Diff viewer", ["diff page up", "page up"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry("diff.half_page.down", "Half page diff down", "Diff viewer", ["half page down", "scroll down half a page"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry("diff.half_page.up", "Half page diff up", "Diff viewer", ["half page up", "scroll up half a page"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry("diff.first", "Start of diff", "Diff viewer", ["start of diff", "top of diff", "go to top", "top", "first"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry("diff.last", "End of diff", "Diff viewer", ["end of diff", "bottom of diff", "go to bottom", "bottom", "last"], {
    context: { overlay: "diff" },
  }),
  dispatchEntry(
    "diff.toggle_file_tree",
    "Toggle diff file tree",
    "Diff viewer",
    ["toggle file tree", "toggle diff file tree", "show file tree", "hide file tree", "file tree"],
    { context: { overlay: "diff" } },
  ),
  dispatchEntry(
    "diff.single_patch",
    "Toggle single patch view",
    "Diff viewer",
    ["single patch", "single patch view", "toggle single patch", "single file view"],
    { context: { overlay: "diff" } },
  ),
  dispatchEntry(
    "diff.switch_source",
    "Choose diff review scope",
    "Diff viewer",
    ["switch diff source", "change diff source", "diff source", "uncommitted changes only", "committed changes only", "diff review scope"],
    { context: { overlay: "diff" } },
  ),
  dispatchEntry(
    "diff.toggle_view",
    "Toggle split or unified diff view",
    "Diff viewer",
    ["split view", "unified view", "toggle diff view", "toggle split view"],
    { context: { overlay: "diff" } },
  ),
  dispatchEntry(
    "diff.toggle_fullscreen",
    "Toggle diff fullscreen",
    "Diff viewer",
    ["fullscreen diff", "toggle diff fullscreen", "fullscreen", "full screen"],
    { context: { overlay: "diff" } },
  ),
  dispatchEntry(
    "diff.mark_reviewed",
    "Mark diff file reviewed",
    "Diff viewer",
    ["mark reviewed", "mark as reviewed", "mark file reviewed", "toggle reviewed", "mark complete", "unmark reviewed"],
    { context: { overlay: "diff" } },
  ),
  dispatchEntry("diff.help", "Show diff shortcuts", "Diff viewer", ["diff help", "diff shortcuts"], {
    context: { overlay: "diff" },
  }),

  // ---------------------------------------------------------------------------
  // Models, agents and variants
  // ---------------------------------------------------------------------------
  actionEntry(
    "model.list",
    "List available models",
    "Models and agents",
    "low",
    { type: "openVoiceList", list: "models" },
    ["list models", "show models", "switch model", "pick a model", "choose a model", "change model", "models"],
    { commandID: "model.list" },
  ),
  dispatchEntry("model.cycle_recent", "Next recent model", "Models and agents", [
    "next model",
    "next recent model",
    "cycle model",
    "cycle recent model",
  ]),
  dispatchEntry("model.cycle_recent_reverse", "Previous recent model", "Models and agents", [
    "previous model",
    "prev model",
    "previous recent model",
  ]),
  dispatchEntry("model.cycle_favorite", "Next favorite model", "Models and agents", [
    "next favorite model",
    "next favourite model",
    "cycle favorite model",
  ]),
  dispatchEntry("model.cycle_favorite_reverse", "Previous favorite model", "Models and agents", [
    "previous favorite model",
    "previous favourite model",
  ]),
  dispatchEntry("model.dialog.provider", "Open provider list", "Models and agents", [
    "open providers",
    "show providers",
    "provider list",
  ]),
  dispatchEntry("model.dialog.favorite", "Toggle model favorite", "Models and agents", [
    "favorite this model",
    "favourite this model",
    "toggle favorite model",
    "unfavorite this model",
  ]),
  dispatchEntry("model.dialog.usage", "Model usage", "Models and agents", ["model usage"]),
  actionEntry(
    "mcp.list",
    "List MCP servers",
    "Models and agents",
    "low",
    { type: "openVoiceList", list: "mcp" },
    ["list mcp", "list mcp servers", "show mcp servers", "mcp servers"],
    { commandID: "mcp.list" },
  ),
  dispatchEntry("usage.show", "View usage limits", "Models and agents", [
    "usage",
    "usage limits",
    "show usage",
    "show usage limits",
    "check usage",
  ]),
  dispatchEntry("provider.connect", "Connect provider integration", "Models and agents", [
    "connect provider",
    "connect integration",
  ]),
  actionEntry(
    "agent.list",
    "List agents",
    "Models and agents",
    "low",
    { type: "openVoiceList", list: "agents" },
    ["list agents", "show agents", "pick an agent", "choose an agent", "switch agent", "agents"],
    { commandID: "agent.list" },
  ),
  dispatchEntry("agent.cycle", "Next agent", "Models and agents", ["next agent", "cycle agent", "switch to next agent"]),
  dispatchEntry("agent.cycle.reverse", "Previous agent", "Models and agents", ["previous agent", "prev agent"]),
  dispatchEntry("variant.cycle", "Cycle model variants", "Models and agents", [
    "cycle variant",
    "next variant",
    "cycle effort",
    "change reasoning effort",
    "cycle model variant",
  ]),
  actionEntry(
    "variant.list",
    "List model variants",
    "Models and agents",
    "low",
    { type: "openVoiceList", list: "variants" },
    ["list variants", "show variants", "pick variant", "choose effort", "variants"],
    { commandID: "variant.list" },
  ),
  dispatchEntry("stash.delete", "Delete stash entry", "Models and agents", ["delete stash", "delete stash entry"]),

  // ---------------------------------------------------------------------------
  // Session navigation (outside diff overlay)
  // ---------------------------------------------------------------------------
  dispatchEntry(
    "session.page.up",
    "Page up in session",
    "Session navigation",
    ["page up", "scroll page up", "scroll up a page"],
    { context: { surface: "session", overlay: "none" } },
  ),
  dispatchEntry(
    "session.page.down",
    "Page down in session",
    "Session navigation",
    ["page down", "scroll page down", "scroll down a page"],
    { context: { surface: "session", overlay: "none" } },
  ),
  dispatchEntry("session.line.up", "Scroll up", "Session navigation", ["scroll up", "line up", "scroll line up"], {
    context: { surface: "session", overlay: "none" },
  }),
  dispatchEntry("session.line.down", "Scroll down", "Session navigation", ["scroll down", "line down", "scroll line down"], {
    context: { surface: "session", overlay: "none" },
  }),
  dispatchEntry(
    "session.half.page.up",
    "Scroll half page up",
    "Session navigation",
    ["half page up", "scroll half page up", "scroll up half a page"],
    { context: { surface: "session", overlay: "none" } },
  ),
  dispatchEntry(
    "session.half.page.down",
    "Scroll half page down",
    "Session navigation",
    ["half page down", "scroll half page down", "scroll down half a page"],
    { context: { surface: "session", overlay: "none" } },
  ),
  dispatchEntry(
    "session.first",
    "Go to first message",
    "Session navigation",
    ["go to top", "scroll to top", "first message", "go to first message", "top of session", "beginning of session"],
    { context: { surface: "session", overlay: "none" } },
  ),
  dispatchEntry(
    "session.last",
    "Go to last message",
    "Session navigation",
    ["go to bottom", "scroll to bottom", "last message", "go to last message", "bottom of session", "end of session"],
    { context: { surface: "session", overlay: "none" } },
  ),
  dispatchEntry("session.message.next", "Next message", "Session navigation", ["next message", "next"], {
    context: { surface: "session", overlay: "none" },
  }),
  dispatchEntry("session.message.previous", "Previous message", "Session navigation", ["previous message", "prev message", "previous"], {
    context: { surface: "session", overlay: "none" },
  }),
  dispatchEntry("session.message.user.next", "Next user message", "Session navigation", [
    "next user message",
    "my next message",
  ], { context: { surface: "session" } }),
  dispatchEntry(
    "session.message.user.previous",
    "Previous user message",
    "Session navigation",
    ["previous user message", "my previous message"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.messages_last_user",
    "Go to my last message",
    "Session navigation",
    ["my last message", "last user message", "go to my last message"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "messages.copy",
    "Copy last reply",
    "Session navigation",
    ["copy last reply", "copy message", "copy response", "copy assistant message"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.undo",
    "Undo last message (reverts work)",
    "Session navigation",
    ["undo message", "undo last message", "undo the last message", "revert", "revert last message", "undo turn"],
    { context: { surface: "session" } },
  ),
  dispatchEntry(
    "session.redo",
    "Redo message",
    "Session navigation",
    ["redo message", "redo last message", "redo turn", "restore reverted work"],
    { context: { surface: "session" } },
  ),
  dispatchEntry("session.toggle.thinking", "Toggle thinking visibility", "Session navigation", [
    "show thinking",
    "hide thinking",
    "toggle thinking",
    "toggle thinking blocks",
  ]),

  // ---------------------------------------------------------------------------
  // Prompting & draft editing
  // ---------------------------------------------------------------------------
  actionEntry(
    "prompt.submit",
    "Send prompt",
    "Prompting",
    "medium",
    { type: "send", delivery: "auto" },
    ["send", "send it", "send that", "send now", "submit", "submit it", "submit prompt"],
    { commandID: "prompt.submit", context: { surface: "session" } },
  ),
  actionEntry(
    "prompt.queue",
    "Queue current draft",
    "Prompting",
    "medium",
    { type: "send", delivery: "queue" },
    ["queue it", "queue that", "queue the draft", "queue prompt", "add to queue"],
    { commandID: "prompt.queue", context: { surface: "session" } },
  ),
  actionEntry(
    "prompt.steer",
    "Steer with current draft",
    "Prompting",
    "medium",
    { type: "send", delivery: "steer" },
    ["steer it", "steer that", "steer with draft"],
    { context: { surface: "session" } },
  ),
  dispatchEntry("prompt.editor_context.clear", "Clear editor context", "Prompting", [
    "clear context",
    "clear editor context",
    "clear attachments",
  ]),
  dispatchEntry("prompt.images.view", "View image attachments", "Prompting", [
    "view images",
    "show images",
    "view image attachments",
    "show image attachments",
  ]),
  actionEntry(
    "prompt.skills",
    "Show skills",
    "Prompting",
    "low",
    { type: "openVoiceList", list: "skills" },
    ["show skills", "list skills", "open skills", "skill selector", "pick a skill"],
    { commandID: "prompt.skills" },
  ),
  dispatchEntry("prompt.stash", "Stash prompt", "Prompting", ["stash", "stash it", "stash prompt", "stash draft"]),
  dispatchEntry("prompt.stash.pop", "Pop stashed prompt", "Prompting", [
    "pop stash",
    "unstash",
    "restore stash",
    "pop stashed prompt",
  ]),
  dispatchEntry("prompt.stash.list", "List stashed prompts", "Prompting", [
    "list stash",
    "show stash",
    "stashed prompts",
  ]),

  // Voice draft edits (SPEC §5.4 & DraftOp)
  actionEntry(
    "draft.deleteWord",
    "Delete last word",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "deleteLast", unit: "word" } },
    ["delete last word", "scratch last word", "remove last word", "delete word"],
  ),
  actionEntry(
    "draft.deleteSentence",
    "Delete last sentence",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "deleteLast", unit: "sentence" } },
    ["delete last sentence", "scratch last sentence", "remove last sentence"],
  ),
  actionEntry(
    "draft.deletePhrase",
    "Scratch last phrase",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "deleteLast", unit: "phrase" } },
    ["scratch that", "scratch last phrase", "delete last phrase", "remove last phrase"],
  ),
  actionEntry(
    "draft.clearAll",
    "Clear draft",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "deleteLast", unit: "all" } },
    ["clear the prompt", "clear prompt", "clear draft", "clear input", "delete all text", "start draft over"],
    { commandID: "prompt.clear" },
  ),
  actionEntry(
    "draft.newline",
    "Insert new line",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "newline", paragraph: false } },
    ["new line", "insert new line"],
    { commandID: "input.newline" },
  ),
  actionEntry(
    "draft.paragraph",
    "Insert new paragraph",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "newline", paragraph: true } },
    ["new paragraph", "insert paragraph", "insert new paragraph"],
  ),
  actionEntry(
    "draft.undo",
    "Undo draft typing",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "undo" } },
    ["undo typing", "undo edit", "undo draft"],
    { commandID: "input.undo" },
  ),
  actionEntry(
    "draft.redo",
    "Redo draft typing",
    "Input editing",
    "low",
    { type: "draftEdit", op: { kind: "redo" } },
    ["redo typing", "redo edit", "redo draft"],
    { commandID: "input.redo" },
  ),
  dispatchEntry("prompt.paste", "Paste clipboard", "Input editing", ["paste", "paste clipboard"]),
  dispatchEntry("prompt.history.previous", "Previous prompt history", "Input editing", [
    "previous prompt",
    "previous history item",
    "older prompt",
  ]),
  dispatchEntry("prompt.history.next", "Next prompt history", "Input editing", [
    "next prompt",
    "next history item",
    "newer prompt",
  ]),
  dispatchEntry("input.select.all", "Select all in input", "Input editing", ["select all"]),
  dispatchEntry("input.line.home", "Go to start of line", "Input editing", ["go to start of line", "start of line"]),
  dispatchEntry("input.line.end", "Go to end of line", "Input editing", ["go to end of line", "end of line"]),
  dispatchEntry("input.buffer.home", "Go to start of draft", "Input editing", ["start of draft", "start of buffer"]),
  dispatchEntry("input.buffer.end", "Go to end of draft", "Input editing", ["end of draft", "end of buffer"]),

  // ---------------------------------------------------------------------------
  // Appearance and navigation
  // ---------------------------------------------------------------------------
  dispatchEntry("prompt.editor", "Open external editor", "Appearance", [
    "open external editor",
    "open editor",
    "external editor",
    "edit in external editor",
  ]),
  dispatchEntry("theme.switch", "List available themes", "Appearance", [
    "switch theme",
    "change theme",
    "list themes",
    "show themes",
    "theme picker",
  ]),
  dispatchEntry("theme.switch_mode", "Toggle light/dark theme mode", "Appearance", [
    "switch theme mode",
    "toggle theme mode",
    "dark mode",
    "light mode",
    "switch to dark mode",
    "switch to light mode",
    "toggle dark mode",
  ]),
  dispatchEntry("theme.mode.lock", "Lock or unlock theme mode", "Appearance", [
    "lock theme mode",
    "unlock theme mode",
    "toggle theme lock",
  ]),
  dispatchEntry("session.sidebar.toggle", "Toggle sidebar", "Appearance", [
    "toggle sidebar",
    "toggle the sidebar",
    "show sidebar",
    "hide sidebar",
    "open sidebar",
    "close sidebar",
    "sidebar",
  ]),
  dispatchEntry("pane.focus.left", "Focus left pane", "Appearance", ["focus left pane", "focus session pane", "left pane"]),
  dispatchEntry("pane.focus.right", "Focus right pane", "Appearance", ["focus right pane", "right pane"]),
  dispatchEntry("terminal.select", "Select terminal", "Appearance", ["select terminal", "pick terminal", "switch terminal"]),
  dispatchEntry("terminal.toggle", "Toggle terminal pane", "Appearance", [
    "toggle terminal",
    "toggle the terminal",
    "open terminal",
    "show terminal",
    "hide terminal",
    "terminal pane",
  ]),
  dispatchEntry("terminal.close", "Close terminal pane", "Appearance", ["close terminal", "close terminal pane"]),
  dispatchEntry("session.toggle.scrollbar", "Toggle scrollbar", "Appearance", [
    "toggle scrollbar",
    "show scrollbar",
    "hide scrollbar",
  ]),
  dispatchEntry("opencode.status", "View OpenCode status", "Appearance", [
    "server status",
    "opencode status",
    "view status",
    "system status",
  ]),
  dispatchEntry("opencode.debug", "View OpenCode debug info", "Appearance", ["debug info", "opencode debug", "view debug info"]),

  // ---------------------------------------------------------------------------
  // Application, Mini, Service, Terminal & Plugins, Which-Key
  // ---------------------------------------------------------------------------
  dispatchEntry("app.exit", "Exit OpenCode", "Application", [
    "exit",
    "exit opencode",
    "quit",
    "quit opencode",
    "close opencode",
    "shut down opencode",
    "exit app",
  ]),
  dispatchEntry("app.debug", "Toggle debug panel", "Application", [
    "toggle debug",
    "debug panel",
    "toggle debug panel",
    "show debug panel",
    "hide debug panel",
  ]),
  dispatchEntry("app.console", "Toggle console", "Application", ["toggle console", "open console", "show console", "hide console"]),
  dispatchEntry("app.scrap", "Open scrap screen", "Application", ["open scrap screen", "scrap screen", "show scrap screen"]),
  dispatchEntry("app.toggle.animations", "Toggle animations", "Application", [
    "toggle animations",
    "turn off animations",
    "turn on animations",
  ]),
  dispatchEntry("app.toggle.file_context", "Toggle file context", "Application", ["toggle file context", "file context"]),
  dispatchEntry("app.toggle.diffwrap", "Toggle diff wrapping", "Application", [
    "toggle diff wrap",
    "toggle diff wrapping",
    "diff wrap",
    "wrap diff lines",
  ]),
  dispatchEntry("app.toggle.paste_summary", "Toggle paste summary", "Application", [
    "toggle paste summary",
    "paste summary",
  ]),
  dispatchEntry("command.palette.show", "Open command palette", "Application", [
    "command palette",
    "open command palette",
    "show command palette",
    "show commands",
  ]),
  actionEntry(
    "voiceList.commands",
    "List available commands",
    "Application",
    "low",
    { type: "openVoiceList", list: "commands" },
    ["list commands", "show available commands", "show voice commands"],
  ),
  dispatchEntry("help.show", "Open help dialog", "Application", ["help", "open help", "show help", "help dialog", "opencode help"]),
  dispatchEntry("docs.open", "Open documentation", "Application", [
    "open docs",
    "open documentation",
    "show documentation",
    "show docs",
  ]),
  dispatchEntry("opencode.settings", "Open OpenCode settings", "Application", [
    "open settings",
    "opencode settings",
    "show settings",
    "settings",
  ]),
  dispatchEntry("server.pair", "Pair device", "Application", ["pair device", "server pair", "pair browser", "show pairing link"]),
  dispatchEntry("service.restart", "Restart OpenCode service", "Application", [
    "restart service",
    "restart the service",
    "restart server",
    "restart the server",
    "restart opencode service",
  ]),
  dispatchEntry("location.reload", "Reload configuration", "Application", [
    "reload config",
    "reload configuration",
    "reload location",
    "reload",
  ]),
  dispatchEntry("app.clear", "Clear screen", "Mini", ["clear screen", "clear the screen", "clear terminal screen"]),

  dispatchEntry(
    "terminal.suspend",
    "Suspend terminal (disabled)",
    "Terminal and plugins",
    ["suspend terminal", "suspend opencode"],
    {
      risk: "forbidden",
      forbiddenReason: "Suspending the terminal cannot be resumed by voice.",
    },
  ),
  dispatchEntry("terminal.title.toggle", "Toggle terminal title", "Terminal and plugins", ["toggle terminal title"]),
  dispatchEntry("plugins.list", "Open plugin manager", "Terminal and plugins", [
    "list plugins",
    "show plugins",
    "open plugin manager",
    "plugins",
  ]),

  // Composer & Dialogs & Autocomplete
  dispatchEntry("composer.subagent.up", "Previous composer subagent", "Composer", ["previous composer subagent"]),
  dispatchEntry("composer.subagent.down", "Next composer subagent", "Composer", ["next composer subagent"]),
  dispatchEntry("composer.subagent.select", "Open composer subagent", "Composer", ["open selected subagent"]),
  dispatchEntry("composer.subagent.interrupt", "Interrupt composer subagent", "Composer", ["interrupt selected subagent"]),
  dispatchEntry("composer.shell.up", "Previous shell in composer", "Composer", ["previous shell"]),
  dispatchEntry("composer.shell.down", "Next shell in composer", "Composer", ["next shell"]),
  dispatchEntry("composer.shell.select", "View shell output", "Composer", ["view shell output", "show shell output"]),
  dispatchEntry("composer.shell.kill", "Kill selected shell", "Composer", ["kill that shell", "kill shell", "kill the shell"]),
  dispatchEntry("composer.terminal.up", "Previous terminal", "Composer", ["previous terminal"]),
  dispatchEntry("composer.terminal.down", "Next terminal", "Composer", ["next terminal"]),
  dispatchEntry("composer.terminal.select", "Select composer terminal", "Composer", ["open selected terminal"]),

  dispatchEntry("permission.prompt.fullscreen", "Toggle permission prompt fullscreen", "Dialogs", [
    "fullscreen permission",
    "expand permission",
  ]),
  dispatchEntry("dialog.plugins.check", "Check plugin updates", "Dialogs", [
    "check plugin updates",
    "check for plugin updates",
  ]),
  dispatchEntry("dialog.plugins.update", "Update plugins", "Dialogs", ["update plugins", "update plugin"]),
  dispatchEntry("dialog.plugins.error", "View plugin error", "Dialogs", ["view plugin error"]),
  dispatchEntry("plugins.toggle", "Toggle plugin", "Dialogs", ["toggle plugin", "enable plugin", "disable plugin"]),
  dispatchEntry("dialog.mcp.toggle", "Toggle MCP server", "Dialogs", ["toggle mcp server"]),
  dispatchEntry("dialog.worktree.generate", "Generate worktree name", "Dialogs", ["generate worktree name"]),
  dispatchEntry("dialog.move_session.new", "New worktree", "Dialogs", ["new worktree", "create worktree"]),
  dispatchEntry("dialog.move_session.move", "Move session to worktree", "Dialogs", ["move session to worktree"]),
  dispatchEntry("dialog.move_session.delete", "Delete worktree", "Dialogs", ["delete worktree", "remove worktree"]),
  dispatchEntry("dialog.move_session.refresh", "Refresh worktrees", "Dialogs", ["refresh worktrees"]),
  dispatchEntry("prompt.autocomplete.next", "Next autocomplete item", "Dialogs", ["next item", "next"], {
    context: { overlay: "autocomplete" },
  }),
  dispatchEntry("prompt.autocomplete.prev", "Previous autocomplete item", "Dialogs", ["previous item", "previous"], {
    context: { overlay: "autocomplete" },
  }),
  dispatchEntry("prompt.autocomplete.select", "Select autocomplete item", "Dialogs", ["select", "complete"], {
    context: { overlay: "autocomplete" },
  }),
  dispatchEntry("prompt.autocomplete.hide", "Hide autocomplete", "Dialogs", ["hide", "close"], {
    context: { overlay: "autocomplete" },
  }),
  dispatchEntry(
    "dialog.select.next",
    "Next dialog item",
    "Dialogs",
    ["next", "next item", "down", "scroll down", "move down"],
    { context: { overlay: "nativeModal" } },
  ),
  dispatchEntry(
    "dialog.select.prev",
    "Previous dialog item",
    "Dialogs",
    ["previous", "prev", "previous item", "up", "scroll up", "move up"],
    { context: { overlay: "nativeModal" } },
  ),
  dispatchEntry("dialog.select.page_down", "Page down in dialog", "Dialogs", ["page down"], {
    context: { overlay: "nativeModal" },
  }),
  dispatchEntry("dialog.select.page_up", "Page up in dialog", "Dialogs", ["page up"], {
    context: { overlay: "nativeModal" },
  }),
  dispatchEntry("dialog.select.home", "Top of dialog list", "Dialogs", ["top", "first", "go to top"], {
    context: { overlay: "nativeModal" },
  }),
  dispatchEntry("dialog.select.end", "Bottom of dialog list", "Dialogs", ["bottom", "last", "go to bottom"], {
    context: { overlay: "nativeModal" },
  }),
  dispatchEntry("dialog.select.submit", "Select dialog item", "Dialogs", ["select", "submit", "choose", "confirm"], {
    context: { overlay: "nativeModal" },
  }),
  actionEntry(
    "dialog.close.context",
    "Close open dialog",
    "Dialogs",
    "low",
    { type: "voice", op: "cancel" },
    ["close", "close dialog", "close modal", "dismiss", "dismiss dialog"],
    { context: { overlay: "nativeModal" }, source: "grammar" },
  ),

  // Which-Key
  dispatchEntry("which-key.toggle", "Show shortcuts (which-key)", "Which-Key", [
    "show shortcuts",
    "toggle shortcuts",
    "which key",
    "toggle which key",
  ]),
  dispatchEntry("which-key.layout.toggle", "Switch which-key layout", "Which-Key", ["switch which key layout"]),
  dispatchEntry("which-key.pending.toggle", "Toggle which-key pending preview", "Which-Key", ["toggle which key pending"]),
  dispatchEntry("which-key.group.previous", "Previous which-key group", "Which-Key", ["previous which key group"]),
  dispatchEntry("which-key.group.next", "Next which-key group", "Which-Key", ["next which key group"]),
  dispatchEntry("which-key.scroll.up", "Scroll which-key up", "Which-Key", ["scroll which key up"]),
  dispatchEntry("which-key.scroll.down", "Scroll which-key down", "Which-Key", ["scroll which key down"]),
  dispatchEntry("which-key.page.up", "Page which-key up", "Which-Key", ["page which key up"]),
  dispatchEntry("which-key.page.down", "Page which-key down", "Which-Key", ["page which key down"]),
  dispatchEntry("which-key.home", "First which-key binding", "Which-Key", ["first which key binding"]),
  dispatchEntry("which-key.end", "Last which-key binding", "Which-Key", ["last which key binding"]),
]

/**
 * Declarative English slot grammar specifications used by `router.ts` and documented
 * alongside the phrase table. Prefixes are checked longest-first at match time.
 */
export const SLOT_GRAMMARS: readonly SlotGrammarSpec[] = [
  {
    id: "slot.switchModel",
    kind: "switchModel",
    title: "Switch model",
    group: "Models and agents",
    risk: "medium",
    template: "switch to {model} | use {model}",
    prefixes: [
      "switch model to",
      "change model to",
      "select model",
      "use the model",
      "switch to the",
      "switch to",
      "change to",
      "use model",
      "use the",
      "use",
    ],
  },
  {
    id: "slot.switchAgent",
    kind: "switchAgent",
    title: "Switch agent",
    group: "Models and agents",
    risk: "medium",
    template: "use the {agent} agent | {agent} mode",
    prefixes: ["switch agent to", "change agent to", "use the", "use", "switch to the", "switch to", "select agent"],
  },
  {
    id: "slot.openSession",
    kind: "openSession",
    title: "Open session by title",
    group: "Sessions",
    risk: "low",
    template: "go to session {title} | open session {title}",
    prefixes: [
      "switch to the session",
      "switch to session",
      "go to the session",
      "go to session",
      "open the session",
      "open session",
      "switch to",
      "go to",
      "open",
    ],
  },
  {
    id: "slot.tabSelect",
    kind: "tabSelect",
    title: "Select session tab",
    group: "Tabs",
    risk: "low",
    template: "tab {n} | {ord} tab",
    prefixes: ["switch to tab", "go to tab", "open tab", "select tab", "tab"],
  },
  {
    id: "slot.quickSwitch",
    kind: "quickSwitch",
    title: "Quick switch session slot",
    group: "Sessions",
    risk: "low",
    template: "quick switch {n} | session slot {n}",
    prefixes: ["quick switch", "session slot", "quick slot"],
  },
  {
    id: "slot.renameSession",
    kind: "renameSession",
    title: "Rename session",
    group: "Sessions",
    risk: "low",
    template: "rename session to {text}",
    prefixes: ["rename this session to", "rename current session to", "rename the session to", "rename session to"],
  },
  {
    id: "slot.sessionFind",
    kind: "sessionFind",
    title: "Find in session",
    group: "Sessions",
    risk: "low",
    template: "find {text} in session | search session for {text}",
    prefixes: ["find in session", "search session for", "search messages for", "find"],
  },
  {
    id: "slot.sessionCd",
    kind: "sessionCd",
    title: "Change working directory",
    group: "Sessions",
    risk: "medium",
    template: "change directory to {text}",
    prefixes: ["change working directory to", "change directory to"],
  },
  {
    id: "slot.sessionMove",
    kind: "sessionMove",
    title: "Move session to worktree",
    group: "Sessions",
    risk: "medium",
    template: "move session to {text}",
    prefixes: ["move session to worktree", "move this session to", "move session to"],
  },
  {
    id: "slot.sideQuestion",
    kind: "sideQuestion",
    title: "Ask a side question (/btw)",
    group: "Sessions",
    risk: "medium",
    template: "ask a side question {text} | side question {text}",
    prefixes: ["ask a side question", "side question"],
  },
  {
    id: "slot.selectNumber",
    kind: "selectNumber",
    title: "Pick numbered option or list item",
    group: "Lists and forms",
    risk: "low",
    template: "option {n} | number {n} | {ord} one",
    prefixes: ["pick option", "choose option", "select option", "option", "number", "row", "item", "pick", "choose", "select"],
  },
  {
    id: "slot.listFilter",
    kind: "listFilter",
    title: "Filter voice list",
    group: "Lists and forms",
    risk: "low",
    template: "filter {text}",
    prefixes: ["filter by", "filter"],
  },
  {
    id: "slot.replaceDraft",
    kind: "replaceDraft",
    title: "Replace text in draft",
    group: "Input editing",
    risk: "low",
    template: "replace {find} with {replace} | change the {ord} {find} to {replace}",
  },
  {
    id: "slot.runSlash",
    kind: "runSlash",
    title: "Run server/custom command",
    group: "Custom commands",
    risk: "medium",
    template: "run /{name} | run the {name} command",
    prefixes: ["run slash", "run command", "slash"],
  },
  {
    id: "slot.useSkill",
    kind: "useSkill",
    title: "Use skill",
    group: "Custom commands",
    risk: "medium",
    template: "use the {skill} skill | run skill {skill}",
    prefixes: ["use the skill", "use skill", "run skill"],
  },
  {
    id: "slot.rejectPermissionIndex",
    kind: "rejectPermissionIndex",
    title: "Reject pending permission",
    group: "Permissions",
    risk: "medium",
    template: "reject | reject the {ord} | reject all",
  },
]

/** Lookup map of `commandID -> PhraseEntry` for catalog enrichment. */
export const PHRASE_BY_COMMAND_ID: ReadonlyMap<string, PhraseEntry> = (() => {
  const map = new Map<string, PhraseEntry>()
  for (const entry of PHRASE_TABLE) {
    if (entry.commandID && !map.has(entry.commandID)) {
      map.set(entry.commandID, entry)
    }
  }
  return map
})()

/** Lookup map of `VoiceListKind` keywords used when resolving `nativeModal` hints. */
export const VOICE_LIST_HINT_MAP: Readonly<Record<string, VoiceListKind>> = {
  session: "sessions",
  sessions: "sessions",
  model: "models",
  models: "models",
  agent: "agents",
  agents: "agents",
  variant: "variants",
  variants: "variants",
  command: "commands",
  commands: "commands",
  skill: "skills",
  skills: "skills",
  mcp: "mcp",
  tab: "tabs",
  tabs: "tabs",
  file: "files",
  files: "files",
}

// ---------------------------------------------------------------------------
// Shared UI-control vs coding-prose signal (used by router.ts & policy.ts)
// ---------------------------------------------------------------------------

/** Explicit lexical & structural signal separating OpenCode UI control from coding prose. */
export interface UIControlSignal {
  /** Composite strength of OpenCode TUI-control vocabulary & imperative framing. */
  readonly uiControlScore: number
  /** Composite strength of software-engineering / coding context cues. */
  readonly codingContextScore: number
  /** Specific UI terms/phrases matched. */
  readonly matchedUiTerms: readonly string[]
  /** Specific coding artifacts/terms matched. */
  readonly matchedCodingTerms: readonly string[]
  /** True when the utterance carries UI-control vocabulary that needs disambiguation before prompting. */
  readonly uiLikely: boolean
  /** True when strong coding context explains any incidental UI words. */
  readonly hasClearCodingContext: boolean
  /** True when wording mixes UI objects with project/app ambiguity ("in the app"). */
  readonly hasAppAmbiguity: boolean
}

const CORE_UI_NOUN_WEIGHTS: Readonly<Record<string, number>> = {
  session: 0.65,
  sessions: 0.65,
  tab: 0.65,
  tabs: 0.65,
  sidebar: 0.65,
  diff: 0.65,
  diffs: 0.65,
  hunk: 0.65,
  hunks: 0.65,
  permission: 0.65,
  permissions: 0.65,
  opencode: 0.65,
  tui: 0.65,
  worktree: 0.65,
  worktrees: 0.65,
  palette: 0.65,
  scrollbar: 0.65,
  subagent: 0.65,
  subagents: 0.65,
  queued: 0.6,
  unqueue: 0.65,
  timeline: 0.6,
  dictation: 0.65,
  spelling: 0.65,
  mcp: 0.65,
  stash: 0.6,
  keybind: 0.65,
  keybinds: 0.65,
  shortcuts: 0.6,
  verbosity: 0.65,
  reasoning: 0.55,
  effort: 0.55,
  variant: 0.6,
  variants: 0.6,
  voicelist: 0.65,
  // Common plurals
  panels: 0.5,
  answers: 0.5,
  replies: 0.5,
  terminals: 0.5,
  consoles: 0.45,
  dialogs: 0.5,
  modals: 0.5,
  pickers: 0.55,
  conversations: 0.5,
  chats: 0.5,
  drafts: 0.5,
}

const SECONDARY_UI_NOUN_WEIGHTS: Readonly<Record<string, number>> = {
  model: 0.5,
  models: 0.5,
  agent: 0.5,
  agents: 0.5,
  mode: 0.5,
  panel: 0.5,
  pane: 0.55,
  panes: 0.55,
  terminal: 0.5,
  console: 0.45,
  theme: 0.5,
  themes: 0.5,
  conversation: 0.5,
  chat: 0.5,
  reply: 0.5,
  answer: 0.5,
  cost: 0.5,
  status: 0.5,
  activity: 0.45,
  usage: 0.5,
  limits: 0.5,
  draft: 0.5,
  transcript: 0.5,
  plugin: 0.5,
  plugins: 0.5,
  provider: 0.45,
  providers: 0.45,
  dialog: 0.5,
  modal: 0.5,
  picker: 0.55,
}

const UI_ACTION_CUE_WEIGHTS: Readonly<Record<string, number>> = {
  open: 0.2,
  close: 0.25,
  switch: 0.3,
  switching: 0.25,
  change: 0.2,
  changing: 0.2,
  show: 0.2,
  hide: 0.25,
  pick: 0.25,
  choose: 0.25,
  select: 0.25,
  move: 0.2,
  check: 0.15,
  scroll: 0.55,
  scrolling: 0.45,
  page: 0.3,
  toggle: 0.55,
  toggling: 0.45,
  compact: 0.55,
  compacting: 0.45,
  fork: 0.35,
  forking: 0.35,
  rename: 0.35,
  renaming: 0.35,
  pin: 0.35,
  unpin: 0.5,
  crank: 0.45,
  bump: 0.35,
  cycle: 0.5,
  cycling: 0.45,
  interrupt: 0.5,
  abort: 0.5,
  halt: 0.5,
  allow: 0.3,
  permit: 0.35,
  approve: 0.35,
  deny: 0.35,
  reject: 0.35,
  connect: 0.3,
  disconnect: 0.4,
  quit: 0.55,
  quitting: 0.45,
  exit: 0.55,
  exiting: 0.45,
  restart: 0.45,
  reload: 0.45,
  summarize: 0.25,
  summarise: 0.25,
  read: 0.2,
  top: 0.35,
  bottom: 0.35,
  beginning: 0.25,
  fullscreen: 0.55,
  reviewed: 0.45,
}

const UI_PHRASE_PATTERNS: readonly { readonly re: RegExp; readonly label: string; readonly weight: number }[] = [
  {
    re: /\b(?:go|switch|jump|head|take me|bring me)\s+(?:(?:back|over|up|down)\s+)?to\b|\breturn to\b/,
    label: "nav_verb",
    weight: 0.45,
  },
  { re: /\b(?:put it in|put me in|switch into|change to)\b/, label: "mode_verb", weight: 0.4 },
  { re: /\b(?:very top|very bottom|page up|page down|scroll up|scroll down)\b/, label: "scroll_target", weight: 0.5 },
  { re: /\b(?:dark mode|light mode|plan mode|build mode|explore mode|dictation mode|spelling mode)\b/, label: "ui_mode", weight: 0.55 },
  { re: /\b(?:last answer|last reply|last message|this session|current session|this tab|the agent|reasoning effort)\b/, label: "ui_deictic", weight: 0.45 },
]

const STRONG_CODING_WORDS = new Set([
  "code",
  "codebase",
  "repo",
  "repository",
  "script",
  "program",
  "function",
  "functions",
  "method",
  "methods",
  "class",
  "classes",
  "struct",
  "enum",
  "interface",
  "interfaces",
  "typedef",
  "schema",
  "schemas",
  "table",
  "tables",
  "column",
  "columns",
  "database",
  "db",
  "sql",
  "sqlite",
  "postgres",
  "postgresql",
  "mysql",
  "redis",
  "prisma",
  "drizzle",
  "migration",
  "migrations",
  "query",
  "queries",
  "endpoint",
  "endpoints",
  "api",
  "graphql",
  "middleware",
  "controller",
  "store",
  "reducer",
  "hook",
  "hooks",
  "component",
  "components",
  "props",
  "jsx",
  "tsx",
  "dom",
  "css",
  "html",
  "tailwind",
  "react",
  "vue",
  "svelte",
  "angular",
  "typescript",
  "javascript",
  "python",
  "rust",
  "golang",
  "lodash",
  "axios",
  "npm",
  "bun",
  "yarn",
  "pnpm",
  "docker",
  "kubernetes",
  "webpack",
  "vite",
  "regex",
  "module",
  "modules",
  "package",
  "packages",
  "library",
  "libraries",
  "dependency",
  "dependencies",
  "import",
  "imports",
  "export",
  "exports",
  "variable",
  "variables",
  "array",
  "async",
  "await",
  "promise",
  "callback",
  "listener",
  "handler",
  "handlers",
  "webhook",
  "jwt",
  "oauth",
  "cookie",
  "cookies",
  "dotenv",
  "yaml",
  "json",
  "toml",
  "bug",
  "bugs",
  "error",
  "errors",
  "exception",
  "exceptions",
  "crash",
  "crashes",
  "crashing",
  "deadlock",
  "leak",
  "stack",
  "trace",
  "fixture",
  "fixtures",
  "mock",
  "mocks",
  "unit",
  "test",
  "tests",
  "spec",
  "specs",
  "coverage",
  "lint",
  "linter",
  "compile",
  "compiler",
  "refactor",
  "implement",
  "architect",
  "debug",
  "diagnose",
  "investigate",
  "optimize",
  "optimise",
  "inline",
  "deprecate",
  "migrate",
  "serialize",
  "validate",
  "sanitize",
  "encrypt",
  "fetch",
  "render",
  "rendering",
  "mutating",
  "algorithm",
  "cache",
  "utils",
  "util",
  "git",
  "commit",
  "branch",
  "timeout",
  "ttl",
  "debounce",
  "throttle",
  "pagination",
  "dropdown",
  "selector",
  "tooltip",
  "popover",
  "checkbox",
  "frontend",
  "backend",
  "keyboard",
  "padding",
  "margin",
  "overflow",
  "jank",
  "flicker",
  "skips",
  "support",
])

const MEDIUM_CODING_WORDS = new Set([
  "write",
  "add",
  "create",
  "build",
  "fix",
  "explain",
  "describe",
  "analyze",
  "analyse",
  "update",
  "modify",
  "edit",
  "patch",
  "rewrite",
  "failing",
  "broken",
  "config",
  "auth",
  "routes",
  "route",
  "style",
  "styles",
  "layout",
  "widget",
  "button",
  "deploy",
  "benchmark",
])

const FILE_EXT_RE =
  /\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|rb|php|c|cpp|h|hpp|cs|swift|kt|css|scss|less|html|json|yaml|yml|toml|sql|sh|bash|zsh|md|mdx|env|lock)\b/i
const CODE_PATH_RE = /(?:^|\s)\.?\.?(?:\/[a-z0-9_.-]+){2,}/i
const CAMEL_OR_SNAKE_RE = /\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[a-z0-9]+_[a-z0-9_]+)\b/
const CODE_COMPOUND_RE =
  /\b(?:session|tab|tabs|model|models|agent|agents|sidebar|diff|modal|dialog|panel|terminal|console)\s+(?:table|tables|column|columns|schema|store|code|handler|handlers|middleware|controller|service|hook|hooks|component|components|props|state|reducer|context|manager|class|struct|enum|interface|type|types|module|script|endpoint|route|query|migration|test|tests|spec|specs|bug|bugs|error|errors|log|logs|crash|crashes|view|layout|widget|algorithm|field|payload)\b/
const STOP_CODE_GERUND_RE =
  /^stop\s+(?:using|calling|importing|retrying|passing|mutating|rendering|fetching|writing|logging|checking|parsing|throwing|awaiting|blocking|polling)\b/
const CODING_CLAUSE_RE =
  /\b(?:unused imports?|unit tests?|failing tests?|stack trace|you made|when you click|where switching|from the server|in the database|to the database|database schema|in utils|for auth)\b/
const APP_AMBIGUITY_RE = /\b(?:in|to|into|on|for) (?:the|our|my|this) app\b|\bnew terminal\b/

/**
 * Computes an explicit, inspectable `UIControlSignal` quantifying both OpenCode UI-control
 * vocabulary strength and coding-context strength. Used both locally in `router.ts` and
 * for defense-in-depth in `policy.ts`.
 */
export function analyzeUIControlSignal(
  input: { readonly text: string; readonly tokens: readonly string[]; readonly cleanedOriginal: string },
  overlay?: Overlay["kind"],
): UIControlSignal {
  const matchedUi: string[] = []
  const matchedCoding: string[] = []
  let uiScore = 0
  let codingScore = 0

  for (const tok of input.tokens) {
    const coreW = CORE_UI_NOUN_WEIGHTS[tok]
    if (coreW !== undefined) {
      uiScore += coreW
      matchedUi.push(tok)
    } else {
      const secW = SECONDARY_UI_NOUN_WEIGHTS[tok]
      if (secW !== undefined) {
        uiScore += secW
        matchedUi.push(tok)
      } else {
        const actW = UI_ACTION_CUE_WEIGHTS[tok]
        if (actW !== undefined) {
          uiScore += actW
          matchedUi.push(tok)
        }
      }
    }

    if (STRONG_CODING_WORDS.has(tok)) {
      codingScore += 0.75
      matchedCoding.push(tok)
    } else if (MEDIUM_CODING_WORDS.has(tok)) {
      codingScore += 0.35
      matchedCoding.push(tok)
    } else if (tok === "file" && overlay !== "diff") {
      codingScore += 0.3
      matchedCoding.push(tok)
    } else if (tok === "server" || tok === "service") {
      codingScore += 0.25
      matchedCoding.push(tok)
    } else if (tok === "token" && !input.tokens.includes("usage") && !input.tokens.includes("limits")) {
      codingScore += 0.3
      matchedCoding.push(tok)
    }
  }

  for (const pat of UI_PHRASE_PATTERNS) {
    if (pat.re.test(input.text)) {
      uiScore += pat.weight
      matchedUi.push(pat.label)
    }
  }

  // Raw code syntax cues from cleanedOriginal (preserves extensions, paths, camelCase, snake_case)
  const fileMatch = input.cleanedOriginal.match(FILE_EXT_RE)
  if (fileMatch) {
    codingScore += 1.2
    matchedCoding.push(`file:${fileMatch[0]}`)
  }
  const pathMatch = input.cleanedOriginal.match(CODE_PATH_RE)
  if (pathMatch) {
    codingScore += 1.1
    matchedCoding.push(`path:${pathMatch[0].trim()}`)
  }
  const identMatch = input.cleanedOriginal.match(CAMEL_OR_SNAKE_RE)
  if (identMatch && identMatch[0] !== "OpenCode") {
    codingScore += 1.1
    matchedCoding.push(`ident:${identMatch[0]}`)
  }

  if (CODE_COMPOUND_RE.test(input.text)) {
    codingScore += 1.0
    matchedCoding.push("code_compound")
  }
  if (STOP_CODE_GERUND_RE.test(input.text)) {
    codingScore += 1.1
    matchedCoding.push("stop_code_gerund")
  }
  if (CODING_CLAUSE_RE.test(input.text)) {
    codingScore += 0.95
    matchedCoding.push("coding_clause")
  }

  const hasAppAmbiguity = APP_AMBIGUITY_RE.test(input.text)
  const hasClearCodingContext =
    codingScore >= 0.85 || (codingScore >= 0.5 && codingScore >= uiScore * 0.85)
  const uiLikely = uiScore >= 0.5 && !hasClearCodingContext

  return {
    uiControlScore: Number(uiScore.toFixed(3)),
    codingContextScore: Number(codingScore.toFixed(3)),
    matchedUiTerms: matchedUi,
    matchedCodingTerms: matchedCoding,
    uiLikely,
    hasClearCodingContext,
    hasAppAmbiguity,
  }
}
