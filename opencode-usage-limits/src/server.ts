import { Plugin } from "@opencode/plugin"
import { fetchChatGptUsage, isTokenSharing, TOKEN_SHARING_MESSAGE, type ChatGptCredential } from "./providers/chatgpt.ts"
import { fetchClaudeUsage, readClaudeCodeToken, type ClaudeToken } from "./providers/claude.ts"
import { readCodexLogin, type CodexLogin } from "./providers/codex-app.ts"
import { UsageLimits } from "./rpc.ts"
import { report, type UsageReport } from "./types.ts"

const OK_CACHE_MS = 60_000
const ERROR_CACHE_MS = 15_000
/** A manual refresh still reuses a result this fresh, so the providers aren't hammered. */
const MIN_REFRESH_MS = 10_000
const REQUEST_TIMEOUT_MS = 15_000

export const API_KEY_MESSAGE = "Connected with an API key. API keys are billed per request and have no 5-hour or weekly limits."
export const NO_LIMITS_MESSAGE = "This provider doesn't report 5-hour or weekly limits."
export const CODEX_VIA = "Codex app login"
export const CODEX_HINT =
  "To see ChatGPT limits here, sign in to OpenAI's Codex app or CLI (`codex login`); this plugin reads that login without changing it."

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
  /** For tests. */
  readonly readCodex?: () => Promise<CodexLogin | undefined>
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
    if (codex) {
      const relogin = "Run `codex login` to sign the Codex app in again."
      if (codex.expiresAt !== null && codex.expiresAt <= Date.now()) {
        return report("error", `The Codex app's login has expired. Use Codex once so it renews itself, or run \`codex login\`.`, { via: CODEX_VIA })
      }
      const { report: viaCodex } = await fetchChatGptUsage({ access: codex.access, metadata: codex.accountID ? { accountId: codex.accountID } : undefined }, { signal: options.signal, relogin })
      return { ...viaCodex, via: CODEX_VIA }
    }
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
    const claudeCredentialsFile = text(ctx.options.claudeCredentialsFile)
    const codexHome = text(ctx.options.codexHome)
    const codexApp = ctx.options.codexApp !== false
    const cache = new Map<string, { report: UsageReport; key: string }>()
    const inflight = new Map<string, Promise<UsageReport>>()

    // Shared by every caller asking at the same moment, so it has its own timeout rather than a caller's signal.
    const load = async (integrationID: string, refresh: boolean): Promise<UsageReport> => {
      const connection = await ctx.integration.connection.active(integrationID)
      // Never show one account's numbers after switching to another.
      const key = connection ? `${connection.type}:${"id" in connection ? connection.id : connection.name}` : "none"
      const cached = cache.get(integrationID)
      if (cached && cached.key === key) {
        const age = Date.now() - cached.report.checkedAt
        const ttl = cached.report.status === "error" ? ERROR_CACHE_MS : OK_CACHE_MS
        if (age < (refresh ? MIN_REFRESH_MS : ttl)) return cached.report
      }
      let result: UsageReport
      try {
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
        if (problem && source.kind !== "chatgpt") throw new Error(problem)
        result = await readUsage(source, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), claudeCredentialsFile, codexApp, codexHome })
      } catch (error) {
        result = report("error", `Couldn't check usage: ${stripEnd(errorMessage(error))}.`)
      }
      cache.set(integrationID, { report: result, key })
      return result
    }

    await ctx.rpc.register(UsageLimits, {
      usage: async (input) => {
        const { integrationID, refresh } = input as { integrationID: string; refresh?: boolean }
        const pending = inflight.get(integrationID)
        if (pending) return pending
        const next = load(integrationID, refresh === true).finally(() => inflight.delete(integrationID))
        inflight.set(integrationID, next)
        return next
      },
    })
  },
})
