import type { Clock, TimerHandle } from "../../src/control/attention.ts"

interface ScheduledTimer {
  readonly id: number
  readonly runAt: number
  readonly fn: () => void
  cancelled: boolean
}

/**
 * Deterministic in-memory clock for testing timeouts, race windows, and
 * event-loop stalls with zero real sleeps.
 */
export class FakeClock implements Clock {
  private currentMs: number
  private nextId = 1
  private timers = new Map<number, ScheduledTimer>()

  constructor(initialMs = 0) {
    this.currentMs = initialMs
  }

  now(): number {
    return this.currentMs
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = this.nextId++
    const runAt = this.currentMs + Math.max(0, ms)
    this.timers.set(id, { id, runAt, fn, cancelled: false })
    return id
  }

  clearTimeout(handle: TimerHandle): void {
    if (typeof handle !== "number") return
    const entry = this.timers.get(handle)
    if (entry) {
      entry.cancelled = true
      this.timers.delete(handle)
    }
  }

  pendingCount(): number {
    return this.timers.size
  }

  /**
   * Advances time smoothly by `ms`, executing each timer in chronological order
   * at its exact scheduled timestamp.
   */
  advance(ms: number): void {
    const target = this.currentMs + Math.max(0, ms)
    for (;;) {
      let earliest: ScheduledTimer | undefined
      for (const timer of this.timers.values()) {
        if (timer.cancelled || timer.runAt > target) continue
        if (!earliest || timer.runAt < earliest.runAt || (timer.runAt === earliest.runAt && timer.id < earliest.id)) {
          earliest = timer
        }
      }
      if (!earliest) break
      this.timers.delete(earliest.id)
      if (!earliest.cancelled) {
        this.currentMs = earliest.runAt
        earliest.fn()
      }
    }
    this.currentMs = target
  }

  /**
   * Simulates an event-loop stall: jumps `now()` straight to `now() + ms`
   * BEFORE flushing any overdue timers so timers wake up late at the stalled timestamp.
   */
  stallAndFlush(ms: number): void {
    this.currentMs += Math.max(0, ms)
    const due = [...this.timers.values()]
      .filter((t) => !t.cancelled && t.runAt <= this.currentMs)
      .sort((a, b) => a.runAt - b.runAt || a.id - b.id)
    for (const timer of due) {
      this.timers.delete(timer.id)
      if (!timer.cancelled) {
        timer.fn()
      }
    }
  }

  /** Jumps `now()` forward without running timers yet (lets callers inject late callbacks before timers run). */
  jumpWithoutFlushing(ms: number): void {
    this.currentMs += Math.max(0, ms)
  }
}
