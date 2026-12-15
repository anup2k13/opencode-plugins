import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { readFile, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { isRecord } from "../types.ts"
import { jwtClaims } from "./chatgpt.ts"

/**
 * The login saved by OpenAI's Codex app / CLI (`codex login`). Its token can
 * read ChatGPT plan usage, which "Sign in with ChatGPT" tokens can't. Only read:
 * never refreshed or written, so Codex's own session is never disturbed.
 */
export interface CodexLogin {
  readonly access: string
  readonly accountID?: string
  /** ms since epoch, from the token itself. */
  readonly expiresAt: number | null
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
export function parseCodexAuth(text: string): CodexLogin | undefined {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return undefined
  }
  const tokens = isRecord(data) ? data.tokens : undefined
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
  return { access: tokens.access_token, accountID, expiresAt: typeof exp === "number" ? exp * 1000 : null }
}

function keychain(service: string, account: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("security", ["find-generic-password", "-s", service, "-a", account, "-w"], { timeout: 5000 }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim() || undefined)
    })
  })
}

/** Looks where Codex saves its login by default: auth.json, then (macOS) the Keychain. */
export async function readCodexLogin(options: { home?: string } = {}): Promise<CodexLogin | undefined> {
  const home = options.home || codexHome()
  try {
    const login = parseCodexAuth(await readFile(path.join(home, "auth.json"), "utf8"))
    if (login) return login
  } catch {}
  if (process.platform === "darwin") {
    const stored = await keychain("Codex Auth", await keyringAccount(home))
    if (stored) return parseCodexAuth(stored)
  }
  return undefined
}
