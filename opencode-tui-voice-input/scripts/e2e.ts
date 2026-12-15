/**
 * End-to-end check outside the TUI: downloads the engine and a model into a
 * throwaway folder, then transcribes a WAV file.
 *
 *   bun scripts/e2e.ts <file.wav> [model-id] [data-dir]
 *
 * Network is used only to download the pinned files.
 */
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { findModel } from "../src/catalog.ts"
import { concat, int16ToFloat, resample, SAMPLE_RATE } from "../src/audio/pcm.ts"
import { Installer } from "../src/install.ts"
import { cleanTranscript } from "../src/text.ts"
import { transcribe } from "../src/transcribe.ts"
import { defaultThreads } from "../src/platform.ts"

const [wavPath, modelId = "moonshine-tiny-en", dataDirArg] = process.argv.slice(2)
if (!wavPath) {
  console.error("usage: bun scripts/e2e.ts <file.wav> [model-id] [data-dir]")
  process.exit(2)
}
const model = findModel(modelId)
if (!model) throw new Error(`unknown model ${modelId}`)

const dataDir = dataDirArg ?? (await fs.mkdtemp(path.join(os.tmpdir(), "voice-e2e-")))
const installer = new Installer(dataDir)
let last = 0
const progress = (p: { label: string; received: number; total: number }) => {
  const pct = p.total ? Math.floor((p.received / p.total) * 100) : 0
  if (pct >= last + 25 || pct === 100) {
    last = pct === 100 ? 0 : pct
    console.log(`  ${p.label}: ${pct}%`)
  }
}

console.log(`data dir: ${dataDir}`)
if (!installer.runtimeInstalled()) {
  console.log("installing runtime…")
  await installer.installRuntime(progress)
}
if (!installer.modelInstalled(model)) {
  console.log(`installing ${model.name}…`)
  await installer.installModel(model, progress)
}
console.log("installed files:", (await fs.readdir(installer.runtimeDir())).join(", "))

function readWav(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 12
  let rate = SAMPLE_RATE
  let channels = 1
  while (offset + 8 <= bytes.length) {
    const id = new TextDecoder().decode(bytes.subarray(offset, offset + 4))
    const size = view.getUint32(offset + 4, true)
    if (id === "fmt ") {
      channels = view.getUint16(offset + 10, true)
      rate = view.getUint32(offset + 12, true)
    }
    if (id === "data") {
      let samples = int16ToFloat(bytes.subarray(offset + 8, offset + 8 + size))
      if (channels > 1) samples = samples.filter((_, i) => i % channels === 0)
      return resample(samples, rate, SAMPLE_RATE)
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

const audio = readWav(new Uint8Array(await fs.readFile(wavPath)))
const options = {
  recognizer: installer.recognizerPath(),
  model,
  modelDir: installer.modelDir(model.id),
  language: "auto",
  threads: defaultThreads(),
}

const clean = (text: string, speechSeconds: number) =>
  cleanTranscript(text, { removeFillers: true, voiceCommands: false, replacements: {}, speechSeconds }).text

const short = await transcribe(audio, options)
console.log(`\nshort (${(audio.length / SAMPLE_RATE).toFixed(1)}s audio, ${short.elapsedMs} ms):\n  ${clean(short.text, short.speechSeconds)}`)

const silence = new Float32Array(SAMPLE_RATE * 0.8)
const long = concat([audio, silence, audio, silence, audio, silence, audio, silence, audio])
const longResult = await transcribe(long, options)
console.log(`\nlong (${(long.length / SAMPLE_RATE).toFixed(1)}s audio, chunked at ${model.maxChunkSec}s, ${longResult.elapsedMs} ms):\n  ${clean(longResult.text, longResult.speechSeconds)}`)

const quiet = await transcribe(new Float32Array(SAMPLE_RATE * 2), options)
console.log(`\nsilence → ${JSON.stringify(quiet.text)} (expected empty, recognizer not even started)`)
