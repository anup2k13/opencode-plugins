import { expect, test } from "bun:test"
import { dollars, estimate } from "../src/pricing.ts"
import { baseline, windowStart, windowValue } from "../src/windows.ts"
import type { UsageWindow } from "../src/types.ts"

const hour = 3600_000
const start = 1_800_000_000_000
const five: UsageWindow = { key: "five_hour", usedPercent: 10, resetsAt: start + 5 * hour, limited: false }
const weekly: UsageWindow = { ...five, key: "weekly", usedPercent: 40, resetsAt: start + 7 * 24 * hour }
const cost = (usd: number) => ({ usd, priced: 1, missing: 0 })

test("mid-window calibration survives polls and extrapolates each limit independently", () => {
  const short = baseline(undefined, five, start + hour)
  const week = baseline(undefined, weekly, start + hour)
  expect(baseline(short, { ...five, usedPercent: 15, resetsAt: five.resetsAt! + 3000 }, start + 2 * hour)).toEqual(short)
  expect(windowValue(short, 15, cost(2), cost(2))).toEqual({ used: "~$6.00 est.", full: "~$40.00" })
  expect(windowValue(week, 41, cost(2), cost(2))).toEqual({ used: "~$82.00 est.", full: "~$200.00" })
  expect(windowValue(short, 15, cost(12), cost(2)).used).toBe("~$12.00 logged")
})

test("first and flat readings project from the full recorded window", () => {
  const base = baseline(undefined, five, start + hour)
  expect(windowValue(base, 10, cost(1))).toEqual({ used: "~$1.00 logged", full: "~$10.00" })
  expect(windowValue(base, 10, cost(1), cost(1)).full).toBe("~$10.00")
  expect(windowValue(base, 15, cost(1), cost(0)).full).toBe("~$6.67")
  expect(windowValue(base, 100, cost(4), cost(3)).full).toBe("~$4.00")
})

test("unusable readings show why a forecast is not available", () => {
  const base = baseline(undefined, five, start + hour)
  expect(windowValue(base, 0, cost(1)).full).toBe("waiting")
  expect(windowValue(base, 10, cost(0)).full).toBe("waiting")
  expect(windowValue(base, 15, { ...cost(2), missing: 1 }, cost(1))).toEqual({ used: "~$2.00 (partial)", full: "n/a" })
})

test("a reset retires only its own calibration, even when the first poll is above zero", () => {
  for (const w of [five, weekly]) {
    const base = baseline(undefined, w, start + hour)
    expect(windowStart(w, start + hour)).toBe(start)
    const next = { ...w, resetsAt: w.resetsAt! + (w.resetsAt! - start), usedPercent: 2 }
    const fresh = baseline(base, next, w.resetsAt! + 240_000)
    expect(windowStart(next, fresh.at)).toBe(w.resetsAt!)
    expect(windowValue(fresh, 20, cost(7), cost(3))).toEqual({ used: "~$7.00", full: "~$35.00" })
  }
})

test("Claude aliases, reasoning, cache, and per-request context tiers", () => {
  const model = { providerID: "claude-agent", id: "opus" }
  const models = [{ ...model, name: "Opus 5.5", modelID: "opus", cost: [] }]
  const rate = { input: 4, output: 20, cache_read: 0.2, cache_write: 5,
    tiers: [{ tier: { size: 200_000 }, input: 8, output: 40, cache_read: 0.4, cache_write: 10 }] }
  const data = { anthropic: { models: { "claude-opus-5-5": { cost: rate } } } }
  const row = { model, tokens: { input: 100_000, output: 10_000, reasoning: 5000, cache: { read: 100_000, write: 10_000 } } }
  expect(estimate([row], data, models).usd).toBeCloseTo(1.54)
  expect(estimate([row], data, models, true).usd).toBeCloseTo(0.77)
  expect(dollars(estimate([row], {}, models))).toBe("n/a")
  expect(dollars(estimate([row, { ...row, model: { ...model, id: "unknown" } }], data, models))).toBe("~$1.54 (partial)")
})
