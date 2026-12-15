import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { findModel, DEFAULT_MODEL_ID, modelArgs, type ModelDef } from "./catalog.ts"
import type { Progress } from "./download.ts"
import { FfmpegRecorder, findFfmpeg } from "./audio/ffmpeg.ts"
import { NativeRecorder, nativeAudioAvailable, playCue, type Cue } from "./audio/native.ts"
import { encodeWav, FRAME_MS, levelToUnit, rms, SAMPLE_RATE, speechThreshold, toDb } from "./audio/pcm.ts"
import type { Recorder } from "./audio/recorder.ts"
import { Installer, type InstallPlan } from "./install.ts"
import { errorMessage, Log } from "./log.ts"
import { microphonePermissionHint, platformKey } from "./platform.ts"
import type { Settings } from "./settings.ts"
import { tidySpeech } from "./disfluency.ts"
import { acceptPolished, PolishRejected } from "./polish.ts"
import { applyReplacements, cleanTranscript, joinPieces, wordCount } from "./text.ts"
import { run as runRecognizer, transcribe, TranscribeError, warmModel } from "./transcribe.ts"

export type Phase = "idle" | "installing" | "starting" | "recording" | "transcribing"
export type Mode = "toggle" | "handsfree"

export interface Status {
  readonly phase: Phase
  readonly mode: Mode
  readonly elapsedMs: number
  readonly levels: readonly number[]
  readonly heardSpeech: boolean
  readonly preview: string
  readonly submitAfter: boolean
  readonly progress?: Progress
  readonly backend?: Recorder["backend"]
  /** Name of the model doing the AI cleanup, while it runs. */
  readonly polishing?: string
}

/** The AI cleanup step, if the user turned it on. */
export interface Polisher {
  /** Shown in the status line, e.g. "Haiku 5.5". */
  readonly label: string
  run(text: string, signal: AbortSignal): Promise<string>
}

export const IDLE: Status = {
  phase: "idle",
  mode: "toggle",
  elapsedMs: 0,
  levels: [],
  heardSpeech: false,
  preview: "",
  submitAfter: false,
}

export interface ControllerHost {
  settings(): Settings
  setStatus(status: Status): void
  toast(message: string, variant?: "info" | "success" | "warning" | "error", title?: string, duration?: number): void
  alert(title: string, message: string): Promise<void>
  confirmInstall(plan: InstallPlan, model: ModelDef, describe: string): Promise<boolean>
  /** Remembers where to put the transcript (the focused input when recording starts). */
  captureTarget(): void
  insert(text: string): boolean
  submit(): void
  shortcut(): string
  /** Returns the AI cleanup step when one is configured. */
  polisher?(): Polisher | undefined
}

export interface HistoryEntry {
  readonly text: string
  readonly at: number
  readonly model: string
}

/** A growable float32 buffer. */
class SampleBuffer {
  private data = new Float32Array(SAMPLE_RATE * 30)
  length = 0

  push(chunk: Float32Array) {
    if (this.length + chunk.length > this.data.length) {
      const next = new Float32Array(Math.max(this.data.length * 2, this.length + chunk.length))
      next.set(this.data.subarray(0, this.length))
      this.data = next
    }
    this.data.set(chunk, this.length)
    this.length += chunk.length
  }

  slice(start: number, end = this.length): Float32Array {
    return this.data.slice(start, end)
  }

  all(): Float32Array {
    return this.data.subarray(0, this.length)
  }
}

interface Segment {
  readonly start: number
  readonly end: number
  text?: string
  failed?: boolean
}

/** Overridable pieces, so tests can run the controller without a microphone or model. */
export interface ControllerDeps {
  createRecorder?: (settings: Settings) => Recorder
  transcribe?: typeof transcribe
}

interface Session {
  readonly mode: Mode
  /** Send the prompt once the transcript is inserted. Set by "dictate and send" or by Enter. */
  submitAfter: boolean
  readonly model: ModelDef
  readonly modelDir: string
  readonly recognizer: string
  readonly settings: Settings
  readonly buffer: SampleBuffer
  readonly startedAt: number
  recorder?: Recorder
  timer?: ReturnType<typeof setInterval>
  levels: number[]
  noiseFloor: number
  speechMs: number
  heardSpeech: boolean
  lastSpeechSample: number
  speechSinceCut: boolean
  anyNonZero: boolean
  mutedSamples: number
  segments: Segment[]
  lastCut: number
  inflight?: Promise<void>
  stopping: boolean
  aborted: boolean
  abort: AbortController
  lastStatusAt: number
  polishAbort?: AbortController
  polishSkipped?: boolean
}

const MIN_SEGMENT_SEC = 4
const PAUSE_FOR_SEGMENT_MS = 450
const SILENT_MIC_MS = 3000

export class VoiceController {
  private status: Status = IDLE
  private session: Session | undefined
  private installAbort: AbortController | undefined
  private warmedAt = new Map<string, number>()
  readonly history: HistoryEntry[] = []
  readonly log: Log
  readonly installer: Installer

  private readonly transcribe: typeof transcribe

  constructor(
    private readonly host: ControllerHost,
    private readonly deps: ControllerDeps = {},
  ) {
    this.transcribe = deps.transcribe ?? transcribe
    const settings = host.settings()
    this.installer = new Installer(settings.dataDir)
    this.log = new Log(settings.dataDir)
  }

  get phase(): Phase {
    return this.status.phase
  }

  get busy(): boolean {
    return this.status.phase !== "idle"
  }

  currentModel(): ModelDef {
    return findModel(this.host.settings().model) ?? findModel(DEFAULT_MODEL_ID)!
  }

  private setStatus(patch: Partial<Status>) {
    this.status = { ...this.status, ...patch }
    this.host.setStatus(this.status)
  }

  private cue(cue: Cue) {
    const settings = this.host.settings()
    if (settings.sounds) void playCue(cue, settings.soundVolume)
  }

  // -------------------------------------------------------------------------
  // Public actions
  // -------------------------------------------------------------------------

  /** The main shortcut: start when idle, stop and insert while recording. */
  async toggle(mode: Mode = "toggle", submitAfter = false): Promise<void> {
    switch (this.status.phase) {
      case "idle":
        return this.start(mode, submitAfter)
      case "recording":
        return this.stop(submitAfter || undefined)
      case "starting":
        return
      case "transcribing":
        this.host.toast("Still transcribing the last recording…", "info")
        return
      case "installing":
        this.host.toast("Voice input is still downloading. Press Esc to cancel the download.", "info")
        return
    }
  }

  /**
   * Enter during dictation: send the prompt as soon as the transcript is in it.
   * While recording this stops now; while transcribing it queues the send, so
   * pressing Enter right after you stop talking never sends a half-empty prompt.
   */
  requestSubmit(): boolean {
    const session = this.session
    if (!session) return false
    if (this.status.phase === "recording") {
      void this.stop(true)
      return true
    }
    if (this.status.phase === "transcribing") {
      session.submitAfter = true
      this.setStatus({ submitAfter: true })
      return true
    }
    return false
  }

  cancel(): boolean {
    const session = this.session
    if (this.status.phase === "installing") {
      this.installAbort?.abort()
      return true
    }
    // Esc during AI cleanup skips only that step; the rules-cleaned text is still inserted.
    if (session?.polishAbort) {
      session.polishSkipped = true
      session.polishAbort.abort()
      return true
    }
    if (!session) return false
    session.aborted = true
    session.abort.abort()
    session.recorder?.abort()
    if (session.timer) clearInterval(session.timer)
    this.session = undefined
    this.setStatus(IDLE)
    this.cue("cancel")
    this.host.toast("Voice input cancelled", "info", undefined, 1500)
    return true
  }

  /** Ensures the engine and current model are installed, asking before any download. */
  async ensureInstalled(model = this.currentModel(), opts: { quiet?: boolean } = {}): Promise<boolean> {
    const settings = this.host.settings()
    const overrides = { recognizer: settings.recognizerPath || undefined, modelDir: settings.modelDir || undefined }
    const plan = this.installer.plan(model, overrides)
    if (plan.items.length === 0) return true
    if (!platformKey() && !overrides.recognizer) {
      await this.host.alert(
        "Voice input",
        `No prebuilt speech engine for ${process.platform}-${process.arch}. Set "recognizerPath" to your own sherpa-onnx-offline binary in the plugin options.`,
      )
      return false
    }
    if (settings.offline) {
      await this.host.alert(
        "Voice input is in offline mode",
        `These files are missing and offline mode forbids downloading them:\n${this.installer.describePlan(plan)}\n\nTurn off "offline" in the plugin options, or point "recognizerPath" / "modelDir" at files you installed yourself.`,
      )
      return false
    }
    const ok = await this.host.confirmInstall(plan, model, this.installer.describePlan(plan))
    if (!ok) return false
    return this.install(model, plan, opts)
  }

  private async install(model: ModelDef, plan: InstallPlan, opts: { quiet?: boolean }): Promise<boolean> {
    const settings = this.host.settings()
    const abort = new AbortController()
    this.installAbort = abort
    this.setStatus({ ...IDLE, phase: "installing", progress: { label: "Preparing", received: 0, total: plan.totalBytes } })
    const onProgress = (progress: Progress) => this.setStatus({ progress })
    try {
      if (!this.installer.runtimeInstalled(settings.recognizerPath || undefined)) {
        this.log.info("installing runtime")
        await this.installer.installRuntime(onProgress, abort.signal)
      }
      if (!this.installer.modelInstalled(model, settings.modelDir || undefined)) {
        this.log.info("installing model", { model: model.id })
        await this.installer.installModel(model, onProgress, abort.signal)
      }
      this.setStatus({ progress: { label: "Checking the speech engine", received: 1, total: 1 } })
      await this.selfTest(model)
      this.log.info("install complete", { model: model.id })
      if (!opts.quiet) this.host.toast(`${model.name} is ready. Press ${this.host.shortcut()} and start talking.`, "success", "Voice input ready", 6000)
      return true
    } catch (error) {
      this.installAbort = undefined
      this.setStatus(IDLE)
      if (abort.signal.aborted) {
        this.host.toast("Download cancelled. It will resume where it stopped next time.", "info")
      } else {
        this.log.error("install failed", { error: errorMessage(error) })
        await this.host.alert("Voice input setup failed", `${errorMessage(error)}\n\nDetails are in ${this.log.path}`)
      }
      return false
    } finally {
      this.installAbort = undefined
      if (this.status.phase === "installing") this.setStatus(IDLE)
    }
  }

  /** Runs the recognizer on a short silent clip to prove the binary and model load. */
  async selfTest(model = this.currentModel()): Promise<number> {
    const settings = this.host.settings()
    const started = Date.now()
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-voice-check-"))
    try {
      const file = path.join(dir, "check.wav")
      // A quiet 440 Hz hum: the recognizer must load and decode, the text is ignored.
      const samples = new Float32Array(SAMPLE_RATE)
      for (let i = 0; i < samples.length; i++) samples[i] = Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE) * 0.05
      await fs.writeFile(file, encodeWav(samples))
      const recognizer = this.installer.recognizerPath(settings.recognizerPath || undefined)
      const args = [...modelArgs(model, this.installer.modelDir(model.id, settings.modelDir || undefined), settings.language), "--num-threads=1", file]
      const result = await runRecognizer(recognizer, args)
      if (result.code !== 0) {
        throw new TranscribeError(`The speech engine failed its self-test (exit ${result.code})`, result.output.trim().split(/\r?\n/).slice(-6).join("\n"))
      }
      return Date.now() - started
    } catch (error) {
      if (error instanceof TranscribeError) throw new Error(`${error.message}\n${error.output}`)
      throw error
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  // -------------------------------------------------------------------------
  // Recording
  // -------------------------------------------------------------------------

  private async start(mode: Mode, submitAfter: boolean): Promise<void> {
    const model = this.currentModel()
    this.host.captureTarget()
    const settings = this.host.settings()
    const overrides = { recognizer: settings.recognizerPath || undefined, modelDir: settings.modelDir || undefined }
    if (this.installer.plan(model, overrides).items.length > 0) {
      // First run: set up, then let the user press the shortcut again when ready.
      await this.ensureInstalled(model)
      return
    }

    const session: Session = {
      mode,
      submitAfter,
      model,
      modelDir: this.installer.modelDir(model.id, overrides.modelDir),
      recognizer: this.installer.recognizerPath(overrides.recognizer),
      settings,
      buffer: new SampleBuffer(),
      startedAt: Date.now(),
      levels: [],
      noiseFloor: Number.NaN,
      speechMs: 0,
      heardSpeech: false,
      lastSpeechSample: 0,
      speechSinceCut: false,
      anyNonZero: false,
      mutedSamples: 0,
      segments: [],
      lastCut: 0,
      stopping: false,
      aborted: false,
      abort: new AbortController(),
      lastStatusAt: 0,
    }
    this.session = session
    this.setStatus({ ...IDLE, phase: "starting", mode, submitAfter })

    // Pull model files into the OS cache while the user talks.
    const lastWarm = this.warmedAt.get(model.id) ?? 0
    if (Date.now() - lastWarm > 10 * 60_000) {
      this.warmedAt.set(model.id, Date.now())
      void warmModel(model, session.modelDir)
    }

    try {
      session.recorder = await this.openRecorder(session)
    } catch (error) {
      this.session = undefined
      this.setStatus(IDLE)
      this.cue("error")
      this.log.error("microphone failed", { error: errorMessage(error) })
      await this.host.alert("Could not start the microphone", `${errorMessage(error)}\n\n${microphonePermissionHint()}`)
      return
    }
    if (session.aborted) {
      session.recorder.abort()
      return
    }
    if (settings.sounds) {
      // Mute the first moment so the start tone is not transcribed.
      session.mutedSamples = Math.floor(SAMPLE_RATE * 0.32)
      this.cue("start")
    }
    this.log.info("recording started", { model: model.id, backend: session.recorder.backend, mode })
    this.setStatus({ phase: "recording", backend: session.recorder.backend, elapsedMs: 0 })
    session.timer = setInterval(() => this.tick(session), 250)
  }

  private async openRecorder(session: Session): Promise<Recorder> {
    const { settings } = session
    const order: Recorder["backend"][] =
      settings.recorder === "native" ? ["native"] : settings.recorder === "ffmpeg" ? ["ffmpeg"] : ["native", "ffmpeg"]
    const errors: string[] = []
    if (this.deps.createRecorder) order.splice(0, order.length, "native")
    for (const backend of order) {
      let recorder: Recorder
      if (this.deps.createRecorder) {
        recorder = this.deps.createRecorder(settings)
      } else if (backend === "native") {
        if (!nativeAudioAvailable()) {
          errors.push("OpenCode's built-in audio capture is not available in this version")
          continue
        }
        recorder = new NativeRecorder(settings.device || undefined)
      } else {
        const ffmpeg = findFfmpeg(settings.ffmpegPath || undefined)
        if (!ffmpeg) {
          errors.push("ffmpeg fallback not found")
          continue
        }
        recorder = new FfmpegRecorder(ffmpeg, settings.device || undefined)
      }
      try {
        await recorder.start({
          onAudio: (samples) => this.onAudio(session, samples),
          onError: (error) => void this.onRecorderError(session, error),
        })
        return recorder
      } catch (error) {
        recorder.abort()
        errors.push(`${backend}: ${errorMessage(error)}`)
        this.log.warn("recorder failed", { backend, error: errorMessage(error) })
      }
    }
    throw new Error(errors.join("\n"))
  }

  private async onRecorderError(session: Session, error: Error) {
    if (session !== this.session || session.stopping) return
    this.log.error("recorder error", { error: error.message })
    this.host.toast(`Microphone error: ${error.message}`, "error")
    await this.stop()
  }

  private onAudio(session: Session, input: Float32Array) {
    if (session !== this.session || session.stopping || session.aborted) return
    let samples = input
    let mutedHere = 0
    if (session.mutedSamples > 0) {
      mutedHere = Math.min(session.mutedSamples, samples.length)
      samples = new Float32Array(samples)
      samples.fill(0, 0, mutedHere)
      session.mutedSamples -= mutedHere
    }
    session.buffer.push(samples)
    if (!session.anyNonZero) {
      for (let i = 0; i < input.length; i++) {
        if (input[i] !== 0) {
          session.anyNonZero = true
          break
        }
      }
    }

    // Voice activity, frame by frame (skipping the muted start-tone window).
    const frame = Math.floor((SAMPLE_RATE * FRAME_MS) / 1000)
    let chunkLevel = -100
    for (let offset = mutedHere; offset < samples.length; offset += frame) {
      const db = toDb(rms(samples, offset, Math.min(samples.length, offset + frame)))
      chunkLevel = Math.max(chunkLevel, db)
      if (Number.isNaN(session.noiseFloor)) session.noiseFloor = Math.min(db, -40)
      else if (db < session.noiseFloor) session.noiseFloor = session.noiseFloor * 0.8 + db * 0.2
      else if (db < session.noiseFloor + 6) session.noiseFloor = session.noiseFloor * 0.97 + db * 0.03
      if (db > speechThreshold(session.noiseFloor)) {
        session.speechMs += FRAME_MS
        if (session.speechMs >= 150) {
          session.heardSpeech = true
          session.speechSinceCut = true
        }
        session.lastSpeechSample = session.buffer.length - samples.length + offset + frame
      }
    }
    session.levels = [...session.levels, levelToUnit(chunkLevel)].slice(-10)

    const now = Date.now()
    if (now - session.lastStatusAt > 90) {
      session.lastStatusAt = now
      this.setStatus({ levels: session.levels, heardSpeech: session.heardSpeech, elapsedMs: now - session.startedAt })
    }

    this.maybeCutSegment(session)
    this.checkAutoStop(session)
  }

  private silenceMs(session: Session): number {
    const since = session.heardSpeech ? session.lastSpeechSample : 0
    return ((session.buffer.length - since) / SAMPLE_RATE) * 1000
  }

  private checkAutoStop(session: Session) {
    const { settings } = session
    const elapsed = (session.buffer.length / SAMPLE_RATE) * 1000
    if (!session.anyNonZero && elapsed >= SILENT_MIC_MS) {
      void this.failSilentMic(session)
      return
    }
    if (session.mode === "handsfree" && session.heardSpeech && this.silenceMs(session) >= settings.silenceStopMs) {
      void this.stop()
      return
    }
    if (!session.heardSpeech && settings.noSpeechTimeoutMs > 0 && elapsed >= settings.noSpeechTimeoutMs) {
      this.cancelQuietly(session, "No speech heard, so I stopped listening.")
      return
    }
    if (elapsed >= settings.maxDurationSec * 1000) {
      this.host.toast(`Reached the ${settings.maxDurationSec}s limit; transcribing now.`, "warning")
      void this.stop()
    }
  }

  private cancelQuietly(session: Session, message: string) {
    session.aborted = true
    session.abort.abort()
    session.recorder?.abort()
    if (session.timer) clearInterval(session.timer)
    this.session = undefined
    this.setStatus(IDLE)
    this.cue("cancel")
    this.host.toast(message, "info")
  }

  private async failSilentMic(session: Session) {
    if (session.aborted) return
    session.aborted = true
    session.recorder?.abort()
    if (session.timer) clearInterval(session.timer)
    this.session = undefined
    this.setStatus(IDLE)
    this.cue("error")
    this.log.warn("microphone delivered only silence", { backend: session.recorder?.backend })
    await this.host.alert(
      "The microphone is silent",
      `${microphonePermissionHint()}\n\nIf your system just asked for microphone access, allow it and press ${this.host.shortcut()} again.`,
    )
  }

  private tick(session: Session) {
    if (session !== this.session || session.stopping) return
    this.setStatus({ elapsedMs: Date.now() - session.startedAt })
  }

  /** Transcribes completed sentences in the background while recording continues. */
  private maybeCutSegment(session: Session) {
    if (!session.settings.livePreview || session.inflight || session.stopping) return
    const pending = session.buffer.length - session.lastCut
    if (pending < MIN_SEGMENT_SEC * SAMPLE_RATE || !session.speechSinceCut) return
    const silence = this.silenceMs(session)
    if (silence < PAUSE_FOR_SEGMENT_MS) return
    const cut = session.buffer.length - Math.floor((silence / 2 / 1000) * SAMPLE_RATE)
    const segment: Segment = { start: session.lastCut, end: cut }
    session.segments.push(segment)
    session.lastCut = cut
    session.speechSinceCut = false
    const audio = session.buffer.slice(segment.start, segment.end)
    session.inflight = this.transcribe(audio, this.transcribeOptions(session))
      .then((result) => {
        segment.text = result.text
        if (session === this.session && !session.stopping) this.setStatus({ preview: this.previewText(session) })
      })
      .catch((error) => {
        segment.failed = true
        if (!session.abort.signal.aborted) this.log.warn("live segment failed", { error: errorMessage(error) })
      })
      .finally(() => {
        session.inflight = undefined
      })
  }

  private previewText(session: Session): string {
    const raw = joinPieces(session.segments.map((segment) => segment.text ?? ""))
    return cleanTranscript(raw, { ...this.cleanOptions(session.settings), speechSeconds: 99 }).text
  }

  private transcribeOptions(session: Session) {
    return {
      recognizer: session.recognizer,
      model: session.model,
      modelDir: session.modelDir,
      language: session.settings.language,
      threads: session.settings.threads,
      signal: session.abort.signal,
    }
  }

  private cleanOptions(settings: Settings) {
    return {
      cleanup: settings.cleanup,
      voiceCommands: settings.voiceCommands,
      replacements: settings.replacements,
    }
  }

  /** Stops recording, transcribes, and inserts the text. */
  async stop(submitOverride?: boolean): Promise<void> {
    const session = this.session
    if (!session || session.stopping || this.status.phase !== "recording") return
    session.stopping = true
    if (submitOverride) session.submitAfter = true
    if (session.timer) clearInterval(session.timer)
    this.setStatus({ phase: "transcribing", levels: [], preview: this.previewText(session), submitAfter: session.submitAfter })
    await session.recorder?.stop().catch(() => {})
    if (session.aborted) return
    this.cue("stop")

    try {
      const raw = await this.finalTranscript(session)
      if (session.aborted) return
      const cleaned = await this.cleanFinal(session, raw.text, raw.speechSeconds)
      if (session.aborted) return
      this.log.info("transcribed", {
        model: session.model.id,
        audioSec: Math.round(session.buffer.length / SAMPLE_RATE),
        ms: Date.now() - session.startedAt,
        words: wordCount(cleaned.text),
      })
      // Read after transcription: Enter may have been pressed while we were transcribing.
      const submitAfter = session.submitAfter
      this.finish(session)
      if (!cleaned.text) {
        this.host.toast(
          submitAfter ? "Didn't catch that: nothing was recognised, so nothing was sent." : "Didn't catch that: no speech was recognised.",
          "warning",
        )
        return
      }
      this.history.unshift({ text: cleaned.text, at: Date.now(), model: session.model.id })
      this.history.splice(20)
      const inserted = this.host.insert(cleaned.text)
      if (!inserted) {
        await this.host.alert("Transcript (no text box was focused)", cleaned.text)
        return
      }
      const settings = session.settings
      const shouldSubmit =
        submitAfter || cleaned.submit || (settings.autoSubmit && wordCount(cleaned.text) >= settings.autoSubmitMinWords)
      if (shouldSubmit) setTimeout(() => this.host.submit(), 30)
      else if (session.mode === "handsfree") this.host.toast("Dictation added to the prompt. Press Enter to send.", "info", undefined, 2500)
    } catch (error) {
      if (session.aborted || session.abort.signal.aborted) return
      this.finish(session)
      const detail = error instanceof TranscribeError && error.output ? `\n\n${error.output}` : ""
      this.log.error("transcription failed", { error: errorMessage(error) })
      this.cue("error")
      await this.host.alert("Transcription failed", `${errorMessage(error)}${detail}\n\nLog: ${this.log.path}`)
    } finally {
      this.finish(session)
    }
  }

  /**
   * Rules-only cleanup, or (when the user picked a model) AI cleanup followed by
   * the rules as a final pass. Any AI problem falls back to the rules-only text.
   */
  private async cleanFinal(session: Session, raw: string, speechSeconds: number): Promise<{ text: string; submit: boolean }> {
    const settings = session.settings
    const options = { ...this.cleanOptions(settings), speechSeconds }
    const rulesOnly = () => cleanTranscript(raw, options)
    const polisher = this.host.polisher?.()
    // Very short dictations ("yes", "run the tests") don't need an AI round trip.
    if (!polisher || wordCount(raw) < 4) return rulesOnly()
    // Voice commands, vocabulary and junk filtering first; the AI sees the user's corrections and fillers.
    const prepared = cleanTranscript(raw, { ...options, cleanup: "off" })
    if (!prepared.text) return prepared

    const abort = new AbortController()
    const onCancel = () => abort.abort()
    session.abort.signal.addEventListener("abort", onCancel, { once: true })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort.abort()
    }, settings.aiTimeoutMs)
    session.polishAbort = abort
    this.setStatus({ polishing: polisher.label })
    const started = Date.now()
    try {
      const output = await polisher.run(prepared.text, abort.signal)
      if (abort.signal.aborted) throw new Error("aborted")
      const accepted = acceptPolished(prepared.text, output)
      const text = applyReplacements(tidySpeech(accepted, settings.cleanup), settings.replacements)
      this.log.info("ai cleanup", { model: polisher.label, ms: Date.now() - started })
      return { text, submit: prepared.submit }
    } catch (error) {
      if (session.aborted) return { text: "", submit: false }
      const reason = session.polishSkipped
        ? "Skipped AI cleanup."
        : timedOut
          ? `AI cleanup took longer than ${Math.round(settings.aiTimeoutMs / 1000)}s.`
          : error instanceof PolishRejected
            ? `${error.message}.`
            : `AI cleanup failed: ${errorMessage(error)}`
      this.log.warn("ai cleanup fallback", { model: polisher.label, reason: session.polishSkipped ? "skipped" : timedOut ? "timeout" : errorMessage(error) })
      this.host.toast(`${reason} Used the offline cleanup instead.`, session.polishSkipped ? "info" : "warning", undefined, 4000)
      return rulesOnly()
    } finally {
      clearTimeout(timer)
      session.abort.signal.removeEventListener("abort", onCancel)
      session.polishAbort = undefined
      if (this.session === session) this.setStatus({ polishing: undefined })
    }
  }

  /** Returns to idle (before any dialog opens, so Esc closes dialogs normally). */
  private finish(session: Session) {
    if (this.session === session) {
      this.session = undefined
      this.setStatus(IDLE)
    }
  }

  private async finalTranscript(session: Session): Promise<{ text: string; speechSeconds: number }> {
    if (session.inflight) await session.inflight
    const options = this.transcribeOptions(session)
    const failed = session.segments.some((segment) => segment.failed || segment.text === undefined)
    if (session.segments.length === 0 || failed) {
      const result = await this.transcribe(session.buffer.all(), options)
      return { text: result.text, speechSeconds: result.speechSeconds }
    }
    const tail = session.buffer.slice(session.lastCut)
    const result = await this.transcribe(tail, options)
    const pieces = [...session.segments.map((segment) => segment.text ?? ""), result.text]
    return { text: joinPieces(pieces), speechSeconds: session.buffer.length / SAMPLE_RATE }
  }
}
