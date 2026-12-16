import { Model, Plugin, Provider } from "@opencode/plugin"

const realFetch = globalThis.fetch.bind(globalThis)
let claudeCalls = 0

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input)
  const now = Date.now()

  if (url.startsWith("https://api.anthropic.com/api/oauth/usage")) {
    claudeCalls++
    const fiveHourPct = claudeCalls === 1 ? 14 : 18
    const fiveHourReset = new Date(now + (4 * 60 + 49) * 60_000).toISOString()
    const weeklyReset = new Date(now + (3 * 24 + 12) * 3_600_000).toISOString()
    return Response.json({
      five_hour: { utilization: fiveHourPct, resets_at: fiveHourReset },
      seven_day: { utilization: 49, resets_at: weeklyReset },
    })
  }

  if (url.startsWith("https://chatgpt.com/backend-api/wham/usage")) {
    const fiveHourReset = Math.floor((now + (2 * 60 + 15) * 60_000) / 1000)
    const weeklyReset = Math.floor((now + (5 * 24 + 6) * 3_600_000) / 1000)
    return Response.json({
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 36, limit_window_seconds: 18000, reset_at: fiveHourReset },
        secondary_window: { used_percent: 12, limit_window_seconds: 604800, reset_at: weeklyReset },
      },
    })
  }

  return realFetch(input, init)
}

const providerID = Provider.ID.make("antigravity")

export default Plugin.define({
  id: "usage-limits-demo-mock",
  async setup(ctx: any) {
    await ctx.provider.transform((editor: any) => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: "Antigravity",
          activation: "enabled",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: "http://127.0.0.1:1/v1", apiKey: "demo" },
        },
        models: [
          {
            ...Model.Info.default(providerID, Model.ID.make("gemini-3-pro-high")),
            name: "Gemini 3 Pro (High)",
          },
          {
            ...Model.Info.default(providerID, Model.ID.make("claude-sonnet-4-6")),
            name: "Claude Sonnet 4.6",
          },
        ],
      })
    })
  },
})
