import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { clampPercent, isFiniteNumber, isRecord, parseTime, RateLimited, report, retryAfterMs, type UsageReport, type UsageWindow } from "../types.ts"

/** The endpoint Claude Code's own /usage screen reads. Undocumented, so parsing is defensive. */
export const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage"

export interface ClaudeToken {
  readonly access: string
  /** ms since epoch, when known. */
  readonly expiresAt: number | null
  readonly plan: string | null
}

const PLAN_NAMES: Record<string, string> = { pro: "Claude Pro", max: "Claude Max", team: "Claude Team", enterprise: "Claude Enterprise" }

export function claudePlanName(subscriptionType: unknown, rateLimitTier?: unknown): string | null {
  if (typeof subscriptionType !== "string" || !subscriptionType) return null
  const base = PLAN_NAMES[subscriptionType.toLowerCase()] ?? `Claude ${subscriptionType[0]!.toUpperCase()}${subscriptionType.slice(1)}`
  const multiplier = typeof rateLimitTier === "string" ? rateLimitTier.match(/(\d+)x\b/i)?.[1] : undefined
  return multiplier ? `${base} ${multiplier}x` : base
}

/** Parses Claude Code's credential JSON (`{ claudeAiOauth: { accessToken, expiresAt, … } }`). */
export function parseClaudeCredentials(text: string): ClaudeToken | undefined {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return undefined
  }
  const oauth = isRecord(data) ? data.claudeAiOauth : undefined
  if (!isRecord(oauth) || typeof oauth.accessToken !== "string" || !oauth.accessToken) return undefined
  return {
    access: oauth.accessToken,
    expiresAt: parseTime(oauth.expiresAt),
    plan: claudePlanName(oauth.subscriptionType, oauth.rateLimitTier),
  }
}

function keychain(service: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("security", ["find-generic-password", "-s", service, "-w"], { timeout: 5000 }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim() || undefined)
    })
  })
}

/**
 * Reads the login Claude Code saved (`claude auth login`), which the Claude Agent
 * provider runs on. Read-only: the token is never refreshed here, so Claude
 * Code's own session is never disturbed.
 */
export async function readClaudeCodeToken(options: { credentialsFile?: string } = {}): Promise<ClaudeToken | undefined> {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude")
  const file = options.credentialsFile || path.join(configDir, ".credentials.json")
  if (!options.credentialsFile && process.platform === "darwin") {
    const fromKeychain = await keychain("Claude Code-credentials")
    const token = fromKeychain ? parseClaudeCredentials(fromKeychain) : undefined
    if (token) return token
  }
  try {
    return parseClaudeCredentials(await readFile(file, "utf8"))
  } catch {
    return undefined
  }
}

function window(key: UsageWindow["key"], value: unknown): UsageWindow | undefined {
  if (!isRecord(value)) return undefined
  const used = isFiniteNumber(value.utilization) ? value.utilization : isFiniteNumber(value.percent) ? value.percent : undefined
  if (used === undefined) return undefined
  return { key, usedPercent: clampPercent(used), resetsAt: parseTime(value.resets_at), limited: used >= 100 }
}

export function parseClaudeUsage(data: unknown): UsageWindow[] {
  if (!isRecord(data)) return []
  return [window("five_hour", data.five_hour), window("weekly", data.seven_day)].filter((entry): entry is UsageWindow => !!entry)
}

export async function fetchClaudeUsage(token: ClaudeToken, options: { signal?: AbortSignal; source: "claude-code" | "opencode" }): Promise<UsageReport> {
  const relogin =
    options.source === "claude-code"
      ? "Run `claude auth login` in a terminal, or use a Claude Agent model once so Claude Code renews it."
      : "Reconnect Anthropic with /connect."
  if (token.expiresAt !== null && token.expiresAt <= Date.now()) {
    return report("error", `The Claude login has expired. ${relogin}`, { plan: token.plan })
  }
  const response = await fetch(CLAUDE_USAGE_URL, {
    signal: options.signal,
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token.access}`,
      "anthropic-beta": "oauth-2025-04-20",
      Accept: "application/json",
      "User-Agent": "opencode-usage-limits",
    },
  })
  if (response.status === 401 || response.status === 403) return report("error", `Claude rejected the login. ${relogin}`, { plan: token.plan })
  if (response.status === 429) throw new RateLimited(retryAfterMs(response), "Claude is limiting how often usage can be checked")
  if (!response.ok) return report("error", `Claude's usage service answered HTTP ${response.status}.`, { plan: token.plan })
  const windows = parseClaudeUsage(await response.json().catch(() => undefined))
  if (windows.length === 0) return report("error", "Claude returned usage in a format this plugin doesn't recognise.", { plan: token.plan })
  return report("ok", "", { plan: token.plan, windows })
}
