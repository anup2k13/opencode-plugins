import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { modelArgs, type ModelDef } from "./catalog.ts"
import { encodeWav, normalize, SAMPLE_RATE, speechSpan, splitAtPauses } from "./audio/pcm.ts"
import { IS_WINDOWS } from "./platform.ts"

export interface TranscribeOptions {
  readonly recognizer: string
  readonly model: ModelDef
  readonly modelDir: string
  readonly language: string
  readonly threads: number
  readonly signal?: AbortSignal
}

export interface TranscribeResult {
  readonly text: string
  /** Seconds of audio that contained speech. */
  readonly speechSeconds: number
  readonly elapsedMs: number
}

export class TranscribeError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message)
  }
}

/** Parses sherpa-onnx-offline output into one transcript per input file, in order. */
export function parseRecognizerOutput(output: string, files: readonly string[]): string[] {
  const results = new Map<string, string>()
  const ordered: string[] = []
  let current: string | undefined
  const known = new Set(files.map((file) => path.resolve(file)))
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith("{") && line.includes('"text"')) {
      let text = ""
      try {
        text = String(JSON.parse(line).text ?? "")
      } catch {
        const match = line.match(/"text":\s*"((?:[^"\\]|\\.)*)"/)
        text = match ? JSON.parse(`"${match[1]}"`) : ""
      }
      if (current && !results.has(current)) results.set(current, text)
      else ordered.push(text)
      current = undefined
      continue
    }
    if (line.toLowerCase().endsWith(".wav")) {
      const resolved = path.resolve(line)
      if (known.has(resolved)) current = resolved
    }
  }
  return files.map((file, index) => results.get(path.resolve(file)) ?? ordered[index] ?? "")
}

/** Environment that lets the recognizer find the ONNX Runtime library stored next to it. */
export function recognizerEnv(command: string): NodeJS.ProcessEnv {
  const dir = path.dirname(command)
  const env = { ...process.env }
  // macOS uses the binary's @loader_path rpath, so it needs nothing extra.
  if (IS_WINDOWS) env.PATH = `${dir};${env.PATH ?? ""}`
  else if (process.platform === "linux") env.LD_LIBRARY_PATH = `${dir}:${env.LD_LIBRARY_PATH ?? ""}`
  return env
}

export async function run(command: string, args: string[], signal?: AbortSignal): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: path.dirname(command),
      env: recognizerEnv(command),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    let output = ""
    const collect = (chunk: Buffer) => {
      output += chunk.toString("utf8")
      if (output.length > 4_000_000) output = output.slice(-2_000_000)
    }
    child.stdout.on("data", collect)
    child.stderr.on("data", collect)
    const onAbort = () => child.kill()
    signal?.addEventListener("abort", onAbort, { once: true })
    child.once("error", (error) => {
      signal?.removeEventListener("abort", onAbort)
      reject(error)
    })
    child.once("close", (code) => {
      signal?.removeEventListener("abort", onAbort)
      resolve({ code, output })
    })
  })
}

/**
 * Transcribes mono 16 kHz audio fully offline. The audio is written to a
 * private temp folder only for the lifetime of the recognizer process, then deleted.
 */
export async function transcribe(samples: Float32Array, options: TranscribeOptions): Promise<TranscribeResult> {
  const started = Date.now()
  const span = speechSpan(samples)
  if (!span) return { text: "", speechSeconds: 0, elapsedMs: Date.now() - started }
  const speech = normalize(samples.subarray(span.start, span.end))
  const speechSeconds = speech.length / SAMPLE_RATE
  const pieces = splitAtPauses(speech, options.model.maxChunkSec)

  const dir = path.join(os.tmpdir(), `opencode-voice-${process.pid}-${randomBytes(6).toString("hex")}`)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    const files: string[] = []
    for (const [index, piece] of pieces.entries()) {
      const file = path.join(dir, `${index}.wav`)
      await fs.writeFile(file, encodeWav(speech.subarray(piece.start, piece.end)), { mode: 0o600 })
      files.push(file)
    }
    const args = [...modelArgs(options.model, options.modelDir, options.language), `--num-threads=${options.threads}`, ...files]
    const { code, output } = await run(options.recognizer, args, options.signal)
    if (options.signal?.aborted) throw new DOMException("Transcription cancelled", "AbortError")
    if (code !== 0) {
      const tail = output.trim().split(/\r?\n/).slice(-6).join("\n")
      throw new TranscribeError(`Speech recognizer exited with code ${code}`, tail)
    }
    const texts = parseRecognizerOutput(output, files)
    return { text: texts.join(" ").replace(/\s+/g, " ").trim(), speechSeconds, elapsedMs: Date.now() - started }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Reads the model files once so the operating system caches them. Started when
 * recording begins, so the recognizer loads faster when recording ends.
 */
export async function warmModel(model: ModelDef, modelDir: string): Promise<void> {
  for (const file of model.files) {
    await new Promise<void>((resolve) => {
      const stream = createReadStream(path.join(modelDir, file.name), { highWaterMark: 1 << 20 })
      stream.on("data", () => {})
      stream.on("end", () => resolve())
      stream.on("error", () => resolve())
    })
  }
}
