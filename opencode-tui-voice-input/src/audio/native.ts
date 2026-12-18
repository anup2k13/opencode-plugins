/**
 * Microphone capture through OpenTUI's built-in audio engine (miniaudio:
 * CoreAudio on macOS, WASAPI on Windows, PulseAudio/ALSA on Linux). It ships
 * inside OpenCode itself, so nothing extra has to be installed.
 */
import * as OpenTUI from "@opentui/core"
import { encodeWav, resample, SAMPLE_RATE, tone } from "./pcm.ts"
import { RecorderUnavailableError, type InputDevice, type Recorder, type RecorderHandlers } from "./recorder.ts"

type AudioInstance = OpenTUI.Audio
type CaptureStream = OpenTUI.AudioCaptureStream

function audioClass(): typeof OpenTUI.Audio | undefined {
  const candidate = (OpenTUI as Record<string, unknown>).Audio as typeof OpenTUI.Audio | undefined
  return candidate && typeof candidate.create === "function" ? candidate : undefined
}

export function nativeAudioAvailable(): boolean {
  const Audio = audioClass()
  return !!Audio && typeof Audio.prototype.openCapture === "function"
}

function createAudio(): AudioInstance {
  const Audio = audioClass()
  if (!Audio) throw new RecorderUnavailableError("This OpenCode build has no built-in audio capture")
  return Audio.create({ sampleRate: SAMPLE_RATE })
}

export function listNativeDevices(): InputDevice[] {
  if (!nativeAudioAvailable()) return []
  const audio = createAudio()
  try {
    return (audio.listCaptureDevices() ?? []).map((device) => ({
      id: device.name,
      name: device.name,
      isDefault: device.isDefault,
    }))
  } finally {
    audio.dispose()
  }
}

export class NativeRecorder implements Recorder {
  readonly backend = "native" as const
  private audio: AudioInstance | undefined
  private capture: CaptureStream | undefined
  private reader: ReturnType<CaptureStream["readable"]["getReader"]> | undefined
  private pump: Promise<void> | undefined
  private stopping = false

  /** @param device capture device name, or undefined for the system default. */
  constructor(private readonly device?: string, private readonly strictDevice = false) {}

  async start(handlers: RecorderHandlers): Promise<void> {
    const audio = createAudio()
    this.audio = audio
    try {
      if (this.device) {
        const match = (audio.listCaptureDevices() ?? []).find((device) => device.name === this.device)
        if (match) audio.selectCaptureDevice(match.index)
        else if (this.strictDevice) throw new Error("Selected microphone unavailable. Choose a microphone with /voice-mic.")
      }
      const capture = await audio.openCapture({ channels: 1, chunkFrames: 1600, capacityFrames: SAMPLE_RATE * 4 })
      this.capture = capture
      if (this.stopping) {
        this.release()
        return
      }
      capture.on("error", (error) => {
        if (!this.stopping) handlers.onError(error instanceof Error ? error : new Error(String(error)))
      })
      const rate = capture.sampleRate || SAMPLE_RATE
      const reader = capture.readable.getReader()
      this.reader = reader
      this.pump = (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done || !value) {
              if (this.strictDevice && !this.stopping) handlers.onError(new Error("Microphone disconnected."))
              break
            }
            const mono = capture.channels > 1 ? downmix(value, capture.channels) : value
            handlers.onAudio(rate === SAMPLE_RATE ? new Float32Array(mono) : resample(mono, rate, SAMPLE_RATE))
          }
        } catch (error) {
          if (!this.stopping) handlers.onError(error instanceof Error ? error : new Error(String(error)))
        }
      })()
    } catch (error) {
      this.release()
      throw error
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) return
    // Keep listening a moment so the last syllable is not clipped.
    await new Promise((resolve) => setTimeout(resolve, 180))
    this.stopping = true
    try {
      this.capture?.stop()
    } catch {}
    await this.reader?.cancel().catch(() => {})
    await Promise.race([this.pump, new Promise((resolve) => setTimeout(resolve, 500))])
    this.release()
  }

  abort(): void {
    this.stopping = true
    this.reader?.cancel().catch(() => {})
    this.release()
  }

  private release() {
    try {
      this.capture?.dispose()
    } catch {}
    try {
      this.audio?.dispose()
    } catch {}
    this.capture = undefined
    this.audio = undefined
    this.reader = undefined
  }
}

function downmix(samples: Float32Array, channels: number): Float32Array {
  const frames = Math.floor(samples.length / channels)
  const out = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) sum += samples[i * channels + c]!
    out[i] = sum / channels
  }
  return out
}

// ---------------------------------------------------------------------------
// Audio cues
// ---------------------------------------------------------------------------

export type Cue = "start" | "stop" | "cancel" | "error"

const CUES: Record<Cue, readonly number[]> = {
  start: [660, 990],
  stop: [990, 660],
  cancel: [440],
  error: [330, 247],
}

/** Plays a short tone through OpenTUI's audio engine. Never throws. */
export async function playCue(cue: Cue, volume = 0.5): Promise<void> {
  if (!audioClass()) return
  let audio: AudioInstance | undefined
  try {
    const Audio = audioClass()!
    audio = Audio.create({ sampleRate: 44100 })
    const samples = tone(CUES[cue], cue === "cancel" ? 90 : 70, 44100)
    const sound = audio.loadSound(encodeWav(samples, 44100))
    if (sound == null) return
    audio.play(sound, { volume })
    await new Promise((resolve) => setTimeout(resolve, (samples.length / 44100) * 1000 + 120))
  } catch {
    // Cues are optional.
  } finally {
    try {
      audio?.dispose()
    } catch {}
  }
}
