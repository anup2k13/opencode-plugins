import { appendFileSync, mkdirSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"

/**
 * Local diagnostic log (never uploaded). Records events and errors only;
 * transcripts and audio are never written here.
 */
export class Log {
  private readonly file: string
  private ready = false

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "voice.log")
  }

  get path(): string {
    return this.file
  }

  write(level: "info" | "warn" | "error", message: string, extra?: Record<string, unknown>) {
    try {
      if (!this.ready) {
        mkdirSync(path.dirname(this.file), { recursive: true })
        try {
          if (statSync(this.file).size > 512_000) writeFileSync(this.file, "")
        } catch {}
        this.ready = true
      }
      const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}${extra ? ` ${JSON.stringify(extra)}` : ""}\n`
      appendFileSync(this.file, line)
    } catch {
      // Logging must never break voice input.
    }
  }

  info(message: string, extra?: Record<string, unknown>) {
    this.write("info", message, extra)
  }

  warn(message: string, extra?: Record<string, unknown>) {
    this.write("warn", message, extra)
  }

  error(message: string, extra?: Record<string, unknown>) {
    this.write("error", message, extra)
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
