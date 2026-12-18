import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Recorder, RecorderHandlers } from "../../src/audio/recorder.ts"
import { DEFAULT_MODEL_ID, MODELS, findModel } from "../../src/catalog.ts"
import type { SpeechEngine } from "../../src/control/audio/engine.ts"
import { buildCatalog } from "../../src/control/catalog.ts"
import type { HostData } from "../../src/control/hostdata.ts"
import { ControlInstaller, KWS_MODEL } from "../../src/control/install.ts"
import { VoiceControlRuntime, controlSettings, workerAsrConfig } from "../../src/control/runtime.ts"
import type { HudModel } from "../../src/control/session.ts"
import { Installer } from "../../src/install.ts"
import { defaultSettings } from "../../src/settings.ts"
import { FakeClock } from "./fake-clock.ts"
import { FakeHost } from "./fake-host.ts"
import { decodeFrames } from "./pipeline-helpers.ts"

const SR = 16000

class StubEngine implements SpeechEngine {
  onWake?: (atSample: number) => void
  onFatal?: (message: string) => void
  fed = 0
  muted = false
  asrLoaded = false
  transcript = ""
  async start() {}
  feed(samples: Float32Array) {
    this.fed += samples.length
  }
  setMuted(m: boolean) {
    this.muted = m
  }
  async loadAsr() {}
  unloadAsr() {}
  async decode() {
    return this.transcript
  }
  stop() {}
}

class StubRecorder implements Recorder {
  readonly backend = "native" as const
  handlers?: RecorderHandlers
  async start(h: RecorderHandlers) {
    this.handlers = h
  }
  async stop() {}
  abort() {}
}

function tone(kind: "speech" | "silence"): Float32Array {
  const out = new Float32Array(SR / 10)
  for (let i = 0; i < out.length; i++) out[i] = kind === "speech" ? Math.sin(i / 3) * 0.3 : 0.0001
  return out
}

function makeInstalledDataDir(): { dir: string; installer: Installer; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "sayso-rt-"))
  const installer = new Installer(dir)
  const control = new ControlInstaller(installer)
  const model = findModel(DEFAULT_MODEL_ID)!

  mkdirSync(installer.runtimeDir(), { recursive: true })
  writeFileSync(path.join(installer.runtimeDir(), ".installed.json"), "{}")
  writeFileSync(installer.recognizerPath(), "stub")
  const lib = control.controlLibPath()
  if (lib) writeFileSync(lib, "stub")

  const mdir = installer.modelDir(model.id)
  mkdirSync(mdir, { recursive: true })
  writeFileSync(path.join(mdir, ".installed.json"), "{}")
  for (const f of model.files) writeFileSync(path.join(mdir, f.name), "stub")

  const kdir = control.kwsDir()
  mkdirSync(kdir, { recursive: true })
  writeFileSync(path.join(kdir, ".installed.json"), "{}")
  for (const f of KWS_MODEL.files) writeFileSync(path.join(kdir, f.name), "stub")

  return { dir, installer, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

describe("workerAsrConfig and controlSettings", () => {
  test("maps supported dictation models to in-memory worker configs", () => {
    for (const model of MODELS) {
      const cfg = workerAsrConfig(model, "/models", 2)
      expect(cfg).toBeDefined()
      expect(cfg?.kind).toBe(model.kind)
      expect(cfg?.threads).toBe(2)
    }
  })

  test("offline mode forces plannerEnabled false and normalizes custom phrases", () => {
    const s = { ...defaultSettings(), offline: true, vcPlannerModel: "anthropic/claude-haiku", vcCustomPhrases: { "  Ship It! ": "/commit" } }
    const cs = controlSettings(s)
    expect(cs.plannerEnabled).toBe(false)
    expect(cs.customPhrases).toEqual({ "ship it": "/commit" })
  })
})

describe("VoiceControlRuntime wake test and focus safety", () => {
  test("waitForWake verifies the wake phrase without executing commands", async () => {
    const env = makeInstalledDataDir()
    const clock = new FakeClock(10_000)
    const host = new FakeHost()
    const engine = new StubEngine()
    const recorder = new StubRecorder()
    const huds: HudModel[] = []
    const settings = { ...defaultSettings(), voiceControl: true, sounds: false, vcSpokenFeedback: false }
    const catalog = buildCatalog({ hostCommands: [{ id: "session.new", title: "New session" }] })
    const hostData = { catalog: () => catalog, entries: () => [] } as unknown as HostData

    const runtime = new VoiceControlRuntime({
      host,
      hostData,
      signals: { footerMounted: () => true, footerMode: () => "normal", promptText: () => "", stagedRevert: () => false, agent: () => undefined },
      installer: env.installer,
      settings: () => settings,
      dictationModel: () => findModel(DEFAULT_MODEL_ID)!,
      dictationActive: () => false,
      status: { describe: async () => "idle" },
      onHud: (h) => huds.push(h),
      onStatus: () => {},
      onOpenSettings: () => {},
      log: () => {},
      clock,
      createRecorder: () => recorder,
      createEngine: () => engine,
      label: "test-window",
    })

    try {
      const st = await runtime.start()
      expect(st.phase).toBe("on")

      // Play initial silence so noise floor calibrates.
      for (let i = 0; i < 4; i++) {
        clock.advance(100)
        recorder.handlers!.onAudio(tone("silence"))
      }

      const wait = runtime.waitForWake(10_000)
      engine.transcript = "Hey OpenCode, open a new session."

      // Feed speech + wake hit + trailing silence so endpoint fires.
      for (let i = 0; i < 5; i++) {
        clock.advance(100)
        recorder.handlers!.onAudio(tone("speech"))
      }
      engine.onWake?.(engine.fed)
      for (let i = 0; i < 10; i++) {
        clock.advance(100)
        recorder.handlers!.onAudio(tone("silence"))
      }
      await decodeFrames()

      expect(await wait).toBe(true)
      // Crucially: zero host commands ran during the wake test, and HUD is no longer stuck waking.
      expect(host.calls).toEqual([])
      expect(huds.at(-1)?.waking).toBe(false)
    } finally {
      await runtime.stop()
      env.cleanup()
    }
  })

  test("focus loss mutes the engine and regaining focus unmutes it", async () => {
    const env = makeInstalledDataDir()
    const clock = new FakeClock(20_000)
    const host = new FakeHost()
    const engine = new StubEngine()
    const recorder = new StubRecorder()
    const settings = { ...defaultSettings(), voiceControl: true, sounds: false, vcSpokenFeedback: false }
    const hostData = { catalog: () => buildCatalog({}), entries: () => [] } as unknown as HostData

    const runtime = new VoiceControlRuntime({
      host,
      hostData,
      signals: { footerMounted: () => true, footerMode: () => "normal", promptText: () => "", stagedRevert: () => false, agent: () => undefined },
      installer: env.installer,
      settings: () => settings,
      dictationModel: () => findModel(DEFAULT_MODEL_ID)!,
      dictationActive: () => false,
      status: { describe: async () => "idle" },
      onHud: () => {},
      onStatus: () => {},
      onOpenSettings: () => {},
      log: () => {},
      clock,
      createRecorder: () => recorder,
      createEngine: () => engine,
      label: "test-window",
    })

    try {
      expect((await runtime.start()).phase).toBe("on")
      expect(engine.muted).toBe(false)

      runtime.focus(false)
      expect(engine.muted).toBe(true)

      runtime.focus(true)
      // MuteGate has a 150ms tail guard before unmuting.
      clock.advance(200)
      expect(engine.muted).toBe(false)
    } finally {
      await runtime.stop()
      env.cleanup()
    }
  })
})
