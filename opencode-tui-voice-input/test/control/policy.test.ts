import { describe, expect, test } from "bun:test"
import { decide, riskTierOf, type PolicyContext } from "../../src/control/policy.ts"
import type { Action, PolicySettings, UIState } from "../../src/control/types.ts"

const defaultSettings: PolicySettings = {
  sendMode: "balanced",
  countdownMs: 3000,
  sharedRoom: false,
  allowHighImpact: true,
  mediumConfirmMs: 6000,
  highConfirmMs: 10000,
}

const cleanSessionState: UIState = {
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

const cleanCtx: PolicyContext = {
  addressed: true,
  complete: true,
  unambiguous: true,
  audioCertain: true,
  source: "default",
}

const promptAction: Action = { type: "prompt", text: "Run the tests", delivery: "auto", target: "current" }

describe("policy.decide", () => {
  test("auto-send modes: cautious holds, balanced counts down, autonomous runs", () => {
    expect(decide(promptAction, cleanSessionState, { ...defaultSettings, sendMode: "cautious" }, cleanCtx).kind).toBe("hold")
    expect(decide(promptAction, cleanSessionState, defaultSettings, cleanCtx)).toEqual({ kind: "countdown", ms: 3000 })
    expect(decide(promptAction, cleanSessionState, { ...defaultSettings, sendMode: "autonomous" }, cleanCtx)).toEqual({
      kind: "run",
    })
  })

  test("explicit 'send' runs in cautious and balanced when idle and safe", () => {
    const sendAction: Action = { type: "send", delivery: "auto" }
    expect(decide(sendAction, cleanSessionState, { ...defaultSettings, sendMode: "cautious" }, cleanCtx)).toEqual({ kind: "run" })
    expect(decide(sendAction, cleanSessionState, defaultSettings, cleanCtx)).toEqual({ kind: "run" })
  })

  test("auto-send holds on every unsafe condition from Astra round 2", () => {
    const unsafeStates: Array<[string, UIState, Partial<PolicyContext>, Action?]> = [
      ["busy with auto delivery", { ...cleanSessionState, busy: true }, {}],
      ["staged revert", { ...cleanSessionState, stagedRevert: true }, {}],
      ["pending permission", { ...cleanSessionState, pendingPermissions: ["perm_1"] }, {}],
      ["pending form", { ...cleanSessionState, pendingForms: ["form_1"] }, {}],
      ["native draft dirty", { ...cleanSessionState, nativeDraftDirty: true }, {}],
      ["home surface", { ...cleanSessionState, surface: { kind: "home" } }, {}],
      ["unknown surface", { ...cleanSessionState, surface: { kind: "unknown" } }, {}],
      ["shell promptMode", { ...cleanSessionState, promptMode: "shell" }, {}],
      ["unknown promptMode", { ...cleanSessionState, promptMode: "unknown" }, {}],
      ["nativeModal overlay", { ...cleanSessionState, overlay: { kind: "nativeModal" } }, {}],
      ["diff overlay", { ...cleanSessionState, overlay: { kind: "diff" } }, {}],
      ["incomplete utterance", cleanSessionState, { complete: false }],
      ["ambiguous", cleanSessionState, { unambiguous: false }],
      ["uncertain audio", cleanSessionState, { audioCertain: false }],
      ["pending attachments", cleanSessionState, { pendingAttachments: true }],
      ["competing draft", cleanSessionState, { competingDraft: true }],
      ["session changed", cleanSessionState, { boundSessionID: "ses_other" }],
      ["slash text", cleanSessionState, {}, { type: "prompt", text: "/review", delivery: "auto", target: "current" }],
      ["shell ! text", cleanSessionState, {}, { type: "prompt", text: "!git status", delivery: "auto", target: "current" }],
    ]

    for (const [label, st, ctxPatch, act] of unsafeStates) {
      const decision = decide(act ?? promptAction, st, { ...defaultSettings, sendMode: "autonomous" }, { ...cleanCtx, ...ctxPatch })
      expect(decision.kind, label).toBe("hold")
    }
  })

  test("busy session allows explicit queue/steer delivery in balanced and autonomous", () => {
    const busyState: UIState = { ...cleanSessionState, busy: true }
    const queuePrompt: Action = { type: "prompt", text: "review tests", delivery: "queue", target: "current" }
    const steerPrompt: Action = { type: "prompt", text: "use v2", delivery: "steer", target: "current" }

    expect(decide(queuePrompt, busyState, defaultSettings, cleanCtx)).toEqual({ kind: "countdown", ms: 3000 })
    expect(decide(steerPrompt, busyState, { ...defaultSettings, sendMode: "autonomous" }, cleanCtx)).toEqual({ kind: "run" })
    expect(decide(queuePrompt, busyState, { ...defaultSettings, sendMode: "cautious" }, cleanCtx).kind).toBe("hold")
  })

  test("permissions: once is medium with read-back; reject is always high; always is forbidden", () => {
    const onePermState: UIState = { ...cleanSessionState, pendingPermissions: ["perm_1"] }
    const twoPermState: UIState = { ...cleanSessionState, pendingPermissions: ["perm_1", "perm_2"] }

    const onceDecision = decide(
      { type: "permission", requestID: "perm_1", reply: "once" },
      onePermState,
      defaultSettings,
      { ...cleanCtx, permissionSummary: { tool: "Bash", target: "npm test", sessionTitle: "Auth" } },
    )
    expect(onceDecision.kind).toBe("confirm")
    if (onceDecision.kind === "confirm") {
      expect(onceDecision.tier).toBe("medium")
      expect(onceDecision.phrase).toBeUndefined()
      expect(onceDecision.prompt).toContain("Bash")
      expect(onceDecision.prompt).toContain("npm test")
    }

    const singleReject = decide({ type: "permission", requestID: "perm_1", reply: "reject" }, onePermState, defaultSettings, cleanCtx)
    expect(singleReject.kind).toBe("confirm")
    if (singleReject.kind === "confirm") {
      expect(singleReject.tier).toBe("high")
      expect(singleReject.prompt).toContain("all 1")
    }

    const multiReject = decide({ type: "permission", requestID: "perm_2", reply: "reject" }, twoPermState, defaultSettings, cleanCtx)
    expect(multiReject.kind).toBe("confirm")
    if (multiReject.kind === "confirm") {
      expect(multiReject.tier).toBe("high")
      expect(multiReject.phrase).toBe("reject all")
      expect(multiReject.prompt).toContain("all 2")
    }

    // Even if coerced at runtime, "always" is forbidden.
    const forcedAlways = { type: "permission", requestID: "perm_1", reply: "always" } as unknown as Action
    expect(riskTierOf(forcedAlways, onePermState)).toBe("forbidden")
    expect(decide(forcedAlways, onePermState, defaultSettings, cleanCtx).kind).toBe("refuse")
  })

  test("high-impact actions require specific phrase and are blocked by sharedRoom or !allowHighImpact", () => {
    const deleteAction: Action = { type: "dispatch", commandID: "session.delete" }
    const shellAction: Action = { type: "shell", command: "git status" }

    const delConfirm = decide(deleteAction, cleanSessionState, defaultSettings, { ...cleanCtx, source: "grammar" })
    expect(delConfirm).toEqual({
      kind: "confirm",
      tier: "high",
      prompt: 'Delete this session and its child sessions? Say "confirm delete" to proceed.',
      phrase: "confirm delete",
      ttlMs: 10000,
    })

    const shellConfirm = decide(shellAction, cleanSessionState, defaultSettings, { ...cleanCtx, source: "prefix" })
    expect(shellConfirm.kind).toBe("confirm")
    if (shellConfirm.kind === "confirm") {
      expect(shellConfirm.tier).toBe("high")
      expect(shellConfirm.phrase).toBe("confirm shell")
      expect(shellConfirm.prompt).toContain("git status")
    }

    expect(decide(deleteAction, cleanSessionState, { ...defaultSettings, sharedRoom: true }, cleanCtx).kind).toBe("refuse")
    expect(decide(shellAction, cleanSessionState, { ...defaultSettings, allowHighImpact: false }, cleanCtx).kind).toBe("refuse")
  })

  test("stage always holds; incomplete non-stage never runs; forbidden commands always refuse", () => {
    expect(decide({ type: "stage", text: "draft" }, cleanSessionState, { ...defaultSettings, sendMode: "autonomous" }, cleanCtx).kind).toBe("hold")
    expect(decide({ type: "newSession" }, cleanSessionState, defaultSettings, { ...cleanCtx, complete: false }).kind).toBe("hold")
    expect(decide({ type: "dispatch", commandID: "terminal.suspend" }, cleanSessionState, defaultSettings, cleanCtx).kind).toBe("refuse")
  })

  test("untrusted custom commands and stale voice lists are guarded", () => {
    const srvDec = decide({ type: "serverCommand", name: "deploy" }, cleanSessionState, defaultSettings, {
      ...cleanCtx,
      origin: "project",
      trustedOrigin: false,
    })
    expect(srvDec.kind).toBe("confirm")

    const listState: UIState = { ...cleanSessionState, overlay: { kind: "voiceList", listID: "models", revision: 2 } }
    expect(decide({ type: "voiceListPick", listID: "models", revision: 1, row: 2 }, listState, defaultSettings, cleanCtx).kind).toBe(
      "refuse",
    )
    expect(decide({ type: "voiceListPick", listID: "models", revision: 2, row: 2 }, listState, defaultSettings, cleanCtx)).toEqual({
      kind: "run",
    })
  })

  test("defense-in-depth holds default-source UI-vocabulary prompts without coding context", () => {
    const leakyUiPrompt: Action = {
      type: "prompt",
      text: "switch the current sidebar and panel layout over",
      delivery: "auto",
      target: "current",
    }
    expect(decide(leakyUiPrompt, cleanSessionState, defaultSettings, cleanCtx).kind).toBe("hold")
    expect(decide(leakyUiPrompt, cleanSessionState, { ...defaultSettings, sendMode: "autonomous" }, cleanCtx).kind).toBe("hold")

    // Explicit ask prefix ("source: prefix") still allowed to count down
    expect(decide(leakyUiPrompt, cleanSessionState, defaultSettings, { ...cleanCtx, source: "prefix" }).kind).toBe("countdown")

    // Coding prose mentioning UI terms counts down cleanly
    const codingWithUiTerms: Action = {
      type: "prompt",
      text: "add a new session table to the database schema",
      delivery: "auto",
      target: "current",
    }
    expect(decide(codingWithUiTerms, cleanSessionState, defaultSettings, cleanCtx)).toEqual({ kind: "countdown", ms: 3000 })
  })
})

describe("policy: newer actions", () => {
  test("MCP connect/disconnect always asks (medium); skills and server commands confirm unless trusted", () => {
    const mcp = decide({ type: "mcp", name: "github", op: "connect" }, cleanSessionState, defaultSettings, cleanCtx)
    expect(mcp).toEqual(expect.objectContaining({ kind: "confirm", tier: "medium" }))
    const skill = decide({ type: "useSkill", name: "pdf" }, cleanSessionState, defaultSettings, cleanCtx)
    expect(skill.kind).toBe("confirm")
  })

  test("voice list paging and filtering are low risk", () => {
    expect(decide({ type: "voiceListPage", listID: "voicelist-1", revision: 1, dir: "next" } as Action, { ...cleanSessionState, overlay: { kind: "voiceList", listID: "voicelist-1", revision: 1 } }, defaultSettings, cleanCtx).kind).toBe("run")
    expect(decide({ type: "voiceListFilter", listID: "voicelist-1", revision: 1, filter: "opus" } as Action, { ...cleanSessionState, overlay: { kind: "voiceList", listID: "voicelist-1", revision: 1 } }, defaultSettings, cleanCtx).kind).toBe("run")
  })

  test("a request on the home screen may start a new session, but still passes every other gate", () => {
    const home: UIState = { ...cleanSessionState, surface: { kind: "home" } }
    const newPrompt: Action = { type: "prompt", text: "add a unit test for the parser in src/parse.ts", delivery: "auto", target: "new" }
    expect(decide(newPrompt, home, defaultSettings, cleanCtx).kind).toBe("countdown")
    expect(decide({ ...newPrompt, target: "current" } as Action, home, defaultSettings, cleanCtx).kind).toBe("hold")
    expect(decide(newPrompt, { ...home, nativeDraftDirty: true }, defaultSettings, cleanCtx).kind).toBe("hold")
    expect(decide(newPrompt, { ...home, overlay: { kind: "nativeModal" } }, defaultSettings, cleanCtx).kind).toBe("hold")
    expect(decide({ ...newPrompt, text: "I think the parser is weird" } as Action, home, defaultSettings, cleanCtx).kind).toBe("hold")
    expect(decide(newPrompt, { ...home, surface: { kind: "plugin", name: "x" } }, defaultSettings, cleanCtx).kind).toBe("hold")
  })
})
