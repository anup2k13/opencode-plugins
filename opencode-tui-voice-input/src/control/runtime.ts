/**
 * Assembles voice control from its parts and owns their lifetimes:
 *
 *   owner lock ─▶ wake/ASR worker ─▶ capture pipeline ─▶ VoiceSession ─▶ host
 *                                       ▲                      │
 *                                       └── mute gate ◀── TTS / earcons
 *
 * One OpenCode window owns the microphone at a time (OS-enforced lock). Everything here is torn down by `stop()`,
 * which the plugin calls on disable, on dispose and on hot reload, so nothing keeps listening after the plugin
 * is gone.
 */
import path from "node:path"
import { findFfmpeg, FfmpegRecorder } from "../audio/ffmpeg.ts"
import { NativeRecorder, nativeAudioAvailable } from "../audio/native.ts"
import type { Recorder } from "../audio/recorder.ts"
import type { ModelDef } from "../catalog.ts"
import type { Installer } from "../install.ts"
import { errorMessage } from "../log.ts"
import type { Settings } from "../settings.ts"
import { systemClock } from "./attention.ts"
import { WorkerEngine, type SpeechEngine } from "./audio/engine.ts"
import { VoicePipeline } from "./audio/pipeline.ts"
import type { AsrConfig } from "./audio/protocol.ts"
import type { HostApi, ModelRef } from "./compat.ts"
import type { HostData } from "./hostdata.ts"
import { ControlInstaller } from "./install.ts"
import { normalizeUtterance } from "./normalize.ts"
import { VoiceOwnerBroker, type OwnerBrokerEvent } from "./owner.ts"
import { createSpeaker, MuteGate, playEarcon, type Speaker } from "./speech.ts"
import { StateTracker, type StateSignals } from "./state.ts"
import { VoiceSession, type HudModel, type VoiceControlSettings } from "./session.ts"
import type { StatusPort } from "./executor.ts"
import type { Clock } from "./types.ts"
import { VoiceLists } from "./voicelist.ts"

export type RuntimePhase = "off" | "starting" | "on" | "follower" | "error"

export interface RuntimeStatus {
  readonly phase: RuntimePhase
  /** Owner window label when another window has the microphone. */
  readonly ownerLabel?: string
  readonly error?: string
}

export interface RuntimeDeps {
  readonly host: HostApi
  readonly hostData: HostData
  readonly signals: StateSignals
  readonly installer: Installer
  settings(): Settings
  /** The dictation model (also the command recogniser). */
  dictationModel(): ModelDef
  /** True while push-to-talk dictation is recording: voice control ignores the mic meanwhile. */
  dictationActive(): boolean
  readonly status: StatusPort
  onHud(model: HudModel): void
  onStatus(status: RuntimeStatus): void
  onOpenSettings(): void
  save?(patch: Partial<Settings>): Promise<void>
  log(level: "info" | "warn" | "error", message: string, extra?: Record<string, unknown>): void
  readonly clock?: Clock
  /** Overrides microphone capture (tests and harnesses feed recorded audio through it). */
  readonly createRecorder?: () => Recorder
  /** Overrides the speech worker (tests). */
  readonly createEngine?: () => SpeechEngine
  /** Distinguishes this window to the user in "another window has the microphone". */
  readonly label?: string
}

/** Which in-memory recogniser config the worker can run for a dictation model, if any. */
export function workerAsrConfig(model: ModelDef, dir: string, threads: number): AsrConfig | undefined {
  const file = (name: string) => path.join(dir, name)
  const has = (name: string) => model.files.some((f) => f.name === name)
  if (model.kind === "whisper") {
    const encoder = model.files.find(f => f.name.endsWith("-encoder.int8.onnx"))?.name
    const decoder = model.files.find(f => f.name.endsWith("-decoder.int8.onnx"))?.name
    const tokens = model.files.find(f => f.name.endsWith("-tokens.txt"))?.name
    if (encoder && decoder && tokens) return { kind: model.kind, encoder: file(encoder), decoder: file(decoder), tokens: file(tokens), threads }
  }
  if (model.kind === "sense_voice" && has("model.int8.onnx") && has("tokens.txt")) {
    return { kind: model.kind, model: file("model.int8.onnx"), tokens: file("tokens.txt"), threads }
  }
  if (model.kind === "nemo_transducer") {
    const pick = (prefix: string) => model.files.find((f) => f.name.startsWith(prefix))?.name
    const encoder = pick("encoder")
    const decoder = pick("decoder")
    const joiner = pick("joiner")
    if (encoder && decoder && joiner && has("tokens.txt")) {
      return { kind: "nemo_transducer", encoder: file(encoder), decoder: file(decoder), joiner: file(joiner), tokens: file("tokens.txt"), threads }
    }
  }
  if (model.kind === "moonshine") {
    const encoder = model.files.find((f) => f.name.startsWith("encoder"))?.name
    const merged = model.files.find((f) => f.name.includes("merged"))?.name
    if (encoder && merged && has("tokens.txt")) return { kind: "moonshine", encoder: file(encoder), mergedDecoder: file(merged), tokens: file("tokens.txt"), threads }
  }
  return undefined
}

export function controlSettings(s: Settings): VoiceControlSettings {
  const customPhrases = Object.fromEntries(Object.entries(s.vcCustomPhrases).map(([phrase, target]) => [normalizeUtterance(phrase).text, target]))
  return {
    sendMode: s.vcSendMode,
    countdownMs: s.vcCountdownMs,
    sharedRoom: s.vcSharedRoom,
    allowHighImpact: s.vcAllowHighImpact,
    mediumConfirmMs: 6000,
    highConfirmMs: 10000,
    spokenFeedback: s.vcSpokenFeedback,
    plannerEnabled: !s.offline && s.vcPlannerModel !== "" && s.vcPlannerModel !== "off",
    plannerDeadlineMs: s.vcPlannerDeadlineMs,
    customPhrases,
  }
}

export class VoiceControlRuntime {
  readonly control: ControlInstaller
  private broker: VoiceOwnerBroker | undefined
  private engine: SpeechEngine | undefined
  private pipeline: VoicePipeline | undefined
  private session: VoiceSession | undefined
  private tracker: VoiceSessionTracker | undefined
  private speaker: Speaker | undefined
  private gate: MuteGate | undefined
  private poll: ReturnType<typeof setInterval> | undefined
  private dictationRelease: (() => void) | undefined
  private statusValue: RuntimeStatus = { phase: "off" }
  private wakeWaiters: Array<(ok: boolean) => void> = []
  private readonly clock: Clock
  private readonly label: string
  private generation = 0
  private focused = true
  private notification?: { id: string; message: string }

  notify(id: string, message: string): void {
    if (this.session && this.focused && !this.deps.dictationActive()) this.notification = { id, message }
  }

  focus(on: boolean): void {
    this.focused = on
    this.tick()
  }

  constructor(private readonly deps: RuntimeDeps) {
    this.control = new ControlInstaller(deps.installer)
    this.clock = deps.clock ?? systemClock
    this.label = deps.label ?? `${path.basename(process.cwd())} · pid ${process.pid}`
  }

  get status(): RuntimeStatus {
    return this.statusValue
  }

  /** Everything voice control needs is on disk. */
  ready(): { ok: true } | { ok: false; missing: string[] } {
    const missing: string[] = []
    const model = this.deps.dictationModel()
    const s = this.deps.settings()
    if (!this.deps.installer.runtimeInstalled(s.recognizerPath || undefined)) missing.push("speech engine")
    if (!this.deps.installer.modelInstalled(model, s.modelDir || undefined)) missing.push(`speech model (${model.name})`)
    if (!this.control.libInstalled()) missing.push("voice control engine")
    if (!this.control.kwsInstalled()) missing.push("wake word model")
    return missing.length ? { ok: false, missing } : { ok: true }
  }

  /** Takes the microphone lock and starts listening for the wake phrase. */
  async start(): Promise<RuntimeStatus> {
    if (this.statusValue.phase === "on" || this.statusValue.phase === "starting") return this.statusValue
    const ready = this.ready()
    if (!ready.ok) return this.setStatus({ phase: "error", error: `Missing: ${ready.missing.join(", ")}. Run /voice-control to set up.` })
    this.setStatus({ phase: "starting" })
    const generation = ++this.generation
    try {
      this.broker ??= new VoiceOwnerBroker({ baseDir: this.deps.installer.dataDir, onEvent: (e) => this.onOwnerEvent(e) })
      const lock = await this.broker.acquire(this.label)
      if (generation !== this.generation) return this.statusValue
      if (!lock.acquired) return this.setStatus({ phase: "follower", ownerLabel: lock.owner?.label })
      await this.startAudio()
      if (generation !== this.generation) return this.statusValue
      return this.setStatus({ phase: "on" })
    } catch (error) {
      if (generation !== this.generation) return this.statusValue
      await this.stopAudio()
      await this.broker?.release().catch(() => {})
      this.deps.log("error", "voice control failed to start", { error: errorMessage(error) })
      return this.setStatus({ phase: "error", error: errorMessage(error) })
    }
  }

  /** Releases the microphone and the lock. Pending countdowns expire unsent (the draft is kept on screen). */
  async stop(): Promise<void> {
    this.generation++
    await this.stopAudio()
    await this.broker?.release().catch(() => {})
    this.setStatus({ phase: "off" })
  }

  /** Asks the window that owns the microphone to hand it over. */
  async requestTakeover(): Promise<boolean> {
    if (!this.broker) {
      this.broker = new VoiceOwnerBroker({ baseDir: this.deps.installer.dataDir, onEvent: (e) => this.onOwnerEvent(e) })
      await this.broker.watch(this.label)
    }
    return this.broker.requestHandoff()
  }

  /** Resolves true when the wake phrase is heard (and verified) within `ms`. Used by the setup test. */
  waitForWake(ms: number): Promise<boolean> {
    if (!this.pipeline || !this.session || this.status.phase !== "on" || this.wakeWaiters.length) return Promise.resolve(false)
    this.session.attention.send({ type: "sleep" })
    this.pipeline.discardCapture()
    return new Promise((resolve) => {
      const timer = this.clock.setTimeout(() => finish(false), ms)
      const finish = (ok: boolean) => {
        this.clock.clearTimeout(timer)
        this.wakeWaiters = this.wakeWaiters.filter((w) => w !== finish)
        this.pipeline?.discardCapture()
        this.session?.onWakeRejected()
        resolve(ok)
      }
      this.wakeWaiters.push(finish)
    })
  }

  /** Settings changed: some take effect live, the rest on the next start. */
  settingsChanged(): void {
    this.session?.attention.setFollowUpMs(this.deps.settings().vcFollowUpMs)
    this.speaker?.stop()
    this.speaker = createSpeaker({ rate: this.deps.settings().vcSpeechRate })
  }

  // ---------------------------------------------------------------------------------------------

  private async startAudio(): Promise<void> {
    const generation = this.generation
    const failed = (error: string) => {
      if (generation !== this.generation) return
      void this.stop().then(() => {
        if (this.generation === generation + 1) this.setStatus({ phase: "error", error })
      })
    }
    const s = this.deps.settings()
    const model = this.deps.dictationModel()
    const modelDir = this.deps.installer.modelDir(model.id, s.modelDir || undefined)
    const lib = this.control.controlLibPath()
    if (!lib) throw new Error("Voice control has no engine for this platform.")
    const threads = Math.max(1, Math.min(4, s.threads))
    const asr = workerAsrConfig(model, modelDir, threads)
    if (!asr) throw new Error("This speech model has no in-memory recognizer. Choose a supported model first.")
    const engine = this.deps.createEngine
      ? this.deps.createEngine()
      : new WorkerEngine({
          lib,
          kws: this.control.kwsConfig(),
          asr,
          log: (message, extra) => this.deps.log("info", message, extra),
        })
    engine.onFatal = (message) => {
      this.deps.log("error", "voice engine stopped", { message })
      failed(message)
    }
    this.engine = engine

    const native = s.recorder !== "ffmpeg" && nativeAudioAvailable()
    const createRecorder = (): Recorder => {
      if (this.deps.createRecorder) return this.deps.createRecorder()
      if (native) return new NativeRecorder(s.device || undefined, true)
      if (s.recorder === "native") throw new Error("Native audio capture is unavailable.")
      const ffmpeg = findFfmpeg(s.ffmpegPath || undefined)
      if (!ffmpeg) throw new Error("No microphone capture available: OpenCode's built-in capture is missing and ffmpeg wasn't found.")
      return new FfmpegRecorder(ffmpeg, s.device || undefined)
    }

    const lists = new VoiceLists(this.deps.hostData)
    const tracker = new StateTracker(this.deps.host, this.deps.signals)
    this.speaker = createSpeaker({ rate: s.vcSpeechRate })

    let pipelineRef: VoicePipeline | undefined
    const gate = new MuteGate((muted) => pipelineRef?.setMuted(muted), this.clock, 150)
    this.gate = gate
    let speakRelease: (() => void) | undefined

    const session = new VoiceSession({
      clock: this.clock,
      followUpMs: s.vcFollowUpMs,
      state: () => tracker.read(),
      catalog: () => this.deps.hostData.catalog(),
      host: this.deps.host,
      lists,
      feedback: {
        hud: (m) => this.deps.onHud(m),
        earcon: (kind) => {
          if (this.deps.settings().sounds) playEarcon(kind, gate, this.deps.settings().soundVolume)
        },
        speak: (text) => this.speaker?.speak(text) ?? Promise.resolve(),
        stopSpeaking: () => this.speaker?.stop(),
      },
      audio: {
        setListening: (on) => pipelineRef?.setListening(on),
        setDictation: (on) => pipelineRef?.setDictation(on),
        setMuted: (on) => {
          if (on) speakRelease ??= gate.acquire()
          else {
            speakRelease?.()
            speakRelease = undefined
          }
        },
      },
      status: this.deps.status,
      ownerGeneration: () => this.broker?.generation ?? 0,
      settings: () => controlSettings(this.deps.settings()),
      planner: this.plannerCall(),
      onMicOff: () => {
        void this.stop()
        void this.deps.save?.({ voiceControl: false })
      },
      onSharedRoom: (on) => this.deps.save?.({ vcSharedRoom: on }),
      onRate: async (delta) => {
        await this.deps.save?.({ vcSpeechRate: Math.max(90, Math.min(400, this.deps.settings().vcSpeechRate + delta)) })
        this.settingsChanged()
      },
      onOpenSettings: () => this.deps.onOpenSettings(),
      log: (message, extra) => this.deps.log("warn", message, extra),
    })
    this.session = session
    this.tracker = { tracker, session }

    const pipeline = new VoicePipeline(
      {
        engine,
        createRecorder,
        clock: this.clock,
        latencyMarginMs: native ? 100 : 150,
        maxUtteranceMs: Math.min(30, model.maxChunkSec) * 1000,
        residentAsr: s.vcWakeMemory === "resident",
        log: (message, extra) => this.deps.log("info", message, extra),
      },
      {
        onSpeechOnset: (t) => session.onSpeechOnset(t),
        onWatermark: (t) => session.onWatermark(t),
        onGap: () => session.onCaptureGap(),
        onWakeCandidate: () => {
          this.deps.log("info", "wake candidate")
          session.onWakeCandidate()
        },
        onWakeRejected: (text) => {
          this.deps.log("info", "wake rejected", { chars: text.length })
          session.onWakeRejected()
        },
        onDecoding: (active) => session.onDecoding(active),
        onUtterance: (u) => {
          if (this.wakeWaiters.length) {
            if (u.viaWake && u.complete) for (const w of [...this.wakeWaiters]) w(true)
            else session.onWakeRejected()
            return
          }
          session.onUtterance(u)
        },
        onError: (message, fatal) => {
          this.deps.log(fatal ? "error" : "warn", "voice pipeline", { message })
          if (fatal) failed(message)
          else session.onWakeRejected()
        },
      },
    )
    pipelineRef = pipeline
    this.pipeline = pipeline
    await pipeline.start()
    if (generation !== this.generation) return
    session.micOn()
    this.tick()

    // Host state has no single change event that covers everything we need, so poll it cheaply.
    this.poll = setInterval(() => this.tick(), 200)
  }

  private tick(): void {
    const t = this.tracker
    if (!t) return
    const pause = !this.focused || this.deps.dictationActive()
    if (pause && !this.dictationRelease && this.gate) {
      t.session.pause("focus_lost")
      this.dictationRelease = this.gate.acquire()
    } else if (!pause && this.dictationRelease) {
      this.dictationRelease()
      this.dictationRelease = undefined
      t.session.resume()
    }
    if (pause) return
    if (this.notification && !t.session.hud.decoding && !t.session.hud.waking &&
        ["asleep", "followUp"].includes(t.session.attention.state)) {
      const { id, message } = this.notification
      this.notification = undefined
      const route = this.deps.host.route()
      if (route.type === "session" && this.deps.host.sessionFamily(route.sessionID).includes(id)) t.session.announce(message)
    }
    if (t.session.attention.state === "asleep") return
    try {
      const { state, changed } = t.tracker.poll()
      if (changed) t.session.onStateRevision(state.revision)
    } catch (error) {
      this.deps.log("warn", "state poll failed", { error: errorMessage(error) })
    }
  }

  private async stopAudio(): Promise<void> {
    if (this.poll) clearInterval(this.poll)
    this.poll = undefined
    this.notification = undefined
    this.dictationRelease = undefined
    this.session?.micOff()
    this.session?.dispose()
    this.session = undefined
    this.tracker = undefined
    this.pipeline?.stop()
    this.pipeline = undefined
    this.engine = undefined
    this.speaker?.stop()
    for (const w of [...this.wakeWaiters]) w(false)
  }

  private onOwnerEvent(event: OwnerBrokerEvent): void {
    switch (event.type) {
      case "handoffRequest":
        // The user asked for the microphone in another window: that is an explicit choice, so grant it.
        if (this.broker?.isOwner()) {
          void (async () => {
            await this.stopAudio()
            const r = await this.broker!.handoff(event.from.label)
            this.setStatus(r.ok ? { phase: "follower", ownerLabel: event.from.label } : this.statusValue)
          })()
        }
        return
      case "handoff":
        // We were handed the microphone.
        void this.start()
        return
      case "ownerDied":
      case "ownerReleased":
        if (this.statusValue.phase === "follower") this.setStatus({ phase: "follower", ownerLabel: undefined })
        return
      case "following":
      case "ownerUpdated":
        if (this.statusValue.phase === "follower") this.setStatus({ phase: "follower", ownerLabel: event.owner.label })
        return
      default:
        return
    }
  }

  private plannerCall(): ((prompt: string) => Promise<string>) | undefined {
    return async (prompt) => {
      const settings = this.deps.settings()
      const choice = settings.vcPlannerModel
      if (!choice || choice === "off" || settings.offline) throw new Error("Planner disabled.")
      let model: ModelRef | undefined
      if (choice === "current") model = this.deps.host.currentModel()
      else {
        const slash = choice.indexOf("/")
        model = { providerID: choice.slice(0, slash), modelID: choice.slice(slash + 1) }
      }
      if (!model) throw new Error("No planner model selected.")
      return this.deps.host.generateText({ prompt, model, signal: AbortSignal.timeout(settings.vcPlannerDeadlineMs) })
    }
  }

  private setStatus(status: RuntimeStatus): RuntimeStatus {
    this.statusValue = status
    this.deps.onStatus(status)
    return status
  }
}

interface VoiceSessionTracker {
  readonly tracker: StateTracker
  readonly session: VoiceSession
}
