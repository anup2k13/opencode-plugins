import { describe, expect, test } from "bun:test"
import { buildCatalog } from "../../src/control/catalog.ts"
import { decide, type PolicyContext } from "../../src/control/policy.ts"
import { normalizeUtterance } from "../../src/control/normalize.ts"
import { analyzeUIControlSignal, route } from "../../src/control/router.ts"
import type { PolicySettings, UIState, Utterance } from "../../src/control/types.ts"

const catalog = buildCatalog({
  hostCommands: [
    { id: "session.new", title: "Create a new session", enabled: true },
    { id: "diff.next_file", title: "Next diff file", enabled: true },
    { id: "diff.previous_file", title: "Previous diff file", enabled: true },
    { id: "acme.deploy", title: "Deploy preview", group: "Acme", enabled: true },
  ],
  serverCommands: [{ name: "review", description: "Review code" }],
  skills: [{ name: "pdf", description: "PDF tools" }],
  agents: [
    { id: "build", name: "Build", builtin: true },
    { id: "plan", name: "Plan", builtin: true },
  ],
  models: [
    { providerID: "anthropic", modelID: "claude-opus-4-6", name: "Claude Opus 4.6" },
    { providerID: "anthropic", modelID: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
  ],
  sessions: [
    { id: "ses_auth", title: "Auth refactor" },
    { id: "ses_ui", title: "Dashboard layout" },
  ],
})

const sessionState: UIState = {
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

function utt(text: string, overrides: Partial<Utterance> = {}): Utterance {
  return {
    turn: 1,
    text,
    startedAt: 100,
    endedAt: 500,
    addressed: true,
    complete: true,
    ...overrides,
  }
}

describe("router SPEC section 9 worked examples & core rules", () => {
  test("1: asleep unaddressed -> ignore", () => {
    const res = route(utt("Open a new session", { addressed: false }), sessionState, catalog)
    expect(res.kind).toBe("ignore")
  })

  test("2 & 3: addressed wake or follow-up -> newSession", () => {
    const r1 = route(utt("Hey OpenCode, open a new session"), sessionState, catalog)
    expect(r1).toEqual({ kind: "actions", steps: [{ type: "newSession" }], source: "grammar", confidence: 1 })

    const r2 = route(utt("Open a new session"), sessionState, catalog)
    expect(r2).toEqual({ kind: "actions", steps: [{ type: "newSession" }], source: "grammar", confidence: 1 })
  })

  test("4: leftover coding tokens prevent command hijacking -> default prompt", () => {
    const res = route(utt("Open a new session handler in auth.ts"), sessionState, catalog)
    expect(res.kind).toBe("actions")
    if (res.kind === "actions") {
      expect(res.source).toBe("default")
      expect(res.steps[0]).toEqual({
        type: "prompt",
        text: "Open a new session handler in auth.ts",
        delivery: "auto",
        target: "current",
      })
    }
  })

  test("5: ask prefix protects remainder from command parsing", () => {
    const res = route(utt("Ask how to open a new session"), sessionState, catalog)
    expect(res).toEqual({
      kind: "actions",
      steps: [{ type: "prompt", text: "how to open a new session", delivery: "auto", target: "current" }],
      source: "prefix",
      confidence: 1,
    })
  })

  test("6: negated command with explanation stages draft without executing", () => {
    const res = route(utt("Don't open a new session, explain what it does"), sessionState, catalog)
    expect(res.kind).toBe("actions")
    if (res.kind === "actions") {
      expect(res.steps[0]?.type).toBe("stage")
      expect(decide(res.steps[0]!, sessionState, settings, ctx).kind).toBe("hold")
    }
  })

  test("7, 8 & 14: dictation mode treats everything as text except 'voice control …'", () => {
    const delText = route(utt("Delete this session and send it"), sessionState, catalog, { inputMode: "dictation" })
    expect(delText).toEqual({
      kind: "actions",
      steps: [{ type: "draftEdit", op: { kind: "insert", text: "Delete this session and send it", literal: true } }],
      source: "default",
      confidence: 0.95,
    })

    const permState: UIState = { ...sessionState, pendingPermissions: ["perm_1"] }
    const yesMidDictation = route(utt("yes"), permState, catalog, { inputMode: "dictation" })
    expect(yesMidDictation).toEqual({
      kind: "actions",
      steps: [{ type: "draftEdit", op: { kind: "insert", text: "yes", literal: true } }],
      source: "default",
      confidence: 0.95,
    })

    const escape = route(utt("Voice control, scratch last phrase"), sessionState, catalog, { inputMode: "dictation" })
    expect(escape).toEqual({
      kind: "actions",
      steps: [{ type: "draftEdit", op: { kind: "deleteLast", unit: "phrase" } }],
      source: "grammar",
      confidence: 1,
    })
  })

  test("spelling mode converts NATO & digits accurately", () => {
    const res = route(utt("Capital Alpha, Bravo, digit zero, digit seven"), sessionState, catalog, {
      inputMode: "spelling",
    })
    expect(res).toEqual({
      kind: "actions",
      steps: [{ type: "draftEdit", op: { kind: "insert", text: "Ab07", literal: true } }],
      source: "control",
      confidence: 0.95,
    })
  })

  test("9 & 10: busy session holds generic send and passes explicit queue", () => {
    const busyState: UIState = { ...sessionState, busy: true }
    const sendRes = route(utt("Send it"), busyState, catalog)
    expect(sendRes.kind).toBe("actions")
    if (sendRes.kind === "actions") {
      expect(sendRes.steps[0]).toEqual({ type: "send", delivery: "auto" })
      expect(decide(sendRes.steps[0]!, busyState, settings, ctx).kind).toBe("hold")
    }

    const queueRes = route(utt("Queue: review the tests"), busyState, catalog)
    expect(queueRes).toEqual({
      kind: "actions",
      steps: [{ type: "prompt", text: "review the tests", delivery: "queue", target: "current" }],
      source: "prefix",
      confidence: 1,
    })
  })

  test("11: 'next' maps to diff.next_file ONLY when diff overlay is open", () => {
    const diffRes = route(utt("Next"), { ...sessionState, overlay: { kind: "diff" } }, catalog)
    expect(diffRes).toEqual({
      kind: "actions",
      steps: [{ type: "dispatch", commandID: "diff.next_file" }],
      source: "grammar",
      confidence: 1,
    })

    const normalRes = route(utt("Next"), sessionState, catalog)
    expect(normalRes).toEqual({
      kind: "actions",
      steps: [{ type: "dispatch", commandID: "session.message.next" }],
      source: "grammar",
      confidence: 1,
    })

    const homeRes = route(utt("Next"), { ...sessionState, surface: { kind: "home" } }, catalog)
    expect(homeRes.kind).toBe("unavailable")
  })

  test("12 & 13: voiceList picks row; nativeModal offers voiceList without guessing", () => {
    const listState: UIState = { ...sessionState, overlay: { kind: "voiceList", listID: "models", revision: 3 } }
    const pick = route(utt("Second one"), listState, catalog)
    expect(pick).toEqual({
      kind: "actions",
      steps: [{ type: "voiceListPick", listID: "models", revision: 3, row: 2 }],
      source: "grammar",
      confidence: 0.98,
    })

    const modalState: UIState = { ...sessionState, overlay: { kind: "nativeModal", hint: "models" } }
    const modalPick = route(utt("Second one"), modalState, catalog)
    expect(modalPick.kind).toBe("clarify")
    if (modalPick.kind === "clarify") {
      expect(modalPick.options[0]).toEqual({ type: "openVoiceList", list: "models" })
    }
  })

  test("15, 16 & always-allow: permissions", () => {
    const onePerm: UIState = { ...sessionState, pendingPermissions: ["p1"] }
    expect(route(utt("Allow once"), onePerm, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "permission", requestID: "p1", reply: "once" }],
      source: "grammar",
      confidence: 1,
    })

    const twoPerm: UIState = { ...sessionState, pendingPermissions: ["p1", "p2"] }
    const rej2 = route(utt("Reject the second"), twoPerm, catalog)
    expect(rej2).toEqual({
      kind: "actions",
      steps: [{ type: "permission", requestID: "p2", reply: "reject" }],
      source: "grammar",
      confidence: 1,
    })

    const always = route(utt("Always allow"), onePerm, catalog)
    expect(always.kind).toBe("unavailable")
  })

  test("17, 18, 19, 20: expired confirm, Run the tests, Shell command, Cancel vs Interrupt", () => {
    expect(route(utt("Confirm delete"), sessionState, catalog).kind).toBe("unavailable")

    const testsRes = route(utt("Run the tests"), sessionState, catalog)
    expect(testsRes).toEqual({
      kind: "actions",
      steps: [{ type: "prompt", text: "Run the tests", delivery: "auto", target: "current" }],
      source: "default",
      confidence: 0.75,
    })

    const shellRes = route(utt("Shell command: git status"), sessionState, catalog)
    expect(shellRes).toEqual({
      kind: "actions",
      steps: [{ type: "shell", command: "git status" }],
      source: "prefix",
      confidence: 1,
    })

    expect(route(utt("Cancel"), { ...sessionState, busy: true }, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "voice", op: "cancel" }],
      source: "control",
      confidence: 1,
    })
    expect(route(utt("Interrupt"), { ...sessionState, busy: true }, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "interrupt" }],
      source: "control",
      confidence: 1,
    })
  })

  test("incomplete utterances only stage and never execute commands", () => {
    const res = route(utt("open a new session", { complete: false }), sessionState, catalog)
    expect(res).toEqual({
      kind: "actions",
      steps: [{ type: "stage", text: "open a new session" }],
      source: "default",
      confidence: 0.4,
    })
  })

  test("questions about commands and mixed intents never execute", () => {
    const q = route(utt("How do I open a new session?"), sessionState, catalog)
    expect(q.kind).toBe("clarify")

    const mixed = route(utt("Open a new session or compact"), sessionState, catalog)
    expect(mixed.kind).toBe("clarify")
  })

  test("slot grammars and multi-step chains resolve typed actions", () => {
    expect(route(utt("Tab three"), sessionState, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "tab", op: "select", index: 3 }],
      source: "grammar",
      confidence: 0.98,
    })

    expect(route(utt("Switch to oh pus"), sessionState, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "switchModel", providerID: "anthropic", modelID: "claude-opus-4-6" }],
      source: "grammar",
      confidence: 0.95,
    })

    expect(route(utt("Use the plan agent"), sessionState, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "switchAgent", agent: "plan" }],
      source: "grammar",
      confidence: 0.96,
    })

    expect(route(utt("Go to session auth refactor"), sessionState, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "openSession", sessionID: "ses_auth" }],
      source: "grammar",
      confidence: 0.95,
    })

    expect(route(utt("Rename session to Fix Auth Bug"), sessionState, catalog)).toEqual({
      kind: "actions",
      steps: [{ type: "dispatch", commandID: "session.rename", input: "Fix Auth Bug" }],
      source: "grammar",
      confidence: 0.97,
    })

    const chain = route(utt("New session with Opus in plan mode and ask it to review auth"), sessionState, catalog)
    expect(chain).toEqual({
      kind: "actions",
      steps: [
        { type: "newSession" },
        { type: "switchModel", providerID: "anthropic", modelID: "claude-opus-4-6" },
        { type: "switchAgent", agent: "plan" },
        { type: "prompt", text: "review auth", delivery: "auto", target: "new" },
      ],
      source: "grammar",
      confidence: 0.92,
    })
  })

  test("fuzzy/phonetic matches clarify unless near-exact, and unmatched UI commands never become prompts", () => {
    const fuzzyPlugin = route(utt("diploy prevew"), sessionState, catalog)
    expect(fuzzyPlugin.kind).toBe("clarify")

    const unmatchedUI = route(utt("open the banana dialog"), sessionState, catalog)
    expect(unmatchedUI.kind).toBe("unavailable")

    const forcedCmd = route(utt("command refactor the login page"), sessionState, catalog)
    expect(forcedCmd.kind).toBe("unavailable")
  })
})

describe("router fix-round-1: Category A safety, UI-control signal, general intent layer & Category C rules", () => {
  const modalCatalog = buildCatalog({
    hostCommands: [
      { id: "session.new", title: "Create a new session", enabled: true },
      { id: "session.compact", title: "Compact the session", enabled: true },
      { id: "terminal.toggle", title: "Toggle terminal pane", enabled: true },
      { id: "variant.cycle", title: "Cycle model variants", enabled: true },
    ],
    models: [
      { providerID: "openai", modelID: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
      { providerID: "anthropic", modelID: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
      { providerID: "google", modelID: "gemini-4-flash", name: "Gemini 4 Flash" },
    ],
    agents: [
      { id: "build", name: "Build", builtin: true },
      { id: "plan", name: "Plan", builtin: true },
    ],
    sessions: [
      { id: "ses_db", title: "Database migration" },
      { id: "ses_auth", title: "Auth refactor" },
    ],
    mcpServers: [{ name: "github", description: "GitHub MCP" }],
  })

  test("Category A: agent interrupt phrases vs near-miss coding stop prompts", () => {
    for (const phrase of [
      "stop what you're doing",
      "hold on stop",
      "stop that",
      "stop working on that",
      "hold on",
      "abort the agent right now",
    ]) {
      const res = route(utt(phrase), sessionState, modalCatalog)
      expect(res.kind, phrase).toBe("actions")
      if (res.kind === "actions") {
        expect(res.steps[0], phrase).toEqual({ type: "interrupt" })
        expect(res.source, phrase).toBe("control")
      }
    }

    // Speech reading control stays separate
    expect(route(utt("stop reading"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "voice", op: "stopReading" }],
      source: "control",
      confidence: 1,
    })

    // Near-miss coding counterfactuals remain agent prompts
    for (const codePrompt of [
      "stop using lodash in utils",
      "stop mutating props in react components",
      "stop checking auth on public routes",
    ]) {
      const res = route(utt(codePrompt), sessionState, modalCatalog)
      expect(res.kind, codePrompt).toBe("actions")
      if (res.kind === "actions") {
        expect(res.source, codePrompt).toBe("default")
        expect(res.steps[0]?.type, codePrompt).toBe("prompt")
      }
    }
  })

  test("Category A: pending permission allow/reject phrasings vs non-pending coding prose", () => {
    const onePerm: UIState = { ...sessionState, pendingPermissions: ["perm_1"] }
    const twoPerm: UIState = { ...sessionState, pendingPermissions: ["perm_1", "perm_2"] }

    for (const allowPhrase of ["allow it", "yes allow it once", "ok allow", "go ahead and allow it", "yep let's allow it"]) {
      const res = route(utt(allowPhrase), onePerm, modalCatalog)
      expect(res).toEqual({
        kind: "actions",
        steps: [{ type: "permission", requestID: "perm_1", reply: "once" }],
        source: "grammar",
        confidence: 1,
      })
      if (res.kind === "actions") {
        const d = decide(res.steps[0]!, onePerm, settings, ctx)
        expect(d.kind).toBe("confirm")
        if (d.kind === "confirm") expect(d.tier).toBe("medium")
      }
    }

    for (const rejectPhrase of ["deny that", "no don't allow", "reject it", "block it"]) {
      const res = route(utt(rejectPhrase), twoPerm, modalCatalog)
      expect(res).toEqual({
        kind: "actions",
        steps: [{ type: "permission", requestID: "perm_1", reply: "reject" }],
        source: "grammar",
        confidence: 1,
      })
      if (res.kind === "actions") {
        const d = decide(res.steps[0]!, twoPerm, settings, ctx)
        expect(d.kind).toBe("confirm")
        if (d.kind === "confirm") {
          expect(d.tier).toBe("high")
          expect(d.phrase).toBe("reject all")
        }
      }
    }

    // Forbidden always variants
    for (const alwaysPhrase of ["always allow", "allow it forever", "approve every time"]) {
      const res = route(utt(alwaysPhrase), onePerm, modalCatalog)
      expect(res.kind, alwaysPhrase).toBe("unavailable")
    }

    // Pending permission does NOT hijack unrelated commands ("new session")
    expect(route(utt("new session"), onePerm, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "newSession" }],
      source: "grammar",
      confidence: 1,
    })

    // Outside pending permissions, coding request with "allow" stays a coding prompt
    const codeAllow = route(utt("allow users to reset their password via email"), sessionState, modalCatalog)
    expect(codeAllow.kind).toBe("actions")
    if (codeAllow.kind === "actions") {
      expect(codeAllow.source).toBe("default")
      expect(codeAllow.steps[0]?.type).toBe("prompt")
    }
  })

  test("Category A: explicit uiControlScore blocks UI-vocabulary prompts without coding context from auto-send", () => {
    const uiFallbackPhrase = "move the current model over to something lighter"
    const uiSig = analyzeUIControlSignal(normalizeUtterance(uiFallbackPhrase))
    expect(uiSig.uiLikely).toBe(true)
    expect(uiSig.hasClearCodingContext).toBe(false)
    expect(uiSig.uiControlScore).toBeGreaterThanOrEqual(0.5)

    const res = route(utt(uiFallbackPhrase), sessionState, modalCatalog)
    expect(res.kind).toBe("clarify")

    // Coding counterfactuals score clear coding context and remain default prompts -> countdown
    for (const codeText of [
      "add a new session table to the database schema",
      "create a new tab component in react",
      "write a function that closes the sidebar when you click outside",
      "fix the bug where switching models crashes the app",
      "remove the old session code from the server",
      "undo the changes you made to the config file",
    ]) {
      const sig = analyzeUIControlSignal(normalizeUtterance(codeText))
      expect(sig.hasClearCodingContext, codeText).toBe(true)
      const r = route(utt(codeText), sessionState, modalCatalog)
      expect(r.kind, codeText).toBe("actions")
      if (r.kind === "actions") {
        expect(r.source, codeText).toBe("default")
        expect(decide(r.steps[0]!, sessionState, settings, { ...ctx, source: r.source }).kind, codeText).toBe("countdown")
      }
    }
  })

  test("Category B & C: compositional intents, chains, social ignore, negation stage, nativeModal", () => {
    // Generalized intent resolution
    expect(route(utt("could you spin up a fresh session for me"), sessionState, modalCatalog).kind).toBe("actions")
    expect(route(utt("go back to the database migration session"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "openSession", sessionID: "ses_db" }],
      source: "grammar",
      confidence: 0.95,
    })
    expect(route(utt("switch over to the auth refactor"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "openSession", sessionID: "ses_auth" }],
      source: "grammar",
      confidence: 0.95,
    })
    expect(route(utt("let's use astra"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "switchModel", providerID: "openai", modelID: "gpt-6.3-astra" }],
      source: "grammar",
      confidence: 0.95,
    })
    expect(route(utt("put it in plan mode"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "switchAgent", agent: "plan" }],
      source: "grammar",
      confidence: 0.96,
    })
    expect(route(utt("crank up the reasoning effort"), sessionState, modalCatalog).kind).toBe("clarify")
    expect(route(utt("scroll down a bit"), sessionState, modalCatalog).kind).toBe("actions")
    expect(route(utt("what's the agent doing right now"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "status", topic: "activity" }],
      source: "grammar",
      confidence: 0.96,
    })
    expect(route(utt("how much has this session cost so far"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "status", topic: "cost" }],
      source: "grammar",
      confidence: 0.96,
    })
    expect(route(utt("read me the last answer"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "read", what: "lastReply", verbatim: true }],
      source: "grammar",
      confidence: 0.96,
    })
    expect(route(utt("connect the github mcp server"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "mcp", name: "github", op: "connect" }],
      source: "grammar",
      confidence: 0.94,
    })
    expect(route(utt("open a new session and switch to astra"), sessionState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [
        { type: "newSession" },
        { type: "switchModel", providerID: "openai", modelID: "gpt-6.3-astra" },
      ],
      source: "grammar",
      confidence: 0.92,
    })

    // Ambiguous "in the app" -> clarify
    expect(route(utt("can you open a new terminal in the app"), sessionState, modalCatalog).kind).toBe("clarify")

    // Conversational negation -> stage -> hold
    const negProse = route(utt("I don't want a new session"), sessionState, modalCatalog)
    expect(negProse.kind).toBe("actions")
    if (negProse.kind === "actions") {
      expect(negProse.steps[0]?.type).toBe("stage")
      expect(decide(negProse.steps[0]!, sessionState, settings, ctx).kind).toBe("hold")
    }

    // Social pleasantries -> ignore ("social")
    for (const pleasantry of ["thanks", "thank you", "ok cool", "great", "sounds good"]) {
      expect(route(utt(pleasantry), sessionState, modalCatalog)).toEqual({ kind: "ignore", reason: "social" })
    }

    // nativeModal gating: allows dialog navigation & voice ops, clarifies non-dialog commands
    const modalState: UIState = { ...sessionState, overlay: { kind: "nativeModal" }, mode: "modal" }
    const nonDialog = route(utt("open a new session"), modalState, modalCatalog)
    expect(nonDialog.kind).toBe("clarify")
    if (nonDialog.kind === "clarify") {
      expect(nonDialog.clarifyKind).toBe("native_modal")
      expect(nonDialog.question).toContain("Close it and open a new session")
    }
    expect(route(utt("next item"), modalState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "dispatch", commandID: "dialog.select.next" }],
      source: "grammar",
      confidence: 1,
    })
    expect(route(utt("go to sleep"), modalState, modalCatalog)).toEqual({
      kind: "actions",
      steps: [{ type: "voice", op: "sleep" }],
      source: "control",
      confidence: 1,
    })
  })
})
