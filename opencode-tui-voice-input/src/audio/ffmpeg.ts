/**
 * Fallback capture through an ffmpeg already on the machine. Only used when
 * OpenCode's built-in audio engine is unavailable or fails.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import path from "node:path"
import { IS_MAC, IS_WINDOWS } from "../platform.ts"
import { int16ToFloat } from "./pcm.ts"
import { RecorderUnavailableError, type InputDevice, type Recorder, type RecorderHandlers } from "./recorder.ts"

const COMMON_LOCATIONS = IS_WINDOWS
  ? [
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "ffmpeg", "bin", "ffmpeg.exe"),
      path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
      path.join(process.env.USERPROFILE ?? "", "scoop", "shims", "ffmpeg.exe"),
      "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
    ]
  : ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg", "/opt/local/bin/ffmpeg"]

export function findFfmpeg(override?: string): string | undefined {
  if (override) return existsSync(override) ? override : undefined
  const lookup = spawnSync(IS_WINDOWS ? "where" : "which", ["ffmpeg"], { encoding: "utf8", windowsHide: true })
  const found = lookup.status === 0 ? lookup.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) : undefined
  if (found && existsSync(found)) return found
  return COMMON_LOCATIONS.find((candidate) => candidate && existsSync(candidate))
}

/** Parses `ffmpeg -list_devices` output for the current platform. Exported for tests. */
export function parseDeviceList(output: string, platform: NodeJS.Platform = process.platform): InputDevice[] {
  const lines = output.split(/\r?\n/)
  if (platform === "darwin") {
    const devices: InputDevice[] = []
    let inAudio = false
    for (const line of lines) {
      if (/AVFoundation audio devices/i.test(line)) inAudio = true
      else if (/AVFoundation video devices/i.test(line)) inAudio = false
      else if (inAudio) {
        const match = line.match(/\]\s*\[(\d+)\]\s*(.+)$/)
        if (match) devices.push({ id: match[2]!.trim(), name: match[2]!.trim(), isDefault: false })
      }
    }
    return devices
  }
  if (platform === "win32") {
    const devices: { id: string; name: string; isDefault: boolean }[] = []
    let legacySection: "audio" | "video" | undefined
    for (const line of lines) {
      if (/DirectShow audio devices/i.test(line)) legacySection = "audio"
      else if (/DirectShow video devices/i.test(line)) legacySection = "video"
      const named = line.match(/"([^"]+)"\s*(\((audio|video|none)[^)]*\))?\s*$/)
      const alternative = line.match(/Alternative name\s+"([^"]+)"/)
      if (alternative) {
        const last = devices[devices.length - 1]
        if (last) last.id = alternative[1]!
        continue
      }
      if (!named) continue
      const kind = named[3] ?? legacySection
      if (kind === "audio") devices.push({ id: named[1]!, name: named[1]!, isDefault: devices.length === 0 })
    }
    return devices
  }
  return [{ id: "default", name: "Default (PulseAudio)", isDefault: true }]
}

export function listFfmpegDevices(ffmpeg: string): InputDevice[] {
  const args = IS_MAC
    ? ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""]
    : IS_WINDOWS
      ? ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"]
      : ["-hide_banner", "-sources", "pulse"]
  const result = spawnSync(ffmpeg, args, { encoding: "utf8", windowsHide: true, timeout: 10000 })
  return parseDeviceList(`${result.stdout ?? ""}\n${result.stderr ?? ""}`)
}

function inputArgs(device: string | undefined, ffmpeg: string): string[] {
  if (IS_MAC) return ["-f", "avfoundation", "-i", `:${device ?? "default"}`]
  if (IS_WINDOWS) {
    let id = device
    if (!id) id = listFfmpegDevices(ffmpeg)[0]?.id
    if (!id) throw new RecorderUnavailableError("ffmpeg found no DirectShow microphone")
    return ["-f", "dshow", "-audio_buffer_size", "50", "-i", `audio=${id}`]
  }
  return ["-f", "pulse", "-i", device ?? "default"]
}

export class FfmpegRecorder implements Recorder {
  readonly backend = "ffmpeg" as const
  private child: ChildProcessWithoutNullStreams | undefined
  private exited: Promise<void> | undefined
  private stopping = false

  constructor(
    private readonly ffmpeg: string,
    private readonly device?: string,
  ) {}

  async start(handlers: RecorderHandlers): Promise<void> {
    const args = [
      "-hide_banner",
      "-nostats",
      "-loglevel",
      "error",
      ...inputArgs(this.device, this.ffmpeg),
      "-ac",
      "1",
      "-ar",
      "16000",
      "-f",
      "s16le",
      "-",
    ]
    const child = spawn(this.ffmpeg, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    this.child = child
    let stderr = ""
    let leftover: Uint8Array = new Uint8Array(0)
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2000)
    })
    this.exited = new Promise((resolve) => child.once("close", () => resolve()))

    await new Promise<void>((resolve, reject) => {
      let started = false
      child.stdout.on("data", (chunk: Buffer) => {
        let bytes: Uint8Array = chunk
        if (leftover.length) {
          const merged = new Uint8Array(leftover.length + chunk.length)
          merged.set(leftover)
          merged.set(chunk, leftover.length)
          bytes = merged
        }
        const even = bytes.length - (bytes.length % 2)
        leftover = bytes.slice(even)
        if (even > 0) handlers.onAudio(int16ToFloat(bytes.subarray(0, even)))
        if (!started) {
          started = true
          resolve()
        }
      })
      child.once("error", (error) => (started ? handlers.onError(error) : reject(error)))
      child.once("close", (code) => {
        if (!started) reject(new Error(`ffmpeg exited (${code}) before recording started: ${stderr.trim() || "no output"}`))
        else if (!this.stopping) handlers.onError(new Error(`ffmpeg stopped unexpectedly: ${stderr.trim() || `exit ${code}`}`))
      })
    })
  }

  async stop(): Promise<void> {
    if (this.stopping) return
    await new Promise((resolve) => setTimeout(resolve, 180))
    this.stopping = true
    const child = this.child
    if (!child) return
    try {
      child.stdin.write("q")
      child.stdin.end()
    } catch {}
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 1500))
    await Promise.race([this.exited, timeout])
    if (child.exitCode === null) child.kill()
  }

  abort(): void {
    this.stopping = true
    this.child?.kill()
  }
}
