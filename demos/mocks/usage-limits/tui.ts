import { Plugin } from "@opencode/plugin/tui"

const realFetch = globalThis.fetch.bind(globalThis)

const DEMO_CATALOG = {
  anthropic: {
    models: {
      "claude-sonnet-4-6": { cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 } },
      "claude-opus-4-6": { cost: { input: 15, output: 75, cache_read: 1.5, cache_write: 18.75 } },
    },
  },
  openai: {
    models: {
      "gpt-5.3-codex": { cost: { input: 2, output: 8, cache_read: 0.2 } },
      "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } },
    },
  },
  google: {
    models: {
      "gemini-3-pro": { cost: { input: 1.25, output: 10, cache_read: 0.31 } },
      "gemini-3-pro-high": { cost: { input: 1.25, output: 10, cache_read: 0.31 } },
    },
  },
}

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input)
  if (url === "https://models.dev/api.json") {
    return Response.json(DEMO_CATALOG)
  }
  return realFetch(input, init)
}

export default Plugin.define({
  id: "usage-limits-demo-mock.tui",
  setup() {},
})
