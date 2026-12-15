import os from "node:os"
import path from "node:path"

export type PlatformKey = "darwin-arm64" | "darwin-x64" | "win32-x64" | "win32-arm64" | "linux-x64" | "linux-arm64"

export const IS_WINDOWS = process.platform === "win32"
export const IS_MAC = process.platform === "darwin"

/** The platform/arch pair used to pick prebuilt binaries, or undefined when unsupported. */
export function platformKey(): PlatformKey | undefined {
  const key = `${process.platform}-${process.arch}`
  switch (key) {
    case "darwin-arm64":
    case "darwin-x64":
    case "win32-x64":
    case "win32-arm64":
    case "linux-x64":
    case "linux-arm64":
      return key
    default:
      return undefined
  }
}

export function exe(name: string): string {
  return IS_WINDOWS ? `${name}.exe` : name
}

/**
 * Where binaries, models and logs live. Everything stays on the local disk.
 * - Windows: %LOCALAPPDATA%\opencode-tui-voice-input
 * - macOS / Linux: $XDG_DATA_HOME/opencode-tui-voice-input (default ~/.local/share/...)
 */
export function defaultDataDir(): string {
  const override = process.env.OPENCODE_VOICE_HOME
  if (override) return path.resolve(override)
  const home = os.homedir()
  if (IS_WINDOWS) {
    const base = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    return path.join(base, "opencode-tui-voice-input")
  }
  const base = process.env.XDG_DATA_HOME || path.join(home, ".local", "share")
  return path.join(base, "opencode-tui-voice-input")
}

export function defaultThreads(): number {
  const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length
  return Math.max(1, Math.min(4, cpus - 1))
}

export function microphonePermissionHint(): string {
  if (IS_MAC)
    return "macOS is blocking the microphone for your terminal. Open System Settings → Privacy & Security → Microphone and enable the terminal app you run OpenCode in (Terminal, iTerm2, Ghostty, VS Code…), then restart that app."
  if (IS_WINDOWS)
    return "Windows is blocking the microphone. Open Settings → Privacy & security → Microphone and turn on both “Microphone access” and “Let desktop apps access your microphone”."
  return "The microphone returned only silence. Check that the right input device is selected and not muted (e.g. in pavucontrol / your desktop sound settings)."
}
