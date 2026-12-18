/**
 * Builds the UIState snapshot the router and policy see, from the host API plus a few raw signals that only the
 * TUI layer can read (the prompt footer slot, the focused editor's text, a staged revert).
 *
 * `revision` is relevance-scoped: it bumps only when something changes *where a send would land or whether it
 * is safe* (surface, overlay, prompt reachability and mode, pending permissions/forms, staged revert, a dirty
 * native prompt, model/agent). Pending countdowns and confirmations bind to it, so noise such as the agent
 * going idle must not bump it: the executor resolves "auto" delivery against the busy state at send time.
 */
import type { HostApi } from "./compat.ts"
import type { Overlay, Surface, UIState } from "./types.ts"

export interface StateSignals {
  /** The `prompt.footer.*` slot is mounted (the native prompt is on screen and can take input). */
  footerMounted(): boolean
  /** The footer slot's input mode; shell mode is only visible here. */
  footerMode(): "normal" | "shell" | undefined
  /** Plain text of the focused native prompt editor; undefined when the focus is elsewhere (dialog filter…). */
  promptText(): string | undefined
  stagedRevert(sessionID: string): boolean
  agent(sessionID: string | undefined): string | undefined
}

/** Commands that identify which built-in dialog is open (WP1). Anything else is an opaque modal. */
const DIALOG_HINTS: readonly (readonly [string, string])[] = [
  ["model.dialog.provider", "models"],
  ["dialog.mcp.toggle", "mcp"],
]

export class StateTracker {
  private revisionCounter = 0
  private lastKey: string | undefined
  private last: UIState | undefined

  constructor(
    private readonly host: HostApi,
    private readonly signals: StateSignals,
  ) {}

  /** Fresh snapshot. Bumps the revision when anything send-relevant changed since the last read. */
  read(): UIState {
    const route = this.host.route()
    const surface: Surface =
      route.type === "session" ? { kind: "session", sessionID: route.sessionID } : route.type === "home" ? { kind: "home" } : route.type === "plugin" ? { kind: "plugin", name: route.name } : { kind: "unknown" }
    const sid = surface.kind === "session" ? surface.sessionID : undefined
    const mode = this.host.mode()
    const permissions = sid ? this.host.pendingPermissions(sid).map((p) => p.id) : []
    const forms = sid ? this.host.pendingForms(sid).map((f) => f.id) : []
    const footer = this.signals.footerMounted()
    const promptReachable = footer && mode === "base" && this.host.isReachable("prompt.submit") &&
      (!sid || this.host.ready?.(sid) !== false)
    const text = this.signals.promptText()
    const nativeDraftDirty = promptReachable && !!text && text.trim().length > 0
    const footerMode = this.signals.footerMode()
    const model = this.host.currentModel()
    const agent = this.signals.agent(sid)

    const overlay = this.overlayOf(mode, forms)
    const fields = {
      surface,
      overlay,
      mode,
      promptReachable,
      busy: sid ? this.host.sessionStatus(sid) === "running" : false,
      promptMode: footer ? (footerMode ?? "unknown") : "unknown",
      pendingPermissions: permissions,
      pendingForms: forms,
      stagedRevert: sid ? this.signals.stagedRevert(sid) : false,
      draftRevision: 0,
      nativeDraftDirty,
      ...(model ? { model: { providerID: model.providerID, modelID: model.modelID, variant: model.variant } } : {}),
      ...(agent ? { agent } : {}),
    } satisfies Omit<UIState, "revision">

    const key = JSON.stringify([
      this.host.directory?.(),
      surface,
      overlay.kind,
      "hint" in overlay ? overlay.hint : undefined,
      promptReachable,
      fields.promptMode,
      permissions,
      forms,
      fields.stagedRevert,
      nativeDraftDirty,
      model?.providerID,
      model?.modelID,
      model?.variant,
      agent,
    ])
    if (key !== this.lastKey) {
      this.lastKey = key
      this.revisionCounter++
    }
    this.last = { ...fields, revision: this.revisionCounter }
    return this.last
  }

  /** Reads and reports whether the revision moved (for change polling). */
  poll(): { readonly state: UIState; readonly changed: boolean } {
    const before = this.revisionCounter
    const state = this.read()
    return { state, changed: state.revision !== before }
  }

  get latest(): UIState | undefined {
    return this.last
  }

  private overlayOf(mode: string, forms: readonly string[]): Overlay {
    switch (mode) {
      case "base":
        return { kind: "none" }
      case "modal": {
        for (const [command, hint] of DIALOG_HINTS) if (this.host.isReachable(command)) return { kind: "nativeModal", hint }
        // The session list adds delete+rename, but inside a session rename is reachable anyway: only trust it at home.
        if (this.host.route().type === "home" && this.host.isReachable("session.delete") && this.host.isReachable("session.rename")) {
          return { kind: "nativeModal", hint: "sessions" }
        }
        return { kind: "nativeModal" }
      }
      case "menu":
        return { kind: "menu" }
      case "composer":
        return { kind: "composer" }
      case "form":
        return { kind: "form", ...(forms[0] ? { formID: forms[0] } : {}) }
      case "autocomplete":
        return { kind: "autocomplete" }
      case "diff":
        return { kind: "diff" }
      default:
        return { kind: "nativeModal", hint: mode }
    }
  }
}
