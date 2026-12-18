/**
 * Wake and command-recognition worker. Runs as a child process (`BUN_BE_BUN=1 <opencode> worker.ts`), so the
 * native sherpa-onnx code is isolated from the TUI. Reads binary frames on stdin, writes JSON lines on stdout.
 *
 * - Always: streams audio through the keyword spotter and reports `wake` with the sample position.
 * - On request: loads the command recogniser, decodes in-memory clips, unloads.
 * Exits when stdin closes or on `shutdown`.
 */
import type { Pointer } from "bun:ffi"
import { rms, SAMPLE_RATE } from "../../audio/pcm.ts"
import { FRAME_AUDIO, FRAME_CONTROL, FRAME_DECODE, FrameReader, payloadSamples, type WorkerControl, type WorkerEvent } from "./protocol.ts"
import { loadSherpa, type Sherpa } from "./sherpa-ffi.ts"

function emit(event: WorkerEvent): void {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

let sherpa: Sherpa | undefined
let spotter: Pointer | undefined
let stream: Pointer | undefined
let alternate: Pointer | undefined
let lastHit = -SAMPLE_RATE
let recognizer: Pointer | undefined
let samplesSeen = 0
let muted = false
const preRoll = new Float32Array(SAMPLE_RATE)
let buffered = 0
let activeUntil = 0

function handleControl(control: WorkerControl): void {
  switch (control.op) {
    case "init": {
      sherpa = loadSherpa(control.lib)
      spotter = sherpa.createKeywordSpotter(control.kws)
      stream = sherpa.createKeywordStream(spotter)
      emit({ type: "ready", version: sherpa.version() })
      return
    }
    case "loadAsr": {
      if (!sherpa) throw new Error("Worker not initialised")
      if (recognizer) {
        emit({ type: "asrLoaded", ms: 0 })
        return
      }
      const started = performance.now()
      recognizer = sherpa.createOfflineRecognizer(control.asr)
      emit({ type: "asrLoaded", ms: Math.round(performance.now() - started) })
      return
    }
    case "unloadAsr": {
      if (sherpa && recognizer) sherpa.destroyOfflineRecognizer(recognizer)
      recognizer = undefined
      emit({ type: "asrUnloaded" })
      return
    }
    case "mute":
      muted = control.muted
      if (muted) {
        buffered = activeUntil = 0
        if (stream && sherpa) sherpa.destroyStream(stream)
        if (alternate && sherpa) sherpa.destroyStream(alternate)
        alternate = undefined
        stream = undefined
      }
      return
    case "shutdown":
      shutdown(0)
  }
}

function handleAudio(samples: Float32Array): void {
  samplesSeen += samples.length
  if (!sherpa || !spotter || muted || !samples.length) return
  // Skip inference below -54 dBFS. Keep a second of context and flush the
  // detector for a full second after speech. Preserve stream context between bursts.
  for (let i = 0; i < samples.length; i += 320) {
    if (rms(samples, i, Math.min(i + 320, samples.length)) > 0.002) {
      activeUntil = samplesSeen + SAMPLE_RATE
      break
    }
  }
  if (samplesSeen > activeUntil) {
    const tail = samples.subarray(-preRoll.length)
    preRoll.copyWithin(0, tail.length)
    preRoll.set(tail, preRoll.length - tail.length)
    buffered = Math.min(preRoll.length, buffered + tail.length)
    return
  }
  stream ??= sherpa.createKeywordStream(spotter)
  // Two alignments of the same detector, sharing one set of model weights.
  if (!alternate) {
    alternate = sherpa.createKeywordStream(spotter)
    sherpa.acceptWaveform(alternate, new Float32Array(1280))
  }
  for (const channel of [stream, alternate]) {
    if (buffered) sherpa.acceptWaveform(channel, preRoll.subarray(-buffered))
    sherpa.acceptWaveform(channel, samples)
    for (const hit of sherpa.pollKeywords(spotter, channel)) {
      if (samplesSeen - lastHit < SAMPLE_RATE) continue
      lastHit = samplesSeen
      emit({ type: "wake", keyword: hit.keyword, atSample: samplesSeen })
    }
  }
  buffered = 0
}

function handleDecode(id: number, samples: Float32Array): void {
  if (!sherpa || !recognizer) {
    emit({ type: "error", message: "The speech model isn't loaded.", fatal: false, id })
    return
  }
  const started = performance.now()
  const text = sherpa.decode(recognizer, new Float32Array(samples))
  emit({ type: "decoded", id, text, ms: Math.round(performance.now() - started) })
}

function shutdown(code: number): never {
  try {
    if (sherpa) {
      if (recognizer) sherpa.destroyOfflineRecognizer(recognizer)
      if (stream) sherpa.destroyStream(stream)
      if (alternate) sherpa.destroyStream(alternate)
      if (spotter) sherpa.destroyKeywordSpotter(spotter)
    }
  } catch {
    // exiting anyway
  }
  process.exit(code)
}

const reader = new FrameReader()
process.stdin.on("data", (chunk: Buffer) => {
  let frames
  try {
    frames = reader.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
  } catch (error) {
    emit({ type: "error", message: error instanceof Error ? error.message : String(error), fatal: true })
    shutdown(2)
  }
  for (const frame of frames) {
    let decodeID: number | undefined
    try {
      if (frame.type === FRAME_AUDIO) handleAudio(payloadSamples(frame.payload))
      else if (frame.type === FRAME_CONTROL) handleControl(JSON.parse(new TextDecoder().decode(frame.payload)) as WorkerControl)
      else if (frame.type === FRAME_DECODE) {
        decodeID = new DataView(frame.payload.buffer, frame.payload.byteOffset, 4).getUint32(0, true)
        handleDecode(decodeID, payloadSamples(frame.payload, 4))
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // Initialisation failures are fatal; a failed decode or model load is reported and the worker carries on.
      const fatal = frame.type === FRAME_AUDIO || (frame.type === FRAME_CONTROL && !spotter)
      emit({ type: "error", message, fatal, ...(decodeID !== undefined ? { id: decodeID } : {}) })
      if (fatal) shutdown(1)
    }
  }
})
process.stdin.on("end", () => shutdown(0))
process.on("SIGTERM", () => shutdown(0))
