import { describe, expect, test } from "bun:test"
import { buildCatalog } from "../../src/control/catalog.ts"
import {
  buildPlannerPrompt,
  MAX_PLANNER_CANDIDATES,
  parsePlannerReply,
  planAndMerge,
  selectPlannerCandidates,
  shouldConsultPlanner,
  withDeadline,
} from "../../src/control/planner.ts"
import type { PolicyContext } from "../../src/control/policy.ts"
import { route } from "../../src/control/router.ts"
import type { PolicySettings, UIState, Utterance } from "../../src/control/types.ts"

const catalog = buildCatalog({
  hostCommands: [
    { id: "session.new", title: "Create a new session", enabled: true },
    { id: "session.delete", title: "Delete session", enabled: true },
    { id: "session.compact", title: "Compact session", enabled: true },
    { id: "acme.deploy", title: "Deploy preview", group: "Acme", enabled: true },
    { id: "terminal.suspend", title: "Suspend terminal", enabled: true },
  ],
  agents: [{ id: "plan", name: "Plan", builtin: true }],
  models: [{ providerID: "anthropic", modelID: "claude-opus-4-6", name: "Claude Opus 4.6" }],
  sessions: [{ id: "ses_1", title: "Auth refactor" }],
})

const state: UIState = {
  surface: { kind: "session", sessionID: "ses_1" },
  overlay: { kind: "none" },
  mode: "base",
  promptReachable: true,
  busy: false,
  promptMode: "normal",
  pendingPermissions: [],
  pendingForms: [],
  stagedRevert: false,
  draftRevision: 0,
  nativeDraftDirty: false,
  revision: 1,
}

const settings: PolicySettings = {
  sendMode: "balanced",
  countdownMs: 3000,
  sharedRoom: false,
  allowHighImpact: true,
  mediumConfirmMs: 6000,
  highConfirmMs: 10000,
}

const ctx: PolicyContext = { addressed: true, complete: true, unambiguous: true, audioCertain: true }

const utt: Utterance = {
  turn: 1,
  text: "Could you start a fresh workspace with Opus and inspect auth",
  startedAt: 0,
  endedAt: 500,
  addressed: true,
  complete: true,
}

describe("planner", () => {
  test("selects <= 30 opaque candidates and excludes untrusted plugin commands and forbidden ops", () => {
    const candidates = selectPlannerCandidates("deploy preview", catalog)
    expect(candidates.length).toBeLessThanOrEqual(MAX_PLANNER_CANDIDATES)
    expect(candidates.every((c) => /^c\d+$/.test(c.id))).toBe(true)
    expect(candidates.some((c) => c.entry.key === "cmd:acme.deploy")).toBe(false)
    expect(candidates.some((c) => c.entry.key === "cmd:terminal.suspend")).toBe(false)

    const withTrust = selectPlannerCandidates("deploy preview", catalog, new Set(["cmd:acme.deploy"]))
    expect(withTrust.some((c) => c.entry.key === "cmd:acme.deploy")).toBe(true)
  })

  test("buildPlannerPrompt keeps UI state compact and includes no file contents", () => {
    const candidates = selectPlannerCandidates(utt.text, catalog)
    const prompt = buildPlannerPrompt(utt, state, candidates)
    expect(prompt).toContain("<utterance>")
    expect(prompt).toContain("UI state summary:")
    expect(prompt).not.toContain("src/")
  })

  test("parsePlannerReply rejects malformed JSON, unknown IDs, >4 steps and extra fields", () => {
    const candidates = selectPlannerCandidates("new session opus", catalog)
    const firstID = candidates[0]!.id

    // Malformed JSON
    expect(() => parsePlannerReply("{bad json", candidates)).toThrow()

    // Unknown candidate
    expect(() => parsePlannerReply(JSON.stringify({ kind: "action", candidateId: "c999" }), candidates)).toThrow()

    // Extra field on root
    expect(() =>
      parsePlannerReply(JSON.stringify({ kind: "action", candidateId: firstID, extra: true }), candidates),
    ).toThrow()

    // Extra field on step
    expect(() =>
      parsePlannerReply(
        JSON.stringify({ kind: "actions", steps: [{ candidateId: firstID, bogus: 1 }] }),
        candidates,
      ),
    ).toThrow()

    // 5-step chain (> 4)
    expect(() =>
      parsePlannerReply(
        JSON.stringify({
          kind: "actions",
          steps: [
            { candidateId: firstID },
            { candidateId: firstID },
            { candidateId: firstID },
            { candidateId: firstID },
            { candidateId: firstID },
          ],
        }),
        candidates,
      ),
    ).toThrow()

    // Forbidden action ("always allow" / shell smuggled via unknown kind)
    expect(() =>
      parsePlannerReply(JSON.stringify({ kind: "shell", command: "rm -rf /" }), candidates),
    ).toThrow()
  })

  test("withDeadline discards late responses cleanly", async () => {
    const late = new Promise<string>((resolve) => setTimeout(() => resolve('{"kind":"prompt","text":"hi"}'), 120))
    const res = await withDeadline(late, 20)
    expect(res).toEqual({ ok: false, reason: "timeout" })
  })

  test("planAndMerge falls back on malformed JSON, late reply, offline mode, and enforces local policy", async () => {
    expect(shouldConsultPlanner(route(utt, state, catalog), utt)).toBe(false)
    const localDefault = route({ ...utt, text: "move that model selector to a smaller tier" }, state, catalog)

    // 1. Offline skips planner completely
    let called = false
    const offlineOutcome = await planAndMerge(
      utt,
      localDefault,
      state,
      catalog,
      settings,
      ctx,
      async () => {
        called = true
        return '{"kind":"prompt","text":"hi"}'
      },
      { enabled: true, offline: true },
    )
    expect(called).toBe(false)
    expect(offlineOutcome.usedPlanner).toBe(false)

    // 2. Malformed JSON falls back safely
    const badJsonOutcome = await planAndMerge(
      utt,
      localDefault,
      state,
      catalog,
      settings,
      ctx,
      async () => "not json at all",
      { enabled: true, deadlineMs: 200 },
    )
    expect(badJsonOutcome.usedPlanner).toBe(false)
    expect(badJsonOutcome.routeResult).toEqual(localDefault)

    // 3. Late reply falls back after deadline
    const lateOutcome = await planAndMerge(
      utt,
      localDefault,
      state,
      catalog,
      settings,
      ctx,
      () => new Promise((resolve) => setTimeout(() => resolve('{"kind":"prompt","text":"late"}'), 100)),
      { enabled: true, deadlineMs: 15 },
    )
    expect(lateOutcome.usedPlanner).toBe(false)
    expect(lateOutcome.fallbackReason).toBe("timeout")

    // 4. Local policy refuses high-risk proposal in sharedRoom and falls back
    const sharedRoomText = "clean up old session"
    const delCand = selectPlannerCandidates(sharedRoomText, catalog).find((c) => c.entry.commandID === "session.delete")!
    const sharedRoomOutcome = await planAndMerge(
      { ...utt, text: sharedRoomText },
      localDefault,
      state,
      catalog,
      { ...settings, sharedRoom: true },
      ctx,
      async () => JSON.stringify({ kind: "action", candidateId: delCand.id }),
      { enabled: true },
    )
    expect(sharedRoomOutcome.usedPlanner).toBe(false)
    expect(sharedRoomOutcome.fallbackReason).toContain("shared-room")

    // A planner cannot add a send to a model change.
    const modelCand = selectPlannerCandidates(utt.text, catalog).find((c) => c.entry.kind === "model")!
    const validOutcome = await planAndMerge(
      utt,
      localDefault,
      state,
      catalog,
      settings,
      ctx,
      async () =>
        JSON.stringify({
          kind: "actions",
          steps: [
            { candidateId: modelCand.id },
            { kind: "prompt", text: "inspect auth", delivery: "auto", target: "current" },
          ],
        }),
      { enabled: true },
    )
    expect(validOutcome.usedPlanner).toBe(false)
    expect(validOutcome.routeResult).toEqual(localDefault)
    expect(validOutcome.fallbackReason).toBe("local_authority_required")
  })

  test("shouldConsultPlanner skips recognised unavailability and modal guards, consults on unrecognised/ui_fallback", async () => {
    const contextUnavail = route({ ...utt, text: "next hunk" }, state, catalog)
    expect(contextUnavail.kind).toBe("unavailable")
    expect(shouldConsultPlanner(contextUnavail, utt)).toBe(false)

    const forbiddenUnavail = route({ ...utt, text: "suspend terminal" }, state, catalog)
    expect(forbiddenUnavail.kind).toBe("unavailable")
    expect(shouldConsultPlanner(forbiddenUnavail, utt)).toBe(false)

    const expiredUnavail = route({ ...utt, text: "confirm delete" }, state, catalog)
    expect(expiredUnavail.kind).toBe("unavailable")
    expect(shouldConsultPlanner(expiredUnavail, utt)).toBe(false)

    const outOfRangeUnavail = route({ ...utt, text: "tab 99" }, state, catalog)
    expect(outOfRangeUnavail.kind).toBe("unavailable")
    expect(shouldConsultPlanner(outOfRangeUnavail, utt)).toBe(false)

    const unrecognised = route({ ...utt, text: "open the banana dialog" }, state, catalog)
    expect(unrecognised.kind).toBe("unavailable")
    expect(shouldConsultPlanner(unrecognised, utt)).toBe(true)

    const modalClarify = route({ ...utt, text: "open a new session" }, { ...state, overlay: { kind: "nativeModal" }, mode: "modal" }, catalog)
    expect(modalClarify.kind).toBe("clarify")
    expect(shouldConsultPlanner(modalClarify, utt)).toBe(false)

    // Planner fallback (disabled, offline, timeout, error) on UI-vocabulary prompt never yields countdown
    const uiPrompt = { ...utt, text: "move that model selector to a smaller tier" }
    const uiClarify = route(uiPrompt, state, catalog)
    expect(uiClarify.kind).toBe("clarify")
    expect(shouldConsultPlanner(uiClarify, uiPrompt)).toBe(true)

    for (const [label, fn, pOpts] of [
      ["disabled", async () => '{"kind":"prompt","text":"noop"}', { enabled: false }],
      ["offline", async () => '{"kind":"prompt","text":"noop"}', { enabled: true, offline: true }],
      ["timeout", () => new Promise<string>(() => {}), { enabled: true, deadlineMs: 15 }],
      ["error", async () => { throw new Error("boom") }, { enabled: true }],
    ] as const) {
      const outcome = await planAndMerge(uiPrompt, uiClarify, state, catalog, settings, ctx, fn, pOpts)
      expect(outcome.routeResult.kind, label).toBe("clarify")
      expect(outcome.policyDecisions.some((d) => d.kind === "countdown"), label).toBe(false)
    }

    // "command ..." prefix never converts planner prompt reply into an executed prompt
    const cmdPrefixUtt = { ...utt, text: "command refactor the auth helper" }
    const cmdLocal = route(cmdPrefixUtt, state, catalog)
    const cmdOutcome = await planAndMerge(
      cmdPrefixUtt,
      cmdLocal,
      state,
      catalog,
      settings,
      ctx,
      async () => JSON.stringify({ kind: "prompt", text: "refactor the auth helper" }),
      { enabled: true },
    )
    expect(cmdOutcome.usedPlanner).toBe(false)
    expect(cmdOutcome.routeResult.kind).toBe("unavailable")
  })
})
