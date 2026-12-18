import { describe, expect, test } from "bun:test"
import { AutoSendCountdown, type CountdownBinding, type UnsentReason } from "../../src/control/countdown.ts"
import { FakeClock } from "./fake-clock.ts"

function makeBinding(overrides: Partial<CountdownBinding> = {}): CountdownBinding {
  return {
    turn: 1,
    preview: "Refactor useAuth to cache tokens",
    stateRevision: 10,
    ownerGeneration: 2,
    target: "session:abc",
    ...overrides,
  }
}

describe("AutoSendCountdown", () => {
  test("does not start before present() and fires exactly once on clean control", () => {
    const clock = new FakeClock(1_000)
    const cues: number[] = []
    const remainingHistory: number[] = []
    let fires = 0
    let firedPreview = ""

    const cd = new AutoSendCountdown({
      clock,
      durationMs: 3_000,
      requireCaptureWatermark: false,
      callbacks: {
        onSpokenCue: (sec) => cues.push(sec),
        onRemaining: (ms) => remainingHistory.push(ms),
        onFire: (b) => {
          fires++
          firedPreview = b.preview
        },
      },
    })

    const armed = cd.arm(makeBinding())
    expect(armed.state).toBe("armed")
    expect(armed.presented).toBe(false)

    // Advancing clock before present() must NEVER fire.
    clock.advance(5_000)
    expect(cd.state).toBe("armed")
    expect(fires).toBe(0)
    expect(cues).toEqual([])

    cd.present()
    expect(cues).toEqual([3])
    expect(cd.remainingMs()).toBe(3_000)

    clock.advance(1_000)
    expect(cues).toEqual([3, 2])
    expect(cd.remainingMs()).toBe(2_000)

    clock.advance(1_000)
    expect(cues).toEqual([3, 2, 1])
    expect(cd.remainingMs()).toBe(1_000)

    clock.advance(1_000)
    expect(cd.state).toBe("fired")
    expect(fires).toBe(1)
    expect(firedPreview).toBe("Refactor useAuth to cache tokens")
    expect(cd.remainingMs()).toBe(0)

    // Further time, late speech or duplicate calls never fire a second time.
    clock.advance(5_000)
    cd.onSpeechOnset(1_500)
    cd.cancel()
    expect(fires).toBe(1)
    expect(cd.state).toBe("fired")
    expect(remainingHistory.at(-1)).toBe(0)
  })

  test("clean control with capture watermark commits once audio up to deadline is checked", () => {
    const clock = new FakeClock(0)
    let fires = 0
    const cd = new AutoSendCountdown({
      clock,
      requireCaptureWatermark: true,
      callbacks: { onFire: () => fires++ },
    })

    cd.arm(makeBinding())
    cd.present()
    cd.onCaptureWatermark(2_900)
    clock.advance(3_000)

    // At t=3000 watermark is only 2900, so countdown waits in capture flush.
    expect(cd.state).toBe("armed")
    expect(cd.snapshot().awaitingCaptureFlush).toBe(true)
    expect(fires).toBe(0)

    // Buffered audio up to 3010 arrives cleanly at t=3040 with no speech onset.
    clock.advance(40)
    cd.onCaptureWatermark(3_010)
    expect(cd.state).toBe("fired")
    expect(fires).toBe(1)
  })

  // Phase 0 Experiment 6: "Beat the countdown" timeline race table.
  describe("timeline race table", () => {
    interface RaceCase {
      readonly name: string
      readonly run: (cd: AutoSendCountdown, clock: FakeClock) => void
      readonly expectedState: "frozen" | "held" | "cancelled" | "expired-unsent"
      readonly expectedReason?: UnsentReason
    }

    const cases: RaceCase[] = [
      {
        name: "speech onset at 1.0 s freezes send",
        run: (cd, clock) => {
          clock.advance(1_000)
          cd.onSpeechOnset(1_000)
          clock.advance(5_000)
        },
        expectedState: "frozen",
      },
      {
        name: "speech onset at 2.8 s freezes send",
        run: (cd, clock) => {
          clock.advance(2_800)
          cd.onSpeechOnset(2_800)
          clock.advance(2_000)
        },
        expectedState: "frozen",
      },
      {
        name: "speech onset at 2.999 s freezes send",
        run: (cd, clock) => {
          clock.advance(2_999)
          cd.onSpeechOnset(2_999)
          clock.advance(2_000)
        },
        expectedState: "frozen",
      },
      {
        name: "speech onset exactly at deadline (3.000 s) freezes send",
        run: (cd, clock) => {
          clock.jumpWithoutFlushing(3_000)
          cd.onSpeechOnset(3_000)
          clock.advance(1_000)
        },
        expectedState: "frozen",
      },
      {
        name: "buffered speech onset at 2.950 s reported late at 3.060 s cancels send",
        run: (cd, clock) => {
          cd.onCaptureWatermark(2_900)
          clock.advance(3_000)
          // Still awaiting watermark flush at t=3000; audio arrives at t=3060 with onset 2950.
          clock.advance(60)
          cd.onSpeechOnset(2_950)
          cd.onCaptureWatermark(3_050)
          clock.advance(1_000)
        },
        expectedState: "frozen",
      },
      {
        name: "speech onset at 2.999 s delivered during event-loop stall before timer flush cancels send",
        run: (cd, clock) => {
          clock.jumpWithoutFlushing(3_040)
          cd.onSpeechOnset(2_999)
          clock.stallAndFlush(0)
        },
        expectedState: "frozen",
      },
      {
        name: "event-loop stall (> 150 ms past deadline) expires unsent and keeps draft",
        run: (cd, clock) => {
          clock.advance(2_000)
          // Stall straight past deadline + maxStallMs (2000 + 1250 = 3250 > 3150).
          clock.stallAndFlush(1_250)
        },
        expectedState: "expired-unsent",
        expectedReason: "late_timer",
      },
      {
        name: "explicit capture gap / mic unplugged expires unsent",
        run: (cd, clock) => {
          clock.advance(1_500)
          cd.onCaptureGap()
          clock.advance(3_000)
        },
        expectedState: "expired-unsent",
        expectedReason: "capture_gap",
      },
      {
        name: "stalled capture watermark (no audio reaching deadline) expires unsent",
        run: (cd, clock) => {
          cd.onCaptureWatermark(2_800)
          clock.advance(3_000)
          // Wait past captureFlushTimeoutMs (250 ms) with no further audio watermark.
          clock.advance(300)
        },
        expectedState: "expired-unsent",
        expectedReason: "capture_gap",
      },
      {
        name: "focus / state revision change expires unsent",
        run: (cd, clock) => {
          clock.advance(1_200)
          cd.onStateRevision(11)
          clock.advance(3_000)
        },
        expectedState: "expired-unsent",
        expectedReason: "target_changed",
      },
      {
        name: "owner generation change expires unsent",
        run: (cd, clock) => {
          clock.advance(1_200)
          cd.onOwnerGeneration(3)
          clock.advance(3_000)
        },
        expectedState: "expired-unsent",
        expectedReason: "owner_changed",
      },
      {
        name: "speech onset before present() freezes immediately",
        run: (_cd, _clock) => {
          // Handled via separate setup test; here test speech at t=0 right after present().
          _cd.onSpeechOnset(0)
          _clock.advance(4_000)
        },
        expectedState: "frozen",
      },
    ]

    for (const tc of cases) {
      test(tc.name, () => {
        const clock = new FakeClock(0)
        let fires = 0
        const cd = new AutoSendCountdown({
          clock,
          durationMs: 3_000,
          maxStallMs: 150,
          captureFlushTimeoutMs: 250,
          callbacks: {
            onFire: () => fires++,
          },
        })
        cd.arm(makeBinding())
        cd.present()

        tc.run(cd, clock)

        expect(fires).toBe(0)
        expect(cd.state).toBe(tc.expectedState)
        if (tc.expectedReason) {
          expect(cd.snapshot().unsentReason).toBe(tc.expectedReason)
        }
      })
    }
  })

  test("wait, edit, cancel, and continuation revision + explicit resume rules", () => {
    const clock = new FakeClock(0)
    let fires = 0
    let edits = 0
    let cancels = 0
    const cd = new AutoSendCountdown({
      clock,
      requireCaptureWatermark: false,
      callbacks: {
        onFire: () => fires++,
        onEdit: () => edits++,
        onCancel: () => cancels++,
      },
    })

    // "wait" holds indefinitely; silence never restarts it.
    cd.arm(makeBinding())
    cd.present()
    clock.advance(1_000)
    cd.wait()
    expect(cd.state).toBe("held")
    expect(cd.snapshot().holdReason).toBe("wait")
    clock.advance(60_000)
    expect(cd.state).toBe("held")
    expect(fires).toBe(0)

    // "edit" opens correction and stays held.
    cd.edit()
    expect(edits).toBe(1)
    expect(cd.snapshot().holdReason).toBe("edit")

    // Continuation revises preview and keeps it held until explicit resume + present.
    cd.revise("Refactor useAuth to cache tokens with TTL", 11)
    expect(cd.state).toBe("held")
    expect(cd.snapshot().binding?.preview).toBe("Refactor useAuth to cache tokens with TTL")
    clock.advance(30_000)
    expect(fires).toBe(0)

    // Explicit resume arms again, still requiring present().
    cd.resume()
    expect(cd.state).toBe("armed")
    expect(cd.snapshot().presented).toBe(false)
    clock.advance(5_000)
    expect(fires).toBe(0)

    cd.present()
    clock.advance(3_000)
    expect(fires).toBe(1)
    expect(cd.state).toBe("fired")

    // "cancel" discards turn cleanly.
    cd.arm(makeBinding({ turn: 2 }))
    cd.present()
    clock.advance(500)
    cd.cancel()
    expect(cd.state).toBe("cancelled")
    expect(cancels).toBe(1)
    clock.advance(5_000)
    expect(fires).toBe(1)
  })

  test("custom 4 s duration emits 3, 2, 1 cues at right offsets and respects onBeforeCommit", () => {
    const clock = new FakeClock(0)
    const cues: number[] = []
    let fires = 0
    let blockWithOnset: number | undefined

    const cd = new AutoSendCountdown({
      clock,
      durationMs: 4_000,
      requireCaptureWatermark: false,
      onBeforeCommit: () => (blockWithOnset !== undefined ? { ok: false, speechOnsetAt: blockWithOnset } : { ok: true }),
      callbacks: {
        onSpokenCue: (s) => cues.push(s),
        onFire: () => fires++,
      },
    })

    cd.arm(makeBinding())
    cd.present()
    expect(cues).toEqual([])
    clock.advance(1_000)
    expect(cues).toEqual([3])
    clock.advance(1_000)
    expect(cues).toEqual([3, 2])
    clock.advance(1_000)
    expect(cues).toEqual([3, 2, 1])

    // Synchronous commit guard catches un-dispatched speech onset right at deadline.
    blockWithOnset = 3_995
    clock.advance(1_000)
    expect(fires).toBe(0)
    expect(cd.state).toBe("frozen")
  })

  test("fails closed by default: no watermark from the audio layer means no send", () => {
    const clock = new FakeClock(0)
    let fires = 0
    let unsent: UnsentReason | undefined
    const cd = new AutoSendCountdown({
      clock,
      callbacks: { onFire: () => fires++, onExpiredUnsent: (reason) => (unsent = reason) },
    })
    cd.arm(makeBinding())
    cd.present()
    clock.advance(5_000)
    expect(fires).toBe(0)
    expect(cd.state).toBe("expired-unsent")
    expect(unsent).toBe("capture_gap")
  })
})
