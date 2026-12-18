import { describe, expect, test } from "bun:test"
import { buildCatalog } from "../../src/control/catalog.ts"
import { ordinalOf, VoiceSession, type HudModel, type VoiceControlSettings } from "../../src/control/session.ts"
import type { UIState } from "../../src/control/types.ts"
import { VoiceLists, type ListEntry } from "../../src/control/voicelist.ts"
import { FakeClock } from "./fake-clock.ts"
import { FakeHost } from "./fake-host.ts"
import type { HostApi } from "../../src/control/compat.ts"
import { resolve } from "node:path"

const catalog = buildCatalog({
  hostCommands: [
    { id: "session.new", title: "Create a new session", enabled: true },
    { id: "session.compact", title: "Compact the session", enabled: true },
  ],
  agents: [
    { id: "build", name: "Build", builtin: true },
    { id: "plan", name: "Plan", builtin: true },
  ],
  models: [
    { providerID: "anthropic", modelID: "claude-opus-4-6", name: "Claude Opus 4.6" },
    { providerID: "anthropic", modelID: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
  ],
  sessions: [{ id: "ses_a", title: "Auth refactor" }],
})

const baseSettings: VoiceControlSettings = {
  sendMode: "balanced",
  countdownMs: 3000,
  sharedRoom: false,
  allowHighImpact: true,
  mediumConfirmMs: 6000,
  highConfirmMs: 10000,
  spokenFeedback: false,
  plannerEnabled: false,
  plannerDeadlineMs: 1500,
}

function setup(overrides: Partial<UIState> = {}, listRows: ListEntry[] = []) {
  const clock = new FakeClock(10_000)
  const host = new FakeHost()
  host.current = { type: "session", sessionID: "ses_1" }
  let state: UIState = {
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
    ...overrides,
  }
  const huds: HudModel[] = []
  const spoken: string[] = []
  const audio = { listening: false, dictation: false, muted: false }
  const lists = new VoiceLists({ entries: (kind) => (kind === "models" ? listRows : undefined) })
  const session = new VoiceSession({
    clock,
    state: () => state,
    catalog: () => catalog,
    host,
    lists,
    feedback: {
      hud: (m) => huds.push(m),
      earcon: () => {},
      speak: async (t) => {
        spoken.push(t)
      },
      stopSpeaking: () => {},
    },
    audio: {
      setListening: (on) => (audio.listening = on),
      setDictation: (on) => (audio.dictation = on),
      setMuted: (on) => (audio.muted = on),
    },
    status: { describe: async topic => topic },
    ownerGeneration: () => 1,
    settings: () => baseSettings,
  })
  session.micOn()
  const say = async (text: string, opts: { wake?: boolean; complete?: boolean; overlapMs?: number } = {}) => {
    // A turn takes time: it starts after the previous one ended unless the test says it overlapped.
    if (!opts.overlapMs) {
      clock.advance(1600)
      session.onWatermark(clock.now() - 50)
    }
    const now = clock.now()
    session.onUtterance({
      text,
      startedAt: now - (opts.overlapMs ?? 1500),
      endedAt: now - 200,
      complete: opts.complete ?? true,
      viaWake: opts.wake ?? true,
      wakeOnly: text === "",
    })
    await session.idle()
    await session.idle()
  }
  return {
    clock,
    host,
    session,
    huds,
    spoken,
    audio,
    lists,
    say,
    hud: () => session.hud,
    setState: (patch: Partial<UIState>) => {
      state = { ...state, ...patch, revision: state.revision + 1 }
      session.onStateRevision(state.revision)
    },
  }
}

/** Drives the countdown: watermarks keep proving no speech started, then the deadline passes. */
async function runCountdown(t: ReturnType<typeof setup>, ms = 3000) {
  for (let elapsed = 0; elapsed < ms + 400; elapsed += 100) {
    t.clock.advance(100)
    t.session.onWatermark(t.clock.now() - 50)
  }
  await t.session.idle()
  await t.session.idle()
}

describe("VoiceSession", () => {
  test("asleep → wake + command runs it and opens the follow-up window", async () => {
    const t = setup()
    expect(t.session.attention.state).toBe("asleep")
    await t.say("open a new session")
    expect(t.host.calls).toContain("dispatch session.new")
    expect(t.session.attention.state).toBe("followUp")
    expect(t.audio.listening).toBe(true)
  })

  test("follow-up window: a second command needs no wake phrase, then it expires to asleep", async () => {
    const t = setup()
    await t.say("open a new session")
    await t.say("compact the session", { wake: false })
    expect(t.host.calls.some((c) => c.includes("compact"))).toBe(true)
    t.clock.advance(9_000)
    expect(t.session.attention.state).toBe("asleep")
    expect(t.audio.listening).toBe(false)
  })

  test("wake phrase alone just listens", async () => {
    const t = setup()
    await t.say("")
    expect(t.host.calls).toHaveLength(0)
    expect(["followUp", "listening"]).toContain(t.session.attention.state)
    t.clock.advance(8001)
    expect(t.audio.listening).toBe(false)
  })

  test("a clipped send never releases a frozen countdown", async () => {
    const t = setup()
    await t.say("add unit tests for the login parser")
    t.session.onSpeechOnset(t.clock.now())
    await t.say("send", { wake: false, complete: false })
    await runCountdown(t)
    expect(t.host.calls).toEqual([])
    expect(t.hud().draft).toContain("login parser")
  })

  test("capture gaps keep a balanced request unsent even after audio resumes", async () => {
    const t = setup()
    await t.say("add unit tests for the login parser")
    expect(t.hud().countdown).toBeDefined()
    t.session.onCaptureGap()
    await runCountdown(t)
    expect(t.host.calls).toEqual([])
    expect(t.hud().draft).toContain("login parser")
  })

  test("a draft is only available in the session where it was made", async () => {
    const t = setup()
    await t.say("literal: private request")
    t.host.current = { type: "session", sessionID: "ses_2" }
    t.setState({ surface: { kind: "session", sessionID: "ses_2" } })
    await t.say("send")
    expect(t.host.calls).toEqual([])
    t.setState({ surface: { kind: "session", sessionID: "ses_1" } })
    expect(t.hud().draft).toContain("private request")
  })

  test("draft editing works outside a countdown", async () => {
    const t = setup()
    await t.say("literal: delete this session")
    await t.say("delete last word", { wake: false })
    expect(t.hud().draft?.trim()).toBe("delete this")
    expect(t.host.calls).toEqual([])
  })

  test("a route change during recognition does not retarget a command", async () => {
    const t = setup()
    t.session.onSpeechOnset(t.clock.now())
    t.setState({ surface: { kind: "session", sessionID: "ses_other" } })
    await t.say("compact the session")
    expect(t.host.calls).toEqual([])
  })

  test("a shell command needs a separate exact challenge", async () => {
    const t = setup()
    await t.say("shell command: pwd")
    expect(t.hud().confirm?.phrase).toBe("confirm shell")
    expect(t.host.calls).toEqual([])
    await t.say("confirm shell", { wake: false })
    expect(t.host.calls).toEqual(["shell ses_1 pwd"])
  })

  test("non-wake speech while asleep is ignored", async () => {
    const t = setup()
    await t.say("open a new session", { wake: false })
    expect(t.host.calls).toHaveLength(0)
  })

  test("a task request counts down, shows a preview, then sends with a fresh ID", async () => {
    const t = setup()
    await t.say("add a unit test for the login handler in auth service")
    expect(t.session.attention.state).toBe("countdown")
    expect(t.hud().countdown?.preview).toContain("login handler")
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toHaveLength(0)
    await runCountdown(t)
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toEqual([
      "prompt ses_1 steer add a unit test for the login handler in auth service",
    ])
    expect(t.hud().draft).toBeUndefined()
  })

  test("speech starting before the deadline stops the send", async () => {
    const t = setup()
    await t.say("add a unit test for the login handler in auth service")
    t.clock.advance(1000)
    t.session.onWatermark(t.clock.now() - 50)
    t.session.onSpeechOnset(t.clock.now() - 100)
    await runCountdown(t)
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toHaveLength(0)
  })

  test("'wait' holds the countdown; 'send' sends the held draft", async () => {
    const t = setup()
    await t.say("add a unit test for the login handler in auth service")
    await t.say("wait", { wake: false })
    expect(t.hud().draft).toContain("login handler")
    await runCountdown(t)
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toHaveLength(0)
    await t.say("send it", { wake: false })
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toHaveLength(1)
  })

  test("'cancel' during the countdown discards the draft", async () => {
    const t = setup()
    await t.say("add a unit test for the login handler in auth service")
    await t.say("cancel", { wake: false })
    await runCountdown(t)
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toHaveLength(0)
    expect(t.hud().draft).toBeUndefined()
  })

  test("incomplete utterances are staged, never sent", async () => {
    const t = setup()
    await t.say("add a unit test for the login handler in auth service", { complete: false })
    await runCountdown(t)
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toHaveLength(0)
    expect(t.hud().draft).toContain("login handler")
  })

  test("busy session: an auto prompt asks steer-or-queue, and 'queue' queues it", async () => {
    const t = setup({ busy: true })
    t.host.status.ses_1 = "running"
    await t.say("add a unit test for the login handler in auth service")
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toHaveLength(0)
    await t.say("queue it", { wake: false })
    await runCountdown(t)
    expect(t.host.calls.filter((c) => c.startsWith("prompt"))).toEqual([
      "prompt ses_1 queue add a unit test for the login handler in auth service",
    ])
  })

  test("permission 'allow once' needs a yes; the screen changing cancels the question", async () => {
    const perm = { id: "per_1", sessionID: "ses_1", permission: "bash", patterns: ["rm -rf build"] }
    const t = setup({ pendingPermissions: ["per_1"] })
    t.host.permissions = [perm as never]
    await t.say("allow it")
    const before = t.host.calls.length
    expect(t.hud().confirm).toBeDefined()
    t.setState({ surface: { kind: "home" } })
    await t.say("yes", { wake: false })
    expect(t.host.calls.slice(before).filter((c) => c.startsWith("permission"))).toHaveLength(0)
  })

  test("permission 'allow once' confirmed with yes", async () => {
    const perm = { id: "per_1", sessionID: "ses_1", permission: "bash", patterns: ["rm -rf build"] }
    const t = setup({ pendingPermissions: ["per_1"] })
    t.host.permissions = [perm as never]
    await t.say("allow it")
    await t.say("yes", { wake: false })
    expect(t.host.calls).toContain("permission ses_1 per_1 once")
  })

  test("a yes spoken over the question doesn't count; the question stays open", async () => {
    const perm = { id: "per_1", sessionID: "ses_1", permission: "bash", patterns: ["rm -rf build"] }
    const t = setup({ pendingPermissions: ["per_1"] })
    t.host.permissions = [perm as never]
    await t.say("allow it")
    await t.say("yes", { wake: false, overlapMs: 500 })
    expect(t.host.calls.filter((c) => c.startsWith("permission"))).toHaveLength(0)
    expect(t.session.attention.state).toBe("confirming")
    await t.say("yes", { wake: false })
    expect(t.host.calls).toContain("permission ses_1 per_1 once")
  })

  test("an unanswered question expires and does nothing", async () => {
    const perm = { id: "per_1", sessionID: "ses_1", permission: "bash", patterns: ["rm -rf build"] }
    const t = setup({ pendingPermissions: ["per_1"] })
    t.host.permissions = [perm as never]
    await t.say("allow it")
    t.clock.advance(7000)
    expect(t.hud().confirm).toBeUndefined()
    expect(t.session.attention.state).toBe("followUp")
    await t.say("yes", { wake: false })
    expect(t.host.calls.filter((c) => c.startsWith("permission"))).toHaveLength(0)
  })

  test("'always allow' is refused by voice", async () => {
    const perm = { id: "per_1", sessionID: "ses_1", permission: "bash", patterns: ["ls"] }
    const t = setup({ pendingPermissions: ["per_1"] })
    await t.say("always allow")
    expect(t.host.calls.filter((c) => c.startsWith("permission"))).toHaveLength(0)
    expect(t.hud().tone).toBe("warning")
  })

  test("voice list: show models, then pick a row by number", async () => {
    const rows: ListEntry[] = [
      { label: "Claude Opus 4.6", action: { type: "switchModel", providerID: "anthropic", modelID: "claude-opus-4-6" } },
      { label: "Claude Haiku 4.5", action: { type: "switchModel", providerID: "anthropic", modelID: "claude-haiku-4-5" } },
    ]
    const t = setup({}, rows)
    await t.say("show models")
    expect(t.hud().list?.rows.map((r) => r.label)).toEqual(["Claude Opus 4.6", "Claude Haiku 4.5"])
    await t.say("number two", { wake: false })
    expect(t.host.calls).toContain("model ses_1 claude-haiku-4-5")
    expect(t.hud().list).toBeUndefined()
  })

  test("spoken feedback mutes the microphone while speaking", async () => {
    const t = setup()
    ;(baseSettings as { spokenFeedback: boolean }).spokenFeedback = true
    try {
      t.session.onUtterance({ text: "go to sleep", startedAt: 0, endedAt: 1, complete: true, viaWake: true, wakeOnly: false })
      let sawMuted = false
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setImmediate(r))
        sawMuted ||= t.audio.muted
        t.clock.advance(100)
      }
      await t.session.idle()
      expect(sawMuted).toBe(true)
      expect(t.spoken.length).toBeGreaterThan(0)
      expect(t.audio.muted).toBe(false)
    } finally {
      ;(baseSettings as { spokenFeedback: boolean }).spokenFeedback = false
    }
  })
})

describe("VoiceSession home screen and cancel", () => {
  test("file lookup confirms the indexed path and holds the draft until explicit send", async () => {
    const t = setup()
    const host: HostApi = t.host
    host.directory = () => resolve(import.meta.dir, "../..")
    let query = ""
    host.findFiles = async q => { query = q; return ["src/settings.ts"] }
    const sends: Parameters<HostApi["prompt"]>[1][] = []
    host.prompt = async (_sid, input) => { sends.push(input); return { id: input.id } }
    await t.say("attach settings dot ts")
    expect(query).toBe("settings.ts")
    expect(t.hud().confirm?.prompt).toContain("src/settings.ts")
    await t.say("yes", { wake: false })
    expect(t.hud().attachments).toEqual(["src/settings.ts"])
    await t.say("add unit tests for the settings parser")
    await runCountdown(t)
    expect(sends).toHaveLength(0)
    await t.say("send")
    expect(sends[0]?.files?.[0]?.filename).toBe("src/settings.ts")
    expect(t.hud().attachments).toBeUndefined()
  })

  test("code mode formats identifiers and protects command words", async () => {
    const t = setup()
    await t.say("code mode")
    await t.say("camel case use auth", { wake: false })
    expect(t.hud().draft).toBe("useAuth")
    await t.say("open a new session", { wake: false })
    expect(t.host.calls).toEqual([])
    await t.say("voice control code mode off", { wake: false })
    expect(t.hud().inputMode).toBe("command")
  })
  test("an explicit send from home submits only the home draft", async () => {
    const t = setup({ surface: { kind: "home" } })
    t.host.current = { type: "home" }
    await t.say("literal: explain the failing tests")
    await t.say("send", { wake: false })
    expect(t.host.calls.at(-1)).toBe("prompt ses_new1 steer explain the failing tests")
  })

  test("a request on the home screen starts a new session (with the prompt's model) after the countdown", async () => {
    const t = setup({ surface: { kind: "home" } })
    t.host.current = { type: "home" }
    await t.say("add a unit test for the login handler in auth service")
    expect(t.session.attention.state).toBe("countdown")
    await runCountdown(t)
    expect(t.host.calls).toEqual([
      "create ses_new1 model=claude-opus-5-5",
      "open ses_new1",
      "prompt ses_new1 steer add a unit test for the login handler in auth service",
    ])
  })

  test("home screen: a vague statement is still kept as a draft, not sent", async () => {
    const t = setup({ surface: { kind: "home" } })
    t.host.current = { type: "home" }
    await t.say("I think the login thing is weird")
    await runCountdown(t)
    expect(t.host.calls).toHaveLength(0)
  })

  test("'cancel' discards a held draft, and 'undo' brings it back", async () => {
    const t = setup()
    await t.say("add a unit test for the login handler in auth service", { complete: false })
    expect(t.hud().draft).toContain("login handler")
    await t.say("cancel", { wake: false })
    expect(t.hud().draft).toBeUndefined()
    expect(t.hud().message).toContain("undo")
    await t.say("undo", { wake: false })
    expect(t.hud().draft).toContain("login handler")
  })
})

describe("ordinalOf", () => {
  test.each([
    ["2", 2],
    ["two", 2],
    ["number 2", 2],
    ["number two", 2],
    ["the second one", 2],
    ["option three", 3],
    ["pick the first one", 1],
    ["9", 9],
  ])("%p → %p", (words, n) => {
    expect(ordinalOf(words)).toBe(n)
  })

  test.each(["", "send it", "number 12", "zero"])("%p → undefined", (words) => {
    expect(ordinalOf(words)).toBeUndefined()
  })
})
