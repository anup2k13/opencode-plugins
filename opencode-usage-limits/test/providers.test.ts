import { describe, expect, test } from "bun:test"
import { chatGptAccountID, isTokenSharing, parseChatGptUsage } from "../src/providers/chatgpt.ts"
import { claudePlanName, parseClaudeCredentials, parseClaudeUsage } from "../src/providers/claude.ts"
import { parseGoLimits } from "../src/providers/opencode-go.ts"
import { API_KEY_MESSAGE, NO_LIMITS_MESSAGE, sourceFor } from "../src/server.ts"

const jwt = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`

describe("Claude", () => {
  test("reads the 5-hour and 7-day windows", () => {
    const windows = parseClaudeUsage({
      five_hour: { utilization: 3, resets_at: "2026-12-15T18:10:00.490932+00:00" },
      seven_day: { utilization: 48, resets_at: "2026-12-19T02:00:00.490977+00:00" },
      seven_day_opus: null,
    })
    expect(windows).toEqual([
      { key: "five_hour", usedPercent: 3, resetsAt: Date.parse("2026-12-15T18:10:00.490Z"), limited: false },
      { key: "weekly", usedPercent: 48, resetsAt: Date.parse("2026-12-19T02:00:00.490Z"), limited: false },
    ])
  })

  test("marks a full window as limited and tolerates missing windows", () => {
    const windows = parseClaudeUsage({ five_hour: { utilization: 100, resets_at: null }, seven_day: null })
    expect(windows).toEqual([{ key: "five_hour", usedPercent: 100, resetsAt: null, limited: true }])
    expect(parseClaudeUsage("nope")).toEqual([])
  })

  test("parses Claude Code's credential file", () => {
    const token = parseClaudeCredentials(
      JSON.stringify({ claudeAiOauth: { accessToken: "tok", expiresAt: 1797369064639, subscriptionType: "max", rateLimitTier: "default_claude_max_20x" } }),
    )
    expect(token).toEqual({ access: "tok", expiresAt: 1797369064639, plan: "Claude Max 20x" })
    expect(parseClaudeCredentials("{}")).toBeUndefined()
    expect(parseClaudeCredentials("not json")).toBeUndefined()
    expect(claudePlanName("pro", "default_claude_ai")).toBe("Claude Pro")
  })
})

describe("ChatGPT", () => {
  test("reads primary/secondary windows by their length", () => {
    const now = 1_000_000
    const { plan, windows } = parseChatGptUsage(
      {
        plan_type: "plus",
        rate_limit: {
          primary_window: { used_percent: 34, limit_window_seconds: 18000, reset_at: 1797400000 },
          secondary_window: { used_percent: 7, limit_window_seconds: 604800, reset_after_seconds: 60 },
        },
      },
      now,
    )
    expect(plan).toBe("ChatGPT Plus")
    expect(windows).toEqual([
      { key: "five_hour", usedPercent: 34, resetsAt: 1797400000 * 1000, windowMs: 18000_000, limited: false },
      { key: "weekly", usedPercent: 7, resetsAt: now + 60_000, windowMs: 604800_000, limited: false },
    ])
  })

  test("keeps a longer allowance's real length and tolerates odd window fields", () => {
    const now = 1_000_000
    const read = (window: unknown, secondary = false) =>
      parseChatGptUsage({ rate_limit: { [secondary ? "secondary_window" : "primary_window"]: window } }, now).windows
    // Go's allowance is monthly: still shown in the weekly row, but priced over its real length.
    expect(read({ used_percent: 12, limit_window_seconds: 2592000, reset_at: 1797400000 })).toEqual([
      { key: "weekly", usedPercent: 12, resetsAt: 1797400000 * 1000, windowMs: 2592000_000, limited: false },
    ])
    // A zero, negative or non-numeric length is unknown: fall back to the slot, without a length.
    for (const seconds of [0, -5, "18000", null]) {
      expect(read({ used_percent: 5, limit_window_seconds: seconds, reset_at: 1797400000 }, true)).toEqual([
        { key: "weekly", usedPercent: 5, resetsAt: 1797400000 * 1000, limited: false },
      ])
    }
    // An empty reset time falls back to the relative one; a negative relative one is ignored.
    expect(read({ used_percent: 5, limit_window_seconds: 18000, reset_at: 0, reset_after_seconds: 30 })[0]?.resetsAt).toBe(now + 30_000)
    expect(read({ used_percent: 5, limit_window_seconds: 18000, reset_at: null, reset_after_seconds: -1 })[0]?.resetsAt).toBeNull()
    expect(read({ used_percent: 5, reset_at: "soon" })[0]?.resetsAt).toBeNull()
    // Extra fields (reset credits, additional per-model limits) don't change the main windows.
    const { windows } = parseChatGptUsage({
      rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 18000, reset_at: 1797400000 } },
      rate_limit_reset_credits: { available_count: "two" },
      additional_rate_limits: [{ limit_name: "other", metered_feature: "other", rate_limit: { primary_window: { used_percent: 90 } } }],
    }, now)
    expect(windows).toEqual([{ key: "five_hour", usedPercent: 5, resetsAt: 1797400000 * 1000, windowMs: 18000_000, limited: false }])
  })

  test("a plan with only a weekly window doesn't show it as 5-hour", () => {
    const { windows } = parseChatGptUsage({ rate_limit: { primary_window: { used_percent: 50, limit_window_seconds: 604800 } } })
    expect(windows.map((window) => window.key)).toEqual(["weekly"])
  })

  test("detects Sign in with ChatGPT tokens and finds the account id", () => {
    expect(isTokenSharing({ access: jwt({ client_id: "oaiapp_abc" }) })).toBe(true)
    expect(isTokenSharing({ access: "x", methodID: "chatgpt-token-sharing" })).toBe(true)
    expect(isTokenSharing({ access: jwt({ client_id: "app_codex" }), methodID: "chatgpt-browser" })).toBe(false)
    expect(chatGptAccountID({ access: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acc" } }) })).toBe("acc")
    expect(chatGptAccountID({ access: "x", metadata: { accountId: "meta" } })).toBe("meta")
    expect(chatGptAccountID({ access: "garbage" })).toBeUndefined()
  })
})

describe("OpenCode Go", () => {
  test("rolling is the 5-hour limit", () => {
    const result = parseGoLimits({
      workspace: { id: "w", usageURL: "" },
      budgets: [],
      go: {
        rolling: { percent: 30, limited: false, resetsAt: 1797400000000 },
        weekly: { percent: 100, limited: true, resetsAt: 1797500000000 },
        monthly: { percent: 50, limited: false, resetsAt: 1797600000000 },
      },
    })
    expect(result.status).toBe("ok")
    expect(result.windows).toEqual([
      { key: "five_hour", usedPercent: 30, resetsAt: 1797400000000, limited: false },
      { key: "weekly", usedPercent: 100, resetsAt: 1797500000000, limited: true },
    ])
  })

  test("no subscription is reported, not an error", () => {
    expect(parseGoLimits(null).status).toBe("unsupported")
  })
})

describe("routing a connection to its limits", () => {
  const oauth = (access = "tok") => ({ type: "oauth" as const, access, methodID: "m" })
  test("Claude Agent always uses Claude Code's login", () => {
    expect(sourceFor("claude-agent", { type: "credential", id: "c" }, { type: "external" }).kind).toBe("claude-code")
  })
  test("OAuth logins for Anthropic and OpenAI have limits", () => {
    expect(sourceFor("anthropic", { type: "credential", id: "c" }, oauth()).kind).toBe("claude-oauth")
    expect(sourceFor("openai", { type: "credential", id: "c" }, oauth()).kind).toBe("chatgpt")
  })
  test("API keys and other providers explain why there's nothing to show", () => {
    expect(sourceFor("openrouter", { type: "credential", id: "c" }, { type: "key" })).toEqual({ kind: "none", message: API_KEY_MESSAGE })
    expect(sourceFor("anthropic", { type: "env", name: "ANTHROPIC_API_KEY" }, undefined)).toEqual({ kind: "none", message: API_KEY_MESSAGE })
    expect(sourceFor("google", { type: "credential", id: "c" }, oauth())).toEqual({ kind: "none", message: NO_LIMITS_MESSAGE })
  })
})
