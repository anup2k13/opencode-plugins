/**
 * Wire protocol between the TUI process and the wake/ASR worker process.
 *
 * Parent → worker (stdin): binary frames. Header is 8 bytes, little endian: u32 type, u32 payload length.
 *   AUDIO   payload: float32 mono 16 kHz samples (little endian)
 *   CONTROL payload: UTF-8 JSON `WorkerControl`
 *   DECODE  payload: u32 request id, then float32 samples
 * Worker → parent (stdout): newline-delimited JSON `WorkerEvent`. Diagnostics go to stderr.
 *
 * Audio never leaves memory: no frame is written to disk on either side.
 */

export const FRAME_AUDIO = 1
export const FRAME_CONTROL = 2
export const FRAME_DECODE = 3

/** Frames larger than this are a protocol error (60 s of audio is ~3.8 MB). */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024

export interface KwsConfig {
  readonly encoder: string
  readonly decoder: string
  readonly joiner: string
  readonly tokens: string
  /** sherpa-onnx keywords text, one phrase per line ("▁HE Y ▁O P EN ▁CO DE @HEY_OPEN_CODE"). */
  readonly keywords: string
  readonly score: number
  readonly threshold: number
  readonly maxActivePaths: number
}

export type AsrConfig =
  | { readonly kind: "whisper"; readonly encoder: string; readonly decoder: string; readonly tokens: string; readonly threads: number }
  | { readonly kind: "sense_voice"; readonly model: string; readonly tokens: string; readonly threads: number }
  | { readonly kind: "nemo_transducer"; readonly encoder: string; readonly decoder: string; readonly joiner: string; readonly tokens: string; readonly threads: number }
  | { readonly kind: "moonshine"; readonly encoder: string; readonly mergedDecoder: string; readonly tokens: string; readonly threads: number }

export type WorkerControl =
  | { readonly op: "init"; readonly lib: string; readonly kws: KwsConfig }
  | { readonly op: "loadAsr"; readonly asr: AsrConfig }
  | { readonly op: "unloadAsr" }
  /** Feed silence instead of audio to KWS while TTS is speaking (half duplex), keeping sample counts aligned. */
  | { readonly op: "mute"; readonly muted: boolean }
  | { readonly op: "shutdown" }

export type WorkerEvent =
  | { readonly type: "ready"; readonly version: string }
  /** `atSample` counts every audio sample the worker received, so the parent maps it to its capture clock. */
  | { readonly type: "wake"; readonly keyword: string; readonly atSample: number }
  | { readonly type: "asrLoaded"; readonly ms: number }
  | { readonly type: "asrUnloaded" }
  | { readonly type: "decoded"; readonly id: number; readonly text: string; readonly ms: number }
  | { readonly type: "error"; readonly message: string; readonly fatal: boolean; readonly id?: number }

export function encodeFrame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, type, true)
  dv.setUint32(4, payload.byteLength, true)
  out.set(payload, 8)
  return out
}

export function encodeAudio(samples: Float32Array): Uint8Array {
  return encodeFrame(FRAME_AUDIO, new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength))
}

export function encodeControl(control: WorkerControl): Uint8Array {
  return encodeFrame(FRAME_CONTROL, new TextEncoder().encode(JSON.stringify(control)))
}

export function encodeDecode(id: number, samples: Float32Array): Uint8Array {
  const payload = new Uint8Array(4 + samples.byteLength)
  new DataView(payload.buffer).setUint32(0, id, true)
  payload.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), 4)
  return encodeFrame(FRAME_DECODE, payload)
}

export interface Frame {
  readonly type: number
  readonly payload: Uint8Array
}

/** Incremental frame parser for a byte stream (frames may arrive split or merged). */
export class FrameReader {
  private buf = new Uint8Array(0)

  push(chunk: Uint8Array): Frame[] {
    const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength)
    merged.set(this.buf)
    merged.set(chunk, this.buf.byteLength)
    this.buf = merged
    const frames: Frame[] = []
    for (;;) {
      if (this.buf.byteLength < 8) break
      const dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength)
      const type = dv.getUint32(0, true)
      const len = dv.getUint32(4, true)
      if (len > MAX_FRAME_BYTES) throw new Error(`Frame too large: ${len} bytes`)
      if (this.buf.byteLength < 8 + len) break
      frames.push({ type, payload: this.buf.slice(8, 8 + len) })
      this.buf = this.buf.slice(8 + len)
    }
    return frames
  }
}

/** Float32 view over a payload, copying when the payload isn't 4-byte aligned. */
export function payloadSamples(payload: Uint8Array, offset = 0): Float32Array {
  const bytes = payload.byteLength - offset
  const count = Math.floor(bytes / 4)
  if ((payload.byteOffset + offset) % 4 === 0) return new Float32Array(payload.buffer, payload.byteOffset + offset, count)
  return new Float32Array(payload.slice(offset, offset + count * 4).buffer)
}

/** Splits newline-delimited JSON across chunk boundaries. */
export class LineReader {
  private pending = ""

  push(chunk: string): string[] {
    this.pending += chunk
    const lines = this.pending.split("\n")
    this.pending = lines.pop() ?? ""
    return lines.filter((l) => l.trim().length > 0)
  }
}
