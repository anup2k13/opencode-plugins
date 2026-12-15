import { DEFAULT_MODEL_ID, findModel } from "./catalog.ts"
import { defaultDataDir, defaultThreads } from "./platform.ts"

export type RecorderChoice = "auto" | "native" | "ffmpeg"

export interface Settings {
  /** Model id from the catalog. */
  model: string
  /** Language code for models that support pinning one; "auto" to detect. */
  language: string
  /** Microphone name; empty for the system default. */
  device: string
  recorder: RecorderChoice
  /** Submit the prompt automatically after inserting a dictation. */
  autoSubmit: boolean
  /** Auto-submit only when the dictation has at least this many words. */
  autoSubmitMinWords: number
  /**
   * The main shortcut stops by itself when you pause, puts the transcript in the
   * prompt, and waits for Enter. Off: press the shortcut again to stop.
   */
  autoStop: boolean
  /** Auto-stop after this much silence (ms). */
  silenceStopMs: number
  /** Cancel when nothing has been said for this long (ms). 0 disables. */
  noSpeechTimeoutMs: number
  /** Hard cap on one recording (seconds). */
  maxDurationSec: number
  /** Transcribe finished sentences while you keep talking, shown as a live preview. */
  livePreview: boolean
  /** Short tones on start / stop / cancel. */
  sounds: boolean
  soundVolume: number
  removeFillers: boolean
  /** "new line", "new paragraph", and a trailing "send it" / "submit". */
  voiceCommands: boolean
  /** Spoken phrase → text to insert, e.g. { "open code": "OpenCode" }. */
  replacements: Record<string, string>
  /** CPU threads for the recognizer. */
  threads: number
  /** Never touch the network; every file must already be installed. */
  offline: boolean
  /** Advanced overrides for users who manage binaries / models themselves. */
  dataDir: string
  recognizerPath: string
  modelDir: string
  ffmpegPath: string
}

export function defaultSettings(): Settings {
  return {
    model: DEFAULT_MODEL_ID,
    language: "auto",
    device: "",
    recorder: "auto",
    autoSubmit: false,
    autoSubmitMinWords: 3,
    autoStop: true,
    silenceStopMs: 1800,
    noSpeechTimeoutMs: 20000,
    maxDurationSec: 300,
    livePreview: true,
    sounds: true,
    soundVolume: 0.4,
    removeFillers: true,
    voiceCommands: false,
    replacements: {},
    threads: defaultThreads(),
    offline: false,
    dataDir: defaultDataDir(),
    recognizerPath: "",
    modelDir: "",
    ffmpegPath: "",
  }
}

type Validator = (value: unknown) => boolean
const isString: Validator = (value) => typeof value === "string"
const isBoolean: Validator = (value) => typeof value === "boolean"
const isNumber = (min: number, max: number): Validator => (value) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max

const VALIDATORS: Record<keyof Settings, Validator> = {
  model: (value) => typeof value === "string" && !!findModel(value),
  language: isString,
  device: isString,
  recorder: (value) => value === "auto" || value === "native" || value === "ffmpeg",
  autoSubmit: isBoolean,
  autoSubmitMinWords: isNumber(0, 1000),
  autoStop: isBoolean,
  silenceStopMs: isNumber(300, 60000),
  noSpeechTimeoutMs: isNumber(0, 600000),
  maxDurationSec: isNumber(5, 3600),
  livePreview: isBoolean,
  sounds: isBoolean,
  soundVolume: isNumber(0, 1),
  removeFillers: isBoolean,
  voiceCommands: isBoolean,
  replacements: (value) =>
    !!value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === "string"),
  threads: isNumber(1, 64),
  offline: isBoolean,
  dataDir: isString,
  recognizerPath: isString,
  modelDir: isString,
  ffmpegPath: isString,
}

/** Keeps only known keys with valid values. */
export function sanitize(input: unknown): Partial<Settings> {
  if (!input || typeof input !== "object") return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    const validate = VALIDATORS[key as keyof Settings]
    if (validate && validate(value)) out[key] = value
  }
  return out as Partial<Settings>
}

/**
 * Effective settings: built-in defaults, then plugin options from cli.json,
 * then choices made in the TUI (stored locally). Empty path strings fall back
 * to the default.
 */
export function resolveSettings(options: unknown, stored: unknown): Settings {
  const base = defaultSettings()
  const merged: Settings = { ...base, ...sanitize(options), ...sanitize(stored) }
  // An empty replacement stored from the TUI removes one that came from cli.json.
  merged.replacements = Object.fromEntries(
    Object.entries({ ...sanitize(options).replacements, ...sanitize(stored).replacements }).filter(([phrase, value]) => phrase.trim() && value !== ""),
  )
  if (!merged.dataDir) merged.dataDir = base.dataDir
  return merged
}
