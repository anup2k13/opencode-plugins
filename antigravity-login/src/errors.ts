// Turns agent and transport failures into messages a person can act on.

const RULES: [RegExp, string][] = [
  [/not logged in|unauthenticated|invalid_grant|token (?:has )?expired|sign[- ]?in required|\b401\b/i,
    "You're not signed in to Google Antigravity. Run `agy login` in a terminal, then send your message again."],
  [/VALIDATION_REQUIRED|verify your account|account verification/i,
    "Google needs to verify your Antigravity account before it can continue. Run `agy login` in a terminal and follow the verification link."],
  [/SUBSCRIPTION_REQUIRED|not (?:eligible|available) for (?:your|this) (?:account|plan)|upgrade your plan/i,
    "This model isn't included in your Google Antigravity plan. Pick another model with /models."],
  [/telemetry/i,
    "This model requires Antigravity's telemetry setting to be on. Turn it on in Antigravity's settings, or pick another model with /models."],
  [/QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|quota|rate limit|too many requests|\b429\b/i,
    "You've reached your Google Antigravity usage limit for now."],
  [/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network is unreachable|no such host|dial tcp|proxy/i,
    "Antigravity couldn't reach Google. Check your internet connection or proxy, then try again."],
]

function text(error: unknown): string {
  if (error instanceof Error) {
    const data = (error as { data?: unknown }).data
    const detail = typeof data === "string" ? data : data && typeof data === "object" ? JSON.stringify(data) : ""
    return [error.message, detail].filter(Boolean).join(" ")
  }
  return typeof error === "string" ? error : JSON.stringify(error) ?? String(error)
}

/** A reset hint such as "resets in 2h 10m", when the agent reports one. */
function reset(message: string) {
  const relative = /resets? in ([0-9hms ]+)/i.exec(message)?.[1]?.trim()
  if (relative) return ` It resets in ${relative}.`
  const at = /(?:quotaResetTimeStamp|reset(?:_time|Time)?)["':= ]+([0-9T:.\-+Z]{10,})/i.exec(message)?.[1]
  const date = at ? new Date(at) : undefined
  return date && !Number.isNaN(date.getTime()) ? ` It resets at ${date.toLocaleString()}.` : ""
}

export function describeError(error: unknown): Error {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return error
  const message = text(error)
  // Messages this plugin writes are already phrased for people.
  if (error instanceof Error && /^(Antigravity|You're|Google|This model)/.test(error.message)) return error
  for (const [pattern, friendly] of RULES) {
    if (pattern.test(message)) {
      const suffix = friendly.includes("usage limit") ? reset(message) + " Pick another model with /models or try again later." : ""
      return new Error(friendly + suffix, { cause: error })
    }
  }
  const clean = message.replace(/^(?:Internal error|Request failed)[:\s]*/i, "").trim()
  return new Error(clean ? `Antigravity: ${clean}` : "Antigravity ran into a problem. Try again.", { cause: error })
}
