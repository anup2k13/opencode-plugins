import { describe, expect, test } from "bun:test"
import type { Recorder, RecorderHandlers } from "../../src/audio/recorder.ts"
import type { SpeechEngine } from "../../src/control/audio/engine.ts"
import { RingBuffer, VoicePipeline, type CapturedUtterance } from "../../src/control/audio/pipeline.ts"
import { decodeFrames } from "./pipeline-helpers.ts"
import { FakeClock } from "./fake-clock.ts"

const SR = 16000

class FakeEngine implements SpeechEngine {
  onWake?: (atSample: number) => void
  onFatal?: (message: string) => void
  fed = 0
  muted = false
  asrLoaded = false
  loads = 0
  unloads = 0
  /** Returns the transcript for a decoded clip. */
  transcript: (samples: Float32Array) => string = () => ""
  decodes: Float32Array[] = []
  async start() {}
  feed(samples: Float32Array) {
    this.fed += samples.length
  }
  setMuted(m: boolean) {
    this.muted = m
  }
  async loadAsr() {
    this.loads++
    this.asrLoaded = true
  }
  unloadAsr() {
    this.unloads++
    this.asrLoaded = false
  }
  async decode(samples: Float32Array) {
    this.decodes.push(samples)
    return this.transcript(samples)
  }
  stop() {}
}

class FakeRecorder implements Recorder {
  readonly backend = "native" as const
  handlers?: RecorderHandlers
  async start(h: RecorderHandlers) {
    this.handlers = h
  }
  async stop() {}
  abort() {}
}

/** 100 ms chunks: speech is a loud tone, silence is near zero. */
function chunk(kind: "speech" | "silence"): Float32Array {
  const out = new Float32Array(SR / 10)
  for (let i = 0; i < out.length; i++) out[i] = kind === "speech" ? Math.sin(i / 3) * 0.3 : (Math.random() - 0.5) * 0.0005
  return out
}

async function setup() {
  const clock = new FakeClock(1_000)
  const engine = new FakeEngine()
  const recorder = new FakeRecorder()
  const utterances: CapturedUtterance[] = []
  const onsets: number[] = []
  const watermarks: number[] = []
  const gaps: number[] = []
  const rejected: string[] = []
  const pipeline = new VoicePipeline(
    { engine, createRecorder: () => recorder, clock, latencyMarginMs: 100, asrIdleUnloadMs: 60_000 },
    {
      onUtterance: (u) => utterances.push(u),
      onSpeechOnset: (t) => onsets.push(t),
      onWatermark: (t) => watermarks.push(t),
      onGap: () => gaps.push(watermarks.length),
      onWakeRejected: (t) => rejected.push(t),
    },
  )
  await pipeline.start()
  const play = async (pattern: string) => {
    // "s" = 100 ms speech, "." = 100 ms silence
    for (const ch of pattern) {
      clock.advance(100)
      recorder.handlers!.onAudio(chunk(ch === "s" ? "speech" : "silence"))
    }
    await decodeFrames()
  }
  return { clock, engine, recorder, pipeline, utterances, onsets, watermarks, rejected, play, gaps }
}

test("a delayed batch reports a capture gap before certifying silence", async () => {
  const t = await setup()
  await t.play("..")
  t.clock.advance(350)
  await t.play(".")
  expect(t.gaps).toEqual([2])
  expect(t.watermarks).toHaveLength(3)
})

describe("RingBuffer", () => {
  test("keeps the newest samples addressed by absolute index", () => {
    const ring = new RingBuffer(10)
    ring.push(Float32Array.from([1, 2, 3, 4, 5, 6]))
    ring.push(Float32Array.from([7, 8, 9, 10, 11, 12]))
    expect(ring.total).toBe(12)
    expect(ring.oldest).toBe(2)
    expect([...ring.slice(0, 12)]).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect([...ring.slice(8, 11)]).toEqual([9, 10, 11])
  })
})

describe("VoicePipeline", () => {
  test("asleep: speech without a wake hit is never decoded", async () => {
    const t = await setup()
    await t.play("..........ssssssssss..........")
    expect(t.engine.decodes).toHaveLength(0)
    expect(t.utterances).toHaveLength(0)
    expect(t.engine.fed).toBe(30 * 1600)
  })

  test("wake hit: decodes from before the hit, verifies, and emits the command", async () => {
    const t = await setup()
    t.engine.transcript = () => "Hey OpenCode, open a new session."
    await t.play("....ssssssss")
    t.engine.onWake!(t.engine.fed)
    await t.play("ssssssssss........")
    expect(t.engine.decodes).toHaveLength(2)
    // 2.4 s of pre-hit audio is included (the wake phrase itself).
    expect(t.engine.decodes[0]!.length).toBe(SR * 1.5)
    expect(t.engine.decodes[1]!.length).toBeGreaterThan(SR * 2)
    expect(t.utterances).toEqual([expect.objectContaining({ text: "open a new session.", viaWake: true, wakeOnly: false, complete: true })])
    expect(t.engine.loads).toBeGreaterThanOrEqual(1)
  })

  test("wake hit whose transcript lacks the wake phrase is rejected", async () => {
    const t = await setup()
    t.engine.transcript = () => "Okay, open code now."
    await t.play("ssssssss")
    t.engine.onWake!(t.engine.fed)
    await t.play("........")
    expect(t.utterances).toHaveLength(0)
    expect(t.rejected).toEqual(["Okay, open code now."])
  })

  test("wake phrase alone yields wakeOnly", async () => {
    const t = await setup()
    t.engine.transcript = () => "Hey OpenCode."
    await t.play("ssssssss")
    t.engine.onWake!(t.engine.fed)
    await t.play("..........")
    expect(t.utterances).toEqual([expect.objectContaining({ text: "", wakeOnly: true })])
  })

  test("listening: speech is captured without a wake phrase; short words are kept", async () => {
    const t = await setup()
    t.pipeline.setListening(true)
    t.engine.transcript = () => "No."
    await t.play("....ss..........")
    expect(t.utterances).toEqual([expect.objectContaining({ text: "No.", viaWake: false, complete: true })])
    expect(t.onsets).toHaveLength(1)
  })

  test("dictation mode waits longer before ending", async () => {
    const t = await setup()
    t.pipeline.setListening(true)
    t.pipeline.setDictation(true)
    t.engine.transcript = () => "first part second part"
    await t.play("sssss.........sssss")
    expect(t.utterances).toHaveLength(0)
    await t.play("..................")
    expect(t.utterances).toHaveLength(1)
  })

  test("forced endpoint at the length limit is marked incomplete", async () => {
    const clock = new FakeClock(0)
    const engine = new FakeEngine()
    engine.transcript = () => "talking forever"
    const recorder = new FakeRecorder()
    const out: CapturedUtterance[] = []
    const p = new VoicePipeline({ engine, createRecorder: () => recorder, clock, maxUtteranceMs: 2000 }, { onUtterance: (u) => out.push(u) })
    await p.start()
    p.setListening(true)
    for (let i = 0; i < 30; i++) {
      clock.advance(100)
      recorder.handlers!.onAudio(chunk("speech"))
    }
    await decodeFrames()
    expect(out[0]).toEqual(expect.objectContaining({ complete: false }))
  })

  test("muted (speaking aloud): nothing is captured and the engine is told", async () => {
    const t = await setup()
    t.pipeline.setListening(true)
    t.pipeline.setMuted(true)
    expect(t.engine.muted).toBe(true)
    await t.play("ssssssss..........")
    expect(t.utterances).toHaveLength(0)
    t.engine.onWake!(t.engine.fed)
    await t.play("..........")
    expect(t.engine.decodes).toHaveLength(0)
  })

  test("watermarks trail the clock and never certify silence through active speech", async () => {
    const t = await setup()
    t.pipeline.setListening(true)
    await t.play("..")
    const last = t.watermarks.at(-1)!
    expect(last).toBeLessThanOrEqual(t.clock.now() - 100)
    expect(last).toBeGreaterThan(t.clock.now() - 130)
    await t.play("ss")
    expect(t.watermarks.at(-1)!).toBeLessThanOrEqual(t.onsets[0]!)
    expect(t.onsets[0]!).toBeGreaterThanOrEqual(last)
  })

  test("speech during decode interrupts the request before a countdown can arm", async () => {
    const t = await setup()
    let release!: (text: string) => void
    t.engine.decode = () => new Promise<string>(resolve => { release = resolve })
    t.pipeline.setListening(true)
    await t.play("ssss..........")
    await t.play("ss")
    release("add unit tests for the login parser")
    await decodeFrames()
    expect(t.utterances[0]?.complete).toBe(false)
  })

  test("an in-flight transcript cannot survive a focus or wake-test boundary", async () => {
    const t = await setup()
    let release!: (text: string) => void
    t.engine.decode = () => new Promise<string>(resolve => { release = resolve })
    t.pipeline.setListening(true)
    await t.play("ssss..........")
    t.pipeline.discardCapture()
    release("send")
    await decodeFrames()
    expect(t.utterances).toHaveLength(0)
  })

  test("unloads the command model after the idle timeout when not listening", async () => {
    const t = await setup()
    t.pipeline.setListening(true)
    t.pipeline.setListening(false)
    t.clock.advance(59_000)
    expect(t.engine.unloads).toBe(0)
    t.clock.advance(2_000)
    expect(t.engine.unloads).toBe(1)
  })
})
