import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { TOKEN_SHARING_MESSAGE } from "../src/providers/chatgpt.ts"
import { keyringAccount, parseCodexAuth, readCodexLogin } from "../src/providers/codex-app.ts"
import { CODEX_HINT, CODEX_VIA, readUsage, sourceFor } from "../src/server.ts"

const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`
const future = Math.floor(Date.now() / 1000) + 3600
const codexToken = jwt({ exp: future, "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } })
const sharingToken = jwt({ client_id: "oaiapp_abc" })

const usageBody = {
  plan_type: "plus",
  rate_limit: {
    primary_window: { used_percent: 20, limit_window_seconds: 18000, reset_at: future },
    secondary_window: { used_percent: 60, limit_window_seconds: 604800, reset_at: future + 86400 },
  },
}

const realFetch = globalThis.fetch
let calls: { token: string; account: string | null }[] = []

/** Stub fetch: the Codex token gets usage, anything else is refused like OpenAI does. */
function stubChatGpt() {
  calls = []
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    const token = headers.get("Authorization")!.replace("Bearer ", "")
    calls.push({ token, account: headers.get("ChatGPT-Account-Id") })
    if (token === codexToken) return new Response(JSON.stringify(usageBody), { status: 200 })
    return new Response(JSON.stringify({ error: { code: "no_matching_rule" } }), { status: 401 })
  }) as unknown as typeof fetch
}

afterEach(() => {
  globalThis.fetch = realFetch
})

describe("Codex app login", () => {
  test("parses auth.json and takes the account id from it or the token", () => {
    expect(parseCodexAuth(JSON.stringify({ tokens: { access_token: codexToken, account_id: "from-file" } }))).toEqual({
      access: codexToken,
      accountID: "from-file",
      expiresAt: future * 1000,
    })
    expect(parseCodexAuth(JSON.stringify({ tokens: { access_token: codexToken } }))?.accountID).toBe("acc-1")
    expect(parseCodexAuth(JSON.stringify({ OPENAI_API_KEY: "sk-…" }))).toBeUndefined()
    expect(parseCodexAuth("nope")).toBeUndefined()
  })

  test("reads auth.json from CODEX_HOME", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "codex-home-"))
    await writeFile(path.join(home, "auth.json"), JSON.stringify({ tokens: { access_token: codexToken } }))
    expect((await readCodexLogin({ home }))?.access).toBe(codexToken)
  })

  test("keyring account matches Codex's format", async () => {
    expect(await keyringAccount("/nonexistent/codex")).toMatch(/^cli\|[0-9a-f]{16}$/)
  })
})

describe("OpenAI limits", () => {
  const sharing = sourceFor("openai", { type: "credential", id: "c", method: "oauth" }, { type: "oauth", access: sharingToken, methodID: "chatgpt-token-sharing" })
  const broken = sourceFor("openai", { type: "credential", id: "c", method: "oauth" }, undefined)
  const codex = async () => ({ access: codexToken, accountID: "acc-1", expiresAt: future * 1000 })
  const none = async () => undefined

  test("Sign in with ChatGPT + Codex app login: numbers from the Codex login", async () => {
    stubChatGpt()
    const result = await readUsage(sharing, { readCodex: codex })
    expect(result.status).toBe("ok")
    expect(result.via).toBe(CODEX_VIA)
    expect(result.windows.map((window) => [window.key, window.usedPercent])).toEqual([
      ["five_hour", 20],
      ["weekly", 60],
    ])
    // The Sign in with ChatGPT token is never sent to chatgpt.com: OpenAI is known to refuse it.
    expect(calls).toEqual([{ token: codexToken, account: "acc-1" }])
  })

  test("Sign in with ChatGPT without a Codex login explains how to get limits", async () => {
    stubChatGpt()
    const result = await readUsage(sharing, { readCodex: none })
    expect(result).toMatchObject({ status: "unsupported", message: TOKEN_SHARING_MESSAGE })
    expect(calls).toEqual([])
  })

  test("OpenCode's own login broken: still shows the numbers, with no warning", async () => {
    stubChatGpt()
    const result = await readUsage(broken, { readCodex: codex })
    expect(result.status).toBe("ok")
    expect(result.message).toBe("")
    expect(JSON.stringify(result)).not.toContain("sign-in")
  })

  test("OpenCode's own login broken and no Codex login", async () => {
    stubChatGpt()
    const result = await readUsage(broken, { readCodex: none })
    expect(result.message).toBe(CODEX_HINT)
  })

  test("an expired Codex login is reported, not sent", async () => {
    stubChatGpt()
    const result = await readUsage(sharing, { readCodex: async () => ({ access: codexToken, expiresAt: Date.now() - 1000 }) })
    expect(result.status).toBe("error")
    expect(result.message).toContain("Codex app's login has expired")
    expect(calls).toEqual([])
  })

  test("can be turned off", async () => {
    stubChatGpt()
    const result = await readUsage(sharing, { codexApp: false, readCodex: codex })
    expect(result.message).toBe(TOKEN_SHARING_MESSAGE)
  })

  test("a Codex-style login in OpenCode is used directly", async () => {
    stubChatGpt()
    const direct = sourceFor("openai", { type: "credential", id: "c", method: "oauth" }, { type: "oauth", access: codexToken, methodID: "chatgpt-browser" })
    const result = await readUsage(direct, { readCodex: none })
    expect(result.status).toBe("ok")
    expect(result.via).toBeNull()
  })
})
