/**
 * Parent side of the wake/ASR worker. Spawns `worker.ts` as a separate process using the running OpenCode
 * binary as Bun (`BUN_BE_BUN=1`), streams microphone audio to it, and turns its JSON events into callbacks and
 * promises. The pipeline depends only on the `SpeechEngine` interface, so tests use an in-memory fake.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { recognizerEnv } from "../../transcribe.ts"
import { encodeAudio, encodeControl, encodeDecode, LineReader, type AsrConfig, type KwsConfig, type WorkerEvent } from "./protocol.ts"

export interface SpeechEngine {
  /** Starts the worker and the wake word engine. Resolves once it is listening. */
  start(): Promise<void>
  feed(samples: Float32Array): void
  /** Half duplex: while muted the wake engine hears silence (TTS can't wake it), sample counts stay aligned. */
  setMuted(muted: boolean): void
  loadAsr(): Promise<void>
  unloadAsr(): void
  readonly asrLoaded: boolean
  decode(samples: Float32Array): Promise<string>
  stop(): void
  /** `atSample` counts every sample fed since start. */
  onWake?: (atSample: number) => void
  /** The worker died or failed to start; the pipeline pauses voice control. */
  onFatal?: (message: string) => void
}

export interface WorkerEngineOptions {
  /** Path to the sherpa-onnx C API library (libsherpa-onnx-c-api.dylib / sherpa-onnx-c-api.dll). */
  readonly lib: string
  readonly kws: KwsConfig
  /** In-memory command recogniser. Omit only for keyword-only diagnostics. */
  readonly asr?: AsrConfig
  /** Executable that runs TypeScript as Bun. Defaults to the running binary. */
  readonly runtime?: string
  readonly log?: (message: string, extra?: Record<string, unknown>) => void
  /** Milliseconds to wait for the worker to report ready. */
  readonly startTimeoutMs?: number
  /** Milliseconds to wait for one decode before giving up. */
  readonly decodeTimeoutMs?: number
}

export function workerScriptPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "worker.ts")
}

interface Pending {
  resolve(value: string): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

export class WorkerEngine implements SpeechEngine {
  onWake?: (atSample: number) => void
  onFatal?: (message: string) => void

  private child: ChildProcessWithoutNullStreams | undefined
  private nextID = 1
  private readonly pending = new Map<number, Pending>()
  private asrState: "unloaded" | "loading" | "loaded" = "unloaded"
  private asrWaiters: Array<{ resolve(): void; reject(error: Error): void }> = []
  private stopped = false
  private stderrTail = ""

  constructor(private readonly options: WorkerEngineOptions) {}

  get asrLoaded(): boolean {
    return this.asrState === "loaded"
  }

  start(): Promise<void> {
    const runtime = this.options.runtime ?? process.execPath
    const env = { ...recognizerEnv(this.options.lib), BUN_BE_BUN: "1" }
    const child = spawn(runtime, [workerScriptPath()], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
    this.child = child
    const lines = new LineReader()
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const fail = (message: string) => {
        if (!settled) {
          settled = true
          reject(new Error(message))
        } else if (!this.stopped) {
          this.onFatal?.(message)
        }
        this.failAll(message)
      }
      const timer = setTimeout(() => fail("The wake word engine didn't start in time."), this.options.startTimeoutMs ?? 15_000)
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => {
        for (const line of lines.push(chunk)) {
          let event: WorkerEvent
          try {
            event = JSON.parse(line) as WorkerEvent
          } catch {
            continue
          }
          if (event.type === "ready" && !settled) {
            settled = true
            clearTimeout(timer)
            this.options.log?.("wake engine ready", { version: event.version })
            resolve()
            continue
          }
          if (event.type === "error" && event.fatal) {
            clearTimeout(timer)
            fail(event.message)
            continue
          }
          this.onEvent(event)
        }
      })
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-2000)
      })
      child.on("error", (error) => {
        clearTimeout(timer)
        fail(`Could not start the wake word engine: ${error.message}`)
      })
      child.on("exit", (code, signal) => {
        clearTimeout(timer)
        this.child = undefined
        if (!settled || !this.stopped) fail(`The wake word engine stopped (${signal ?? `exit ${code}`}). ${this.stderrTail.trim().split("\n").slice(-3).join(" ")}`.trim())
      })
      child.stdin.on("error", () => {})
      this.write(encodeControl({ op: "init", lib: this.options.lib, kws: this.options.kws }))
    })
  }

  feed(samples: Float32Array): void {
    this.write(encodeAudio(samples))
  }

  setMuted(muted: boolean): void {
    this.write(encodeControl({ op: "mute", muted }))
  }

  loadAsr(): Promise<void> {
    if (this.asrState === "loaded") return Promise.resolve()
    if (!this.options.asr) return Promise.reject(new Error("No in-memory command recogniser is configured."))
    const waiter = new Promise<void>((resolve, reject) => this.asrWaiters.push({ resolve, reject }))
    if (this.asrState === "unloaded") {
      this.asrState = "loading"
      this.write(encodeControl({ op: "loadAsr", asr: this.options.asr }))
    }
    return waiter
  }

  unloadAsr(): void {
    if (this.asrState === "unloaded") return
    this.asrState = "unloaded"
    this.write(encodeControl({ op: "unloadAsr" }))
  }

  decode(samples: Float32Array): Promise<string> {
    if (!this.child) return Promise.reject(new Error("The speech engine isn't running."))
    const id = this.nextID++
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error("Recognition took too long."))
      }, this.options.decodeTimeoutMs ?? 20_000)
      this.pending.set(id, { resolve, reject, timer })
      this.write(encodeDecode(id, samples))
    })
  }

  stop(): void {
    this.stopped = true
    const child = this.child
    this.child = undefined
    this.failAll("The speech engine stopped.")
    if (!child) return
    try {
      child.stdin.write(encodeControl({ op: "shutdown" }))
      child.stdin.end()
    } catch {
      // already gone
    }
    setTimeout(() => {
      if (child.exitCode === null) child.kill()
    }, 1500).unref?.()
  }

  private write(bytes: Uint8Array): void {
    const child = this.child
    if (!child || child.stdin.destroyed) return
    child.stdin.write(bytes)
  }

  private onEvent(event: WorkerEvent): void {
    switch (event.type) {
      case "wake":
        this.onWake?.(event.atSample)
        return
      case "asrLoaded":
        this.asrState = "loaded"
        this.options.log?.("speech model loaded", { ms: event.ms })
        for (const w of this.asrWaiters.splice(0)) w.resolve()
        return
      case "asrUnloaded":
        return
      case "decoded": {
        const p = this.pending.get(event.id)
        if (!p) return
        this.pending.delete(event.id)
        clearTimeout(p.timer)
        p.resolve(event.text)
        return
      }
      case "error": {
        if (event.id !== undefined) {
          const p = this.pending.get(event.id)
          if (p) {
            this.pending.delete(event.id)
            clearTimeout(p.timer)
            p.reject(new Error(event.message))
          }
          return
        }
        if (this.asrState === "loading") {
          this.asrState = "unloaded"
          for (const w of this.asrWaiters.splice(0)) w.reject(new Error(event.message))
        }
        this.options.log?.("worker error", { message: event.message })
        return
      }
      case "ready":
        return
    }
  }

  private failAll(message: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error(message))
      this.pending.delete(id)
    }
    for (const w of this.asrWaiters.splice(0)) w.reject(new Error(message))
    if (this.asrState === "loading") this.asrState = "unloaded"
  }
}

