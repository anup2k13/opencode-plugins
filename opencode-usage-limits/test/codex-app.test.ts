import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { TOKEN_SHARING_MESSAGE } from "../src/providers/chatgpt.ts"
import { CodexLoginRevoked, keyringAccount, parseCodexAuth, readCodexLogin, refreshReason, renewCodexLogin, type CodexLogin } from "../src/providers/codex-app.ts"
import { locksAvailable, LockTimeout, withFileLock } from "../src/lock.ts"
import { CODEX_HINT, CODEX_VIA, readUsage, sourceFor } from "../src/server.ts"

const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`
const nowSec = () => Math.floor(Date.now() / 1000)
const token = (name: string, expSec = nowSec() + 3600) => jwt({ name, exp: expSec, "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } })

const codexToken = token("codex")
const sharingToken = jwt({ client_id: "oaiapp_abc" })

const usageBody = {
  plan_type: "plus",
  rate_limit: {
    primary_window: { used_percent: 20, limit_window_seconds: 18000, reset_at: nowSec() + 3600 },
    secondary_window: { used_percent: 60, limit_window_seconds: 604800, reset_at: nowSec() + 90000 },
  },
}

const login = (overrides: Partial<CodexLogin> = {}): CodexLogin => ({
  access: codexToken,
  accountID: "acc-1",
  expiresAt: (nowSec() + 3600) * 1000,
  refreshToken: "rt-1",
  lastRefresh: Date.now(),
  store: "file",
  issuer: "https://auth.openai.com",
  clientID: "app_EMoamEEZ73f0CkXaXp7hrann",
  ...overrides,
})

const realFetch = globalThis.fetch
type Call = { url: string; token?: string; account?: string | null; body?: Record<string, unknown> }
let calls: Call[] = []

/**
 * Fake OpenAI: the usage endpoint accepts `valid` tokens; the token endpoint answers `tokenAnswer`.
 */
function stubOpenAI(options: { valid?: string[]; tokenAnswer?: () => Response } = {}) {
  calls = []
  const valid = new Set(options.valid ?? [codexToken])
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    if (url.endsWith("/oauth/token")) {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return options.tokenAnswer?.() ?? new Response("{}", { status: 500 })
    }
    const bearer = headers.get("Authorization")!.replace("Bearer ", "")
    calls.push({ url, token: bearer, account: headers.get("ChatGPT-Account-Id") })
    if (valid.has(bearer)) return new Response(JSON.stringify(usageBody), { status: 200 })
    return new Response(JSON.stringify({ error: { code: "no_matching_rule" } }), { status: 401 })
  }) as unknown as typeof fetch
}

afterEach(() => {
  globalThis.fetch = realFetch
})

async function codexHome(auth: Record<string, unknown>) {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-home-"))
  await writeFile(path.join(home, "auth.json"), JSON.stringify(auth, null, 2), { mode: 0o600 })
  return home
}

const savedAuth = (access = codexToken, refresh = "rt-1", lastRefresh = "2026-12-06T01:30:58.580357Z") => ({
  OPENAI_API_KEY: null,
  auth_mode: "chatgpt",
  last_refresh: lastRefresh,
  tokens: {
    id_token: "old-id",
    access_token: access,
    refresh_token: refresh,
    account_id: "acc-1",
    login_owner_id: "owner",
    oauth_provenance: { issuer: "https://auth.openai.com", client_id: "app_EMoamEEZ73f0CkXaXp7hrann" },
  },
})

describe("reading the Codex login", () => {
  test("parses auth.json, including where it was issued", () => {
    const parsed = parseCodexAuth(JSON.stringify(savedAuth()))
    expect(parsed).toMatchObject({ access: codexToken, accountID: "acc-1", refreshToken: "rt-1", store: "file", issuer: "https://auth.openai.com" })
    expect(parsed?.lastRefresh).toBe(Date.parse("2026-12-06T01:30:58.580Z"))
    expect(parseCodexAuth(JSON.stringify({ tokens: { access_token: codexToken } }))?.accountID).toBe("acc-1")
    expect(parseCodexAuth(JSON.stringify({ OPENAI_API_KEY: "sk-…" }))).toBeUndefined()
    expect(parseCodexAuth("nope")).toBeUndefined()
  })

  test("reads auth.json from CODEX_HOME", async () => {
    expect((await readCodexLogin({ home: await codexHome(savedAuth()) }))?.access).toBe(codexToken)
  })

  test("keyring account matches Codex's format", async () => {
    expect(await keyringAccount("/nonexistent/codex")).toMatch(/^cli\|[0-9a-f]{16}$/)
  })

  test("renews when Codex would: near expiry, or 8 days after the last renewal", () => {
    expect(refreshReason(login())).toBeUndefined()
    expect(refreshReason(login({ expiresAt: Date.now() + 60_000 }))).toBe("proactive_expiry")
    expect(refreshReason(login({ lastRefresh: Date.now() - 9 * 24 * 3600_000 }))).toBe("scheduled")
  })
})

describe("renewing the Codex login", () => {
  test("saves the new tokens the way Codex does and keeps everything else", async () => {
    const home = await codexHome(savedAuth())
    const fresh = token("fresh")
    stubOpenAI({ tokenAnswer: () => new Response(JSON.stringify({ id_token: "new-id", access_token: fresh, refresh_token: "rt-2" })) })
    const renewed = await renewCodexLogin(login(), "scheduled", { home })

    expect(calls).toEqual([
      {
        url: "https://auth.openai.com/oauth/token",
        body: { client_id: "app_EMoamEEZ73f0CkXaXp7hrann", grant_type: "refresh_token", refresh_reason: "scheduled", refresh_token: "rt-1" },
      },
    ])
    expect(renewed).toMatchObject({ access: fresh, refreshToken: "rt-2" })
    const file = path.join(home, "auth.json")
    const saved = JSON.parse(await readFile(file, "utf8"))
    expect(saved.tokens).toEqual({ ...savedAuth().tokens, id_token: "new-id", access_token: fresh, refresh_token: "rt-2" })
    expect(saved.OPENAI_API_KEY).toBeNull()
    expect(saved.auth_mode).toBe("chatgpt")
    expect(Date.now() - Date.parse(saved.last_refresh)).toBeLessThan(5000)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    // Pretty-printed like Codex's serde_json::to_string_pretty.
    expect(await readFile(file, "utf8")).toBe(JSON.stringify(saved, null, 2))
  })

  test("if Codex renewed it meanwhile, Codex's login wins and nothing is overwritten", async () => {
    const codexRenewed = token("codex-renewed")
    const home = await codexHome(savedAuth(codexRenewed, "rt-codex"))
    stubOpenAI({ tokenAnswer: () => new Response(JSON.stringify({ access_token: token("ours"), refresh_token: "rt-ours" })) })
    const result = await renewCodexLogin(login(), "scheduled", { home })
    expect(result).toMatchObject({ access: codexRenewed, refreshToken: "rt-codex" })
    expect(JSON.parse(await readFile(path.join(home, "auth.json"), "utf8")).tokens.refresh_token).toBe("rt-codex")
  })

  test("an ended sign-in is reported as such, and the file is left alone", async () => {
    const home = await codexHome(savedAuth())
    const before = await readFile(path.join(home, "auth.json"), "utf8")
    stubOpenAI({ tokenAnswer: () => new Response(JSON.stringify({ error: "invalid_grant", error_description: "secret-echo" }), { status: 400 }) })
    const error = await renewCodexLogin(login(), "scheduled", { home }).catch((e) => e)
    expect(error).toBeInstanceOf(CodexLoginRevoked)
    expect(String(error.message)).not.toContain("secret-echo")
    expect(await readFile(path.join(home, "auth.json"), "utf8")).toBe(before)
  })

  test("keychain logins are never written", async () => {
    stubOpenAI()
    await expect(renewCodexLogin(login({ store: "keychain" }), "scheduled", { home: "/nonexistent" })).rejects.toThrow()
    expect(calls).toEqual([])
  })
})

describe("file locks", () => {
  test("are real and exclusive (the same flock Codex uses)", async () => {
    expect(await locksAvailable()).toBe(process.platform === "darwin" || process.platform === "linux")
    const file = path.join(await mkdtemp(path.join(os.tmpdir(), "lock-")), "auth.lock")
    const order: string[] = []
    await withFileLock(file, async () => {
      order.push("outer")
      // A second holder must wait; with a tiny timeout it gives up.
      await expect(withFileLock(file, () => order.push("inner"), 50)).rejects.toBeInstanceOf(LockTimeout)
    })
    await withFileLock(file, () => order.push("after"))
    expect(order).toEqual(["outer", "after"])
  })
})

describe("OpenAI limits", () => {
  const sharing = sourceFor("openai", { type: "credential", id: "c", method: "oauth" }, { type: "oauth", access: sharingToken, methodID: "chatgpt-token-sharing" })
  const broken = sourceFor("openai", { type: "credential", id: "c", method: "oauth" }, undefined)
  const none = async () => undefined
  const noRenew = async () => {
    throw new Error("should not renew")
  }

  test("Sign in with ChatGPT + Codex login: numbers from the Codex login", async () => {
    stubOpenAI()
    const result = await readUsage(sharing, { readCodex: async () => login(), renewCodex: noRenew })
    expect(result.status).toBe("ok")
    expect(result.via).toBe(CODEX_VIA)
    expect(result.windows.map((window) => [window.key, window.usedPercent])).toEqual([
      ["five_hour", 20],
      ["weekly", 60],
    ])
    // The Sign in with ChatGPT token is never sent to chatgpt.com: OpenAI is known to refuse it.
    expect(calls).toEqual([{ url: "https://chatgpt.com/backend-api/wham/usage", token: codexToken, account: "acc-1" }])
  })

  test("an expiring Codex login is renewed first, automatically", async () => {
    stubOpenAI({ valid: ["renewed"] })
    const reasons: string[] = []
    const result = await readUsage(sharing, {
      readCodex: async () => login({ expiresAt: Date.now() - 1000 }),
      renewCodex: async (_login, reason) => {
        reasons.push(reason)
        return login({ access: "renewed" })
      },
    })
    expect(reasons).toEqual(["proactive_expiry"])
    expect(result.status).toBe("ok")
  })

  test("a rejected Codex token is renewed once and retried", async () => {
    stubOpenAI({ valid: ["renewed"] })
    const reasons: string[] = []
    const result = await readUsage(sharing, {
      readCodex: async () => login({ access: "stale" }),
      renewCodex: async (_login, reason) => {
        reasons.push(reason)
        return login({ access: "renewed" })
      },
    })
    expect(reasons).toEqual(["unauthorized_recovery"])
    expect(result.status).toBe("ok")
  })

  test("a failed scheduled renewal doesn't hide numbers while the token still works", async () => {
    stubOpenAI()
    const result = await readUsage(sharing, {
      readCodex: async () => login({ lastRefresh: Date.now() - 9 * 24 * 3600_000 }),
      renewCodex: async () => {
        throw new Error("network down")
      },
    })
    expect(result.status).toBe("ok")
  })

  test("an ended Codex sign-in asks for `codex login`", async () => {
    stubOpenAI()
    const result = await readUsage(sharing, {
      readCodex: async () => login({ expiresAt: Date.now() - 1000 }),
      renewCodex: async () => {
        throw new CodexLoginRevoked("refresh_token_expired")
      },
    })
    expect(result.status).toBe("error")
    expect(result.message).toContain("codex login")
  })

  test("renewal can be turned off: an expired login is then just reported", async () => {
    stubOpenAI()
    const result = await readUsage(sharing, { codexRenew: false, readCodex: async () => login({ expiresAt: Date.now() - 1000 }), renewCodex: noRenew })
    expect(result.message).toContain("Codex app's login has expired")
    expect(calls).toEqual([])
  })

  test("Sign in with ChatGPT without a Codex login explains how to get limits", async () => {
    stubOpenAI()
    expect(await readUsage(sharing, { readCodex: none })).toMatchObject({ status: "unsupported", message: TOKEN_SHARING_MESSAGE })
    expect(calls).toEqual([])
  })

  test("OpenCode's own login broken: still shows the numbers, with no warning", async () => {
    stubOpenAI()
    const result = await readUsage(broken, { readCodex: async () => login(), renewCodex: noRenew })
    expect(result.status).toBe("ok")
    expect(result.message).toBe("")
    expect(await readUsage(broken, { readCodex: none })).toMatchObject({ message: CODEX_HINT })
  })

  test("the Codex login can be ignored entirely", async () => {
    stubOpenAI()
    expect((await readUsage(sharing, { codexApp: false, readCodex: async () => login() })).message).toBe(TOKEN_SHARING_MESSAGE)
  })

  test("a Codex-style login in OpenCode is used directly", async () => {
    stubOpenAI()
    const direct = sourceFor("openai", { type: "credential", id: "c", method: "oauth" }, { type: "oauth", access: codexToken, methodID: "chatgpt-browser" })
    const result = await readUsage(direct, { readCodex: none })
    expect(result.status).toBe("ok")
    expect(result.via).toBeNull()
  })

  test("both logins give the same windows, with exact reset times and lengths", async () => {
    stubOpenAI()
    const direct = sourceFor("openai", { type: "credential", id: "c", method: "oauth" }, { type: "oauth", access: codexToken, methodID: "chatgpt-browser" })
    const own = await readUsage(direct, { readCodex: none })
    const viaCodex = await readUsage(sharing, { readCodex: async () => login(), renewCodex: noRenew })
    expect(viaCodex.windows).toEqual(own.windows)
    expect(own.windows).toEqual([
      { key: "five_hour", usedPercent: 20, resetsAt: usageBody.rate_limit.primary_window.reset_at * 1000, windowMs: 18000_000, limited: false },
      { key: "weekly", usedPercent: 60, resetsAt: usageBody.rate_limit.secondary_window.reset_at * 1000, windowMs: 604800_000, limited: false },
    ])
  })
})
