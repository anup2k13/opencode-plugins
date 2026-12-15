/**
 * Records a few seconds through OpenCode's built-in audio engine (the same path
 * the plugin uses) and reports levels. Optionally transcribes with an installed model.
 *
 *   BUN_BE_BUN=1 opencode scripts/mic-check.ts [seconds] [data-dir] [model-id]
 */
import { findModel } from "../src/catalog.ts"
import { listNativeDevices, nativeAudioAvailable, NativeRecorder, playCue } from "../src/audio/native.ts"
import { concat, peak, rms, SAMPLE_RATE, speechSpan, toDb } from "../src/audio/pcm.ts"
import { Installer } from "../src/install.ts"
import { defaultDataDir, defaultThreads, microphonePermissionHint } from "../src/platform.ts"
import { transcribe } from "../src/transcribe.ts"

const seconds = Number(process.argv[2] ?? 3)
const dataDir = process.argv[3] ?? defaultDataDir()
const model = findModel(process.argv[4] ?? "parakeet-v3")!

console.log("native audio available:", nativeAudioAvailable())
console.log("devices:", listNativeDevices())

await playCue("start", 0.4)
const chunks: Float32Array[] = []
const recorder = new NativeRecorder()
const t0 = Date.now()
await recorder.start({ onAudio: (samples) => chunks.push(samples), onError: (error) => console.error("capture error:", error) })
console.log(`recording ${seconds}s (started in ${Date.now() - t0} ms)… speak now`)
await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
await recorder.stop()
await playCue("stop", 0.4)

const audio = concat(chunks)
console.log(`captured ${(audio.length / SAMPLE_RATE).toFixed(2)}s in ${chunks.length} chunks, peak ${peak(audio).toFixed(4)}, rms ${toDb(rms(audio)).toFixed(1)} dBFS`)
if (peak(audio) === 0) console.log(`all zeros → ${microphonePermissionHint()}`)
console.log("speech detected:", !!speechSpan(audio))

const installer = new Installer(dataDir)
if (installer.runtimeInstalled() && installer.modelInstalled(model)) {
  const result = await transcribe(audio, {
    recognizer: installer.recognizerPath(),
    model,
    modelDir: installer.modelDir(model.id),
    language: "auto",
    threads: defaultThreads(),
  })
  console.log(`transcript (${result.elapsedMs} ms): ${JSON.stringify(result.text)}`)
} else {
  console.log(`(${model.id} not installed in ${dataDir}; skipping transcription)`)
}
process.exit(0)
