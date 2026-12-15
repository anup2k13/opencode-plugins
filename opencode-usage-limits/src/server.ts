import { Plugin } from "@opencode/plugin"
import { readAntigravityUsage } from "./providers/antigravity.ts"
import { fetchChatGptUsage, isTokenSharing, TOKEN_SHARING_MESSAGE, type ChatGptCredential } from "./providers/chatgpt.ts"
import { fetchClaudeUsage, readClaudeCodeToken, type ClaudeToken } from "./providers/claude.ts"
import { CodexLoginRevoked, readCodexLogin, refreshReason, renewCodexLogin, type CodexLogin, type RefreshReason } from "./providers/codex-app.ts"
import { createLoader } from "./loader.ts"
import { UsageLimits } from "./rpc.ts"
import { report, type UsageReport } from "./types.ts"

const REQUEST_TIMEOUT_MS = 15_000

export const API_KEY_MESSAGE = "Connected with an API key. API keys are billed per request and have no 5-hour or weekly limits."
export const NO_LIMITS_MESSAGE = "This provider doesn't report 5-hour or weekly limits."
export const CODEX_VIA = "Codex app login"
export const CODEX_HINT =
  "To see ChatGPT limits here, sign in to OpenAI's Codex app or CLI (`codex login`); this plugin uses that login and keeps it renewed."

type ConnectionLike = { readonly type: string; readonly id?: string; readonly name?: string; readonly method?: string }
type CredentialLike =
  | { readonly type: "oauth"; readonly access: string; readonly expires?: number; readonly methodID?: string; readonly metadata?: Readonly<Record<string, unknown>> }
  | { readonly type: "key" | "external"; readonly methodID?: string }

/** Which way, if any, this connection's limits can be read. */
export type Source =
  | { readonly kind: "claude-code" }
  | { readonly kind: "claude-oauth"; readonly token: ClaudeToken }
  /** `credential` is missing when OpenCode couldn't hand back a working OpenAI login. */
  | { readonly kind: "chatgpt"; readonly credential?: ChatGptCredential }
  | { readonly kind: "none"; readonly message: string }

function stripEnd(text: string): string {
  return text.replace(/[.\s]+$/, "")
}

export function sourceFor(integrationID: string, connection: ConnectionLike | undefined, credential: CredentialLike | undefined): Source {
  // Claude Agent runs on Claude Code's own login, whatever OpenCode stored.
  if (integrationID === "claude-agent") return { kind: "claude-code" }
  if (!connection) return { kind: "none", message: "Not connected." }
  if (connection.type === "env" || connection.method === "key" || credential?.type === "key") return { kind: "none", message: API_KEY_MESSAGE }
  if (integrationID === "openai") {
    if (credential?.type === "oauth" && credential.access) {
      return { kind: "chatgpt", credential: { access: credential.access, methodID: credential.methodID, metadata: credential.metadata } }
    }
    // A ChatGPT login OpenCode couldn't renew: the plan's limits may still be readable another way.
    if (connection.method === "oauth") return { kind: "chatgpt" }
  }
  if (integrationID === "anthropic" && credential?.type === "oauth" && credential.access) {
    return { kind: "claude-oauth", token: { access: credential.access, expiresAt: credential.expires ?? null, plan: null } }
  }
  return { kind: "none", message: NO_LIMITS_MESSAGE }
}

export interface ReadOptions {
  readonly signal?: AbortSignal
  readonly claudeCredentialsFile?: string
  /** Read the Codex app's login for ChatGPT limits when OpenCode's own login can't. Default on. */
  readonly codexApp?: boolean
  readonly codexHome?: string
  /** Keep the Codex app's login renewed (as Codex itself does) so it never expires. Default on. */
  readonly codexRenew?: boolean
  /** For tests. */
  readonly readCodex?: () => Promise<CodexLogin | undefined>
  readonly renewCodex?: (login: CodexLogin, reason: RefreshReason) => Promise<CodexLogin>
}

const CODEX_RELOGIN = "Run `codex login` to sign the Codex app in again."

/** Reads ChatGPT limits with the Codex app's login, renewing it first or after a rejection when needed. */
async function readViaCodex(start: CodexLogin, options: ReadOptions): Promise<UsageReport> {
  const renew = options.renewCodex ?? ((login: CodexLogin, reason: RefreshReason) => renewCodexLogin(login, reason, { home: options.codexHome, signal: options.signal }))
  const canRenew = options.codexRenew !== false && start.store === "file" && !!start.refreshToken
  const expired = (login: CodexLogin) => login.expiresAt !== null && login.expiresAt <= Date.now()
  const renewFailed = (error: unknown) =>
    error instanceof CodexLoginRevoked
      ? report("error", `The Codex app's sign-in has ended (${error.message}). ${CODEX_RELOGIN}`, { via: CODEX_VIA })
      : report("error", `Couldn't renew the Codex app's login: ${error instanceof Error ? error.message : String(error)}.`, { via: CODEX_VIA })

  let login = start
  let renewed = false
  const reason = canRenew ? refreshReason(login) : undefined
  if (reason) {
    try {
      login = await renew(login, reason)
      renewed = true
    } catch (error) {
      // A scheduled renewal can fail while the token still works; only give up when it can't be used.
      if (expired(login) || error instanceof CodexLoginRevoked) return renewFailed(error)
    }
  }
  if (expired(login)) {
    return report("error", `The Codex app's login has expired. Use Codex once so it renews itself, or run \`codex login\`.`, { via: CODEX_VIA })
  }
  const ask = (current: CodexLogin) =>
    fetchChatGptUsage({ access: current.access, metadata: current.accountID ? { accountId: current.accountID } : undefined }, { signal: options.signal, relogin: CODEX_RELOGIN })
  let result = await ask(login)
  if (result.rejected && canRenew && !renewed) {
    try {
      result = await ask(await renew(login, "unauthorized_recovery"))
    } catch (error) {
      return renewFailed(error)
    }
  }
  return { ...result.report, via: CODEX_VIA }
}

async function readChatGpt(source: Extract<Source, { kind: "chatgpt" }>, options: ReadOptions): Promise<UsageReport> {
  let direct: UsageReport | undefined
  // Codex-style logins in OpenCode can read usage themselves.
  if (source.credential && !isTokenSharing(source.credential)) {
    const result = await fetchChatGptUsage(source.credential, { signal: options.signal, relogin: "Reconnect OpenAI with /connect." })
    if (!result.rejected) return result.report
    direct = result.report
  }
  if (options.codexApp !== false) {
    const codex = await (options.readCodex ?? (() => readCodexLogin({ home: options.codexHome })))()
    if (codex) return readViaCodex(codex, options)
  }
  if (direct) return direct
  // No Codex login to read.
  if (source.credential) return report("unsupported", TOKEN_SHARING_MESSAGE)
  return report("unsupported", CODEX_HINT)
}

export async function readUsage(source: Source, options: ReadOptions = {}): Promise<UsageReport> {
  switch (source.kind) {
    case "none":
      return report("unsupported", source.message)
    case "claude-code": {
      const token = await readClaudeCodeToken({ credentialsFile: options.claudeCredentialsFile })
      if (!token) return report("error", "Couldn't find Claude Code's login on this computer. Run `claude auth login` in a terminal.")
      return fetchClaudeUsage(token, { signal: options.signal, source: "claude-code" })
    }
    case "claude-oauth":
      return fetchClaudeUsage(source.token, { signal: options.signal, source: "opencode" })
    case "chatgpt":
      return readChatGpt(source, options)
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.name === "TimeoutError" ? "the request timed out" : error.message
  return String(error)
}

export default Plugin.define({
  id: "opencode-usage-limits",
  async setup(ctx) {
    const text = (value: unknown) => (typeof value === "string" && value ? value : undefined)
    const read: ReadOptions = {
      claudeCredentialsFile: text(ctx.options.claudeCredentialsFile),
      codexHome: text(ctx.options.codexHome),
      codexApp: ctx.options.codexApp !== false,
      codexRenew: ctx.options.codexRenew !== false,
    }

    const load = createLoader({
      identity: async (integrationID) => {
        if (integrationID === "antigravity") return "agy-cli"
        const connection = await ctx.integration.connection.active(integrationID)
        return connection ? `${connection.type}:${"id" in connection ? connection.id : connection.name}` : "none"
      },
      check: async (integrationID) => {
        if (integrationID === "antigravity") return readAntigravityUsage(text(ctx.options.antigravityBinary))
        const connection = await ctx.integration.connection.active(integrationID)
        // resolve() hands back a fresh OAuth token, renewing it the way OpenCode normally does.
        let credential: CredentialLike | undefined
        let problem: string | undefined
        if (connection && integrationID !== "claude-agent") {
          try {
            credential = (await ctx.integration.connection.resolve(connection)) as CredentialLike | undefined
          } catch (error) {
            problem = errorMessage(error)
          }
        }
        const source = sourceFor(integrationID, connection, credential)
        // A broken login is a real answer, not a hiccup: show it.
        if (problem && source.kind !== "chatgpt") return report("error", `Couldn't check usage: ${stripEnd(problem)}.`)
        return readUsage(source, { ...read, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      },
    })

    await ctx.rpc.register(UsageLimits, {
      usage: async (input) => {
        const { integrationID, refresh } = input as { integrationID: string; refresh?: boolean }
        return load(integrationID, refresh === true)
      },
    })
  },
})
