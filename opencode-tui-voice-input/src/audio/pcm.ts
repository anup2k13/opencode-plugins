/** Pure helpers for mono float32 PCM in [-1, 1]. */

export const SAMPLE_RATE = 16000

export function rms(samples: Float32Array, start = 0, end = samples.length): number {
  let sum = 0
  const n = Math.max(0, end - start)
  if (n === 0) return 0
  for (let i = start; i < end; i++) {
    const value = samples[i]!
    sum += value * value
  }
  return Math.sqrt(sum / n)
}

export function toDb(value: number): number {
  return value <= 1e-9 ? -100 : 20 * Math.log10(value)
}

export function peak(samples: Float32Array): number {
  let max = 0
  for (let i = 0; i < samples.length; i++) {
    const value = Math.abs(samples[i]!)
    if (value > max) max = value
  }
  return max
}

export function concat(chunks: readonly Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

export function int16ToFloat(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.byteLength / 2)
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2)
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}

/** Linear resampler; good enough for speech going into a 16 kHz model. */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to || samples.length === 0) return samples
  const ratio = from / to
  const length = Math.max(1, Math.floor(samples.length / ratio))
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const position = i * ratio
    const index = Math.floor(position)
    const fraction = position - index
    const a = samples[index] ?? 0
    const b = samples[index + 1] ?? a
    out[i] = a + (b - a) * fraction
  }
  return out
}

/** 16-bit mono WAV. */
export function encodeWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Uint8Array {
  const dataBytes = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  ascii(0, "RIFF")
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, "WAVE")
  ascii(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, "data")
  view.setUint32(40, dataBytes, true)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!))
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
  }
  return new Uint8Array(buffer)
}

/** Short sine tone with fades, used for start/stop cues. */
export function tone(frequencies: readonly number[], durationMs: number, sampleRate = 44100, gain = 0.25): Float32Array {
  const perTone = Math.floor((sampleRate * durationMs) / 1000)
  const out = new Float32Array(perTone * frequencies.length)
  const fade = Math.floor(sampleRate * 0.008)
  frequencies.forEach((frequency, index) => {
    for (let i = 0; i < perTone; i++) {
      const envelope = Math.min(1, i / fade, (perTone - i) / fade)
      out[index * perTone + i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * gain * envelope
    }
  })
  return out
}

// ---------------------------------------------------------------------------
// Energy-based voice activity analysis
// ---------------------------------------------------------------------------

export const FRAME_MS = 30

export interface Analysis {
  readonly frameSize: number
  /** dBFS per 30 ms frame. */
  readonly frames: Float32Array
  readonly noiseFloor: number
  readonly threshold: number
}

function percentile(values: Float32Array, p: number): number {
  if (values.length === 0) return -100
  const sorted = Array.from(values).sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))]!
}

export function analyze(samples: Float32Array, sampleRate = SAMPLE_RATE): Analysis {
  const frameSize = Math.max(1, Math.floor((sampleRate * FRAME_MS) / 1000))
  const count = Math.ceil(samples.length / frameSize)
  const frames = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    frames[i] = toDb(rms(samples, i * frameSize, Math.min(samples.length, (i + 1) * frameSize)))
  }
  const noiseFloor = Math.min(-35, percentile(frames, 0.15))
  const threshold = speechThreshold(noiseFloor)
  return { frameSize, frames, noiseFloor, threshold }
}

/** Level a frame must exceed to count as speech, given the background noise level. */
export function speechThreshold(noiseFloor: number): number {
  return Math.max(noiseFloor + 12, -50)
}

export interface Span {
  readonly start: number
  readonly end: number
}

/**
 * Finds where speech starts and ends, keeping some padding so the model hears
 * whole words. Returns undefined when there is not enough speech.
 */
export function speechSpan(
  samples: Float32Array,
  sampleRate = SAMPLE_RATE,
  options: { minSpeechMs?: number; padMs?: number } = {},
): Span | undefined {
  const minSpeechMs = options.minSpeechMs ?? 250
  const padMs = options.padMs ?? 300
  const { frames, frameSize, threshold } = analyze(samples, sampleRate)
  let first = -1
  let last = -1
  let voiced = 0
  for (let i = 0; i < frames.length; i++) {
    if (frames[i]! > threshold) {
      if (first < 0) first = i
      last = i
      voiced++
    }
  }
  if (first < 0 || voiced * FRAME_MS < minSpeechMs) return undefined
  const pad = Math.floor((sampleRate * padMs) / 1000)
  return {
    start: Math.max(0, first * frameSize - pad),
    end: Math.min(samples.length, (last + 1) * frameSize + pad),
  }
}

/**
 * Splits audio into pieces no longer than `maxSec`, cutting at the quietest
 * moment in the last part of each window so words are not chopped in half.
 */
export function splitAtPauses(samples: Float32Array, maxSec: number, sampleRate = SAMPLE_RATE): Span[] {
  const max = Math.floor(maxSec * sampleRate)
  if (samples.length <= max) return [{ start: 0, end: samples.length }]
  const { frames, frameSize } = analyze(samples, sampleRate)
  const spans: Span[] = []
  let start = 0
  while (samples.length - start > max) {
    const windowStart = start + Math.floor(max * 0.5)
    const windowEnd = start + max
    let bestFrame = Math.floor(windowEnd / frameSize) - 1
    let bestLevel = Number.POSITIVE_INFINITY
    for (let frame = Math.floor(windowStart / frameSize); frame < Math.floor(windowEnd / frameSize); frame++) {
      // Average three frames so a single quiet blip is not mistaken for a pause.
      const level = ((frames[frame - 1] ?? 0) + (frames[frame] ?? 0) + (frames[frame + 1] ?? 0)) / 3
      if (level < bestLevel) {
        bestLevel = level
        bestFrame = frame
      }
    }
    const cut = Math.min(windowEnd, Math.max(start + 1, bestFrame * frameSize + Math.floor(frameSize / 2)))
    spans.push({ start, end: cut })
    start = cut
  }
  spans.push({ start, end: samples.length })
  return spans
}

/** Boosts quiet recordings so the peak sits around -6 dBFS. Never attenuates. */
export function normalize(samples: Float32Array, targetPeak = 0.5, maxGain = 8): Float32Array {
  const current = peak(samples)
  if (current <= 1e-6 || current >= targetPeak) return samples
  const gain = Math.min(maxGain, targetPeak / current)
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = samples[i]! * gain
  return out
}

const BARS = "▁▂▃▄▅▆▇█"

/** Maps a dBFS level to 0..1 for meters. */
export function levelToUnit(db: number): number {
  return Math.max(0, Math.min(1, (db + 60) / 50))
}

export function meter(levels: readonly number[]): string {
  return levels.map((level) => BARS[Math.min(BARS.length - 1, Math.round(level * (BARS.length - 1)))]).join("")
}
