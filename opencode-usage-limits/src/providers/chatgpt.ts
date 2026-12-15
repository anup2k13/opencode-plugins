import { clampPercent, isFiniteNumber, isRecord, parseTime, RateLimited, report, retryAfterMs, type UsageReport, type UsageWindow } from "../types.ts"

/** The endpoint ChatGPT's Codex usage page reads. Undocumented, so parsing is defensive. */
export const CHATGPT_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"

export interface ChatGptCredential {
  readonly access: string
  readonly methodID?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export function jwtClaims(token: string): Record<string, unknown> | undefined {
  const part = token.split(".")[1]
  if (!part) return undefined
  try {
    const claims: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    return isRecord(claims) ? claims : undefined
  } catch {
    return undefined
  }
}

export function chatGptAccountID(credential: ChatGptCredential): string | undefined {
  const fromMetadata = credential.metadata?.accountId ?? credential.metadata?.accountID
  if (typeof fromMetadata === "string" && fromMetadata) return fromMetadata
  const auth = jwtClaims(credential.access)?.["https://api.openai.com/auth"]
  const fromToken = isRecord(auth) ? auth.chatgpt_account_id : undefined
  return typeof fromToken === "string" && fromToken ? fromToken : undefined
}

/**
 * "Sign in with ChatGPT" (token sharing) logins get a token for api.openai.com
 * only. OpenAI offers no usage endpoint for them (openai/codex#54219).
 */
export function isTokenSharing(credential: ChatGptCredential): boolean {
  if (credential.methodID === "chatgpt-token-sharing") return true
  const clientID = jwtClaims(credential.access)?.client_id
  return typeof clientID === "string" && clientID.startsWith("oaiapp_")
}

const PLAN_NAMES: Record<string, string> = { plus: "ChatGPT Plus", pro: "ChatGPT Pro", go: "ChatGPT Go", team: "ChatGPT Business", business: "ChatGPT Business", enterprise: "ChatGPT Enterprise", edu: "ChatGPT Edu", free: "ChatGPT Free" }

function planName(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null
  return PLAN_NAMES[value.toLowerCase()] ?? `ChatGPT ${value}`
}

const HOUR = 3600

function parseWindow(value: unknown, fallback: UsageWindow["key"], nowMs: number): UsageWindow | undefined {
  if (!isRecord(value) || !isFiniteNumber(value.used_percent)) return undefined
  // Codex treats a length of 0 or less as unknown (codex-rs backend-client).
  const seconds = isFiniteNumber(value.limit_window_seconds) && value.limit_window_seconds > 0 ? value.limit_window_seconds : undefined
  // Plans differ in which window is "primary", so go by its length when given.
  const key: UsageWindow["key"] = seconds === undefined ? fallback : seconds <= 24 * HOUR ? "five_hour" : "weekly"
  // `reset_at` is absolute (Unix seconds) and stable between polls; `reset_after_seconds` is relative.
  const resetAt = isFiniteNumber(value.reset_at) && value.reset_at <= 0 ? null : parseTime(value.reset_at)
  const after = isFiniteNumber(value.reset_after_seconds) && value.reset_after_seconds >= 0 ? nowMs + value.reset_after_seconds * 1000 : null
  const window: UsageWindow = { key, usedPercent: clampPercent(value.used_percent), resetsAt: resetAt ?? after, limited: value.used_percent >= 100 }
  // The reported length keeps the cost window exact, e.g. for a plan's monthly allowance.
  return seconds === undefined ? window : { ...window, windowMs: seconds * 1000 }
}

export function parseChatGptUsage(data: unknown, nowMs = Date.now()): { plan: string | null; windows: UsageWindow[] } {
  if (!isRecord(data)) return { plan: null, windows: [] }
  const limits = isRecord(data.rate_limit) ? data.rate_limit : {}
  const found = [parseWindow(limits.primary_window, "five_hour", nowMs), parseWindow(limits.secondary_window, "weekly", nowMs)].filter(
    (entry): entry is UsageWindow => !!entry,
  )
  const windows: UsageWindow[] = []
  for (const entry of found) if (!windows.some((existing) => existing.key === entry.key)) windows.push(entry)
  return { plan: planName(data.plan_type), windows }
}

export const TOKEN_SHARING_MESSAGE =
  "You signed in with “Sign in with ChatGPT”, and OpenAI doesn't share plan usage with that login. " +
  "To see limits here, install OpenAI's Codex app or CLI and sign in there (`codex login`); this plugin uses that login and keeps it renewed. " +
  "You can also check them in ChatGPT under Settings → Usage."

export interface ChatGptResult {
  readonly report: UsageReport
  /** The usage endpoint refused this token (401/403). */
  readonly rejected: boolean
}

/** `relogin` tells the user how to fix a rejected login for this particular source. */
export async function fetchChatGptUsage(credential: ChatGptCredential, options: { signal?: AbortSignal; relogin: string }): Promise<ChatGptResult> {
  const accountID = chatGptAccountID(credential)
  const response = await fetch(CHATGPT_USAGE_URL, {
    signal: options.signal,
    redirect: "error",
    headers: {
      Authorization: `Bearer ${credential.access}`,
      Accept: "application/json",
      "User-Agent": "opencode-usage-limits",
      ...(accountID ? { "ChatGPT-Account-Id": accountID } : {}),
    },
  })
  if (response.status === 401 || response.status === 403) return { rejected: true, report: report("error", `ChatGPT rejected the login. ${options.relogin}`) }
  if (response.status === 429) throw new RateLimited(retryAfterMs(response), "ChatGPT is limiting how often usage can be checked")
  if (!response.ok) return { rejected: false, report: report("error", `ChatGPT's usage service answered HTTP ${response.status}.`) }
  const { plan, windows } = parseChatGptUsage(await response.json().catch(() => undefined))
  if (windows.length === 0) return { rejected: false, report: report("error", "ChatGPT returned usage in a format this plugin doesn't recognise.", { plan }) }
  return { rejected: false, report: report("ok", "", { plan, windows }) }
}
