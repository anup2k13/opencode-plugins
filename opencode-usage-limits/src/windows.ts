import { dollars, type Estimate } from "./pricing.ts"
import type { UsageWindow } from "./types.ts"

const duration = { five_hour: 5 * 3600_000, weekly: 7 * 24 * 3600_000 }

export interface Baseline {
  at: number
  percent: number
  reset: number | null
  complete: boolean
  /** Highest percentage seen in this window, when above `percent`. */
  peak?: number
  /** An early reset was detected here; cost is counted from this point. */
  since?: number
}

/** Percentages are often whole numbers, so smaller drops are rounding, not a reset. */
const JITTER = 1
/** Reset times can differ this much between polls (relative times, rounding, clock skew). */
const DRIFT = 60_000
/** A weekly meter first seen empty this soon after the 5-hour window started was likely reset too. */
const SHARED_RESET = 15 * 60_000

/** The reported window length, else the usual one for its key. */
const span = (window: UsageWindow) => window.windowMs ?? duration[window.key]

/** Relative reset timestamps can drift by a few seconds between polls. */
export function baseline(previous: Baseline | undefined, window: UsageWindow, at: number): Baseline {
  const { resetsAt: reset, usedPercent: percent } = window
  const length = span(window)
  const start = reset === null ? null : reset - length
  if (previous && previous.at >= at) return previous
  const expired = previous?.reset != null && previous.reset <= at
  // A reset used early (banked, purchased or granted) lowers the percentage
  // before the window ends. Claude keeps the old reset time; ChatGPT may move it.
  const dropped = !!previous && !expired && percent < Math.max(previous.percent, previous.peak ?? 0) - JITTER
  if (previous && !dropped &&
    (previous.reset === null ? reset === null && at - previous.at < length
      : reset !== null && Math.abs(previous.reset - reset) < DRIFT && !expired)) {
    return percent > Math.max(previous.percent, previous.peak ?? 0) ? { ...previous, peak: percent } : previous
  }
  if (dropped) {
    // A later reset time means the provider restarted the window after the
    // reset, so its start is exact. Otherwise count from this reading; usage
    // between the reset and now is estimated unless the meter is back at 0%.
    const moved = previous.reset !== null && reset !== null && reset - previous.reset >= DRIFT
    // ChatGPT's reset time is an estimate (about now plus the window) until its
    // next request starts the period, so only a start in the past dates a reset.
    const since = reset === null ? null : reset - length
    return moved
      ? { at, percent, reset, complete: true, ...(since !== null && since <= at ? { since } : {}) }
      : { at, percent, reset, complete: percent === 0, since: at }
  }

  const rollover = previous?.reset != null && previous.reset <= at && at - previous.reset < length
  const startedEmpty = previous?.percent === 0 && previous.at >= (start ?? at - length)
  // A window that began after the last check was seen from its start. ChatGPT
  // starts a new period (and moves the reset time) at the first request after
  // a reset or after the previous period ended.
  const restarted = !!previous && start !== null && previous.at <= start + DRIFT
  const complete = percent === 0 || rollover || startedEmpty || restarted || (start !== null && at - start <= DRIFT)
  return { at, percent, reset, complete }
}

/** The later of the window's nominal start and an early reset seen in it. */
export function windowStart(window: UsageWindow, at: number, base?: Baseline): number {
  const from = Math.max((window.resetsAt ?? at) - span(window), base?.since ?? -Infinity)
  // Before a ChatGPT period starts its reset time is an estimate (about now plus
  // the window), so with clock skew the start can be a moment after this check.
  return from > at && from - at <= DRIFT ? at : from
}

/**
 * Claude restarts every limit when a reset is used, and the 5-hour meter dates
 * that reset exactly (its reset time moves to five hours after it). Price the
 * weekly API value from the same point so both values count the same spend.
 *
 * A reset used just before the plugin first saw the weekly meter leaves it at
 * 0% with the old weekly reset time, so the 5-hour window is the only clue to
 * where the reset happened.
 */
export function claudeReset(
  id: string,
  five: UsageWindow,
  week: UsageWindow,
  fiveBase: Baseline,
  weekBase: Baseline,
  at: number,
): { five: Baseline; week: Baseline } | undefined {
  if (id !== "claude-agent" && id !== "anthropic") return undefined
  const fiveStart = windowStart(five, at, fiveBase)
  const reset = fiveBase.since ?? (
    weekBase.since === undefined && weekBase.percent === 0 &&
    weekBase.at >= fiveStart && weekBase.at - fiveStart <= SHARED_RESET
      ? fiveStart
      : undefined
  )
  if (reset === undefined) return undefined
  // An earlier weekly reset (for example one model family only) still counts.
  const weekSince = weekBase.since === undefined ? reset : Math.min(weekBase.since, reset)
  const align = (base: Baseline, since: number): Baseline =>
    base.complete && base.since === since ? base : { ...base, complete: true, since }
  return { five: align(fiveBase, reset), week: align(weekBase, weekSince) }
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
