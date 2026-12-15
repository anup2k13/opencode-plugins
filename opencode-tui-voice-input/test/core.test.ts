import { describe, expect, test } from "bun:test"
import { deflateRawSync } from "node:zlib"
import path from "node:path"
import { MODELS, RUNTIME, findModel, modelArgs, modelFileUrl } from "../src/catalog.ts"
import { extractZipEntry, readZipEntries } from "../src/download.ts"
import { resolveSettings, sanitize } from "../src/settings.ts"
import { parseRecognizerOutput } from "../src/transcribe.ts"

/** Builds a tiny zip in memory (one stored, one deflated entry). */
function makeZip(files: Record<string, { data: Uint8Array; deflate: boolean }>): Uint8Array {
  const encoder = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const [name, { data, deflate }] of Object.entries(files)) {
    const nameBytes = encoder.encode(name)
    const body = deflate ? new Uint8Array(deflateRawSync(data)) : data
    const local = new Uint8Array(30 + nameBytes.length + body.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(8, deflate ? 8 : 0, true)
    lv.setUint32(18, body.length, true)
    lv.setUint32(22, data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(body, 30 + nameBytes.length)
    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(10, deflate ? 8 : 0, true)
    cv.setUint32(20, body.length, true)
    cv.setUint32(24, data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const centralSize = centrals.reduce((sum, c) => sum + c.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, centrals.length, true)
  ev.setUint16(10, centrals.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + centralSize + 22)
  let at = 0
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, at)
    at += part.length
  }
  return out
}

describe("zip reader", () => {
  test("extracts stored and deflated entries", () => {
    const text = new TextEncoder().encode("hello sherpa ".repeat(100))
    const zip = makeZip({ "a/stored.bin": { data: new Uint8Array([1, 2, 3]), deflate: false }, "b/text.txt": { data: text, deflate: true } })
    const entries = readZipEntries(zip)
    expect(entries.map((e) => e.name)).toEqual(["a/stored.bin", "b/text.txt"])
    expect(Array.from(extractZipEntry(zip, entries[0]!))).toEqual([1, 2, 3])
    expect(new TextDecoder().decode(extractZipEntry(zip, entries[1]!))).toBe("hello sherpa ".repeat(100))
  })

  test("rejects non-zip data", () => {
    expect(() => readZipEntries(new Uint8Array(100))).toThrow()
  })
})

describe("catalog", () => {
  test("every platform has a recognizer and an ONNX Runtime library", () => {
    for (const [key, archives] of Object.entries(RUNTIME)) {
      const targets = archives.flatMap((archive) => archive.picks.map((pick) => pick.to))
      expect(targets.some((target) => target.startsWith("sherpa-onnx-offline"))).toBe(true)
      expect(targets.some((target) => /onnxruntime/.test(target))).toBe(true)
      for (const archive of archives) {
        expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(archive.url.startsWith("https://files.pythonhosted.org/")).toBe(true)
      }
      if (key.startsWith("win32")) expect(targets).toContain("sherpa-onnx-offline.exe")
    }
  })

  test("every model file is pinned with size and sha256", () => {
    const ids = new Set<string>()
    for (const model of MODELS) {
      expect(ids.has(model.id)).toBe(false)
      ids.add(model.id)
      expect(model.revision).toMatch(/^[0-9a-f]{40}$/)
      for (const file of model.files) {
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(file.size).toBeGreaterThan(0)
        expect(modelFileUrl(model, file)).toBe(`https://huggingface.co/${model.repo}/resolve/${model.revision}/${file.name}`)
      }
    }
  })

  test("model arguments reference files that the model ships", () => {
    for (const model of MODELS) {
      const args = modelArgs(model, "/models/x", "auto")
      const paths = args.filter((arg) => arg.includes("/models/x")).map((arg) => path.basename(arg.split("=")[1]!))
      for (const file of paths) expect(model.files.map((f) => f.name)).toContain(file)
      expect(paths.length).toBe(model.files.length)
    }
  })

  test("language flags", () => {
    expect(modelArgs(findModel("whisper-small")!, "/m", "hi")).toContain("--whisper-language=hi")
    expect(modelArgs(findModel("whisper-small")!, "/m", "auto")).toContain("--whisper-language=")
    expect(modelArgs(findModel("sensevoice")!, "/m", "auto")).toContain("--sense-voice-language=auto")
  })
})

describe("settings", () => {
  test("sanitize drops unknown keys and invalid values", () => {
    expect(sanitize({ model: "nope", sounds: "yes", threads: 2, evil: 1 })).toEqual({ threads: 2 })
  })

  test("TUI choices override plugin options which override defaults", () => {
    const s = resolveSettings({ model: "moonshine-base-en", sounds: false, replacements: { a: "A", b: "B" } }, { model: "whisper-small", replacements: { b: "" , c: "C" } })
    expect(s.model).toBe("whisper-small")
    expect(s.sounds).toBe(false)
    expect(s.autoSubmit).toBe(false)
    expect(s.replacements).toEqual({ a: "A", c: "C" })
  })
})

describe("recognizer output parsing", () => {
  test("maps results to files in order", () => {
    const files = ["/tmp/x/0.wav", "/tmp/x/1.wav"]
    const output = `OfflineRecognizerConfig(...)
Creating recognizer ...
Started
/tmp/x/0.wav
{"lang": "", "emotion": "", "event": "", "text": "Hello there.", "timestamps": []}
----
/tmp/x/1.wav
{"lang": "en", "text": "Second \\"part\\"", "tokens": []}
----
num threads: 2
Elapsed seconds: 0.2 s`
    expect(parseRecognizerOutput(output, files)).toEqual(["Hello there.", 'Second "part"'])
  })

  test("falls back to order when file names are missing", () => {
    expect(parseRecognizerOutput(`{"text": "a"}\n{"text": "b"}`, ["/p/0.wav", "/p/1.wav"])).toEqual(["a", "b"])
  })
})
