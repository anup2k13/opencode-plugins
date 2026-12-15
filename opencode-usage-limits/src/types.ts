/** The two limits this plugin shows. */
export type WindowKey = "five_hour" | "weekly"

export const WINDOW_KEYS: readonly WindowKey[] = ["five_hour", "weekly"]

export const WINDOW_LABEL: Record<WindowKey, string> = {
  five_hour: "5-hour",
  weekly: "Weekly",
}

export interface UsageWindow {
  /** Antigravity reports separate limits for each model group. */
  readonly group?: string
  readonly key: WindowKey
  /** How much of the window is used, 0–100. */
  readonly usedPercent: number
  /** When the window resets (ms since epoch), if the provider said. */
  readonly resetsAt: number | null
  /** The window's length (ms) when the provider reports it; otherwise 5 hours or 7 days by `key`. */
  readonly windowMs?: number
  /** The provider is refusing requests until the window resets. */
  readonly limited: boolean
}

/**
 * ok: windows are filled in.
 * unsupported: the provider (or this kind of login) has no 5-hour/weekly limits to show.
 * error: it should have limits, but reading them failed; `message` says why.
 */
export type ReportStatus = "ok" | "unsupported" | "error"

export interface UsageReport {
  readonly status: ReportStatus
  readonly message: string
  /** Plan name when known, e.g. "Claude Pro" or "ChatGPT Plus". */
  readonly plan: string | null
  /** Where the numbers came from when it isn't OpenCode's own login, e.g. "Codex app login". */
  readonly via: string | null
  readonly windows: UsageWindow[]
  readonly checkedAt: number
}

export function report(status: ReportStatus, message: string, extra: Partial<Pick<UsageReport, "plan" | "via" | "windows">> = {}): UsageReport {
  return { status, message, plan: extra.plan ?? null, via: extra.via ?? null, windows: extra.windows ?? [], checkedAt: Date.now() }
}

/** The provider asked us to slow down (HTTP 429). */
export class RateLimited extends Error {
  constructor(
    readonly retryAfterMs: number,
    message: string,
  ) {
    super(message)
  }
}

/** Reads Retry-After (seconds or an HTTP date); defaults to a minute. */
export function retryAfterMs(response: Response, now = Date.now()): number {
  const value = response.headers.get("retry-after")
  if (value) {
    const seconds = Number(value)
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
    const date = Date.parse(value)
    if (!Number.isNaN(date)) return Math.max(0, date - now)
  }
  return 60_000
}

export function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Accepts epoch seconds, epoch milliseconds or an ISO string. */
export function parseTime(value: unknown): number | null {
  if (isFiniteNumber(value)) return value < 1e12 ? value * 1000 : value
  if (typeof value === "string" && value) {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? null : ms
  }
  return null
}
