/**
 * Offline acceptance check. No host client, planner, session, or command execution.
 * bun scripts/control-check.ts --wav sample.wav [--data-dir ...] [--model ...]
 * BUN_BE_BUN=1 opencode scripts/control-check.ts --mic
 */
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { NativeRecorder } from "../src/audio/native.ts"
import { int16ToFloat, SAMPLE_RATE } from "../src/audio/pcm.ts"
import type { Recorder } from "../src/audio/recorder.ts"
import { DEFAULT_MODEL_ID, findModel } from "../src/catalog.ts"
import { systemClock } from "../src/control/attention.ts"
import { WorkerEngine } from "../src/control/audio/engine.ts"
import { VoicePipeline } from "../src/control/audio/pipeline.ts"
import { ControlInstaller } from "../src/control/install.ts"
import { workerAsrConfig } from "../src/control/runtime.ts"
import { Installer } from "../src/install.ts"
import { defaultDataDir } from "../src/platform.ts"

const { values } = parseArgs({ options: {
  mic: { type: "boolean" }, wav: { type: "string" }, model: { type: "string", default: DEFAULT_MODEL_ID },
  "data-dir": { type: "string" }, "model-dir": { type: "string" },
} })
if (!!values.mic === !!values.wav) throw new Error("Choose --mic or --wav <16 kHz mono PCM16 WAV>.")
const base = new Installer(values["data-dir"] ?? defaultDataDir())
const files = new ControlInstaller(base)
const model = findModel(values.model!)
if (!model) throw new Error("Unknown model.")
const lib = files.controlLibPath()
if (!lib || !files.libInstalled() || !files.kwsInstalled() || !base.modelInstalled(model, values["model-dir"])) {
  throw new Error("Install the speech and wake models with /voice-control first. This check never downloads files.")
}
const asr = workerAsrConfig(model, base.modelDir(model.id, values["model-dir"]), 2)
if (!asr) throw new Error("Unsupported speech model.")

function replay(file: string): Recorder {
  const b = readFileSync(file)
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error("Expected WAV.")
  let formatOK = false
  let samples: Float32Array | undefined
  for (let i = 12; i + 8 <= b.length;) {
    const name = b.toString("ascii", i, i + 4)
    const length = b.readUInt32LE(i + 4)
    i += 8
    if (i + length > b.length) throw new Error("Truncated WAV.")
    if (name === "fmt " && length >= 16) {
      formatOK = b.readUInt16LE(i) === 1 && b.readUInt16LE(i + 2) === 1 &&
        b.readUInt32LE(i + 4) === SAMPLE_RATE && b.readUInt16LE(i + 14) === 16
    }
    if (name === "data") samples = int16ToFloat(b.subarray(i, i + length))
    i += length + (length & 1)
  }
  if (!formatOK || !samples?.length) throw new Error("Expected mono 16 kHz signed 16-bit PCM.")
  const audio = samples
  let timer: ReturnType<typeof setInterval> | undefined
  return {
    backend: "native",
    async start(handlers) {
      let i = 0
      timer = setInterval(() => {
        const block = new Float32Array(1600)
        block.set(audio.subarray(i, i + block.length))
        handlers.onAudio(block)
        i += block.length
      }, 100)
    },
    async stop() { this.abort() },
    abort() { clearInterval(timer) },
  }
}

const engine = new WorkerEngine({ lib, kws: files.kwsConfig(), asr })
const recorder = values.wav ? replay(values.wav) : new NativeRecorder(undefined, true)
let finish!: (message: string) => void
const result = new Promise<string>(resolve => { finish = resolve })
engine.onFatal = finish
let candidates = 0
const pipeline = new VoicePipeline({ engine, clock: systemClock, createRecorder: () => recorder }, {
  onWakeCandidate() { candidates++ },
  onUtterance(u) { if (u.complete && u.viaWake) finish("verified") },
  onError(message) { finish(message) },
})
let timeout: ReturnType<typeof setTimeout> | undefined
try {
  await pipeline.start()
  console.log(values.mic ? "Say “Hey OpenCode” now. Listening for up to 20 seconds." : "Replaying locally.")
  timeout = setTimeout(() => finish("No verified wake within 20 seconds."), 20_000)
  const verdict = await result
  console.log(`${process.platform}-${process.arch}, ${model.id}: ${candidates} candidate(s), ${verdict}`)
  if (verdict !== "verified") process.exitCode = 1
} finally {
  clearTimeout(timeout)
  pipeline.stop()
}
