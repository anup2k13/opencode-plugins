import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { findModel } from "../src/catalog.ts"
import { SAMPLE_RATE } from "../src/audio/pcm.ts"
import type { Recorder, RecorderHandlers } from "../src/audio/recorder.ts"
import { VoiceController, type ControllerHost, type Status } from "../src/controller.ts"
import { defaultSettings, type Settings } from "../src/settings.ts"
import type { transcribe } from "../src/transcribe.ts"

// Fake "installed" engine and model so the controller skips setup.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-ctl-"))
const modelDir = path.join(root, "model")
fs.mkdirSync(modelDir)
for (const file of findModel("moonshine-tiny-en")!.files) fs.writeFileSync(path.join(modelDir, file.name), "x")
const recognizerPath = path.join(root, "sherpa-onnx-offline")
fs.writeFileSync(recognizerPath, "")
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

function chunk(seconds: number, amplitude: number, kind: "speech" | "noise"): Float32Array {
  const out = new Float32Array(Math.floor(seconds * SAMPLE_RATE))
  let seed = 11
  for (let i = 0; i < out.length; i++) {
    if (kind === "speech") out[i] = Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE) * amplitude
    else {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      out[i] = ((seed / 0x7fffffff) * 2 - 1) * amplitude
    }
  }
  return out
}

class FakeRecorder implements Recorder {
  readonly backend = "native" as const
  handlers?: RecorderHandlers
  stopped = false
  async start(handlers: RecorderHandlers) {
    this.handlers = handlers
  }
  async stop() {
    this.stopped = true
  }
  abort() {
    this.stopped = true
  }
  /** Feeds audio in 100 ms pieces, as a real microphone would. */
  feed(samples: Float32Array) {
    for (let at = 0; at < samples.length && !this.stopped; at += 1600) this.handlers!.onAudio(samples.subarray(at, at + 1600))
  }
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out")
    await tick()
  }
}

function setup(overrides: Partial<Settings> = {}, transcriber?: typeof transcribe) {
  const settings: Settings = {
    ...defaultSettings(),
    model: "moonshine-tiny-en",
    dataDir: root,
    recognizerPath,
    modelDir,
    sounds: false,
    livePreview: false,
    ...overrides,
  }
  const recorder = new FakeRecorder()
  const events = { inserted: [] as string[], submits: 0, toasts: [] as string[], phases: [] as Status["phase"][] }
  const host: ControllerHost = {
    settings: () => settings,
    setStatus: (status) => {
      if (events.phases.at(-1) !== status.phase) events.phases.push(status.phase)
    },
    toast: (message) => void events.toasts.push(message),
    alert: async (title, message) => void events.toasts.push(`ALERT ${title}: ${message}`),
    confirmInstall: async () => false,
    captureTarget: () => {},
    insert: (text) => (events.inserted.push(text), true),
    submit: () => void events.submits++,
    shortcut: () => "ctrl+x v",
  }
  const fakeTranscribe: typeof transcribe = async () => ({ text: "Run the tests please.", speechSeconds: 1.5, elapsedMs: 1 })
  const controller = new VoiceController(host, { createRecorder: () => recorder, transcribe: transcriber ?? fakeTranscribe })
  return { controller, recorder, events }
}

describe("auto-stop dictation", () => {
  test("stops by itself after a pause, inserts the text and does NOT send", async () => {
    const { controller, recorder, events } = setup()
    await controller.toggle("handsfree")
    expect(controller.phase).toBe("recording")
    recorder.feed(chunk(0.5, 0.002, "noise"))
    recorder.feed(chunk(1.5, 0.3, "speech"))
    recorder.feed(chunk(1.0, 0.002, "noise"))
    expect(controller.phase).toBe("recording") // 1 s pause < 1.8 s: keep listening
    recorder.feed(chunk(1.2, 0.002, "noise"))
    await until(() => events.inserted.length > 0)
    expect(recorder.stopped).toBe(true)
    expect(events.inserted).toEqual(["Run the tests please."])
    await tick(60)
    expect(events.submits).toBe(0)
    expect(controller.phase).toBe("idle")
    expect(events.toasts.some((t) => t.includes("Press Enter to send"))).toBe(true)
  })

  test("a short mid-sentence pause does not stop it", async () => {
    const { controller, recorder, events } = setup({ silenceStopMs: 1800 })
    await controller.toggle("handsfree")
    recorder.feed(chunk(1, 0.3, "speech"))
    recorder.feed(chunk(1.2, 0.002, "noise"))
    recorder.feed(chunk(1, 0.3, "speech"))
    expect(controller.phase).toBe("recording")
    expect(events.inserted).toEqual([])
    controller.cancel()
  })

  test("does not stop before any speech is heard", async () => {
    const { controller, recorder } = setup()
    await controller.toggle("handsfree")
    recorder.feed(chunk(5, 0.002, "noise"))
    expect(controller.phase).toBe("recording")
    controller.cancel()
  })

  test("with auto-stop off (toggle mode) a pause does not stop recording", async () => {
    const { controller, recorder } = setup()
    await controller.toggle("toggle")
    recorder.feed(chunk(1, 0.3, "speech"))
    recorder.feed(chunk(4, 0.002, "noise"))
    expect(controller.phase).toBe("recording")
    controller.cancel()
  })
})

describe("Enter during dictation", () => {
  test("while recording: stops, inserts and sends", async () => {
    const { controller, recorder, events } = setup()
    await controller.toggle("handsfree")
    recorder.feed(chunk(1, 0.3, "speech"))
    expect(controller.requestSubmit()).toBe(true)
    await until(() => events.submits > 0)
    expect(events.inserted).toEqual(["Run the tests please."])
  })

  test("while transcribing: waits for the text, then sends it", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow: typeof transcribe = async () => {
      await gate
      return { text: "Add a dark mode toggle.", speechSeconds: 1.5, elapsedMs: 1 }
    }
    const { controller, recorder, events } = setup({}, slow)
    await controller.toggle("handsfree")
    recorder.feed(chunk(1, 0.3, "speech"))
    recorder.feed(chunk(2, 0.002, "noise"))
    await until(() => controller.phase === "transcribing")
    expect(controller.requestSubmit()).toBe(true)
    await tick(20)
    expect(events.submits).toBe(0) // not before the text is in the prompt
    release()
    await until(() => events.submits > 0)
    expect(events.inserted).toEqual(["Add a dark mode toggle."])
  })

  test("when idle, Enter is left to OpenCode", () => {
    const { controller } = setup()
    expect(controller.requestSubmit()).toBe(false)
  })

  test("nothing recognised: nothing is sent", async () => {
    const empty: typeof transcribe = async () => ({ text: "", speechSeconds: 0, elapsedMs: 1 })
    const { controller, recorder, events } = setup({}, empty)
    await controller.toggle("handsfree")
    recorder.feed(chunk(1, 0.3, "speech"))
    controller.requestSubmit()
    await until(() => controller.phase === "idle")
    await tick(60)
    expect(events.submits).toBe(0)
    expect(events.inserted).toEqual([])
  })
})
