import { dollars, type Estimate } from "./pricing.ts"
import type { UsageWindow } from "./types.ts"

const duration = { five_hour: 5 * 3600_000, weekly: 7 * 24 * 3600_000 }

export interface Baseline {
  at: number
  percent: number
  reset: number | null
  complete: boolean
}

/** Relative reset timestamps can drift by a few seconds between polls. */
export function baseline(previous: Baseline | undefined, window: UsageWindow, at: number): Baseline {
  const { resetsAt: reset, usedPercent: percent } = window
  const start = reset === null ? null : reset - duration[window.key]
  if (previous && previous.at >= at) return previous
  if (previous && percent >= previous.percent &&
    (previous.reset === null ? reset === null && at - previous.at < duration[window.key]
      : reset !== null && Math.abs(previous.reset - reset) < 60_000 && at < previous.reset)) return previous

  const rollover = previous?.reset != null && previous.reset <= at && at - previous.reset < duration[window.key]
  const startedEmpty = previous?.percent === 0 && previous.at >= (start ?? at - duration[window.key])
  const complete = percent === 0 || rollover || startedEmpty || (start !== null && at - start <= 60_000)
  return { at, percent, reset, complete }
}

export function windowStart(window: UsageWindow, at: number): number {
  return (window.resetsAt ?? at) - duration[window.key]
}

export function windowValue(base: Baseline, percent: number, recorded: Estimate, sample?: Estimate) {
  if (recorded.missing) return { used: dollars(recorded), full: "n/a" }
  const delta = percent - base.percent
  if (base.complete || !sample || sample.missing || sample.usd <= 0 || delta <= 0) {
    // Before a second reading (or when tracking from reset), use the whole
    // window's logged cost per percentage point rather than hiding the forecast.
    return {
      used: dollars(recorded) + (base.complete ? "" : " logged"),
      full: percent > 0 && recorded.usd > 0
        ? dollars({ ...recorded, usd: recorded.usd * 100 / percent })
        : "waiting",
    }
  }
  // Estimate the unseen part only. Never report less than the known history.
  const projected = sample.usd * percent / delta
  const used = Math.max(recorded.usd, projected)
  return {
    used: dollars({ ...recorded, usd: used }) + (projected > recorded.usd ? " est." : " logged"),
    full: dollars({ ...recorded, usd: used + sample.usd * (100 - percent) / delta }),
  }
}
