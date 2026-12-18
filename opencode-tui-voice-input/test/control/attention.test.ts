import { describe, expect, test } from "bun:test"
import { AttentionMachine, routeResultToOutcome, type AttentionEffect } from "../../src/control/attention.ts"
import { ConfirmationManager } from "../../src/control/confirm.ts"
import { AutoSendCountdown } from "../../src/control/countdown.ts"
import type { AttentionState } from "../../src/control/types.ts"
import { FakeClock } from "./fake-clock.ts"

describe("AttentionMachine", () => {
  test("full happy path across wake, command, action, speaking, 8 s follow-up window, and timeout", () => {
    const clock = new FakeClock(0)
    const am = new AttentionMachine({ clock, followUpMs: 8_000 })

    expect(am.state).toBe("off")
    expect(am.send({ type: "micOn" }).next).toBe("asleep")
    expect(am.send({ type: "wake" }).next).toBe("listening")
    expect(am.send({ type: "utteranceEnd" }).next).toBe("thinking")
    expect(am.send({ type: "routeResult", outcome: "actions" }).next).toBe("acting")
    expect(am.send({ type: "actionDone" }).next).toBe("followUp")

    // Feedback starts: follow-up timer pauses until feedback ends.
    expect(am.send({ type: "feedbackStart" }).next).toBe("speaking")
    clock.advance(20_000)
    expect(am.state).toBe("speaking")

    // Feedback ends -> 8 s follow-up timer starts now.
    expect(am.send({ type: "feedbackEnd" }).next).toBe("followUp")
    clock.advance(7_999)
    expect(am.state).toBe("followUp")

    // At exactly 8_000 ms after feedback ended -> asleep.
    clock.advance(1)
    expect(am.state).toBe("asleep")
  })

  test("follow-up window restarts on second turn and accepts bare utterance without wake", () => {
    const clock = new FakeClock(0)
    const am = new AttentionMachine({ clock, followUpMs: 5_000 })

    am.send({ type: "micOn" })
    am.send({ type: "wake" })
    am.send({ type: "utteranceEnd" })
    am.send({ type: "routeResult", outcome: "actions" })
    am.send({ type: "actionDone" })
    expect(am.state).toBe("followUp")

    // User speaks 4 s into follow-up window -> cancels timeout and enters thinking.
    clock.advance(4_000)
    expect(am.send({ type: "utteranceEnd" }).next).toBe("thinking")
    clock.advance(10_000)
    expect(am.state).toBe("thinking")

    // Also test routeResultToOutcome adapter helper.
    const outcome = routeResultToOutcome(
      { kind: "actions", steps: [{ type: "newSession" }], source: "grammar", confidence: 1 },
      { kind: "confirm", tier: "medium", prompt: "Sure?", ttlMs: 6_000 },
    )
    expect(outcome).toBe("confirm")
  })

  test("confirming and countdown transitions including feedback playback handoff", () => {
    const clock = new FakeClock(0)
    const am = new AttentionMachine({ clock })

    am.send({ type: "micOn" })
    am.send({ type: "wake" })
    am.send({ type: "utteranceEnd" })
    am.send({ type: "routeResult", outcome: "confirm" })
    expect(am.state).toBe("confirming")

    // Reading confirmation prompt enters speaking, then returns to confirming on feedbackEnd.
    expect(am.send({ type: "feedbackStart" }).next).toBe("speaking")
    expect(am.snapshot().afterSpeaking).toBe("confirming")
    expect(am.send({ type: "feedbackEnd" }).next).toBe("confirming")

    // Confirmed reply -> acting -> done -> followUp.
    expect(am.send({ type: "utteranceEnd" }).next).toBe("thinking")
    expect(am.send({ type: "confirmSettled", outcome: "confirmed" }).next).toBe("acting")
    expect(am.send({ type: "actionDone" }).next).toBe("followUp")

    // Countdown flow -> fired -> acting.
    am.send({ type: "utteranceEnd" })
    expect(am.send({ type: "routeResult", outcome: "countdown" }).next).toBe("countdown")
    expect(am.send({ type: "countdownSettled", outcome: "fired" }).next).toBe("acting")
  })

  test("half-duplex: speaking ignores utterances unless proven stop channel flag is enabled", () => {
    const clock = new FakeClock(0)
    const am = new AttentionMachine({ clock }) // allowProvenStopChannel defaults to false

    am.send({ type: "micOn" })
    am.send({ type: "wake" })
    am.send({ type: "utteranceEnd" })
    am.send({ type: "routeResult", outcome: "actions" })
    am.send({ type: "feedbackStart" })
    expect(am.state).toBe("speaking")

    // Default half-duplex ignores utterances, wake, and even provenStopChannel when flag is off.
    const u1 = am.send({ type: "utteranceEnd" })
    expect(u1.accepted).toBe(false)
    expect(u1.ignored).toBe(true)
    expect(am.state).toBe("speaking")

    const u2 = am.send({ type: "utteranceEnd", provenStopChannel: true })
    expect(u2.accepted).toBe(false)
    expect(am.state).toBe("speaking")

    const g1 = am.send({ type: "globalCommand", command: "stopReading", provenStopChannel: true })
    expect(g1.accepted).toBe(false)
    expect(am.state).toBe("speaking")

    // With proven stop channel enabled, proven stop stops speaking while unverified utterances stay ignored.
    am.setAllowProvenStopChannel(true)
    expect(am.send({ type: "utteranceEnd", provenStopChannel: false }).accepted).toBe(false)
    const stopRes = am.send({ type: "globalCommand", command: "stopReading", provenStopChannel: true })
    expect(stopRes.accepted).toBe(true)
    expect(stopRes.next).toBe("followUp")
    expect(stopRes.effects.some((e) => e.type === "stopSpeaking")).toBe(true)
  })

  test("global words (cancel / stopReading / sleep / micOff) work across listening states", () => {
    const activeStates: AttentionState[] = ["asleep", "listening", "thinking", "acting", "confirming", "countdown", "followUp"]

    for (const s of activeStates) {
      const clock = new FakeClock(0)
      const am = new AttentionMachine({ clock, initialState: s })
      const cancelRes = am.send({ type: "globalCommand", command: "cancel" })
      expect(cancelRes.accepted).toBe(true)
      expect(cancelRes.next).toBe(s === "asleep" ? "asleep" : "followUp")
      expect(cancelRes.effects.some((e) => e.type === "invalidateConfirm")).toBe(true)
      expect(cancelRes.effects.some((e) => e.type === "invalidateCountdown")).toBe(true)

      const amSleep = new AttentionMachine({ clock, initialState: s })
      const sleepRes = amSleep.send({ type: "globalCommand", command: "sleep" })
      expect(sleepRes.accepted).toBe(true)
      expect(sleepRes.next).toBe("asleep")

      const amOff = new AttentionMachine({ clock, initialState: s })
      const offRes = amOff.send({ type: "globalCommand", command: "micOff" })
      expect(offRes.accepted).toBe(true)
      expect(offRes.next).toBe("off")
    }

    // In "off" and "paused", global utterances are ignored.
    for (const inactive of ["off", "paused"] as const) {
      const am = new AttentionMachine({ initialState: inactive })
      const res = am.send({ type: "globalCommand", command: "cancel" })
      expect(res.accepted).toBe(false)
      expect(res.ignored).toBe(true)
      expect(am.state).toBe(inactive)
    }
  })

  test("focusLost, ownershipLost, micLost, reload pause and invalidate confirm.ts + countdown.ts", () => {
    for (const eventType of ["focusLost", "ownershipLost", "micLost", "reload"] as const) {
      const clock = new FakeClock(0)
      const confirm = new ConfirmationManager({ clock })
      const countdown = new AutoSendCountdown({ clock })
      const effects: AttentionEffect[] = []

      const am = new AttentionMachine({
        clock,
        onEffect: (effect) => {
          effects.push(effect)
          if (effect.type === "invalidateConfirm") confirm.invalidate(effect.reason)
          if (effect.type === "invalidateCountdown") {
            const reasonMap = {
              focus_lost: "focus_lost",
              ownership_lost: "owner_changed",
              mic_lost: "mic_lost",
              mic_off: "mic_off",
              sleep: "sleep",
              reload: "reload",
              cancelled: "focus_lost",
            } as const
            countdown.expireUnsent(reasonMap[effect.reason])
          }
        },
      })

      am.send({ type: "micOn" })
      am.send({ type: "wake" })
      am.send({ type: "utteranceEnd" })
      am.send({ type: "routeResult", outcome: "confirm" })

      confirm.request({
        turn: 1,
        tier: "medium",
        actionDigest: "tab:close",
        target: "tab:1",
        stateRevision: 1,
        ownerGeneration: 1,
        prompt: "Close tab?",
      })
      countdown.arm({ turn: 2, preview: "Hello", stateRevision: 1, ownerGeneration: 1 })
      countdown.present()

      const res = am.send({ type: eventType })
      expect(res.accepted).toBe(true)
      expect(res.next).toBe("paused")
      expect(confirm.pending).toBeUndefined()
      expect(countdown.state).toBe("expired-unsent")
      expect(effects.some((e) => e.type === "discardTurn")).toBe(true)

      // Resume recovers to asleep without resurrecting pending confirmation or countdown.
      expect(am.send({ type: "resume" }).next).toBe("asleep")
      expect(confirm.pending).toBeUndefined()
    }
  })

  test("rejects illegal transitions without mutating state", () => {
    const cases: { state: AttentionState; event: Parameters<AttentionMachine["send"]>[0] }[] = [
      { state: "off", event: { type: "wake" } },
      { state: "off", event: { type: "utteranceEnd" } },
      { state: "off", event: { type: "micOff" } },
      { state: "off", event: { type: "focusLost" } },
      { state: "paused", event: { type: "wake" } },
      { state: "paused", event: { type: "utteranceEnd" } },
      { state: "asleep", event: { type: "micOn" } },
      { state: "asleep", event: { type: "utteranceEnd" } },
      { state: "asleep", event: { type: "routeResult", outcome: "actions" } },
      { state: "asleep", event: { type: "actionDone" } },
      { state: "asleep", event: { type: "feedbackEnd" } },
      { state: "asleep", event: { type: "followUpTimeout" } },
      { state: "asleep", event: { type: "resume" } },
      { state: "listening", event: { type: "actionDone" } },
      { state: "listening", event: { type: "routeResult", outcome: "actions" } },
      { state: "thinking", event: { type: "wake" } },
      { state: "thinking", event: { type: "actionDone" } },
      { state: "acting", event: { type: "wake" } },
      { state: "acting", event: { type: "utteranceEnd" } },
      { state: "speaking", event: { type: "wake" } },
      { state: "followUp", event: { type: "feedbackEnd" } },
    ]

    for (const tc of cases) {
      const am = new AttentionMachine({ initialState: tc.state })
      const res = am.send(tc.event)
      expect(res.accepted).toBe(false)
      expect(res.prev).toBe(tc.state)
      expect(res.next).toBe(tc.state)
      expect(am.state).toBe(tc.state)
    }
  })
})
