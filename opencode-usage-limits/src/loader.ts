import { RateLimited, report, type UsageReport } from "./types.ts"

/**
 * The sidebar asks every 5 minutes. Answers this fresh are reused, so several open
 * OpenCode windows (each polling) still cost about one request per provider.
 */
export const FRESH_MS = 60_000
/** After a network hiccup, the next ask this much later tries again. */
export const RETRY_MS = 30_000
/** "No limits here" answers don't change, so they're re-checked rarely. */
export const UNSUPPORTED_MS = 5 * 60_000
/** A manual refresh still reuses an answer this fresh. */
export const MIN_REFRESH_MS = 3_000
/** After a hiccup, keep showing the last good numbers for this long. */
export const KEEP_GOOD_MS = 15 * 60_000
const MIN_BACKOFF_MS = 30_000
const MAX_BACKOFF_MS = 5 * 60_000

interface State {
  key: string
  last?: UsageReport
  /** `last` is a temporary failure (network, rate limit), so the last good numbers stay on screen. */
  transient: boolean
  good?: UsageReport
  blockedUntil: number
  backoff: number
}

export interface LoaderDeps {
  /** Identifies the login in use, so one account's numbers are never shown for another. */
  readonly identity: (integrationID: string) => Promise<string>
  /** Asks the provider. Throws RateLimited when told to slow down, or any error for a hiccup. */
  readonly check: (integrationID: string) => Promise<UsageReport>
  readonly now?: () => number
}

const describe = (error: unknown) => (error instanceof Error ? (error.name === "TimeoutError" ? "the request timed out" : error.message) : String(error)).replace(/[.\s]+$/, "")

/** Caching, back-off and "keep the last good numbers" for frequent polling, one call per provider at a time. */
export function createLoader(deps: LoaderDeps) {
  const now = deps.now ?? Date.now
  const states = new Map<string, State>()
  const inflight = new Map<string, Promise<UsageReport>>()

  async function load(integrationID: string, refresh: boolean): Promise<UsageReport> {
    const key = await deps.identity(integrationID)
    let state = states.get(integrationID)
    if (!state || state.key !== key) {
      state = { key, transient: false, blockedUntil: 0, backoff: 0 }
      states.set(integrationID, state)
    }
    const at = now()
    const good = state.good && at - state.good.checkedAt < KEEP_GOOD_MS ? state.good : undefined
    if (at < state.blockedUntil) {
      return good ?? state.last ?? { ...report("error", `Waiting ${Math.ceil((state.blockedUntil - at) / 1000)}s before checking again.`), checkedAt: at }
    }
    if (state.last) {
      const age = at - state.last.checkedAt
      // After a temporary failure, ask again soon (a slow-down's own wait is enforced above).
      const ttl = refresh ? MIN_REFRESH_MS : state.transient ? RETRY_MS : state.last.status === "unsupported" ? UNSUPPORTED_MS : FRESH_MS
      if (age < ttl) return state.transient ? (good ?? state.last) : state.last
    }
    try {
      const result = await deps.check(integrationID)
      state.last = result
      state.transient = false
      state.backoff = 0
      if (result.status === "ok") state.good = result
      return result
    } catch (error) {
      state.transient = true
      if (error instanceof RateLimited) {
        state.backoff = Math.min(MAX_BACKOFF_MS, Math.max(MIN_BACKOFF_MS, error.retryAfterMs, state.backoff * 2))
        state.blockedUntil = now() + state.backoff
        const waiting = { ...report("error", `${describe(error)}. Checking again in ${Math.ceil(state.backoff / 1000)}s.`), checkedAt: now() }
        state.last = waiting
        return good ?? waiting
      }
      // Network hiccups: keep the last good numbers (their "updated … ago" shows they're older).
      const failed = { ...report("error", `Couldn't check usage: ${describe(error)}.`), checkedAt: now() }
      state.last = failed
      return good ?? failed
    }
  }

  return (integrationID: string, refresh = false): Promise<UsageReport> => {
    const pending = inflight.get(integrationID)
    if (pending) return pending
    const next = load(integrationID, refresh).finally(() => inflight.delete(integrationID))
    inflight.set(integrationID, next)
    return next
  }
}
