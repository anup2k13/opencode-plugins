import { expect, test } from "bun:test"
import { percent } from "../src/format.ts"
import { estimate, inQuotaGroup, tokenCount } from "../src/pricing.ts"
import { parseAntigravityUsage } from "../src/providers/antigravity.ts"

const usage = (groups: unknown[]) => parseAntigravityUsage({
  status: "SUCCESS", command: { name: "usage", data: { groups } },
})

test("agy reports remaining fractions and separate reset times for each group", () => {
  const reset = "2026-12-15T18:48:57Z"
  const result = usage([
    { name: "Gemini Models", buckets: [
      { window: "weekly", remaining_fraction: 0.998444, reset_time: "2026-12-22T13:48:57Z" },
      { window: "5h", remaining_fraction: 0.75, reset_time: reset },
    ] },
    { name: "Second group", buckets: [{ window: "5h", remaining_fraction: 0 }] },
  ])
  expect(result.status).toBe("ok")
  expect(percent(result.windows[0]!.usedPercent)).toBe("0.2%")
  expect(result.windows[1]).toEqual({
    key: "five_hour", group: "Gemini Models", limited: false, usedPercent: 25, resetsAt: Date.parse(reset),
  })
  expect(result.windows[2]).toEqual({
    key: "five_hour", group: "Second group", limited: true, usedPercent: 100, resetsAt: null,
  })
})

test("unknown buckets, failed commands and invalid fractions do not create fake limits", () => {
  expect(usage([{ buckets: [{ window: "daily", remaining_fraction: 1 }, { window: "5h", remaining_fraction: -1 }] }]).status).toBe("error")
  expect(parseAntigravityUsage({ status: "ERROR" }).windows).toEqual([])
})

test("price Gemini effort variants only against the matching public model and quota group", () => {
  const model = { providerID: "antigravity", id: "gemini-4-hydrogen-xhigh" }
  const tokens = { input: 2441, output: 2, reasoning: 11, cache: { read: 8835, write: 0 } }
  const catalog = { google: { models: { "gemini-4-hydrogen": { cost: { input: 1.5, output: 7.5, cache_read: 0.075 } } } } }
  expect(tokenCount(tokens)).toBe(11289)
  expect(inQuotaGroup(model, "antigravity", "Gemini Models")).toBe(true)
  expect(inQuotaGroup(model, "antigravity", "Claude models")).toBe(false)
  expect(inQuotaGroup({ ...model, providerID: "google" }, "antigravity", "Gemini Models")).toBe(false)
  expect(estimate([{ model, tokens }], catalog, []).usd).toBeCloseTo(0.004421625, 9)
  expect(estimate([{ model: { ...model, id: "default" }, tokens }], catalog, []).missing).toBe(1)
  const empty = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  expect(estimate([{ model, tokens: empty }], catalog, []).missing).toBe(1)
})
