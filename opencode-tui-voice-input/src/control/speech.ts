/**
 * Spoken feedback and earcons.
 *
 * Text-to-speech uses what the OS already ships: `say` on macOS, SAPI through PowerShell on Windows. Text goes in
 * over stdin, never on a command line, so nothing a model wrote can become a shell argument.
 *
 * Anything we play is also heard by our own microphone, so playback holds a MuteGate: while any sound is playing
 * the pipeline is muted (half duplex), and it unmutes a short tail after the last one ends.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { playCue, type Cue } from "../audio/native.ts"
import { IS_MAC, IS_WINDOWS } from "../platform.ts"
import type { Clock } from "./types.ts"

export class MuteGate {
  private holders = 0
  constructor(
    private readonly apply: (muted: boolean) => void,
    private readonly clock: Clock,
    private readonly tailMs = 250,
  ) {}

  /** Mutes until the returned release is called (plus the echo tail). Release is idempotent. */
  acquire(): () => void {
    this.holders++
    if (this.holders === 1) this.apply(true)
    let released = false
    return () => {
      if (released) return
      released = true
      this.clock.setTimeout(() => {
        this.holders--
        if (this.holders === 0) this.apply(false)
      }, this.tailMs)
    }
  }

  get muted(): boolean {
    return this.holders > 0
  }
}

export interface Speaker {
  readonly available: boolean
  speak(text: string): Promise<void>
  stop(): void
}

/** Rate in words per minute (macOS `say -r`); Windows maps it to SAPI's -10..10. */
export function createSpeaker(options: { rate?: number; voice?: string } = {}): Speaker {
  let current: ChildProcess | undefined
  const rate = options.rate ?? 200
  const command = (): [string, string[]] | undefined => {
    if (IS_MAC) return ["say", ["-r", String(rate), ...(options.voice ? ["-v", options.voice] : []), "-f", "-"]]
    if (IS_WINDOWS) {
      const sapiRate = Math.max(-10, Math.min(10, Math.round((rate - 180) / 20)))
      const script = [
        "Add-Type -AssemblyName System.Speech",
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
        `$s.Rate = ${sapiRate}`,
        "$s.Speak([Console]::In.ReadToEnd())",
      ].join("; ")
      return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]]
    }
    return undefined
  }
  const cmd = command()
  return {
    available: !!cmd,
    speak(text: string) {
      this.stop()
      if (!cmd || !text.trim()) return Promise.resolve()
      return new Promise<void>((resolve) => {
        const child = spawn(cmd[0], cmd[1], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true })
        current = child
        const done = () => {
          if (current === child) current = undefined
          resolve()
        }
        child.once("error", done)
        child.once("exit", done)
        child.stdin?.on("error", done)
        child.stdin?.end(text)
      })
    },
    stop() {
      const child = current
      current = undefined
      if (child && child.exitCode === null) child.kill()
    },
  }
}

/** Makes on-screen text sound right: no markdown, paths and IDs shortened, symbols spoken. */
export function spokenForm(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " (code block) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\b(?:ses|msg|per|frm)_[A-Za-z0-9]{6,}\b/g, "")
    .replace(/[*#>]+|\b_+|_+\b/g, "")
    .replace(/(?:\/[\w.-]+){3,}\/([\w.-]+)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

export type EarconKind = "wake" | "accepted" | "done" | "confirm" | "error"

const EARCON_CUE: Record<EarconKind, Cue> = {
  wake: "start",
  accepted: "start",
  done: "stop",
  confirm: "start",
  error: "error",
}

/** Plays an earcon with the mic muted for its duration. */
export function playEarcon(kind: EarconKind, gate: MuteGate, volume = 0.4): void {
  const release = gate.acquire()
  void playCue(EARCON_CUE[kind], volume).finally(release)
}
