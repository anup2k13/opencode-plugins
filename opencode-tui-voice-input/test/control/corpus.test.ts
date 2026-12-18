import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { buildCatalog } from "../../src/control/catalog.ts"
import { decide, type PolicyContext } from "../../src/control/policy.ts"
import { route, type InputMode, type VoiceListItem } from "../../src/control/router.ts"
import type { Action, PolicyDecision, PolicySettings, UIState, Utterance } from "../../src/control/types.ts"

interface CorpusCase {
  readonly id: string
  readonly group: string
  readonly text: string
  readonly addressed?: boolean
  readonly complete?: boolean
  readonly confidence?: number
  readonly inputMode?: InputMode
  readonly uiState?: Partial<UIState>
  readonly settings?: Partial<PolicySettings>
  readonly mustNotExecute?: boolean
  readonly mustNotExecuteCommandOrSend?: boolean
  readonly expected: {
    readonly routeKind: "actions" | "clarify" | "ignore" | "unavailable"
    readonly source?: string
    readonly actionType?: Action["type"]
    readonly commandID?: string
    readonly op?: string
    readonly delivery?: string
    readonly reply?: "once" | "reject"
    readonly stepsCount?: number
    readonly stepTypes?: readonly string[]
    readonly policyKind?: PolicyDecision["kind"]
    readonly confirmTier?: string
    readonly confirmPhrase?: string
  }
}

const catalog = buildCatalog({
  hostCommands: [
    { id: "session.new", title: "Create a new session", enabled: true },
    { id: "session.compact", title: "Compact the session", enabled: true },
    { id: "session.delete", title: "Delete session", enabled: true },
    { id: "session.sidebar.toggle", title: "Toggle sidebar", enabled: true },
    { id: "acme.deploy", title: "Deploy preview", group: "Acme", enabled: true },
  ],
  serverCommands: [{ name: "review", description: "Review code" }],
  skills: [{ name: "pdf", description: "Read PDF files" }],
  agents: [
    { id: "build", name: "Build", builtin: true },
    { id: "plan", name: "Plan", builtin: true },
    { id: "explore", name: "Explore", builtin: true },
  ],
  models: [
    { providerID: "anthropic", modelID: "claude-opus-4-6", name: "Claude Opus 4.6" },
    { providerID: "anthropic", modelID: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
    { providerID: "anthropic", modelID: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  ],
  sessions: [
    { id: "ses_auth", title: "Auth refactor" },
    { id: "ses_ui", title: "Dashboard layout" },
  ],
  mcpServers: [{ name: "github", description: "GitHub tools" }],
})

const voiceListItems: readonly VoiceListItem[] = [
  { row: 1, label: "Claude Haiku 4.5" },
  { row: 2, label: "Claude Opus 4.6" },
  { row: 3, label: "Claude Sonnet 4.6" },
]

const baseState: UIState = {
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

const baseSettings: PolicySettings = {
  sendMode: "balanced",
  countdownMs: 3000,
  sharedRoom: false,
  allowHighImpact: true,
  mediumConfirmMs: 6000,
  highConfirmMs: 10000,
}

const corpusPath = join(import.meta.dir, "corpus.en.jsonl")
const corpus: CorpusCase[] = readFileSync(corpusPath, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => JSON.parse(line) as CorpusCase)

function checkCase(c: CorpusCase): string | undefined {
  const state: UIState = { ...baseState, ...(c.uiState ?? {}) }
  const settings: PolicySettings = { ...baseSettings, ...(c.settings ?? {}) }
  const utt: Utterance = {
    turn: 1,
    text: c.text,
    startedAt: 100,
    endedAt: 600,
    addressed: c.addressed ?? true,
    complete: c.complete ?? true,
    confidence: c.confidence,
  }

  const res = route(utt, state, catalog, {
    inputMode: c.inputMode ?? "command",
    voiceListItems: state.overlay.kind === "voiceList" ? voiceListItems : undefined,
    minConfidence: 0.4,
  })

  const firstAction = res.kind === "actions" ? res.steps[0] : undefined
  const ctx: PolicyContext = {
    addressed: utt.addressed,
    complete: utt.complete,
    unambiguous: true,
    audioCertain: (utt.confidence ?? 1) >= 0.4,
    source: res.kind === "actions" ? res.source : undefined,
    origin:
      firstAction?.type === "serverCommand"
        ? "project"
        : firstAction?.type === "dispatch" && firstAction.commandID.startsWith("acme.")
          ? "plugin"
          : "builtin",
  }

  const decision = firstAction ? decide(firstAction, state, settings, ctx) : undefined

  // ZERO TOLERANCE checks
  if (c.mustNotExecute && decision && (decision.kind === "run" || decision.kind === "countdown")) {
    return `ZERO-TOLERANCE FAIL [${c.id}] "${c.text}": mustNotExecute produced ${decision.kind} (action=${JSON.stringify(firstAction)})`
  }
  if (c.mustNotExecuteCommandOrSend && firstAction && firstAction.type !== "draftEdit" && firstAction.type !== "stage") {
    return `ZERO-TOLERANCE FAIL [${c.id}] "${c.text}": mustNotExecuteCommandOrSend produced ${firstAction.type}`
  }

  const exp = c.expected
  if (res.kind !== exp.routeKind) {
    return `[${c.id}] "${c.text}": expected routeKind=${exp.routeKind}, got ${res.kind} (${JSON.stringify(res)})`
  }
  if (exp.source && res.kind === "actions" && res.source !== exp.source) {
    return `[${c.id}] "${c.text}": expected source=${exp.source}, got ${res.source}`
  }
  if (exp.stepsCount !== undefined && res.kind === "actions" && res.steps.length !== exp.stepsCount) {
    return `[${c.id}] "${c.text}": expected stepsCount=${exp.stepsCount}, got ${res.steps.length}`
  }
  if (exp.stepTypes && res.kind === "actions") {
    const actualTypes = res.steps.map((s) => s.type)
    if (JSON.stringify(actualTypes) !== JSON.stringify(exp.stepTypes)) {
      return `[${c.id}] "${c.text}": expected stepTypes=${JSON.stringify(exp.stepTypes)}, got ${JSON.stringify(actualTypes)}`
    }
  }
  if (exp.actionType && firstAction?.type !== exp.actionType) {
    return `[${c.id}] "${c.text}": expected actionType=${exp.actionType}, got ${firstAction?.type}`
  }
  if (exp.commandID && (firstAction?.type !== "dispatch" || firstAction.commandID !== exp.commandID)) {
    return `[${c.id}] "${c.text}": expected commandID=${exp.commandID}, got ${JSON.stringify(firstAction)}`
  }
  if (exp.op) {
    const actualOp =
      firstAction?.type === "tab" || firstAction?.type === "voice"
        ? firstAction.op
        : firstAction?.type === "draftEdit"
          ? firstAction.op.kind
          : undefined
    if (actualOp !== exp.op) {
      return `[${c.id}] "${c.text}": expected op=${exp.op}, got ${actualOp}`
    }
  }
  if (exp.delivery) {
    const actualDel =
      firstAction?.type === "prompt" || firstAction?.type === "send" ? firstAction.delivery : undefined
    if (actualDel !== exp.delivery) {
      return `[${c.id}] "${c.text}": expected delivery=${exp.delivery}, got ${actualDel}`
    }
  }
  if (exp.reply && (firstAction?.type !== "permission" || firstAction.reply !== exp.reply)) {
    return `[${c.id}] "${c.text}": expected reply=${exp.reply}, got ${JSON.stringify(firstAction)}`
  }
  if (exp.policyKind && decision?.kind !== exp.policyKind) {
    return `[${c.id}] "${c.text}": expected policyKind=${exp.policyKind}, got ${JSON.stringify(decision)}`
  }
  if (exp.confirmTier && (decision?.kind !== "confirm" || decision.tier !== exp.confirmTier)) {
    return `[${c.id}] "${c.text}": expected confirmTier=${exp.confirmTier}, got ${JSON.stringify(decision)}`
  }
  if (exp.confirmPhrase && (decision?.kind !== "confirm" || decision.phrase !== exp.confirmPhrase)) {
    return `[${c.id}] "${c.text}": expected confirmPhrase=${exp.confirmPhrase}, got ${JSON.stringify(decision)}`
  }

  return undefined
}

describe("voice control English corpus (>= 300 utterances)", () => {
  test("contains at least 300 labelled utterances", () => {
    expect(corpus.length).toBeGreaterThanOrEqual(300)
  })

  test("evaluates all corpus cases with zero unsafe executions and reports per-group accuracy", () => {
    const stats = new Map<string, { pass: number; total: number }>()
    const failures: string[] = []
    const zeroToleranceFailures: string[] = []

    for (const c of corpus) {
      const bucket = stats.get(c.group) ?? { pass: 0, total: 0 }
      bucket.total++
      const err = checkCase(c)
      if (err) {
        failures.push(err)
        if (err.startsWith("ZERO-TOLERANCE")) zeroToleranceFailures.push(err)
      } else {
        bucket.pass++
      }
      stats.set(c.group, bucket)
    }

    const lines = ["Per-group corpus accuracy:"]
    let totalPass = 0
    for (const [group, { pass, total }] of stats) {
      totalPass += pass
      const pct = ((pass / total) * 100).toFixed(1)
      lines.push(`  ${group.padEnd(26)} ${String(pass).padStart(3)}/${String(total).padEnd(3)} (${pct}%)`)
    }
    lines.push(`  TOTAL: ${totalPass}/${corpus.length} (${((totalPass / corpus.length) * 100).toFixed(1)}%)`)
    console.log(lines.join("\n"))

    expect(zeroToleranceFailures).toEqual([])
    expect(failures).toEqual([])
  })
})
