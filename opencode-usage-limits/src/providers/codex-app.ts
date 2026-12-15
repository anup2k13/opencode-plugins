import { createHash, randomBytes } from "node:crypto"
import { execFile } from "node:child_process"
import { chmod, readFile, realpath, rename, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { withFileLock } from "../lock.ts"
import { isRecord, parseTime } from "../types.ts"
import { jwtClaims } from "./chatgpt.ts"

/**
 * The login saved by OpenAI's Codex app / CLI (`codex login`). Its token can
 * read ChatGPT plan usage, which "Sign in with ChatGPT" tokens can't.
 *
 * Renewal mirrors Codex itself (codex-rs/login/src/auth/manager.rs): same token
 * endpoint and request, same locks, compare-and-save, same file format.
 */

/** Codex's own OAuth client, used when the login doesn't record which client issued it. */
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"
export const CODEX_ISSUER = "https://auth.openai.com"
/** Codex renews a login this long after the last renewal, even if the token is still valid. */
const REFRESH_INTERVAL_MS = 8 * 24 * 3600_000
/** …or when the access token is this close to expiring. */
const EXPIRY_WINDOW_MS = 5 * 60_000

export interface CodexLogin {
  readonly access: string
  readonly accountID?: string
  /** ms since epoch, from the token itself. */
  readonly expiresAt: number | null
  readonly refreshToken?: string
  readonly lastRefresh: number | null
  /** Where it was read from. Only file logins are renewed; keychain ones are read-only. */
  readonly store: "file" | "keychain"
  readonly issuer: string
  readonly clientID: string
}

export function codexHome(): string {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex")
}

/** Codex's keyring account name: `cli|` + the first 16 hex of SHA-256 of the canonical CODEX_HOME. */
export async function keyringAccount(home: string): Promise<string> {
  const canonical = await realpath(home).catch(() => home)
  return `cli|${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`
}

/** Parses auth.json (or the same JSON from the keyring). API-key-only logins have no plan usage. */
export function parseCodexAuth(text: string, store: CodexLogin["store"] = "file"): CodexLogin | undefined {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(data)) return undefined
  const tokens = data.tokens
  if (!isRecord(tokens) || typeof tokens.access_token !== "string" || !tokens.access_token) return undefined
  const claims = jwtClaims(tokens.access_token)
  const auth = claims?.["https://api.openai.com/auth"]
  const accountID =
    typeof tokens.account_id === "string" && tokens.account_id
      ? tokens.account_id
      : isRecord(auth) && typeof auth.chatgpt_account_id === "string"
        ? auth.chatgpt_account_id
        : undefined
  const exp = claims?.exp
  const provenance = isRecord(tokens.oauth_provenance) ? tokens.oauth_provenance : {}
  return {
    access: tokens.access_token,
    accountID,
    expiresAt: typeof exp === "number" ? exp * 1000 : null,
    refreshToken: typeof tokens.refresh_token === "string" && tokens.refresh_token ? tokens.refresh_token : undefined,
    lastRefresh: parseTime(data.last_refresh),
    store,
    issuer: typeof provenance.issuer === "string" && provenance.issuer ? provenance.issuer.replace(/\/+$/, "") : CODEX_ISSUER,
    clientID: typeof provenance.client_id === "string" && provenance.client_id ? provenance.client_id : CODEX_CLIENT_ID,
  }
}

function keychain(service: string, account: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("security", ["find-generic-password", "-s", service, "-a", account, "-w"], { timeout: 5000 }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim() || undefined)
    })
  })
}

/** The auth.json Codex reads, following a symlink the way Codex does. */
async function authFile(home: string): Promise<string> {
  const file = path.join(home, "auth.json")
  return realpath(file).catch(() => file)
}

/** Looks where Codex saves its login by default: auth.json, then (macOS) the Keychain. */
export async function readCodexLogin(options: { home?: string } = {}): Promise<CodexLogin | undefined> {
  const home = options.home || codexHome()
  try {
    const login = parseCodexAuth(await readFile(await authFile(home), "utf8"), "file")
    if (login) return login
  } catch {}
  if (process.platform === "darwin") {
    const stored = await keychain("Codex Auth", await keyringAccount(home))
    if (stored) return parseCodexAuth(stored, "keychain")
  }
  return undefined
}

export type RefreshReason = "proactive_expiry" | "scheduled" | "unauthorized_recovery"

/** Why (if at all) Codex would renew this login now. */
export function refreshReason(login: CodexLogin, now = Date.now()): RefreshReason | undefined {
  if (login.expiresAt !== null && login.expiresAt - now <= EXPIRY_WINDOW_MS) return "proactive_expiry"
  if (login.lastRefresh !== null && now - login.lastRefresh >= REFRESH_INTERVAL_MS) return "scheduled"
  return undefined
}

/** The sign-in is gone for good (expired, reused or revoked refresh token): only `codex login` fixes it. */
export class CodexLoginRevoked extends Error {}

interface TokenResponse {
  readonly id_token?: string
  readonly access_token?: string
  readonly refresh_token?: string
}

async function requestTokens(login: CodexLogin, reason: RefreshReason, signal?: AbortSignal): Promise<TokenResponse> {
  const response = await fetch(`${login.issuer}/oauth/token`, {
    method: "POST",
    signal,
    redirect: "error",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "opencode-usage-limits" },
    body: JSON.stringify({ client_id: login.clientID, grant_type: "refresh_token", refresh_reason: reason, refresh_token: login.refreshToken }),
  })
  if (!response.ok) {
    // The body can echo credentials, so only the error code is ever looked at.
    const body: unknown = await response.json().catch(() => undefined)
    const error = isRecord(body) ? body.error : undefined
    const code = typeof error === "string" ? error : isRecord(error) && typeof error.code === "string" ? error.code : undefined
    if (response.status === 401 || (response.status === 400 && code === "invalid_grant") || /^refresh_token_(expired|reused|invalidated)$/.test(code ?? "")) {
      throw new CodexLoginRevoked(code ?? `HTTP ${response.status}`)
    }
    throw new Error(`OpenAI's sign-in service answered HTTP ${response.status}`)
  }
  const body: unknown = await response.json()
  if (!isRecord(body)) throw new Error("OpenAI's sign-in service returned an unexpected answer")
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined)
  return { id_token: text(body.id_token), access_token: text(body.access_token), refresh_token: text(body.refresh_token) }
}

/** Writes like Codex: a private temp file in the same folder, pretty JSON, then rename over auth.json. */
async function replaceFile(file: string, data: unknown): Promise<void> {
  const temp = path.join(path.dirname(file), `.auth.json.${randomBytes(6).toString("hex")}.tmp`)
  try {
    await writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 })
    await chmod(temp, 0o600)
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

let renewing: Promise<CodexLogin> | undefined

/**
 * Renews a file-stored Codex login and saves it back, exactly as Codex would.
 * If Codex renewed it in the meantime, Codex's newer login wins and is returned.
 */
export function renewCodexLogin(login: CodexLogin, reason: RefreshReason, options: { home?: string; signal?: AbortSignal } = {}): Promise<CodexLogin> {
  // One renewal at a time in this process; a second caller gets the same result.
  renewing ??= (async () => {
    if (login.store !== "file" || !login.refreshToken) throw new Error("this Codex login can't be renewed here")
    const home = options.home || codexHome()
    // Like Codex, no lock is held during the network request.
    const fresh = await requestTokens(login, reason, options.signal)
    const file = await authFile(home)
    return withFileLock(path.join(home, "auth.lock"), () =>
      withFileLock(`${file.replace(/\.json$/, "")}.json.lock`, async () => {
        const text = await readFile(file, "utf8")
        const data: unknown = JSON.parse(text)
        const tokens = isRecord(data) ? data.tokens : undefined
        if (!isRecord(data) || !isRecord(tokens)) throw new Error("Codex's auth.json changed shape")
        // Compare-and-save: only replace the exact login we started from.
        if (tokens.refresh_token !== login.refreshToken || tokens.access_token !== login.access) {
          const current = parseCodexAuth(text, "file")
          if (!current) throw new Error("Codex's login changed and can't be read")
          return current
        }
        if (fresh.id_token) tokens.id_token = fresh.id_token
        if (fresh.access_token) tokens.access_token = fresh.access_token
        if (fresh.refresh_token) tokens.refresh_token = fresh.refresh_token
        data.last_refresh = new Date().toISOString()
        await replaceFile(file, data)
        const saved = parseCodexAuth(JSON.stringify(data), "file")
        if (!saved) throw new Error("the renewed Codex login couldn't be read back")
        return saved
      }),
    )
  })().finally(() => {
    renewing = undefined
  })
  return renewing
}
