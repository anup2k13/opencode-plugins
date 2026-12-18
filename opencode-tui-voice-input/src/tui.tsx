/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createSignal, Show } from "solid-js"
import { existsSync } from "node:fs"
import { formatBytes, MODELS, modelBytes, RUNTIME_VERSION, type ModelDef } from "./catalog.ts"
import { findFfmpeg, listFfmpegDevices } from "./audio/ffmpeg.ts"
import { listNativeDevices, nativeAudioAvailable } from "./audio/native.ts"
import { meter } from "./audio/pcm.ts"
import type { InputDevice } from "./audio/recorder.ts"
import { IDLE, VoiceController, type Polisher, type Status } from "./controller.ts"
import { buildPrompt, formatAiChoice, isLocalEndpoint, parseAiChoice, type ModelRef } from "./polish.ts"
import { errorMessage } from "./log.ts"
import { platformKey } from "./platform.ts"
import { resolveSettings, type Settings } from "./settings.ts"
import { setupVoiceControl } from "./control/plugin.tsx"

type Context = Plugin.Context
type Editor = NonNullable<Context["renderer"]["currentFocusedEditor"]>

const DEFAULT_BIND = "<leader>v,f4"

function formatTime(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

function tail(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= max ? flat : `…${flat.slice(flat.length - max + 1)}`
}

export default Plugin.define({
  id: "opencode-tui-voice-input",
  setup(context) {
    // ---------------------------------------------------------------------
    // Settings: defaults < plugin options (cli.json) < choices made in the TUI
    // ---------------------------------------------------------------------
    const [stored, updateStored] = context.storage.store("settings", {
      initial: { overrides: {} as Record<string, unknown> },
    })
    const settings = (): Settings => resolveSettings(context.options, stored.overrides)
    const save = async (patch: Partial<Settings>) => {
      await updateStored((draft) => {
        Object.assign(draft.overrides, patch)
      })
    }

    const [status, setStatus] = createSignal<Status>(IDLE)
    const theme = () => context.theme

    // ---------------------------------------------------------------------
    // Where the transcript goes: the text box that was focused when recording
    // started (usually the prompt), falling back to the current one.
    // ---------------------------------------------------------------------
    const renderer = context.renderer
    let lastEditor: Editor | null = renderer.currentFocusedEditor ?? null
    let target: Editor | null = null
    const onFocusedEditor = (editor: Editor | null) => {
      if (editor) lastEditor = editor
    }
    renderer.on("focused_editor", onFocusedEditor)

    const alive = (editor: Editor | null | undefined): editor is Editor => !!editor && !editor.isDestroyed

    const insert = (text: string): boolean => {
      const editor = [target, renderer.currentFocusedEditor, lastEditor].find(alive)
      if (!editor) return false
      let before = ""
      try {
        before = editor.plainText.slice(0, editor.cursorOffset)
      } catch {
        before = editor.plainText ?? ""
      }
      const spacer = before.length > 0 && !/\s$/.test(before) && !/^[,.;:!?]/.test(text) ? " " : ""
      editor.insertText(spacer + text)
      if (!editor.focused) editor.focus()
      return true
    }

    const shortcut = () => context.keymap.shortcuts("voice.toggle")[0] ?? (context.options.keybind as string | undefined) ?? "ctrl+x v"

    const controller = new VoiceController({
      settings,
      setStatus,
      toast: (message, variant = "info", title, duration) => context.ui.toast.show({ message, variant, title, duration }),
      alert: (title, message) => context.ui.dialog.alert({ title, message }),
      confirmInstall: async (plan, model, describe) => {
        const choice = await context.ui.dialog.select({
          title: "Set up local voice input",
          placeholder: "Choose an option",
          options: [
            {
              title: `Download (${formatBytes(plan.totalBytes)})`,
              value: "download",
              description: "One-time download. Afterwards voice input works fully offline.",
            },
            { title: "Choose a different model…", value: "model", description: `Currently: ${model.name}` },
            { title: "Not now", value: "cancel" },
          ],
          current: "download",
        })
        if (choice === "model") {
          await chooseModel()
          return false
        }
        if (choice !== "download") return false
        return (
          (await context.ui.dialog.confirm({
            title: "Download voice input files?",
            message:
              `${describe}\n\n` +
              "Files are fetched once from PyPI (sherpa-onnx) and Hugging Face (model) and verified with SHA-256. " +
              "Your voice is never uploaded: audio is recorded and transcribed entirely on this computer.",
            label: { confirm: "Download", cancel: "Cancel" },
          })) === true
        )
      },
      captureTarget: () => {
        target = renderer.currentFocusedEditor ?? lastEditor
      },
      insert,
      submit: () => context.keymap.dispatch("prompt.submit"),
      shortcut,
      polisher,
    })

    // ---------------------------------------------------------------------
    // Optional AI cleanup with a model configured in OpenCode
    // ---------------------------------------------------------------------
    type ModelInfo = NonNullable<ReturnType<Context["data"]["location"]["model"]["list"]>>[number]
    type ProviderInfo = NonNullable<ReturnType<Context["data"]["location"]["provider"]["list"]>>[number]
    const location = () => context.location ?? context.data.location.default()

    async function loadModels(): Promise<{ models: ModelInfo[]; providers: Map<string, ProviderInfo> }> {
      await Promise.all([context.data.location.model.sync(location()), context.data.location.provider.sync(location())]).catch(() => {})
      const models = (context.data.location.model.list(location()) ?? []).filter(
        (model) => model.enabled && (model.type === undefined || model.type === "chat") && (model.capabilities?.output ?? ["text"]).includes("text"),
      )
      const providers = new Map((context.data.location.provider.list(location()) ?? []).map((provider) => [provider.id as string, provider]))
      return { models, providers }
    }

    function isLocalModel(model: Pick<ModelInfo, "providerID" | "settings">, providers: Map<string, ProviderInfo>): boolean {
      const provider = providers.get(model.providerID)
      return isLocalEndpoint(model.settings?.baseURL ?? (provider?.settings as Record<string, unknown> | undefined)?.baseURL, model.providerID)
    }

    function modelName(ref: ModelRef): string {
      const found = (context.data.location.model.list(location()) ?? []).find((model) => model.providerID === ref.providerID && model.id === ref.id)
      return found?.name ?? ref.id
    }

    /** What the AI step will use right now, or undefined when it is off / not chosen. */
    function resolveAiModel(): ModelRef | undefined {
      const choice = parseAiChoice(settings().aiModel)
      if (!choice || choice === "off") return undefined
      if (choice === "current") {
        const current = context.ui.model.current()
        return current ? { providerID: current.providerID, id: current.modelID } : undefined
      }
      return choice
    }

    function polisher(): Polisher | undefined {
      const ref = resolveAiModel()
      if (!ref) return undefined
      return {
        label: modelName(ref),
        run: async (text, signal) => {
          const s = settings()
          const prompt = buildPrompt(text, { vocabulary: Object.values(s.replacements), instructions: s.aiInstructions })
          const result = await context.client.experimental.generate.text({ prompt, model: { providerID: ref.providerID, id: ref.id } }, { signal })
          return result.text
        },
      }
    }

    function describeAiChoice(choice = settings().aiModel): string {
      const parsed = parseAiChoice(choice)
      if (!parsed) return "not chosen"
      if (parsed === "off") return "off (offline rules only)"
      if (parsed === "current") return "same as the prompt's model"
      return modelName(parsed)
    }

    /** Lets the user pick the AI cleanup model. Returns false when the picker was dismissed. */
    async function chooseAiModel(opts: { firstRun?: boolean } = {}): Promise<boolean> {
      const { models, providers } = await loadModels()
      const current = context.ui.model.current()
      const promptModel = current ? models.find((model) => model.providerID === current.providerID && model.id === current.modelID) : undefined
      const FAST = /haiku|flash|mini|lite|fast|small|nano|turbo|instant|lightning|air\b/i
      const suggested = models.filter((model) => FAST.test(model.name) || FAST.test(model.id)).slice(0, 12)
      const describe = (model: ModelInfo) =>
        isLocalModel(model, providers) ? "local · stays on this computer" : `cloud · text is sent to ${providers.get(model.providerID)?.name ?? model.providerID}`
      const options = [
        { title: "Off: offline cleanup only", value: "off", description: "Rules on this computer. Nothing is sent anywhere." },
        {
          title: `Same as the prompt's model${promptModel ? ` (now ${promptModel.name})` : ""}`,
          value: "current",
          description: "Follows whatever model you pick in OpenCode",
        },
        ...suggested.map((model) => ({
          title: model.name,
          value: formatAiChoice({ providerID: model.providerID, id: model.id }),
          description: describe(model),
          category: "Suggested: fast models",
        })),
        ...models.filter((model) => !suggested.includes(model)).map((model) => ({
          title: model.name,
          value: formatAiChoice({ providerID: model.providerID, id: model.id }),
          description: describe(model),
          footer: model.providerID,
          category: providers.get(model.providerID)?.name ?? model.providerID,
        })),
      ]
      const picked = await context.ui.dialog.select<string>({
        title: opts.firstRun ? "Clean up dictation with AI? (change later with /voice-ai)" : "AI cleanup model for dictation",
        placeholder: "Search models…",
        current: settings().aiModel || "off",
        options,
      })
      if (picked === undefined) return false
      const parsed = parseAiChoice(picked)
      if (parsed && parsed !== "off") {
        const ref = parsed === "current" ? (current ? { providerID: current.providerID, id: current.modelID } : undefined) : parsed
        const model = ref ? models.find((m) => m.providerID === ref.providerID && m.id === ref.id) : undefined
        const local = model ? isLocalModel(model, providers) : false
        if (!local) {
          const ok = await context.ui.dialog.confirm({
            title: "Send dictated text to an AI model?",
            message:
              (parsed === "current"
                ? "Your transcript text will be sent to whichever model is selected in the prompt."
                : `Your transcript text will be sent to ${model?.name ?? picked} (${providers.get(ref!.providerID)?.name ?? ref!.providerID}) to be rewritten.`) +
              "\n\nYour audio never leaves this computer: speech is still recognised locally. Only the text goes out, the same text you would send when you press Enter. If the AI is slow or fails, the offline cleanup is used instead.",
            label: { confirm: "Use it", cancel: "Back" },
          })
          if (!ok) return chooseAiModel(opts)
        }
      }
      await save({ aiModel: picked })
      context.ui.toast.show({ message: `AI cleanup: ${describeAiChoice(picked)}. Change it with /voice-ai.`, variant: "success", duration: 4000 })
      return true
    }

    // ---------------------------------------------------------------------
    // Dialogs
    // ---------------------------------------------------------------------
    async function chooseModel() {
      const current = settings()
      const installed = (model: ModelDef) => controller.installer.modelInstalled(model, current.modelDir || undefined)
      const picked = await context.ui.dialog.select<string>({
        title: "Voice model",
        current: current.model,
        options: MODELS.map((model) => ({
          title: `${model.name}${model.recommended ? "  (recommended)" : ""}`,
          value: model.id,
          description: `${model.languages} · ${model.speed} · ${formatBytes(modelBytes(model))}`,
          footer: installed(model) ? "installed" : "download",
          category: installed(model) ? "Installed" : "Available",
        })),
      })
      if (!picked) return
      const model = MODELS.find((candidate) => candidate.id === picked)!
      await save({ model: model.id, language: model.languageOptions.length ? current.language : "auto" })
      if (!installed(model)) {
        const ok = await controller.ensureInstalled(model)
        if (!ok) return
      } else {
        context.ui.toast.show({ message: `Using ${model.name}`, variant: "success" })
      }
    }

    function listDevices(): InputDevice[] {
      const current = settings()
      if (current.recorder !== "ffmpeg" && nativeAudioAvailable()) {
        try {
          return listNativeDevices()
        } catch (error) {
          controller.log.warn("listing native devices failed", { error: errorMessage(error) })
        }
      }
      const ffmpeg = findFfmpeg(current.ffmpegPath || undefined)
      return ffmpeg ? listFfmpegDevices(ffmpeg) : []
    }

    async function chooseMicrophone() {
      const devices = listDevices()
      const current = settings().device
      const picked = await context.ui.dialog.select<string>({
        title: "Microphone",
        current,
        options: [
          { title: "System default", value: "", description: "Follows your OS sound settings" },
          ...devices.map((device) => ({
            title: device.name,
            value: device.id,
            description: device.isDefault ? "current system default" : undefined,
          })),
        ],
      })
      if (picked === undefined) return
      await save({ device: picked })
      context.ui.toast.show({ message: `Microphone: ${picked ? devices.find((d) => d.id === picked)?.name ?? picked : "system default"}`, variant: "success" })
    }

    async function chooseLanguage() {
      const model = controller.currentModel()
      if (model.languageOptions.length === 0) {
        await context.ui.dialog.alert({
          title: "Language",
          message: `${model.name} detects the language automatically (${model.languages}). Pick a Whisper or SenseVoice model to pin a specific language.`,
        })
        return
      }
      const picked = await context.ui.dialog.select<string>({
        title: `Language for ${model.name}`,
        current: settings().language,
        options: model.languageOptions.map((option) => ({ title: option.name, value: option.code, description: option.code })),
      })
      if (picked === undefined) return
      await save({ language: picked })
    }

    async function editVocabulary() {
      for (;;) {
        const replacements = settings().replacements
        const entries = Object.entries(replacements)
        const picked = await context.ui.dialog.select<string>({
          title: "Vocabulary: fix words the model mishears",
          placeholder: "Type to filter",
          options: [
            { title: "Add a word or phrase…", value: "\u0000add", description: "e.g. heard “use off” → write “useAuth”" },
            ...entries.map(([phrase, replacement]) => ({
              title: `${phrase}  →  ${replacement}`,
              value: phrase,
              category: "Replacements",
              description: "enter to edit · ctrl+d to delete",
            })),
          ],
          actions: [
            {
              bind: "ctrl+d",
              title: "Delete",
              onTrigger: (phrase: string) => {
                if (phrase === "\u0000add") return
                void updateStored((draft) => {
                  const current = { ...((draft.overrides.replacements as Record<string, string>) ?? {}) }
                  current[phrase] = ""
                  draft.overrides.replacements = current
                }).then(() => {
                  context.ui.dialog.clear()
                  void editVocabulary()
                })
              },
            },
          ],
        })
        if (picked === undefined) return
        const existing = picked === "\u0000add" ? undefined : picked
        const heard = existing
          ? existing
          : await context.ui.dialog.prompt({
              title: "What does the model write?",
              description: "The misheard spelling, e.g. “use off”. Matching ignores case, spaces and hyphens.",
              placeholder: "use off",
            })
        if (!heard?.trim()) continue
        const replacement = await context.ui.dialog.prompt({
          title: `Replace “${heard.trim()}” with`,
          placeholder: "useAuth",
          value: existing ? replacements[existing] : undefined,
        })
        if (replacement === undefined) continue
        await updateStored((draft) => {
          const current = { ...((draft.overrides.replacements as Record<string, string>) ?? {}) }
          current[heard.trim()] = replacement
          draft.overrides.replacements = current
        })
      }
    }

    async function showHistory() {
      if (controller.history.length === 0) {
        context.ui.toast.show({ message: "No dictations yet in this session.", variant: "info" })
        return
      }
      const picked = await context.ui.dialog.select<string>({
        title: "Recent dictations (kept in memory only)",
        options: controller.history.map((entry, index) => ({
          title: tail(entry.text, 80),
          value: String(index),
          description: new Date(entry.at).toLocaleTimeString(),
        })),
      })
      if (picked === undefined) return
      const entry = controller.history[Number(picked)]
      if (entry && !insert(entry.text)) context.ui.toast.show({ message: "Focus the prompt first.", variant: "warning" })
    }

    async function doctor() {
      const current = settings()
      const model = controller.currentModel()
      const lines: string[] = []
      const ok = (good: boolean) => (good ? "✓" : "✗")
      lines.push(`Platform: ${process.platform}-${process.arch} ${platformKey() ? "" : "(no prebuilt engine)"}`)
      lines.push(`OpenCode ${context.app.version}`)
      lines.push(`Data folder: ${current.dataDir}`)
      const runtime = controller.installer.runtimeInstalled(current.recognizerPath || undefined)
      lines.push(`${ok(runtime)} Speech engine sherpa-onnx ${RUNTIME_VERSION}: ${controller.installer.recognizerPath(current.recognizerPath || undefined)}`)
      const hasModel = controller.installer.modelInstalled(model, current.modelDir || undefined)
      lines.push(`${ok(hasModel)} Model ${model.name} (${model.id})`)
      lines.push(`${ok(nativeAudioAvailable())} Built-in microphone capture`)
      const ffmpeg = findFfmpeg(current.ffmpegPath || undefined)
      lines.push(`${ffmpeg ? "✓" : "–"} ffmpeg fallback: ${ffmpeg ?? "not found (optional)"}`)
      try {
        const devices = listDevices()
        const chosen = current.device ? devices.find((device) => device.id === current.device)?.name ?? `${current.device} (not connected)` : `system default${devices.find((d) => d.isDefault) ? ` → ${devices.find((d) => d.isDefault)!.name}` : ""}`
        lines.push(`Microphones: ${devices.length} found · using ${chosen}`)
      } catch (error) {
        lines.push(`✗ Listing microphones failed: ${errorMessage(error)}`)
      }
      if (runtime && hasModel) {
        try {
          const ms = await controller.selfTest(model)
          lines.push(`✓ Engine self-test passed (${ms} ms incl. model load)`)
        } catch (error) {
          lines.push(`✗ Engine self-test failed: ${errorMessage(error)}`)
        }
      }
      lines.push(`Offline mode: ${current.offline ? "on (no downloads)" : "off (downloads only when you confirm)"}`)
      lines.push(`Disk used: ${formatBytes(await controller.installer.diskUsage())}`)
      lines.push(`Log: ${controller.log.path}`)
      lines.push("Privacy: audio and transcripts never leave this computer.")
      await context.ui.dialog.alert({ title: "Voice input diagnostics", message: lines.join("\n") })
    }

    async function removeModels() {
      const installed = MODELS.filter((model) => controller.installer.modelInstalled(model))
      if (installed.length === 0) {
        context.ui.toast.show({ message: "No downloaded models.", variant: "info" })
        return
      }
      const picked = await context.ui.dialog.select<string>({
        title: "Delete a downloaded model",
        options: installed.map((model) => ({ title: model.name, value: model.id, description: formatBytes(modelBytes(model)) })),
      })
      if (!picked) return
      await controller.installer.removeModel(picked)
      context.ui.toast.show({ message: "Model deleted.", variant: "success" })
    }

    async function openSettings() {
      for (;;) {
        const s = settings()
        const model = controller.currentModel()
        const onOff = (value: boolean) => (value ? "on" : "off")
        const picked = await context.ui.dialog.select<string>({
          title: "Voice input settings",
          options: [
            { title: `Model: ${model.name}`, value: "model", category: "Recognition", description: model.languages },
            { title: `Language: ${s.language}`, value: "language", category: "Recognition" },
            { title: `Vocabulary fixes: ${Object.keys(s.replacements).length}`, value: "vocab", category: "Recognition" },
            { title: `AI cleanup: ${describeAiChoice(s.aiModel)}`, value: "ai", category: "Recognition", description: "rewrite dictations with an OpenCode model" },
            {
              title: `Clean up my speech: ${s.cleanup}`,
              value: "cleanup",
              category: "Recognition",
              description: s.cleanup === "full" ? "fillers, repeats, false starts, self-corrections" : s.cleanup === "light" ? "only um/uh, stutters, repeated words" : "verbatim",
            },
            { title: `Spoken commands (“new line”, “send it”): ${onOff(s.voiceCommands)}`, value: "voiceCommands", category: "Recognition" },
            { title: `Microphone: ${s.device || "system default"}`, value: "mic", category: "Recording" },
            { title: `Live preview while talking: ${onOff(s.livePreview)}`, value: "livePreview", category: "Recording" },
            { title: `Sounds: ${onOff(s.sounds)}`, value: "sounds", category: "Recording" },
            { title: `Stop automatically when I pause: ${onOff(s.autoStop)}`, value: "autoStop", category: "Recording", description: "then press Enter to send" },
            { title: `Pause length before stopping: ${(s.silenceStopMs / 1000).toFixed(1)}s`, value: "silence", category: "Recording" },
            { title: `Auto-send after dictation: ${onOff(s.autoSubmit)}`, value: "autoSubmit", category: "Sending", description: `when ≥ ${s.autoSubmitMinWords} words` },
            { title: "Run diagnostics", value: "doctor", category: "Maintenance" },
            { title: "Delete a downloaded model…", value: "remove", category: "Maintenance" },
          ],
        })
        if (picked === undefined) return
        switch (picked) {
          case "model":
            await chooseModel()
            break
          case "language":
            await chooseLanguage()
            break
          case "vocab":
            await editVocabulary()
            break
          case "mic":
            await chooseMicrophone()
            break
          case "ai":
            await chooseAiModel()
            break
          case "cleanup": {
            const value = await context.ui.dialog.select<Settings["cleanup"]>({
              title: "Clean up my speech",
              current: s.cleanup,
              options: [
                {
                  title: "Full (recommended)",
                  value: "full",
                  description: "Drops um/uh, “you know”, “like”, repeats and false starts; applies “sorry, I mean…” corrections",
                },
                { title: "Light", value: "light", description: "Only um/uh, stutters and repeated words" },
                { title: "Off", value: "off", description: "Exactly what the speech model heard" },
              ],
            })
            if (value !== undefined) await save({ cleanup: value })
            break
          }
          case "silence": {
            const value = await context.ui.dialog.select<number>({
              title: "Stop recording after a pause of",
              current: s.silenceStopMs,
              options: [1000, 1500, 1800, 2500, 3500, 5000].map((ms) => ({ title: `${(ms / 1000).toFixed(1)} seconds`, value: ms })),
            })
            if (value !== undefined) await save({ silenceStopMs: value })
            break
          }
          case "doctor":
            await doctor()
            return
          case "remove":
            await removeModels()
            break
          case "autoStop":
          case "voiceCommands":
          case "livePreview":
          case "sounds":
          case "autoSubmit":
            await save({ [picked]: !s[picked] } as Partial<Settings>)
            break
        }
      }
    }

    // ---------------------------------------------------------------------
    // Commands and shortcuts
    // ---------------------------------------------------------------------
    const run = (action: () => Promise<unknown> | unknown) => () => {
      Promise.resolve()
        .then(action)
        .catch((error) => {
          controller.log.error("command failed", { error: errorMessage(error) })
          context.ui.toast.show({ title: "Voice input", message: errorMessage(error), variant: "error" })
        })
    }
    const bind = typeof context.options.keybind === "string" ? (context.options.keybind as string) : DEFAULT_BIND

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "voice.toggle",
          title: "Voice input: start / stop dictation",
          description: "Speak, press again to insert the transcript into the prompt",
          group: "Voice",
          bind,
          palette: true,
          suggested: true,
          slash: { name: "voice", aliases: ["dictate", "mic"] },
          run: run(async () => {
            // First use: ask once which model (if any) should tidy dictations.
            if (controller.phase === "idle" && settings().aiModel === "") {
              const chose = await chooseAiModel({ firstRun: true })
              if (!chose) {
                await save({ aiModel: "off" })
                context.ui.toast.show({ message: "AI cleanup is off. Turn it on any time with /voice-ai.", variant: "info", duration: 4000 })
              }
            }
            await controller.toggle(settings().autoStop ? "handsfree" : "toggle")
          }),
        },
      ],
    }))

    // Global like voice.toggle: without a mode the layer is "base" only, and OpenCode 2.6.4+ doesn't offer base-mode
    // slash commands at the prompt.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "voice.handsfree",
          title: "Voice input: hands-free (stops when you pause)",
          group: "Voice",
          bind: typeof context.options.handsFreeKeybind === "string" ? (context.options.handsFreeKeybind as string) : false,
          palette: true,
          slash: { name: "voice-handsfree" },
          run: run(() => controller.toggle("handsfree")),
        },
        {
          id: "voice.send",
          title: "Voice input: dictate and send",
          group: "Voice",
          bind: typeof context.options.sendKeybind === "string" ? (context.options.sendKeybind as string) : false,
          palette: true,
          slash: { name: "voice-send" },
          run: run(() => controller.toggle("toggle", true)),
        },
        { id: "voice.settings", title: "Voice input: settings", group: "Voice", palette: true, slash: { name: "voice-settings" }, run: run(openSettings) },
        { id: "voice.model", title: "Voice input: choose speech model", group: "Voice", palette: true, slash: { name: "voice-model" }, run: run(chooseModel) },
        {
          id: "voice.ai",
          title: "Voice input: AI cleanup model",
          description: "Pick an OpenCode model to rewrite dictations into clean sentences, or turn it off",
          group: "Voice",
          palette: true,
          slash: { name: "voice-ai" },
          run: run(() => chooseAiModel()),
        },
        { id: "voice.microphone", title: "Voice input: choose microphone", group: "Voice", palette: true, slash: { name: "voice-mic" }, run: run(chooseMicrophone) },
        { id: "voice.language", title: "Voice input: language", group: "Voice", palette: true, slash: { name: "voice-language" }, run: run(chooseLanguage) },
        { id: "voice.vocabulary", title: "Voice input: vocabulary fixes", group: "Voice", palette: true, slash: { name: "voice-vocab" }, run: run(editVocabulary) },
        { id: "voice.history", title: "Voice input: re-insert a recent dictation", group: "Voice", palette: true, slash: { name: "voice-history" }, run: run(showHistory) },
        { id: "voice.doctor", title: "Voice input: diagnostics", group: "Voice", palette: true, slash: { name: "voice-doctor" }, run: run(doctor) },
        {
          id: "voice.setup",
          title: "Voice input: download engine & model",
          group: "Voice",
          palette: true,
          slash: { name: "voice-setup" },
          run: run(async () => {
            if (await controller.ensureInstalled()) context.ui.toast.show({ message: `Voice input is ready. Press ${shortcut()} to talk.`, variant: "success" })
          }),
        },
      ],
    }))

    // While recording: Enter sends, Esc cancels. Inactive otherwise, so normal keys are untouched.
    context.keymap.layer(() => ({
      mode: "global",
      priority: 1000,
      enabled: () => status().phase !== "idle",
      commands: [
        {
          bind: "escape",
          title: "Cancel voice input",
          group: "Voice",
          run: () => {
            controller.cancel()
          },
        },
        {
          // Recording: stop now and send. Transcribing: send as soon as the text lands
          // (otherwise Enter would submit the prompt before the dictation is in it).
          bind: "return",
          title: "Send dictation",
          group: "Voice",
          enabled: () => status().phase === "recording" || status().phase === "transcribing",
          run: () => {
            controller.requestSubmit()
          },
        },
      ],
    }))

    // ---------------------------------------------------------------------
    // Status line under the prompt
    // ---------------------------------------------------------------------
    function VoiceStatus() {
      const t = theme()
      const s = status
      const percent = () => {
        const progress = s().progress
        return progress && progress.total > 0 ? Math.floor((progress.received / progress.total) * 100) : 0
      }
      return (
        <Show when={s().phase !== "idle"}>
          <box flexDirection="row">
            <Show when={s().phase === "installing"}>
              <text fg={t.text.feedback.info.base}>
                {`⇣ ${s().progress?.label ?? "Downloading"} ${percent()}%${s().progress?.total ? ` of ${formatBytes(s().progress!.total)}` : ""}  `}
              </text>
              <text fg={t.text.muted}>esc cancel</text>
            </Show>
            <Show when={s().phase === "starting"}>
              <text fg={t.text.muted}>◌ opening microphone…</text>
            </Show>
            <Show when={s().phase === "recording"}>
              <text fg={t.text.feedback.error.base}>{Math.floor(s().elapsedMs / 500) % 2 === 0 ? "● " : "○ "}</text>
              <text fg={t.text.base}>{`${formatTime(s().elapsedMs)} `}</text>
              <text fg={s().heardSpeech ? t.text.feedback.success.base : t.text.muted}>{`${meter(s().levels).padEnd(10, "▁")} `}</text>
              <Show when={s().preview}>
                <text fg={t.text.muted}>{`“${tail(s().preview, 48)}” `}</text>
              </Show>
              <text fg={t.text.faint}>
                {s().mode === "handsfree"
                  ? `stops when you pause · ${shortcut()} stop now · enter send · esc cancel`
                  : `${shortcut()} ${s().submitAfter ? "send" : "insert"} · enter send · esc cancel`}
              </text>
            </Show>
            <Show when={s().phase === "transcribing"}>
              <text fg={t.text.feedback.warning.base}>{s().polishing ? `✦ tidying with ${s().polishing}… ` : "◐ transcribing locally… "}</text>
              <Show when={s().preview}>
                <text fg={t.text.muted}>{`“${tail(s().preview, 48)}” `}</text>
              </Show>
              <text fg={t.text.faint}>
                {`${s().submitAfter ? "will send when ready" : "enter send when ready"} · esc ${s().polishing ? "skip AI" : "cancel"}`}
              </text>
            </Show>
          </box>
        </Show>
      )
    }

    const removeSlot = context.ui.slot({ append: "prompt.footer.status", render: () => <VoiceStatus /> })

    // Hands-free voice control ("Hey OpenCode"). Inert until turned on with /voice-control.
    const disposeVoiceControl = setupVoiceControl({
      context,
      settings,
      save,
      installer: controller.installer,
      dictationModel: () => controller.currentModel(),
      dictationActive: () => controller.phase !== "idle",
      ensureDictationInstalled: () => controller.ensureInstalled(),
      log: (level, message, extra) => controller.log[level](message, extra),
    })

    controller.log.info("plugin loaded", {
      version: context.app.version,
      platform: `${process.platform}-${process.arch}`,
      nativeAudio: nativeAudioAvailable(),
      runtime: existsSync(controller.installer.recognizerPath(settings().recognizerPath || undefined)),
    })

    return () => {
      controller.cancel()
      disposeVoiceControl()
      removeSlot()
      renderer.off("focused_editor", onFocusedEditor)
    }
  },
})
