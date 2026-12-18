/**
 * Voice-control capture pipeline: microphone → ring buffer (RAM) → wake engine, plus endpointing and decoding.
 *
 * - Asleep: only the keyword spotter hears audio. Nothing is recognised and nothing is written anywhere.
 * - On a wake hit: capture from 2.4 s before the hit (the wake phrase itself) to the end of the command, decode
 *   it in memory, and accept it only if the transcript contains the wake phrase (second-stage verification).
 * - While listening (follow-up window, confirmations, countdowns): any speech is captured and decoded.
 *
 * Every timestamp is on the injected capture clock, shared with the countdown, so "the user started talking
 * before the deadline" can be proven from audio rather than guessed (watermarks).
 */
import { FRAME_MS, normalize, rms, SAMPLE_RATE, speechThreshold, toDb } from "../../audio/pcm.ts"
import type { Recorder } from "../../audio/recorder.ts"
import type { Clock, TimerHandle } from "../types.ts"
import { splitWake } from "../wake.ts"
import type { SpeechEngine } from "./engine.ts"

export interface CapturedUtterance {
  /** Text to route. For wake turns, the part after the wake phrase. */
  readonly text: string
  readonly startedAt: number
  readonly endedAt: number
  /** False when the endpoint was forced (length limit): such text may be staged but never acted on. */
  readonly complete: boolean
  /** Started by the wake phrase (verified) rather than inside a listening window. */
  readonly viaWake: boolean
  /** The user said only the wake phrase. */
  readonly wakeOnly: boolean
}

export interface PipelineEvents {
  onSpeechOnset?(captureMs: number): void
  onWatermark?(captureMs: number): void
  onGap?(): void
  /** Keyword spotter fired (unverified). The HUD may show "listening…"; nothing acts on it yet. */
  onWakeCandidate?(captureMs: number): void
  /** The transcript didn't contain the wake phrase: a near-miss. */
  onWakeRejected?(transcript: string): void
  onUtterance?(utterance: CapturedUtterance): void
  /** Recognition is running for a finished utterance. */
  onDecoding?(active: boolean): void
  onLevel?(unit: number): void
  onError?(message: string, fatal: boolean): void
}

export interface PipelineOptions {
  readonly engine: SpeechEngine
  readonly createRecorder: () => Recorder
  readonly clock: Clock
  /** Silence that ends a command (ms). Short so "no" and "up" aren't followed by a long wait. */
  readonly commandSilenceMs?: number
  /** Silence that ends a dictation (ms), used while a voice draft is being dictated. */
  readonly dictationSilenceMs?: number
  readonly maxUtteranceMs?: number
  /** Audio kept before detected speech onset, so the first syllable isn't clipped. */
  readonly preRollMs?: number
  /** Audio before a wake hit decoded for verification. */
  readonly wakeWindowMs?: number
  /** How far audio may lag real time between the microphone and us; watermarks are conservative by this much. */
  readonly latencyMarginMs?: number
  /** Unload the command model after this long without use while asleep. */
  readonly asrIdleUnloadMs?: number
  /** Keep the command model loaded all the time (faster first command, ~1.3 GB). Default: load on wake. */
  readonly residentAsr?: boolean
  /** Ring buffer length. */
  readonly bufferSeconds?: number
  readonly log?: (message: string, extra?: Record<string, unknown>) => void
}

interface Capture {
  readonly start: number
  wakeSample?: number
  viaWake: boolean
  lastSpeech: number
  heardSpeech: boolean
  /** Speech samples heard after the wake hit (or since start for non-wake captures). */
  speechSamples: number
}

const MIN_SPEECH_MS = 120

/** Fixed-size ring of the most recent audio, addressed by absolute sample index. */
export class RingBuffer {
  private readonly data: Float32Array
  /** Absolute index one past the newest sample. */
  total = 0

  constructor(readonly capacity: number) {
    this.data = new Float32Array(capacity)
  }

  push(samples: Float32Array): void {
    let src = samples
    if (src.length > this.capacity) src = src.subarray(src.length - this.capacity)
    const pos = (this.total + samples.length - src.length) % this.capacity
    const first = Math.min(src.length, this.capacity - pos)
    this.data.set(src.subarray(0, first), pos)
    if (first < src.length) this.data.set(src.subarray(first), 0)
    this.total += samples.length
  }

  /** Oldest absolute index still held. */
  get oldest(): number {
    return Math.max(0, this.total - this.capacity)
  }

  /** Copies [from, to) clamped to what is held. */
  slice(from: number, to: number): Float32Array {
    const a = Math.max(from, this.oldest)
    const b = Math.min(to, this.total)
    if (b <= a) return new Float32Array(0)
    const out = new Float32Array(b - a)
    for (let i = 0; i < out.length; ) {
      const pos = (a + i) % this.capacity
      const n = Math.min(out.length - i, this.capacity - pos)
      out.set(this.data.subarray(pos, pos + n), i)
      i += n
    }
    return out
  }
}

export class VoicePipeline {
  private readonly ring: RingBuffer
  private recorder: Recorder | undefined
  private running = false
  private stopped = false
  private analysed = 0
  private ignoreThrough = 0
  private listening = false
  private dictation = false
  private muted = false
  private capture: Capture | undefined
  private noiseFloor = Number.NaN
  private speechRun = 0
  private speechRunStart = 0
  private anchorSample = 0
  private anchorMs = 0
  private lastArrival?: number
  private lastInterruption = -1
  private captureGeneration = 0
  private decodeChain: Promise<void> = Promise.resolve()
  private unloadTimer: TimerHandle | undefined
  private level = -100

  private readonly commandSilence: number
  private readonly dictationSilence: number
  private readonly maxSamples: number
  private readonly preRoll: number
  private readonly wakeWindow: number
  private readonly latencyMargin: number
  private readonly unloadMs: number

  constructor(
    private readonly options: PipelineOptions,
    private readonly events: PipelineEvents = {},
  ) {
    const ms = (v: number) => Math.round((v * SAMPLE_RATE) / 1000)
    this.ring = new RingBuffer(SAMPLE_RATE * (options.bufferSeconds ?? 45))
    this.commandSilence = ms(options.commandSilenceMs ?? 700)
    this.dictationSilence = ms(options.dictationSilenceMs ?? 1600)
    this.maxSamples = ms(options.maxUtteranceMs ?? 30_000)
    this.preRoll = ms(options.preRollMs ?? 300)
    this.wakeWindow = ms(options.wakeWindowMs ?? 2400)
    this.latencyMargin = options.latencyMarginMs ?? 120
    this.unloadMs = options.asrIdleUnloadMs ?? 60_000
    options.engine.onWake = (atSample) => this.onWakeHit(atSample)
  }

  get isRunning(): boolean {
    return this.running
  }

  async start(): Promise<void> {
    if (this.running || this.stopped) return
    await this.options.engine.start()
    if (this.stopped) return
    const recorder = this.options.createRecorder()
    this.recorder = recorder
    this.running = true
    this.anchorMs = this.options.clock.now()
    this.anchorSample = 0
    try {
      await recorder.start({
        onAudio: (samples) => this.onAudio(samples),
        onError: (error) => this.fail(`Microphone error: ${error.message}`),
      })
    } catch (error) {
      this.stop()
      throw error
    }
    if (this.stopped) return recorder.abort()
    if (this.options.residentAsr) void this.options.engine.loadAsr().catch((error) => this.events.onError?.(errorText(error), false))
  }

  /** Stops capture and the engine. An utterance in progress is discarded (never half-acted on). */
  stop(): void {
    this.stopped = true
    this.running = false
    this.capture = undefined
    this.recorder?.abort()
    this.recorder = undefined
    this.clearUnload()
    this.options.engine.stop()
  }

  /** Listening window open (follow-up, confirming, countdown): speech is captured without a wake phrase. */
  setListening(on: boolean): void {
    if (this.listening === on || this.stopped) return
    this.listening = on
    this.speechRun = 0
    if (on) {
      this.clearUnload()
      void this.options.engine.loadAsr().catch((error) => this.events.onError?.(errorText(error), false))
    } else {
      this.scheduleUnload()
    }
  }

  /** Dictating into the voice draft: wait longer before deciding the user finished. */
  setDictation(on: boolean): void {
    this.dictation = on
  }

  /** Half duplex while speaking aloud: nothing is captured and the wake engine hears silence. */
  setMuted(on: boolean): void {
    if (this.muted === on) return
    this.muted = on
    this.discardCapture()
    this.options.engine.setMuted(on)
  }

  /** Invalidate queued and in-flight recognition across a focus, playback or test boundary. */
  discardCapture(): void {
    this.captureGeneration++
    this.ignoreThrough = this.analysed = this.ring.total
    this.capture = undefined
    this.speechRun = 0
    this.events.onDecoding?.(false)
    this.scheduleUnload()
  }

  /** Capture-clock time of an absolute sample index. */
  captureMs(sample: number): number {
    return this.anchorMs - ((this.anchorSample - sample) * 1000) / SAMPLE_RATE
  }

  // ---------------------------------------------------------------------------------------------

  private onAudio(samples: Float32Array): void {
    if (!this.running) return
    const now = this.options.clock.now()
    const duration = samples.length * 1000 / SAMPLE_RATE
    if (this.lastArrival !== undefined && (now - this.lastArrival > duration + 100 || duration > 200)) {
      this.lastInterruption = this.ring.total + samples.length
      this.events.onGap?.()
    }
    this.lastArrival = now
    this.ring.push(this.muted ? new Float32Array(samples.length) : samples)
    this.options.engine.feed(samples)
    // Re-anchor on every chunk: the newest sample arrived "now", minus a conservative transport margin.
    this.anchorSample = this.ring.total
    this.anchorMs = now - this.latencyMargin
    this.analyse()
    // Never certify silence through a partly analysed frame or tentative onset.
    const through = this.capture?.start ?? (this.speechRun && this.listening ? this.speechRunStart : this.analysed)
    if (!this.muted) this.events.onWatermark?.(this.captureMs(through))
  }

  private analyse(): void {
    const frame = Math.floor((SAMPLE_RATE * FRAME_MS) / 1000)
    const base = Math.max(this.analysed, this.ring.oldest)
    const samples = this.ring.slice(base, this.ring.total)
    let chunkLevel = -100
    for (let offset = 0; offset + frame <= samples.length; offset += frame) {
      const db = toDb(rms(samples, offset, offset + frame))
      chunkLevel = Math.max(chunkLevel, db)
      if (Number.isNaN(this.noiseFloor)) this.noiseFloor = Math.min(db, -40)
      else if (db < this.noiseFloor) this.noiseFloor = this.noiseFloor * 0.8 + db * 0.2
      else if (db < this.noiseFloor + 6) this.noiseFloor = this.noiseFloor * 0.97 + db * 0.03
      const frameEnd = base + offset + frame
      this.analysed = frameEnd
      if (this.muted) continue
      if (db > speechThreshold(this.noiseFloor)) {
        this.lastInterruption = frameEnd
        if (this.speechRun === 0) this.speechRunStart = base + offset
        this.speechRun += frame
        if (this.capture) {
          this.capture.lastSpeech = frameEnd
          this.capture.speechSamples += frame
          this.capture.heardSpeech = true
        } else if (this.listening && this.speechRun >= (MIN_SPEECH_MS * SAMPLE_RATE) / 1000) {
          this.beginCapture(this.speechRunStart - this.preRoll, false, frameEnd)
          this.events.onSpeechOnset?.(this.captureMs(this.speechRunStart))
        }
      } else {
        this.speechRun = 0
      }
    }
    this.level = chunkLevel
    this.events.onLevel?.(Math.max(0, Math.min(1, (chunkLevel + 60) / 50)))
    this.checkEndpoint()
  }

  private beginCapture(start: number, viaWake: boolean, lastSpeech: number, wakeSample?: number): void {
    this.capture = { start: Math.max(start, this.ring.oldest, this.ignoreThrough), viaWake, wakeSample, lastSpeech, heardSpeech: !viaWake, speechSamples: 0 }
  }

  private onWakeHit(atSample: number): void {
    if (!this.running || this.muted || atSample <= this.ignoreThrough || this.ring.total - atSample > SAMPLE_RATE) return
    this.clearUnload()
    // Start loading the command model now: it overlaps with the user still speaking the command.
    void this.options.engine.loadAsr().catch((error) => this.events.onError?.(errorText(error), false))
    const hitMs = this.captureMs(atSample)
    this.events.onWakeCandidate?.(hitMs)
    if (this.capture) {
      // Already capturing (listening window): the wake phrase is part of this utterance.
      this.capture.viaWake = true
      this.capture.wakeSample = atSample
      return
    }
    this.beginCapture(Math.max(this.ignoreThrough, atSample - this.wakeWindow), true, Math.max(atSample, this.ring.total), atSample)
    this.events.onSpeechOnset?.(hitMs)
  }

  private checkEndpoint(): void {
    const c = this.capture
    if (!c) return
    const now = this.ring.total
    const silence = this.dictation ? this.dictationSilence : this.commandSilence
    const forced = now - c.start >= this.maxSamples
    if (!forced && now - c.lastSpeech < silence) return
    this.capture = undefined
    const end = Math.min(now, c.lastSpeech + Math.round(SAMPLE_RATE * 0.25))
    const audio = this.ring.slice(c.start, end)
    const startedAt = this.captureMs(c.start)
    const endedAt = this.captureMs(end)
    const complete = !forced
    const wakeEnd = c.wakeSample === undefined ? undefined : c.wakeSample - c.start
    const generation = this.captureGeneration
    this.decodeChain = this.decodeChain.then(() => {
      if (generation === this.captureGeneration) return this.finish(audio, wakeEnd, startedAt, endedAt, complete, now)
    })
      .catch(() => this.fail("Could not process voice input."))
  }

  private async finish(audio: Float32Array, wakeEnd: number | undefined, startedAt: number, endedAt: number, complete: boolean, endpoint: number): Promise<void> {
    if (!this.running) return
    const generation = this.captureGeneration
    this.events.onDecoding?.(true)
    let raw = ""
    try {
      await this.options.engine.loadAsr()
      if (!this.running || generation !== this.captureGeneration) return
      // Require independent evidence at the keyword hit. Later speech can
      // otherwise turn an unrelated sound into a wake phrase in the full ASR.
      if (wakeEnd !== undefined) {
        const window = audio.slice(Math.max(0, wakeEnd - this.wakeWindow), wakeEnd)
        // The spotter often fires mid-word. A silent tail avoids treating the
        // cut-off phoneme as part of the preceding wake phrase.
        const padded = new Float32Array(window.length + Math.round(SAMPLE_RATE * 0.3))
        padded.set(window)
        raw = window.length ? (await this.options.engine.decode(normalize(padded))).trim() : ""
      }
      if (!this.running || generation !== this.captureGeneration) return
      if (wakeEnd === undefined || splitWake(raw).verified) raw = (await this.options.engine.decode(normalize(audio))).trim()
    } catch (error) {
      if (!this.running || generation !== this.captureGeneration) return
      this.events.onDecoding?.(false)
      this.events.onError?.(`Recognition failed: ${errorText(error)}`, false)
      return
    }
    if (!this.running || generation !== this.captureGeneration) return
    this.events.onDecoding?.(false)
    // Speech or a discontinuity during recognition predates countdown arming.
    // Treat that turn as interrupted even if the second utterance already ended.
    complete = complete && this.lastInterruption <= endpoint
    this.scheduleUnload()
    if (wakeEnd !== undefined) {
      const split = splitWake(raw)
      if (!split.verified) {
        this.options.log?.("wake rejected by verifier")
        this.events.onWakeRejected?.(raw)
        return
      }
      this.events.onUtterance?.({ text: split.command, startedAt, endedAt, complete, viaWake: true, wakeOnly: split.command.length === 0 })
      return
    }
    if (!raw) return this.events.onWakeRejected?.("")
    this.events.onUtterance?.({ text: raw, startedAt, endedAt, complete, viaWake: false, wakeOnly: false })
  }

  private scheduleUnload(): void {
    this.clearUnload()
    if (this.listening || this.options.residentAsr) return
    this.unloadTimer = this.options.clock.setTimeout(() => {
      this.unloadTimer = undefined
      if (!this.listening && !this.capture) this.options.engine.unloadAsr()
    }, this.unloadMs)
  }

  private clearUnload(): void {
    if (this.unloadTimer !== undefined) this.options.clock.clearTimeout(this.unloadTimer)
    this.unloadTimer = undefined
  }

  private fail(message: string): void {
    if (!this.running) return
    this.stop()
    this.events.onError?.(message, true)
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
