import { describe, expect, test } from "bun:test"
import { ConfirmationManager, type ConfirmCancelReason } from "../../src/control/confirm.ts"
import type { Utterance } from "../../src/control/types.ts"
import { FakeClock } from "./fake-clock.ts"

function utt(overrides: Partial<Utterance> = {}): Utterance {
  return {
    turn: 2,
    text: "yes",
    startedAt: 1_000,
    endedAt: 1_200,
    addressed: true,
    complete: true,
    ...overrides,
  }
}

describe("ConfirmationManager", () => {
  test("medium risk: bare yes/no within TTL starting only after playback ends", () => {
    const clock = new FakeClock(0)
    const cancelled: ConfirmCancelReason[] = []
    let confirmedCount = 0

    const cm = new ConfirmationManager({
      clock,
      defaultMediumTtlMs: 6_000,
      callbacks: {
        onCancelled: (_c, reason) => cancelled.push(reason),
        onConfirmed: () => confirmedCount++,
      },
    })

    const { pending } = cm.request({
      turn: 1,
      tier: "medium",
      actionDigest: "permission:req-1:once",
      target: "session:1",
      stateRevision: 5,
      ownerGeneration: 1,
      prompt: "Allow bash once?",
    })
    expect(pending.phase).toBe("awaiting_playback")

    // Long playback (15s) does NOT expire the confirmation before playback ends.
    clock.advance(15_000)
    expect(cm.pending).toBeDefined()

    // Utterance spoken during playback never confirms.
    const duringPlayback = cm.evaluate(
      utt({ turn: 2, text: "yes", startedAt: 15_000, endedAt: 15_200 }),
      { stateRevision: 5, ownerGeneration: 1, target: "session:1" },
    )
    expect(duringPlayback.status).toBe("rejected")
    if (duringPlayback.status === "rejected") expect(duringPlayback.reason).toBe("during_playback")

    // Playback finishes at t = 15_500 -> TTL starts now (expires at 21_500).
    clock.advance(500)
    cm.onPlaybackEnded()
    expect(cm.pending?.phase).toBe("active")
    expect(cm.pending?.expiresAt).toBe(21_500)

    // Utterance whose capture started BEFORE playback ended (15_400 < 15_500) still rejected!
    const bledFromPlayback = cm.evaluate(
      utt({ turn: 2, text: "yes", startedAt: 15_400, endedAt: 15_700 }),
      { stateRevision: 5, ownerGeneration: 1, target: "session:1" },
    )
    expect(bledFromPlayback.status).toBe("rejected")
    if (bledFromPlayback.status === "rejected") expect(bledFromPlayback.reason).toBe("during_playback")

    // A yes followed by another request is not a confirmation (closed list, no prefix match).
    const nonBare = cm.evaluate(
      utt({ turn: 2, text: "yes but switch to opus first", startedAt: 16_000, endedAt: 16_300 }),
      { stateRevision: 5, ownerGeneration: 1, target: "session:1" },
    )
    expect(nonBare.status).toBe("rejected")
    if (nonBare.status === "rejected") expect(nonBare.reason).toBe("mismatch")

    // Bare "Yes." in a fresh turn after playback confirms cleanly and clears pending.
    clock.advance(2_000) // t = 17_500 (within 6_000 ms)
    const ok = cm.evaluate(
      utt({ turn: 2, text: "Yes.", startedAt: 17_000, endedAt: 17_300 }),
      { stateRevision: 5, ownerGeneration: 1, target: "session:1" },
    )
    expect(ok.status).toBe("confirmed")
    expect(confirmedCount).toBe(1)
    expect(cm.pending).toBeUndefined()

    // Replaying the same reply cannot confirm again.
    expect(
      cm.evaluate(utt({ turn: 3, text: "yes", startedAt: 18_000 }), { stateRevision: 5, ownerGeneration: 1 }).status,
    ).toBe("none")

    // Bare "no" denies cleanly.
    cm.request({
      turn: 4,
      tier: "medium",
      actionDigest: "tab:close:2",
      target: "tab:2",
      stateRevision: 6,
      ownerGeneration: 1,
      prompt: "Close tab?",
      playbackPending: false,
    })
    const denied = cm.evaluate(
      utt({ turn: 5, text: "no", startedAt: clock.now() + 10 }),
      { stateRevision: 6, ownerGeneration: 1, target: "tab:2" },
    )
    expect(denied.status).toBe("denied")
    expect(cm.pending).toBeUndefined()
    expect(cancelled).toEqual(["denied"])
  })

  test("high risk: exact fresh phrase in separate turn after playback, fuzzy acceptance forbidden", () => {
    const clock = new FakeClock(0)
    const cm = new ConfirmationManager({ clock })

    cm.request({
      turn: 10,
      tier: "high",
      actionDigest: "session:delete:abc",
      target: "session:abc",
      stateRevision: 20,
      ownerGeneration: 3,
      prompt: "Delete session abc. Say confirm delete.",
      phrase: "confirm delete",
      ttlMs: 10_000,
    })
    cm.onPlaybackEnded()

    // Bare "yes" MUST NOT confirm high-risk actions.
    expect(
      cm.evaluate(utt({ turn: 11, text: "yes", startedAt: 100 }), { stateRevision: 20, ownerGeneration: 3 }).status,
    ).toBe("rejected")

    // Fuzzy / extra / partial variants MUST NOT confirm.
    for (const bad of ["please confirm delete", "confirm deleted", "delete", "confirm", "yes confirm delete"]) {
      const res = cm.evaluate(utt({ turn: 11, text: bad, startedAt: 100 }), { stateRevision: 20, ownerGeneration: 3 })
      expect(res.status).toBe("rejected")
    }

    // Earlier or same turn NEVER confirms.
    const sameTurn = cm.evaluate(
      utt({ turn: 10, text: "confirm delete", startedAt: 100 }),
      { stateRevision: 20, ownerGeneration: 3 },
    )
    expect(sameTurn.status).toBe("rejected")
    if (sameTurn.status === "rejected") expect(sameTurn.reason).toBe("stale_turn")

    // Partial or unaddressed utterance NEVER confirms.
    const partial = cm.evaluate(
      utt({ turn: 11, text: "confirm delete", startedAt: 100, complete: false }),
      { stateRevision: 20, ownerGeneration: 3 },
    )
    expect(partial.status).toBe("rejected")
    if (partial.status === "rejected") expect(partial.reason).toBe("partial")

    const unaddressed = cm.evaluate(
      utt({ turn: 11, text: "confirm delete", startedAt: 100, addressed: false }),
      { stateRevision: 20, ownerGeneration: 3 },
    )
    expect(unaddressed.status).toBe("rejected")
    if (unaddressed.status === "rejected") expect(unaddressed.reason).toBe("unaddressed")

    // Exact phrase in separate turn after playback confirms cleanly.
    const exact = cm.evaluate(
      utt({ turn: 11, text: "Confirm delete!", startedAt: 100 }),
      { stateRevision: 20, ownerGeneration: 3, target: "session:abc" },
    )
    expect(exact.status).toBe("confirmed")
  })

  test("superseding, TTL expiry, target change, and generation change mean no action", () => {
    const clock = new FakeClock(100)
    const cancelled: { id: number; reason: ConfirmCancelReason }[] = []
    const cm = new ConfirmationManager({
      clock,
      callbacks: { onCancelled: (c, reason) => cancelled.push({ id: c.id, reason }) },
    })

    const first = cm.request({
      turn: 1,
      tier: "medium",
      actionDigest: "a1",
      target: "t1",
      stateRevision: 1,
      ownerGeneration: 1,
      prompt: "First?",
      playbackPending: false,
    })

    // Second request supersedes the first with explicit reason.
    const second = cm.request({
      turn: 2,
      tier: "medium",
      actionDigest: "a2",
      target: "t2",
      stateRevision: 2,
      ownerGeneration: 1,
      prompt: "Second?",
      playbackPending: false,
    })
    expect(second.superseded?.id).toBe(first.pending.id)
    expect(cancelled).toEqual([{ id: first.pending.id, reason: "superseded" }])

    // TTL expiry (6000 ms) clears pending.
    clock.advance(6_001)
    expect(cm.pending).toBeUndefined()
    expect(cancelled.at(-1)).toEqual({ id: second.pending.id, reason: "expired" })

    // Target / stateRevision mismatch invalidates.
    cm.request({
      turn: 3,
      tier: "medium",
      actionDigest: "a3",
      target: "t3",
      stateRevision: 3,
      ownerGeneration: 1,
      prompt: "Third?",
      playbackPending: false,
    })
    const targetDrift = cm.evaluate(
      utt({ turn: 4, text: "yes", startedAt: clock.now() + 10 }),
      { stateRevision: 4, ownerGeneration: 1, target: "t3" },
    )
    expect(targetDrift.status).toBe("invalidated")
    if (targetDrift.status === "invalidated") expect(targetDrift.reason).toBe("target_changed")
    expect(cm.pending).toBeUndefined()

    // Owner generation change invalidates.
    cm.request({
      turn: 5,
      tier: "high",
      actionDigest: "a4",
      target: "t4",
      stateRevision: 5,
      ownerGeneration: 2,
      prompt: "Delete?",
      phrase: "confirm delete",
      playbackPending: false,
    })
    const genDrift = cm.evaluate(
      utt({ turn: 6, text: "confirm delete", startedAt: clock.now() + 10 }),
      { stateRevision: 5, ownerGeneration: 3, target: "t4" },
    )
    expect(genDrift.status).toBe("invalidated")
    if (genDrift.status === "invalidated") expect(genDrift.reason).toBe("owner_changed")
    expect(cm.pending).toBeUndefined()
  })

  test("rejects low/forbidden tiers and high tier missing challenge phrase", () => {
    const cm = new ConfirmationManager()
    expect(() =>
      cm.request({
        turn: 1,
        tier: "low",
        actionDigest: "x",
        target: "t",
        stateRevision: 1,
        ownerGeneration: 1,
        prompt: "p",
      }),
    ).toThrow()
    expect(() =>
      cm.request({
        turn: 1,
        tier: "high",
        actionDigest: "x",
        target: "t",
        stateRevision: 1,
        ownerGeneration: 1,
        prompt: "p",
      }),
    ).toThrow()
  })

  test("medium risk accepts a closed list of everyday answers, nothing fuzzy", () => {
    const answers: Array<[string, string]> = [
      ["Yeah.", "confirmed"], ["yes please", "confirmed"], ["Go ahead", "confirmed"], ["okay", "confirmed"],
      ["Nope", "denied"], ["never mind", "denied"], ["yes and also delete it", "rejected"], ["yesterday", "rejected"],
    ]
    for (const [text, expected] of answers) {
      const clock = new FakeClock(0)
      const cm = new ConfirmationManager({ clock })
      cm.request({
        turn: 1, tier: "medium", actionDigest: "model:switch", target: "session:1", stateRevision: 1,
        ownerGeneration: 1, prompt: "Switch to Opus?", playbackPending: false,
      })
      const result = cm.evaluate(utt({ turn: 2, text, startedAt: 10, endedAt: 20 }), {
        stateRevision: 1, ownerGeneration: 1, target: "session:1",
      })
      expect(`${text} -> ${result.status}`).toBe(`${text} -> ${expected}`)
    }
  })

  test("high risk never accepts an everyday yes", () => {
    const cm = new ConfirmationManager({ clock: new FakeClock(0) })
    cm.request({
      turn: 1, tier: "high", actionDigest: "session.delete", target: "session:1", stateRevision: 1,
      ownerGeneration: 1, prompt: "Delete session?", phrase: "confirm delete", playbackPending: false,
    })
    const ctx = { stateRevision: 1, ownerGeneration: 1, target: "session:1" }
    expect(cm.evaluate(utt({ turn: 2, text: "yes please", startedAt: 10 }), ctx).status).toBe("rejected")
    expect(cm.evaluate(utt({ turn: 3, text: "Confirm delete.", startedAt: 20 }), ctx).status).toBe("confirmed")
  })
})
