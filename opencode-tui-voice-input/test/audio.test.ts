import { describe, expect, test } from "bun:test"
import { parseDeviceList } from "../src/audio/ffmpeg.ts"
import {
  analyze,
  concat,
  encodeWav,
  int16ToFloat,
  levelToUnit,
  meter,
  normalize,
  peak,
  resample,
  SAMPLE_RATE,
  speechSpan,
  splitAtPauses,
} from "../src/audio/pcm.ts"

function sine(seconds: number, amplitude: number, frequency = 220): Float32Array {
  const out = new Float32Array(Math.floor(seconds * SAMPLE_RATE))
  for (let i = 0; i < out.length; i++) out[i] = Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE) * amplitude
  return out
}

function noise(seconds: number, amplitude: number): Float32Array {
  const out = new Float32Array(Math.floor(seconds * SAMPLE_RATE))
  let seed = 7
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    out[i] = ((seed / 0x7fffffff) * 2 - 1) * amplitude
  }
  return out
}

describe("wav", () => {
  test("encodes a valid 16 kHz mono 16-bit header", () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1]))
    const view = new DataView(wav.buffer)
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF")
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe("WAVE")
    expect(view.getUint32(24, true)).toBe(16000)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(10)
    expect(view.getInt16(44 + 6, true)).toBe(32767)
    expect(view.getInt16(44 + 8, true)).toBe(-32768)
  })

  test("int16 round trip", () => {
    const wav = encodeWav(new Float32Array([0.25, -0.25]))
    const back = int16ToFloat(wav.subarray(44))
    expect(back[0]).toBeCloseTo(0.25, 3)
    expect(back[1]).toBeCloseTo(-0.25, 3)
  })
})

describe("voice activity", () => {
  test("finds speech surrounded by quiet noise", () => {
    const audio = concat([noise(1, 0.002), sine(1.5, 0.3), noise(1, 0.002)])
    const span = speechSpan(audio)!
    expect(span).toBeDefined()
    expect(span.start / SAMPLE_RATE).toBeGreaterThan(0.6)
    expect(span.start / SAMPLE_RATE).toBeLessThan(1)
    expect(span.end / SAMPLE_RATE).toBeGreaterThan(2.5)
    expect(span.end / SAMPLE_RATE).toBeLessThan(2.9)
  })

  test("returns nothing for pure noise or digital silence", () => {
    expect(speechSpan(noise(3, 0.002))).toBeUndefined()
    expect(speechSpan(new Float32Array(SAMPLE_RATE * 2))).toBeUndefined()
  })

  test("noise floor tracks the quiet part", () => {
    const { noiseFloor, threshold } = analyze(concat([noise(2, 0.001), sine(0.5, 0.3)]))
    expect(noiseFloor).toBeLessThan(-50)
    expect(threshold).toBeGreaterThanOrEqual(-50)
  })

  test("splits long audio at the quietest point", () => {
    const parts = [sine(20, 0.3), noise(0.6, 0.001), sine(20, 0.3)]
    const audio = concat(parts)
    const spans = splitAtPauses(audio, 28)
    expect(spans.length).toBe(2)
    const cut = spans[0]!.end / SAMPLE_RATE
    expect(cut).toBeGreaterThan(20)
    expect(cut).toBeLessThan(20.6)
    expect(spans[1]!.end).toBe(audio.length)
  })

  test("short audio is a single span", () => {
    expect(splitAtPauses(sine(3, 0.3), 28)).toEqual([{ start: 0, end: 3 * SAMPLE_RATE }])
  })
})

describe("helpers", () => {
  test("normalize boosts quiet audio but never attenuates", () => {
    expect(peak(normalize(sine(0.1, 0.05)))).toBeCloseTo(0.4, 1)
    expect(peak(normalize(sine(0.1, 0.9)))).toBeCloseTo(0.9, 2)
  })

  test("resample halves length from 32 kHz", () => {
    expect(resample(new Float32Array(32000), 32000, 16000).length).toBe(16000)
  })

  test("meter", () => {
    expect(meter([0, 0.5, 1])).toBe("▁▅█")
    expect(levelToUnit(-80)).toBe(0)
    expect(levelToUnit(0)).toBe(1)
  })
})

describe("ffmpeg device parsing", () => {
  test("macOS avfoundation", () => {
    const output = `[AVFoundation indev @ 0x1] AVFoundation video devices:
[AVFoundation indev @ 0x1] [0] FaceTime HD Camera
[AVFoundation indev @ 0x1] AVFoundation audio devices:
[AVFoundation indev @ 0x1] [0] BlackHole 2ch
[AVFoundation indev @ 0x1] [1] MacBook Air Microphone`
    expect(parseDeviceList(output, "darwin").map((d) => d.name)).toEqual(["BlackHole 2ch", "MacBook Air Microphone"])
  })

  test("Windows dshow (modern format) prefers the alternative name as id", () => {
    const output = `[dshow @ 000001] "Integrated Camera" (video)
[dshow @ 000001]   Alternative name "@device_pnp_\\\\?\\usb#vid"
[dshow @ 000001] "Microphone Array (Realtek(R) Audio)" (audio)
[dshow @ 000001]   Alternative name "@device_cm_{33D9A762}\\wave_{ABC}"
[dshow @ 000001] "Headset (Jabra Evolve2)" (audio)
[dshow @ 000001]   Alternative name "@device_cm_{33D9A762}\\wave_{DEF}"`
    const devices = parseDeviceList(output, "win32")
    expect(devices.map((d) => d.name)).toEqual(["Microphone Array (Realtek(R) Audio)", "Headset (Jabra Evolve2)"])
    expect(devices[0]!.id).toBe("@device_cm_{33D9A762}\\wave_{ABC}")
    expect(devices[0]!.isDefault).toBe(true)
  })

  test("Windows dshow (legacy sections)", () => {
    const output = `[dshow @ 01] DirectShow video devices
[dshow @ 01]  "Webcam"
[dshow @ 01] DirectShow audio devices
[dshow @ 01]  "Microphone (USB Audio)"`
    expect(parseDeviceList(output, "win32").map((d) => d.name)).toEqual(["Microphone (USB Audio)"])
  })
})
