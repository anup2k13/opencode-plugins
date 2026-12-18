import { describe, expect, test } from "bun:test"
import { splitWake } from "../../src/control/wake.ts"
import { decodeFrames, encodeAudio, encodeControl, encodeDecode, FrameReader, LineReader, payloadSamples, FRAME_AUDIO, FRAME_CONTROL, FRAME_DECODE } from "./wake-imports.ts"

describe("splitWake", () => {
  test.each([
    ["Hey open code, open a new session.", "open a new session."],
    ["Hey OpenCode, what is it doing?", "what is it doing?"],
    ["A open codes.", ""],
    ["Say open code next.", "next."],
    ["K Open Code.", ""],
    ["Pay open code stop.", "stop."],
    ["Tay Open Code allow", "allow"],
    ["Hey Open Code open a new", "open a new"],
    ["blah blah. Hey open code, cancel", "cancel"],
    ["hey open code hey open code scroll up", "scroll up"],
  ])("accepts %p", (input, command) => {
    expect(splitWake(input)).toEqual({ verified: true, command })
  })

  test.each([
    "Okay, open code now.",
    "They open code earlier.",
    "Hey Copilot, open code.",
    "Hey, open the code.",
    "Open code review",
    "Hey, open source code.",
    "Hey, hope and code.",
    "",
  ])("rejects near-miss %p", (input) => {
    expect(splitWake(input).verified).toBe(false)
  })
})

describe("worker protocol framing", () => {
  test("frames survive arbitrary chunking", () => {
    const samples = Float32Array.from([0.1, -0.2, 0.3])
    const bytes = new Uint8Array([
      ...encodeAudio(samples),
      ...encodeControl({ op: "mute", muted: true }),
      ...encodeDecode(7, samples),
    ])
    const reader = new FrameReader()
    const frames = []
    for (let i = 0; i < bytes.length; i += 5) frames.push(...reader.push(bytes.slice(i, i + 5)))
    expect(frames.map((f) => f.type)).toEqual([FRAME_AUDIO, FRAME_CONTROL, FRAME_DECODE])
    expect([...payloadSamples(frames[0]!.payload)].map((v) => Math.round(v * 10) / 10)).toEqual([0.1, -0.2, 0.3])
    expect(JSON.parse(new TextDecoder().decode(frames[1]!.payload))).toEqual({ op: "mute", muted: true })
    expect(new DataView(frames[2]!.payload.buffer, frames[2]!.payload.byteOffset).getUint32(0, true)).toBe(7)
    expect(payloadSamples(frames[2]!.payload, 4).length).toBe(3)
  })

  test("rejects oversized frames", () => {
    const bad = new Uint8Array(8)
    new DataView(bad.buffer).setUint32(4, 64 * 1024 * 1024, true)
    expect(() => new FrameReader().push(bad)).toThrow(/too large/)
  })

  test("line reader joins split JSON lines", async () => {
    const r = new LineReader()
    expect(r.push('{"a":1}\n{"b"')).toEqual(['{"a":1}'])
    expect(r.push(':2}\n')).toEqual(['{"b":2}'])
    await decodeFrames()
  })
})
