/** @jsxImportSource @opentui/solid */
/**
 * TUI side of voice control: the status strip, the /voice-control setup and settings, and the lifecycle hooks.
 * Off (and silent) until the user turns it on; existing dictation is untouched either way.
 */
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { formatBytes, type ModelDef } from "../catalog.ts"
import type { Recorder } from "../audio/recorder.ts"
import type { Installer } from "../install.ts"
import { errorMessage } from "../log.ts"
import type { Settings } from "../settings.ts"
import { createHostApi, type PluginContextLike } from "./compat.ts"
import type { StatusPort } from "./executor.ts"
import { HostData } from "./hostdata.ts"
import { VoiceControlRuntime, workerAsrConfig, type RuntimeStatus } from "./runtime.ts"
import type { HudModel } from "./session.ts"
import type { StateSignals } from "./state.ts"

type Context = Plugin.Context

export interface VoiceControlOptions {
  readonly context: Context
  settings(): Settings
  save(patch: Partial<Settings>): Promise<void>
  readonly installer: Installer
  dictationModel(): ModelDef
  dictationActive(): boolean
  /** Installs the dictation engine and model if needed (with its own consent dialogs). */
  ensureDictationInstalled(): Promise<boolean>
  log(level: "info" | "warn" | "error", message: string, extra?: Record<string, unknown>): void
  /** Overrides microphone capture (harnesses feed recorded audio through it). */
  readonly createRecorder?: () => Recorder
}

const SEND_MODES = [
  { value: "balanced", title: "Balanced (recommended)", description: "Shows your request, then sends after a short countdown you can stop" },
  { value: "cautious", title: "Cautious", description: "Never sends until you say “send”" },
  { value: "autonomous", title: "Autonomous", description: "Sends as soon as you finish a clear request" },
] as const

export function setupVoiceControl(opts: VoiceControlOptions): () => void {
  const { context } = opts
  const host = createHostApi(context as unknown as PluginContextLike)
  const hostData = new HostData(context, host)

  // ---------------------------------------------------------------------------------------------
  // Signals only the TUI can see
  // ---------------------------------------------------------------------------------------------
  let footerMounts = 0
  let footerMode: "normal" | "shell" | undefined
  const signals: StateSignals = {
    footerMounted: () => footerMounts > 0,
    footerMode: () => footerMode,
    promptText: () => {
      const editor = context.renderer.currentFocusedEditor as { id?: string; plainText?: string; isDestroyed?: boolean } | null
      if (editor && !editor.isDestroyed && typeof editor.id === "string" && editor.id.startsWith("textarea")) return editor.plainText ?? ""
      // Not focused on the prompt: the host still advertises "stash" only when the prompt holds text.
      return host.isReachable("prompt.stash") ? "\u0000" : undefined
    },
    stagedRevert: (sid) => !!context.data.session.get(sid)?.revert,
    agent: (sid) => (sid ? (context.data.session.get(sid)?.agent as string | undefined) : undefined),
  }

  const status: StatusPort = {
    async describe(topic, sid) {
      switch (topic) {
        case "activity": {
          if (!sid) return "You're on the home screen."
          if (host.pendingPermissions(sid).length) return "It's waiting for your permission."
          if (host.pendingForms(sid).length) return "It's waiting for your answer to a question."
          const children = host.sessionFamily(sid).filter(id => id !== sid && host.sessionStatus(id) === "running").length
          const queued = context.data.session.pending.list(sid).length
          return [host.sessionStatus(sid) === "running" ? "It's working on it." : "It's idle.",
            children ? `Active subagents: ${children}.` : "", queued ? `Queued: ${queued}.` : ""].filter(Boolean).join(" ")
        }
        case "cost":
          return sid ? `This session has cost $${host.sessionCost(sid).toFixed(2)} so far.` : "Open a session first."
        case "usage": {
          const usage = sid ? context.data.session.get(sid)?.tokens : undefined
          return usage ? `Input: ${usage.input} tokens. Output: ${usage.output}. Reasoning: ${usage.reasoning}. Cache reads: ${usage.cache.read}.` : "Session usage is unavailable."
        }
        case "changes": {
          if (!sid) return "Open a session first."
          const messages = context.data.session.message.list(sid)
          const files = new Set<string>()
          for (const message of [...messages].reverse()) {
            if (message.type === "user") break
            if (message.type === "assistant") for (const file of message.snapshot?.files ?? []) files.add(file)
          }
          return files.size ? `${files.size} files reported this turn: ${[...files].slice(0, 8).join(", ")}.` : "No changed files reported this turn."
        }
        case "help":
          return 'Say "Hey OpenCode", then a command like "new session", "switch to opus", "show my sessions", "stop", "read the last reply", or just say what you want done.'
        default:
          return "I can't report that by voice yet."
      }
    },
  }

  const [hud, setHud] = createSignal<HudModel | undefined>()
  const [runtimeStatus, setRuntimeStatus] = createSignal<RuntimeStatus>({ phase: "off" })
  let lastToast = ""

  const runtime = new VoiceControlRuntime({
    host,
    hostData,
    signals,
    installer: opts.installer,
    settings: opts.settings,
    save: opts.save,
    dictationModel: opts.dictationModel,
    dictationActive: opts.dictationActive,
    status,
    createRecorder: opts.createRecorder,
    onHud: (model) => {
      setHud(model)
      // The strip lives in the prompt footer. When a permission or question hides it, important lines go to toasts.
      if (footerMounts === 0) {
        const line = model.confirm?.prompt ?? model.clarify?.question ?? (model.list ? listText(model) : model.message)
        if (line && line !== lastToast) {
          lastToast = line
          context.ui.toast.show({ title: "Voice", message: line, variant: model.tone === "error" ? "error" : model.tone === "warning" ? "warning" : "info", duration: 6000 })
        }
      }
    },
    onStatus: (s) => {
      setRuntimeStatus(s)
      if (s.phase === "error" && s.error) context.ui.toast.show({ title: "Voice control", message: s.error, variant: "error", duration: 8000 })
    },
    onOpenSettings: () => void openMenu(),
    log: opts.log,
  })

  // ---------------------------------------------------------------------------------------------
  // Setup and settings
  // ---------------------------------------------------------------------------------------------
  async function installControl(): Promise<boolean> {
    const pending = runtime.control.pendingBytes()
    if (pending === 0) return true
    if (opts.settings().offline) throw new Error("Offline mode: install the voice control files before enabling the microphone.")
    const ok = await context.ui.dialog.confirm({
      title: "Download the wake word engine?",
      message:
        `Voice control needs two small extra files (${formatBytes(pending)}): the sherpa-onnx library it runs in memory, ` +
        "and a 3.3M-parameter wake word model from the official sherpa-onnx release. Both are verified with SHA-256.\n\n" +
        "Hands-free recognition runs in memory on this computer.",
      label: { confirm: "Download", cancel: "Cancel" },
    })
    if (!ok) return false
    context.ui.toast.show({ message: "Downloading voice control files…", variant: "info", duration: 4000 })
    if (!runtime.control.libInstalled()) await runtime.control.installLib()
    if (!runtime.control.kwsInstalled()) await runtime.control.installKws()
    return true
  }

  async function choosePlanner(): Promise<string | undefined> {
    if (opts.settings().offline) return "off"
    await context.data.location.model.sync(context.location).catch(() => {})
    const models = hostData.models()
    const FAST = /haiku|flash|mini|lite|fast|small|nano|turbo|instant/i
    const picked = await context.ui.dialog.select<string>({
      title: "Planner for free-form commands",
      placeholder: "Search models…",
      current: opts.settings().vcPlannerModel || "off",
      options: [
        { title: "Off: exact phrases only, fully offline", value: "off" },
        { title: "Same as the prompt's model", value: "current" },
        ...models
          .filter((m) => FAST.test(m.name) || FAST.test(m.modelID))
          .map((m) => ({ title: m.name, value: `${m.providerID}/${m.modelID}`, category: "Suggested: fast models", description: m.providerName ?? m.providerID })),
        ...models
          .filter((m) => !(FAST.test(m.name) || FAST.test(m.modelID)))
          .map((m) => ({ title: m.name, value: `${m.providerID}/${m.modelID}`, category: m.providerName ?? m.providerID })),
      ],
    })
    if (picked === undefined) return undefined
    if (picked !== "off") {
      const ok = await context.ui.dialog.confirm({
        title: "Send command transcripts to the planner?",
        message:
          "When a command isn't one of the exact phrases, its transcript and a short summary of the screen (which view is open, the names of " +
          "commands, models and sessions) go to this model so it can pick the right action. Audio never leaves this computer. " +
          "The planner can only choose actions; risky ones still need your spoken confirmation.",
        label: { confirm: "Use it", cancel: "Back" },
      })
      if (!ok) return choosePlanner()
    }
    return picked
  }

  async function setup(): Promise<void> {
    const intro = await context.ui.dialog.confirm({
      title: "Turn on voice control?",
      message:
        "Say “Hey OpenCode” and then what you want: “open a new session”, “switch to the plan agent”, “add tests for the parser”.\n\n" +
        "The microphone stays open. Wake candidates are checked locally. During the follow-up window anyone nearby can issue commands and send prompts. " +
        "Voice cannot identify you. Turn it off with /voice-control or say “Hey OpenCode, microphone off”.",
      label: { confirm: "Continue", cancel: "Not now" },
    })
    if (!intro) return
    if (!workerAsrConfig(opts.dictationModel(), "", 1)) {
      context.ui.toast.show({ variant: "warning", message: "Choose a supported speech model before enabling hands-free control." })
      return
    }
    if (!(await opts.ensureDictationInstalled())) return
    if (!(await installControl())) return

    const mode = await context.ui.dialog.select<Settings["vcSendMode"]>({
      title: "When you ask the agent for something, send it…",
      current: opts.settings().vcSendMode,
      options: SEND_MODES.map((m) => ({ title: m.title, value: m.value, description: m.description })),
    })
    if (mode === undefined) return
    const planner = await choosePlanner()
    if (planner === undefined) return
    const spoken = await context.ui.dialog.select<boolean>({
      title: "Speak replies and questions aloud?",
      current: opts.settings().vcSpokenFeedback,
      options: [
        { title: "No: show them on screen with short sounds", value: false },
        { title: "Yes: use the computer's voice (for when you're not looking)", value: true },
      ],
    })
    if (spoken === undefined) return

    const risky = await context.ui.dialog.select<boolean>({
      title: "Allow high-impact actions such as shell commands?",
      options: [{ title: "Require a fresh spoken confirmation phrase", value: true }, { title: "Disable high-impact voice actions", value: false }],
    })
    if (risky === undefined) return
    await opts.save({ voiceControl: true, vcSendMode: mode, vcPlannerModel: planner, vcSpokenFeedback: spoken, vcAllowHighImpact: risky })
    runtime.settingsChanged()
    const s = await runtime.start()
    if (s.phase !== "on") return
    await testWake()
  }

  async function testWake(): Promise<void> {
    context.ui.toast.show({ title: "Wake test", message: "Say “Hey OpenCode” now. Commands are paused during this test.", variant: "info", duration: 15000 })
    const heard = await runtime.waitForWake(15000)
    if (disposed || runtime.status.phase !== "on") return
    context.ui.toast.show(
      heard
        ? { title: "Voice control", message: "Heard you. Say “Hey OpenCode, help” to hear what you can say.", variant: "success", duration: 6000 }
        : { title: "Voice control", message: "I didn't hear the wake phrase. Check the microphone with /voice-doctor. Voice control stays on.", variant: "warning", duration: 8000 },
    )
  }

  async function openMenu(): Promise<void> {
    if (!opts.settings().voiceControl) return setup()
    for (;;) {
      const s = opts.settings()
      const st = runtime.status
      const onOff = (v: boolean) => (v ? "on" : "off")
      const micLine =
        st.phase === "on" ? "Microphone: listening for “Hey OpenCode”" : st.phase === "follower" ? `Microphone: in use by ${st.ownerLabel ?? "another window"}` : "Microphone: off"
      const picked = await context.ui.dialog.select<string>({
        title: "Voice control",
        options: [
          { title: micLine, value: st.phase === "on" ? "micOff" : st.phase === "follower" ? "takeover" : "micOn", category: "Listening", description: st.phase === "on" ? "turn off" : st.phase === "follower" ? "take it over" : "turn on" },
          { title: `Send mode: ${s.vcSendMode}`, value: "sendMode", category: "Sending" },
          { title: `Countdown: ${(s.vcCountdownMs / 1000).toFixed(0)} s`, value: "countdown", category: "Sending" },
          { title: `Planner: ${s.vcPlannerModel || "not chosen"}`, value: "planner", category: "Understanding" },
          { title: `Follow-up window: ${(s.vcFollowUpMs / 1000).toFixed(0)} s`, value: "followUp", category: "Listening", description: "keep listening without the wake phrase after each reply" },
          { title: `Spoken feedback: ${onOff(s.vcSpokenFeedback)}`, value: "spoken", category: "Feedback" },
          { title: `Task and permission announcements: ${onOff(s.vcAnnouncements)}`, value: "announcements", category: "Feedback" },
          { title: `Speech rate: ${s.vcSpeechRate} words/min`, value: "rate", category: "Feedback" },
          { title: `Shared room: ${onOff(s.vcSharedRoom)}`, value: "sharedRoom", category: "Safety", description: "others can talk here: risky actions are disabled by voice" },
          { title: `Risky actions by voice: ${s.vcAllowHighImpact ? "with a spoken confirmation phrase" : "disabled"}`, value: "highImpact", category: "Safety" },
          { title: `Memory: ${s.vcWakeMemory === "resident" ? "keep the speech model loaded (~1.3 GB, fastest)" : "load the speech model when woken (~200 MB idle)"}`, value: "memory", category: "Performance" },
          { title: "Test the wake phrase", value: "test", category: "Maintenance" },
          { title: "Turn voice control off", value: "disable", category: "Maintenance", description: "dictation keeps working" },
        ],
      })
      if (picked === undefined) return
      switch (picked) {
        case "micOff":
          await runtime.stop()
          break
        case "micOn":
          await runtime.start()
          break
        case "takeover":
          if (!st.ownerLabel) await runtime.start()
          else if (await runtime.requestTakeover()) context.ui.toast.show({ message: "Asked the other window for the microphone.", variant: "info" })
          else context.ui.toast.show({ message: "No other window is using it now. Turn the microphone on instead.", variant: "info" })
          break
        case "sendMode": {
          const v = await context.ui.dialog.select<Settings["vcSendMode"]>({ title: "Send mode", current: s.vcSendMode, options: SEND_MODES.map((m) => ({ ...m })) })
          if (v !== undefined) await opts.save({ vcSendMode: v })
          break
        }
        case "countdown": {
          const v = await context.ui.dialog.select<number>({ title: "Countdown before sending", current: s.vcCountdownMs, options: [2000, 3000, 5000, 8000].map((ms) => ({ title: `${ms / 1000} seconds`, value: ms })) })
          if (v !== undefined) await opts.save({ vcCountdownMs: v })
          break
        }
        case "followUp": {
          const v = await context.ui.dialog.select<number>({ title: "Follow-up window", current: s.vcFollowUpMs, options: [5000, 8000, 12000, 20000].map((ms) => ({ title: `${ms / 1000} seconds`, value: ms })) })
          if (v !== undefined) await opts.save({ vcFollowUpMs: v })
          break
        }
        case "planner": {
          const v = await choosePlanner()
          if (v !== undefined) await opts.save({ vcPlannerModel: v })
          break
        }
        case "rate": {
          const v = await context.ui.dialog.select<number>({ title: "Speech rate", current: s.vcSpeechRate, options: [150, 180, 200, 230, 270].map((w) => ({ title: `${w} words per minute`, value: w })) })
          if (v !== undefined) await opts.save({ vcSpeechRate: v })
          break
        }
        case "spoken":
          await opts.save({ vcSpokenFeedback: !s.vcSpokenFeedback })
          break
        case "announcements":
          await opts.save({ vcAnnouncements: !s.vcAnnouncements })
          break
        case "sharedRoom":
          await opts.save({ vcSharedRoom: !s.vcSharedRoom })
          break
        case "highImpact":
          await opts.save({ vcAllowHighImpact: !s.vcAllowHighImpact })
          break
        case "memory":
          await opts.save({ vcWakeMemory: s.vcWakeMemory === "resident" ? "onWake" : "resident" })
          context.ui.toast.show({ message: "Takes effect the next time the microphone turns on.", variant: "info" })
          break
        case "test":
          if (runtime.status.phase !== "on") await runtime.start()
          if (runtime.status.phase === "on") await testWake()
          return
        case "disable":
          await runtime.stop()
          await opts.save({ voiceControl: false })
          context.ui.toast.show({ message: "Voice control is off. Dictation still works.", variant: "info" })
          return
      }
      runtime.settingsChanged()
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------------------------
  const run = (action: () => Promise<unknown> | unknown) => () => {
    Promise.resolve()
      .then(action)
      .catch((error) => {
        opts.log("error", "voice control command failed", { error: errorMessage(error) })
        context.ui.toast.show({ title: "Voice control", message: errorMessage(error), variant: "error" })
      })
  }
  const micBind = typeof context.options.controlKeybind === "string" ? (context.options.controlKeybind as string) : false
  // Global: a base-mode layer's slash commands aren't offered at the prompt in OpenCode 2.6.4+.
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "voice.control",
        title: "Voice control: set up / settings",
        description: "Hands-free “Hey OpenCode” commands",
        group: "Voice",
        palette: true,
        slash: { name: "voice-control" },
        run: run(openMenu),
      },
      {
        id: "voice.control.mic",
        title: "Voice control: microphone on / off",
        group: "Voice",
        bind: micBind,
        palette: true,
        enabled: () => opts.settings().voiceControl,
        run: run(async () => {
          if (runtime.status.phase === "on") await runtime.stop()
          else if (runtime.status.phase === "follower") await runtime.requestTakeover()
          else await runtime.start()
        }),
      },
    ],
  }))

  // ---------------------------------------------------------------------------------------------
  // Status strip (also tells us whether the native prompt is on screen, and its shell mode)
  // ---------------------------------------------------------------------------------------------
  const glyph = (m: HudModel | undefined): string => {
    if (!m) return ""
    if (m.decoding) return "◐"
    switch (m.attention) {
      case "asleep":
        return m.waking ? "◔" : "◌"
      case "listening":
      case "followUp":
        return "●"
      case "thinking":
      case "acting":
        return "◐"
      case "speaking":
        return "♪"
      case "confirming":
        return "?"
      case "countdown":
        return "⏱"
      case "paused":
        return "⏸"
      default:
        return ""
    }
  }

  /** One short line in the prompt footer. Mounting it is also how we know the native prompt is on screen. */
  function FooterLine(props: { mode: "normal" | "shell" }) {
    footerMounts++
    onCleanup(() => {
      footerMounts--
    })
    createEffect(() => {
      footerMode = props.mode
    })
    const t = context.theme
    const h = hud
    return (
      <Show when={runtimeStatus().phase !== "off"}>
        <Show when={runtimeStatus().phase === "on"} fallback={<text fg={t.text.muted}>{clip(stripStatus(runtimeStatus()), 60)}</text>}>
          <text fg={h()?.attention === "asleep" || !h() ? t.text.muted : t.text.feedback.success.base}>
            {`${glyph(h())} ${h()?.attention === "asleep" || !h() ? "say “Hey OpenCode”" : h()!.attention === "followUp" ? "listening" : h()!.attention}`}
          </text>
        </Show>
      </Show>
    )
  }

  /** Full-width panel under the prompt: what was heard, the reply, and anything waiting on the user. */
  function Panel() {
    const t = context.theme
    const h = hud
    const active = () => {
      const m = h()
      if (!m || runtimeStatus().phase !== "on") return false
      return !!(m.message || m.countdown || m.confirm || m.clarify || m.list || m.draft || m.attachments?.length || (m.heard && m.attention !== "asleep"))
    }
    return (
      <Show when={active()}>
        <box flexDirection="column" paddingLeft={2} paddingRight={2}>
          <box flexDirection="row">
            <Show when={h()?.heard}>
              <text fg={t.text.muted}>{`“${clip(h()!.heard!, 60)}”  `}</text>
            </Show>
            <Show when={h()?.message && !h()?.countdown}>
              <text fg={toneColor(t, h()!.tone)}>{clip(h()!.message!, 110)}</text>
            </Show>
          </box>
          <Show when={h()?.countdown}>
            <text fg={t.text.feedback.info.base}>
              {`${h()!.countdown!.state === "armed" ? `Sending in ${Math.ceil(h()!.countdown!.remainingMs / 1000)}` : "Held"}: “${clip(h()!.countdown!.preview, 90)}”  (say send, wait, edit or cancel)`}
            </text>
          </Show>
          <Show when={h()?.attachments?.length}>
            <text fg={t.text.base}>{`Attached: ${h()?.attachments?.join(", ")} · say “remove attachments” to clear`}</text>
          </Show>
          <Show when={!h()?.countdown && h()?.draft}>
            <text fg={t.text.muted}>{`Draft: “${clip(h()!.draft!, 100)}”  (say send, or cancel)`}</text>
          </Show>
          <Show when={h()?.confirm}>
            <text fg={t.text.feedback.warning.base}>{`${h()!.confirm!.prompt}${h()!.confirm!.phrase ? ` Say “${h()!.confirm!.phrase}”.` : " Say yes or no."}`}</text>
          </Show>
          <Show when={h()?.clarify}>
            <text fg={t.text.feedback.info.base}>{h()!.clarify!.question}</text>
            <For each={h()!.clarify!.options.slice(0, 6)}>{(line) => <text fg={t.text.base}>{`  ${line}`}</text>}</For>
          </Show>
          <Show when={h()?.list}>
            <For each={h()!.list!.rows}>
              {(row) => <text fg={row.current ? t.text.feedback.success.base : t.text.base}>{`  ${row.row}. ${clip(row.label, 60)}${row.detail ? `  · ${clip(row.detail, 40)}` : ""}${row.current ? "  (current)" : ""}`}</text>}
            </For>
            <Show when={h()!.list!.pageCount > 1}>
              <text fg={t.text.faint}>{`  page ${h()!.list!.page + 1} of ${h()!.list!.pageCount}: say “next page”`}</text>
            </Show>
          </Show>
        </box>
      </Show>
    )
  }

  const removeFooter = context.ui.slot({ append: "prompt.footer.status", render: (input) => <FooterLine mode={input.mode} /> })
  // Full-width rows: above the composer in a session, at the bottom of the home screen.
  const removePanelSession = context.ui.slot({ append: "session.composer.top", render: () => <Panel /> })
  const removePanelHome = context.ui.slot({ append: "home.footer", render: () => <Panel /> })

  // Hot reload or a restart with voice control already on: pick up where it was.
  let disposed = false
  const unsubscribe = context.data.listen(({ details }) => {
    if (runtime.status.phase !== "on" || !opts.settings().vcAnnouncements) return
    switch (details.type) {
      case "permission.asked": runtime.notify(details.data.sessionID, "Permission needed. Say read permission."); break
      case "form.created": runtime.notify(details.data.form.sessionID, "Question waiting. Say read question."); break
      case "session.execution.succeeded": runtime.notify(details.data.sessionID, "Task finished."); break
      case "session.execution.interrupted": runtime.notify(details.data.sessionID, "Task interrupted."); break
      case "session.execution.failed": runtime.notify(details.data.sessionID, "Task failed."); break
    }
  })
  const focus = () => runtime.focus(true)
  const blur = () => runtime.focus(false)
  context.renderer.on("focus", focus)
  context.renderer.on("blur", blur)
  if (opts.settings().voiceControl) {
    setTimeout(() => {
      if (!disposed) void runtime.start()
    }, 0)
  }

  return () => {
    disposed = true
    unsubscribe()
    context.renderer.off("focus", focus)
    context.renderer.off("blur", blur)
    removeFooter()
    removePanelSession()
    removePanelHome()
    void runtime.stop()
  }
}

function listText(m: HudModel): string {
  const l = m.list!
  return [m.message ?? "", ...l.rows.map((r) => `${r.row}. ${r.label}`)].filter(Boolean).join("\n")
}

function stripStatus(s: RuntimeStatus): string {
  switch (s.phase) {
    case "starting":
      return "◌ voice control starting…"
    case "follower":
      return `◌ voice control: microphone in use by ${s.ownerLabel ?? "another OpenCode window"}`
    case "error":
      return `✗ voice control: ${clip(s.error ?? "error", 80)}`
    default:
      return ""
  }
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}

function toneColor(t: Context["theme"], tone: HudModel["tone"]) {
  switch (tone) {
    case "success":
      return t.text.feedback.success.base
    case "warning":
      return t.text.feedback.warning.base
    case "error":
      return t.text.feedback.error.base
    default:
      return t.text.base
  }
}
