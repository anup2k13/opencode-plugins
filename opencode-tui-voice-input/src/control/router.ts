/**
 * Deterministic local voice-control router (`route`).
 *
 * Translates one finished `Utterance` + `UIState` snapshot + `CatalogIndex` into
 * a `RouterResult`, following SPEC section 9 and Astra's round-2 ordering:
 *   1. Not addressed / empty / filler-only -> ignore
 *   2. Incomplete utterance -> stage only (never execute)
 *   3. Low recogniser confidence -> ignore / clarify
 *   4. Dictation / spelling modes (only "voice control …" escapes)
 *   5. Explicit prefixes (ask, dictate, queue, steer, shell command, literal, command)
 *   6. Custom user phrase mappings & expired confirmation detection
 *   7. Pending-permission explicit allow/reject/forbidden detection
 *   8. Social pleasantries -> ignore ("social"); negation, command questions, mixed intents
 *   9. Always-available control words & agent-interrupt ("stop what you're doing", "hold on")
 *  10. Context-specific overlays (voiceList, nativeModal selections, forms)
 *  11. Exact phrase-table matches -> multi-step chains -> compositional Intent Layer -> slot grammars
 *  12. Phonetic/fuzzy catalog matching (near-exact executes, mid-score clarifies)
 *  13. Native-modal safety gate (dialog nav & voice ops pass; non-dialog commands clarify)
 *  14. Forbidden tasks -> unavailable("forbidden"); explicit invalid UI imperatives -> unavailable("unrecognised")
 *  15. UI-control vocabulary firewall (`analyzeUIControlSignal`) -> clarify instead of default countdown
 *  16. Coding prose -> prompt ("default")
 */

import { searchCatalog, type CatalogIndex, type CatalogMatch } from "./catalog.ts"
import { formatCode } from "./format.ts"
import { fileQuery } from "./files.ts"
import {
  isCommandShaped,
  isConfidentTaskRequest,
  isHesitation,
  isSweepingDestructive,
  looksLikeDevRequest,
  stripIntentLeadAndTail,
} from "./gates.ts"
import {
  extractOriginalPayload,
  normalizeText,
  normalizeUtterance,
  parseSpokenNumber,
  type NormalizedUtterance,
} from "./normalize.ts"
import {
  analyzeUIControlSignal,
  PHRASE_BY_COMMAND_ID,
  PHRASE_TABLE,
  VOICE_LIST_HINT_MAP,
  type PhraseContext,
  type PhraseEntry,
  type UIControlSignal,
} from "./phrases/en.ts"
import type { Action, Overlay, RouteResult, Surface, UIState, Utterance, VoiceListKind } from "./types.ts"

export { analyzeUIControlSignal, type UIControlSignal }

export type InputMode = "command" | "dictation" | "spelling" | "code"

/** Explicit discriminator separating unrecognised inputs from recognised-but-unavailable commands. */
export type UnavailableKind =
  | "forbidden"
  | "context"
  | "disabled"
  | "out_of_range"
  | "expired"
  | "unrecognised"

/** Explicit discriminator explaining why `route()` returned a clarification question. */
export type ClarifyKind =
  | "low_confidence"
  | "ambiguous"
  | "ui_fallback"
  | "question"
  | "mixed"
  | "native_modal"

/** Narrowed refinement of shared `RouteResult` with optional diagnostic discriminators. */
export type RouterResult =
  | Extract<RouteResult, { readonly kind: "actions" | "ignore" }>
  | (Extract<RouteResult, { readonly kind: "clarify" }> & { readonly clarifyKind?: ClarifyKind })
  | (Extract<RouteResult, { readonly kind: "unavailable" }> & { readonly unavailableKind?: UnavailableKind })

export interface VoiceListItem {
  /** 1-based row number shown in the voice list overlay. */
  readonly row: number
  readonly label: string
  readonly value?: string
}

export interface RouteOptions {
  /** Active voice input mode; confirmation state is handled by the caller before `route()`. */
  readonly inputMode?: InputMode
  /** Frozen rows of an open `voiceList` overlay so ordinal/name selections resolve safely. */
  readonly voiceListItems?: readonly VoiceListItem[]
  /** Optional minimum recogniser confidence (0..1); utterances below it never auto-execute. */
  readonly minConfidence?: number
  /** Custom spoken phrase overrides mapping phrase -> commandID or "/slashName". */
  readonly customPhrases?: Readonly<Record<string, string>>
  /** When true, dispatchable commandIDs not present in `catalog.enabledCommandIDs` report unavailable. */
  readonly strictHostCommands?: boolean
  readonly fuzzyClarifyThreshold?: number
  readonly fuzzyAutoThreshold?: number
}

function unavailable(reason: string, unavailableKind: UnavailableKind): RouterResult {
  return { kind: "unavailable", reason, unavailableKind }
}

function clarify(question: string, options: readonly Action[], clarifyKind: ClarifyKind): RouterResult {
  return { kind: "clarify", question, options, clarifyKind }
}

// ---------------------------------------------------------------------------
// Lookup indices built once from PHRASE_TABLE
// ---------------------------------------------------------------------------

const PHRASES_BY_TEXT: ReadonlyMap<string, readonly PhraseEntry[]> = (() => {
  const map = new Map<string, PhraseEntry[]>()
  for (const entry of PHRASE_TABLE) {
    for (const phrase of entry.phrases) {
      const list = map.get(phrase)
      if (list) list.push(entry)
      else map.set(phrase, [entry])
    }
  }
  return map
})()

const CONTROL_PHRASES_BY_TEXT: ReadonlyMap<string, readonly PhraseEntry[]> = (() => {
  const map = new Map<string, PhraseEntry[]>()
  for (const entry of PHRASE_TABLE) {
    if (entry.source !== "control") continue
    for (const phrase of entry.phrases) {
      const list = map.get(phrase)
      if (list) list.push(entry)
      else map.set(phrase, [entry])
    }
  }
  return map
})()

// ---------------------------------------------------------------------------
// Spelling-mode NATO & character parser
// ---------------------------------------------------------------------------

const NATO_ALPHABET: Readonly<Record<string, string>> = {
  alpha: "a",
  alfa: "a",
  bravo: "b",
  charlie: "c",
  delta: "d",
  echo: "e",
  foxtrot: "f",
  golf: "g",
  hotel: "h",
  india: "i",
  juliet: "j",
  juliett: "j",
  kilo: "k",
  lima: "l",
  mike: "m",
  november: "n",
  oscar: "o",
  papa: "p",
  quebec: "q",
  romeo: "r",
  sierra: "s",
  tango: "t",
  uniform: "u",
  victor: "v",
  whiskey: "w",
  xray: "x",
  yankee: "y",
  zulu: "z",
}

const SPELL_SYMBOLS: Readonly<Record<string, string>> = {
  space: " ",
  dash: "-",
  hyphen: "-",
  minus: "-",
  underscore: "_",
  dot: ".",
  period: ".",
  point: ".",
  slash: "/",
  backslash: "\\",
  colon: ":",
  semicolon: ";",
  comma: ",",
  at: "@",
  hash: "#",
  dollar: "$",
  percent: "%",
  plus: "+",
  equals: "=",
  star: "*",
  asterisk: "*",
}

function parseSpellingTokens(tokens: readonly string[]): string | undefined {
  let out = ""
  let capitalizeNext = false
  let expectDigit = false
  let i = 0

  while (i < tokens.length) {
    const tok = tokens[i]!
    if (tok === "capital" || tok === "uppercase" || tok === "cap") {
      capitalizeNext = true
      i++
      continue
    }
    if (tok === "digit" || tok === "number") {
      expectDigit = true
      i++
      continue
    }
    if (tok in SPELL_SYMBOLS) {
      out += SPELL_SYMBOLS[tok]!
      capitalizeNext = false
      expectDigit = false
      i++
      continue
    }
    if (tok in NATO_ALPHABET) {
      const ch = NATO_ALPHABET[tok]!
      out += capitalizeNext ? ch.toUpperCase() : ch
      capitalizeNext = false
      expectDigit = false
      i++
      continue
    }
    if (/^\d+$/.test(tok)) {
      out += tok
      capitalizeNext = false
      expectDigit = false
      i++
      continue
    }
    if (tok === "one" && expectDigit) {
      out += "1"
      capitalizeNext = false
      expectDigit = false
      i++
      continue
    }
    if (!expectDigit && /^[a-z]$/.test(tok)) {
      out += capitalizeNext ? tok.toUpperCase() : tok
      capitalizeNext = false
      i++
      continue
    }
    return undefined
  }
  return out.length > 0 ? out : undefined
}

// ---------------------------------------------------------------------------
// Context matching & reachability helpers
// ---------------------------------------------------------------------------

function matchesContext(ctx: PhraseContext | undefined, state: UIState): boolean {
  if (!ctx) return true
  if (ctx.overlay !== undefined) {
    const allowed = Array.isArray(ctx.overlay) ? ctx.overlay : [ctx.overlay]
    if (!allowed.includes(state.overlay.kind)) return false
  }
  if (ctx.surface !== undefined) {
    const allowed = Array.isArray(ctx.surface) ? ctx.surface : [ctx.surface]
    if (!allowed.includes(state.surface.kind)) return false
  }
  return true
}

function contextMismatchMessage(entry: PhraseEntry, state: UIState): string {
  const ctx = entry.context
  if (ctx?.overlay === "diff" && state.overlay.kind !== "diff") {
    return "The diff viewer is not open."
  }
  if (ctx?.overlay === "autocomplete" && state.overlay.kind !== "autocomplete") {
    return "Autocomplete is not open."
  }
  if (ctx?.surface === "session" && state.surface.kind !== "session") {
    return "Open a session first to run that command."
  }
  return `${entry.title} is not available in this view.`
}

function isCommandReachable(
  commandID: string | undefined,
  catalog: CatalogIndex,
  opts: RouteOptions,
): { readonly ok: boolean; readonly reason?: string; readonly kind?: UnavailableKind } {
  if (!commandID) return { ok: true }
  if (catalog.knownHostCommandIDs.has(commandID) && !catalog.enabledCommandIDs.has(commandID)) {
    return { ok: false, reason: `Command ${commandID} is currently disabled.`, kind: "disabled" }
  }
  if (opts.strictHostCommands && catalog.hasHostCommands && !catalog.enabledCommandIDs.has(commandID)) {
    return { ok: false, reason: `Command ${commandID} is not reachable in this view.`, kind: "disabled" }
  }
  return { ok: true }
}

function resolvePhraseEntry(
  entries: readonly PhraseEntry[],
  state: UIState,
  catalog: CatalogIndex,
  opts: RouteOptions,
): RouterResult | undefined {
  for (const entry of entries) {
    if (entry.risk === "forbidden" || entry.action === null) {
      return unavailable(entry.forbiddenReason ?? "This action cannot be run by voice.", "forbidden")
    }
  }

  const matchingContext = entries.filter((e) => matchesContext(e.context, state))
  if (matchingContext.length === 0) {
    return unavailable(contextMismatchMessage(entries[0]!, state), "context")
  }

  const chosen = matchingContext[0]!
  const reach = isCommandReachable(chosen.commandID, catalog, opts)
  if (!reach.ok) {
    return unavailable(reach.reason!, reach.kind ?? "disabled")
  }

  if (chosen.action!.type === "permission") {
    const firstPerm = state.pendingPermissions[0]
    if (!firstPerm) {
      return unavailable("No pending permission request.", "context")
    }
    return {
      kind: "actions",
      steps: [{ type: "permission", requestID: firstPerm, reply: chosen.action!.reply }],
      source: chosen.source ?? "grammar",
      confidence: 1,
    }
  }

  return {
    kind: "actions",
    steps: [chosen.action!],
    source: chosen.source ?? "grammar",
    confidence: 1,
  }
}

// ---------------------------------------------------------------------------
// Social pleasantries & agent interrupt vs coding prose
// ---------------------------------------------------------------------------

const SOCIAL_PLEASANTRIES = new Set([
  "thanks",
  "thank you",
  "thank you very much",
  "thank you so much",
  "thanks a lot",
  "thanks very much",
  "appreciate it",
  "much appreciated",
  "cool",
  "great",
  "awesome",
  "nice",
  "perfect",
  "wonderful",
  "lovely",
  "brilliant",
  "fantastic",
  "sounds good",
  "sounds great",
  "got it",
  "makes sense",
  "all good",
  "no worries",
  "no problem",
  "cheers",
  "you bet",
  "good job",
  "nice work",
  "well done",
  "ok",
  "okay",
  "ok cool",
  "okay cool",
  "ok great",
  "okay great",
  "ok thanks",
  "okay thanks",
  "alright",
  "alright cool",
  "alright thanks",
])

function isPureSocialPleasantry(norm: NormalizedUtterance, state: UIState): boolean {
  if (state.pendingForms.length > 0 && (norm.text === "ok" || norm.text === "okay")) {
    return false
  }
  return SOCIAL_PLEASANTRIES.has(norm.text) || SOCIAL_PLEASANTRIES.has(norm.withFillers)
}

const INTERRUPT_REGEXES: readonly RegExp[] = [
  /^(?:hold on|hold up|hang on)(?:\s+(?:right now|stop))?$/,
  /^(?:(?:hold on|hold up|hang on|wait|whoa|actually|hey)\s+)*(?:stop|interrupt|abort|halt)(?:\s+(?:right now|now|immediately|already|right there))?$/,
  /^(?:(?:hold on|hold up|hang on|wait|whoa|actually|hey)\s+)*(?:stop|interrupt|abort|halt)\s+(?:what you are doing|what you are working on|doing that|doing it|that|it|this|everything|all of that)(?:\s+(?:right now|now|immediately))?$/,
  /^(?:stop|interrupt|abort|halt)\s+(?:the\s+|this\s+)?(?:agent|run|generation|streaming|response|task)(?:\s+(?:right now|now|immediately))?$/,
  /^stop\s+(?:working|generating|responding|thinking|streaming)(?:\s+on\s+(?:that|it|this))?(?:\s+(?:right now|now|immediately))?$/,
  // "kill it", "abort the run", "terminate that"; "cancel" alone stays the voice-turn cancel, so it needs an
  // explicit agent object ("cancel that request", "cancel the run").
  /^(?:kill|abort|terminate)\s+(?:it|that|this|the (?:agent|run|request|task|job|response|generation))(?:\s+(?:right now|now|immediately))?$/,
  /^cancel\s+(?:the|that|this|the current)\s+(?:request|run|task|job|generation|response|turn)$/,
]

const DISCOURSE_LEADS = new Set(["actually", "oh", "ah", "no", "okay", "ok", "well", "um", "uh", "hmm", "sorry", "wait", "so"])

function stripDiscourseLead(tokens: readonly string[]): string {
  let i = 0
  while (i < tokens.length - 1 && DISCOURSE_LEADS.has(tokens[i]!)) i++
  return tokens.slice(i).join(" ")
}

function matchInterruptIntent(norm: NormalizedUtterance, state: UIState): RouterResult | undefined {
  // Voice speech/dictation controls ("stop reading", "stop listening", "stop dictation") win elsewhere.
  if (CONTROL_PHRASES_BY_TEXT.has(norm.text)) {
    const entries = CONTROL_PHRASES_BY_TEXT.get(norm.text)!
    if (!entries.some((e) => e.id === "session.interrupt")) return undefined
  }
  if (norm.tokens.some((t) => t === "not" || t === "never")) return undefined

  const signal = analyzeUIControlSignal(norm, state.overlay.kind)
  if (signal.hasClearCodingContext) return undefined

  const matched = INTERRUPT_REGEXES.some((re) => re.test(norm.text))
  if (!matched) return undefined

  if (state.surface.kind === "home") {
    return unavailable("Open a session first to interrupt.", "context")
  }
  return {
    kind: "actions",
    steps: [{ type: "interrupt" }],
    source: "control",
    confidence: 1,
  }
}

// ---------------------------------------------------------------------------
// Pending-permission natural phrasing (active only when permissions pending)
// ---------------------------------------------------------------------------

const PERM_ALWAYS_PATTERNS: readonly RegExp[] = [
  /\b(?:always|forever|every time|permanently|each time)\b.*\b(?:allow|approve|permit|grant|accept)\b/,
  /\b(?:allow|approve|permit|grant|accept)\b.*\b(?:always|forever|every time|permanently|each time)\b/,
  /^(?:yes |ok |okay |sure )?(?:do not ask (?:me )?again|remember (?:this|the) permission)$/,
]

function matchPermissionReply(norm: NormalizedUtterance, state: UIState): RouterResult | undefined {
  if (state.pendingPermissions.length === 0) return undefined
  const t = norm.text

  if (PERM_ALWAYS_PATTERNS.some((re) => re.test(t))) {
    return unavailable(
      '"Always allow" permissions are disabled by voice for safety. Say "allow once" or use the keyboard.',
      "forbidden",
    )
  }

  // Indexed or scoped rejection ("reject the second", "deny 2", "block all")
  const scopedReject = t.match(/^(?:(?:no|nope|nah)\s+)?(?:reject|deny|block|refuse|decline)\s+(?:the\s+)?(.+)$/)
  if (scopedReject?.[1]) {
    const rest = scopedReject[1].split(" ").filter(Boolean)
    const restStr = rest.join(" ")
    if (restStr === "all" || restStr === "both" || restStr === "everything" || restStr === "all of them" || restStr === "both of them") {
      return {
        kind: "actions",
        steps: [{ type: "permission", requestID: state.pendingPermissions[0]!, reply: "reject" }],
        source: "grammar",
        confidence: 1,
      }
    }
    const numSlice = rest[rest.length - 1] === "one" && rest.length > 1 ? rest.slice(0, -1) : rest
    const parsed = parseSpokenNumber(numSlice, false)
    if (parsed && parsed.consumed === numSlice.length) {
      const target = state.pendingPermissions[parsed.value - 1]
      if (!target) {
        return unavailable(
          `Permission ${parsed.value} is out of range (${state.pendingPermissions.length} pending).`,
          "out_of_range",
        )
      }
      return {
        kind: "actions",
        steps: [{ type: "permission", requestID: target, reply: "reject" }],
        source: "grammar",
        confidence: 1,
      }
    }
  }

  // Guard conflicting "allow once and reject" / "allow or deny"
  const hasAllowStem = /\b(?:allow|approve|permit|grant|accept)\b/.test(t)
  const hasRejectStem = /\b(?:reject|deny|block|refuse|decline|disallow)\b/.test(t)
  if (hasAllowStem && hasRejectStem) return undefined

  // Explicit reject or negated allow ("deny that", "no don't allow", "reject it", "block it")
  const negatedAllowRe =
    /^(?:(?:no|nope|nah)\s+)?(?:do not|never)\s+(?:allow|approve|permit|grant|accept)(?:\s+(?:it|this|that|one|this one|that one|permission|the permission|request|the request))?(?:\s+(?:just\s+)?(?:once|this time|now))?$/
  const directRejectRe =
    /^(?:(?:no|nope|nah)\s+)?(?:reject|deny|block|refuse|decline|disallow)(?:\s+(?:it|this|that|one|this one|that one|permission|the permission|request|the request))?(?:\s+(?:now))?$/
  // "don't let it", "do not let it run": a refusal phrased with "let".
  const negatedLetRe = /^(?:(?:no|nope|nah)\s+)?(?:do not|never)\s+let\s+(?:it|them|the agent|that)(?:\s+(?:run|go|go ahead|do it|do that|proceed|through|happen))?$/
  if (negatedAllowRe.test(t) || directRejectRe.test(t) || negatedLetRe.test(t)) {
    return {
      kind: "actions",
      steps: [{ type: "permission", requestID: state.pendingPermissions[0]!, reply: "reject" }],
      source: "grammar",
      confidence: 1,
    }
  }

  // Explicit allow once ("allow it", "yes allow it once", "ok allow", "go ahead and allow it", "yep let's allow it")
  const directAllowRe =
    /^(?:(?:yes|yeah|yep|sure|ok|okay|alright|fine|go ahead|go ahead and|let us)\s+)*(?:allow|approve|permit|grant|accept)(?:\s+(?:it|this|that|one|this one|that one|permission|the permission|request|the request))?(?:\s+(?:just\s+)?(?:once|one time|this time|for now))?$/
  // "let it run", "let it go ahead", "ok let it": consent phrased with "let".
  // "go ahead" / "go for it" while a request waits: still confirmed with a read-back before replying.
  const goAheadRe = /^(?:(?:yes|yeah|yep|sure|ok|okay|alright|fine)\s+)*(?:go ahead|go for it|proceed|carry on)(?:\s+(?:and do it|with it|then))?$/
  const letAllowRe = /^(?:(?:yes|yeah|yep|sure|ok|okay|alright|fine)\s+)*let\s+(?:it|them|the agent|that)(?:\s+(?:run|go|go ahead|do it|do that|proceed|through|happen))?(?:\s+(?:just\s+)?(?:once|this time))?$/
  if (directAllowRe.test(t) || letAllowRe.test(t) || goAheadRe.test(t)) {
    return {
      kind: "actions",
      steps: [{ type: "permission", requestID: state.pendingPermissions[0]!, reply: "once" }],
      source: "grammar",
      confidence: 1,
    }
  }

  return undefined
}

// ---------------------------------------------------------------------------
// Negation, command-questions & mixed-intent safety detectors
// ---------------------------------------------------------------------------

const NEGATION_TOKENS = new Set(["not", "never", "neither", "nor", "stop"])

const QUESTION_ABOUT_COMMAND_PATTERNS: readonly RegExp[] = [
  /^how (?:do|can|could|should|would) (?:i|you|we) /,
  /^how to /,
  /^what (?:does|do|is|are) /,
  /^(?:can|could|should|would|may) i /,
  /^(?:where|when|why) (?:do|does|is|can|should|would) /,
  /^(?:explain|tell me) (?:how|what|why|when|where) /,
  /^is there a (?:command|shortcut|way) to /,
]

function matchesCommandOrIntent(text: string, state: UIState, catalog: CatalogIndex): boolean {
  if (!text) return false
  if (PHRASES_BY_TEXT.has(text) || CONTROL_PHRASES_BY_TEXT.has(text)) return true
  const subNorm = normalizeUtterance(text)
  if (parseIntent(subNorm, state, catalog)) return true
  const slotHit = matchSlotGrammar(subNorm, state, catalog)
  return slotHit?.kind === "actions"
}

function classifyNegation(
  norm: NormalizedUtterance,
  state: UIState,
  catalog: CatalogIndex,
): "none" | "pure_imperative" | "prose_stage" {
  const rawWords = norm.rawTokens.map((s) => s.token)
  const negIdx = rawWords.findIndex((t) => NEGATION_TOKENS.has(t) && t !== "stop")
  const signal = analyzeUIControlSignal(norm, state.overlay.kind)

  if (negIdx >= 0) {
    let after = rawWords.slice(negIdx + 1)
    let strippedModal = false
    for (const lead of ["want", "need", "mean", "plan", "try", "going", "like", "asking", "looking", "to"]) {
      if (after[0] === lead) {
        after = after.slice(1)
        strippedModal = true
      }
    }
    const hadSubjectBeforeNeg = negIdx > 0 && (rawWords[0] === "i" || rawWords[0] === "we" || rawWords[0] === "no")
    const hadInfinitiveTo = negIdx + 2 < rawWords.length && rawWords[negIdx + 2] === "to"

    const tailStr = after.join(" ")
    const strippedDetStr =
      after[0] === "a" || after[0] === "an" || after[0] === "the" ? after.slice(1).join(" ") : tailStr

    // Exact phrase-table hit after negation always counts (even on words like "service" or "file").
    if (PHRASES_BY_TEXT.has(tailStr) || CONTROL_PHRASES_BY_TEXT.has(tailStr)) {
      return hadSubjectBeforeNeg && !hadInfinitiveTo ? "prose_stage" : "pure_imperative"
    }

    // Never classify general coding prose ("don't mutate state in reducers") as a negated OpenCode command.
    if (signal.hasClearCodingContext) return "none"

    for (const cand of [tailStr, strippedDetStr]) {
      if (matchesCommandOrIntent(cand, state, catalog)) {
        // Conversational statements like "I don't want a new session" stay staged for user review ("hold"),
        // whereas bare negative imperatives like "don't open a new session" or "I do not want to exit" are ignored.
        if (hadSubjectBeforeNeg && !hadInfinitiveTo) {
          return "prose_stage"
        }
        return "pure_imperative"
      }
    }

    // Multi-clause negated utterances like "Don't open a new session, explain what it does":
    // check command prefix starting right after negation/modal up to any conjunction/clause break.
    if (negIdx <= 5) {
      const tail = rawWords.slice(negIdx + 1)
      const tailStarts = strippedModal ? [tail, after] : [tail]
      for (const variant of tailStarts) {
        for (let end = variant.length; end >= 2; end--) {
          const sub = variant.slice(0, end).join(" ")
          const hits = PHRASES_BY_TEXT.get(sub)
          if (hits && hits[0] && hits[0].group !== "Status" && hits[0].group !== "Read") {
            return "prose_stage"
          }
          if (parseIntent(normalizeUtterance(sub), state, catalog)) {
            return "prose_stage"
          }
        }
        if (variant[0] === "switch" && variant[1] === "to") return "prose_stage"
        if (variant[0] === "tab" && /^\d+$/.test(variant[1] ?? "")) return "prose_stage"
      }
    }
  }

  if (signal.hasClearCodingContext) return "none"

  // "stop compacting" / "stop, don't restart service" already caught above if "not" exists;
  // check bare "stop" + known non-interrupt command phrase
  if (rawWords[0] === "stop" && rawWords.length > 1) {
    const tail = rawWords.slice(1)
    for (let start = 0; start < tail.length; start++) {
      for (let end = tail.length; end > start + 1; end--) {
        const sub = tail.slice(start, end).join(" ")
        const hits = PHRASES_BY_TEXT.get(sub)
        if (hits && hits[0] && hits[0].group !== "Status" && hits[0].group !== "Read" && hits[0].id !== "session.interrupt") {
          return "prose_stage"
        }
      }
    }
  }

  return "none"
}

function isQuestionAboutCommand(norm: NormalizedUtterance, state: UIState, catalog: CatalogIndex): boolean {
  const exactHits = PHRASES_BY_TEXT.get(norm.text)
  if (exactHits?.some((e) => e.group === "Status" || e.group === "Read" || e.id === "voice.help")) {
    return false
  }
  // Never misclassify live status/read intents ("what's the agent doing right now",
  // "how much has this session cost so far") as meta-help questions.
  const statusOrRead = matchStatusOrReadIntent(norm.tokens, norm, state)
  if (statusOrRead) return false
  // A polite request that already parses as a command ("could I get a brand new session") is a request,
  // not a question about the command.
  if (/^(?:could|can|may|would|will) (?:i|we|you)\b/.test(norm.text) && parseIntent(norm, state, catalog)?.kind === "actions") {
    return false
  }

  // Also never hijack real coding questions ("explain how the session store works", "why are the tests failing")
  const signal = analyzeUIControlSignal(norm, state.overlay.kind)
  if (signal.hasClearCodingContext) return false

  const withFillers = norm.withFillers
  const stripped = norm.text
  const matchesQuestionLead =
    QUESTION_ABOUT_COMMAND_PATTERNS.some((re) => re.test(withFillers)) ||
    QUESTION_ABOUT_COMMAND_PATTERNS.some((re) => re.test(stripped))
  if (!matchesQuestionLead) return false

  for (let start = 0; start < norm.tokens.length; start++) {
    for (let end = norm.tokens.length; end > start + 1; end--) {
      const sub = norm.tokens.slice(start, end).join(" ")
      const hits = PHRASES_BY_TEXT.get(sub)
      if (hits?.[0] && hits[0].group !== "Status" && hits[0].group !== "Read") return true
    }
  }

  for (const tok of norm.tokens) {
    const hits = PHRASES_BY_TEXT.get(tok)
    if (hits?.some((e) => e.group !== "Status" && e.group !== "Read" && e.id !== "voice.cancel" && e.id !== "session.interrupt")) {
      if (!["send", "help", "next", "previous", "up", "down", "close", "open", "exit"].includes(tok)) return true
    }
  }

  if (
    /\b(?:open|close|delete|compact|fork|rename|undo|redo|switch|toggle)\b.*\b(?:session|tab|diff|sidebar|model|agent|variant|worktree|plugin|mcp|palette)\b/.test(
      stripped,
    )
  ) {
    return true
  }
  if (/\b(?:shortcut|keybind|command)\b/.test(stripped)) return true

  // Also catch meta-questions naming a catalog model/agent/server command ("what does /review do")
  if (norm.tokens.some((t) => t === "slash")) return true
  const catHit = searchCatalog(stripped, catalog, { kinds: ["command"], limit: 1, minScore: 0.72 })
  if (catHit[0] && catHit[0].targetCoverage >= 0.85) return true

  return false
}

function resolveSubphraseToAction(
  tokens: readonly string[],
  state: UIState,
  catalog: CatalogIndex,
  opts: RouteOptions,
): Action | undefined {
  if (tokens.length === 0) return undefined
  const text = tokens.join(" ")
  const hits = PHRASES_BY_TEXT.get(text)
  if (hits) {
    const match = hits.find((e) => matchesContext(e.context, state) && e.action !== null)
    if (match?.action) {
      if (match.action.type === "permission") {
        const permID = state.pendingPermissions[0]
        return permID ? { type: "permission", requestID: permID, reply: match.action.reply } : undefined
      }
      if (isCommandReachable(match.commandID, catalog, opts).ok) return match.action
    }
  }
  const subNorm = normalizeUtterance(text)
  const intentRes = parseIntent(subNorm, state, catalog)
  if (intentRes?.kind === "actions" && intentRes.steps[0]) {
    return intentRes.steps[0]
  }
  const slotRes = matchSlotGrammar(subNorm, state, catalog)
  if (slotRes?.kind === "actions" && slotRes.steps[0]) {
    return slotRes.steps[0]
  }
  const fuzzy = searchCatalog(text, catalog, { kinds: ["command"], limit: 1, minScore: 0.78 })
  if (fuzzy[0] && fuzzy[0].queryCoverage >= 0.85 && fuzzy[0].meta.action) {
    return fuzzy[0].meta.action
  }
  return undefined
}

function detectMixedIntent(
  norm: NormalizedUtterance,
  state: UIState,
  catalog: CatalogIndex,
  opts: RouteOptions,
): RouterResult | undefined {
  const tokens = norm.tokens

  // Hedged command: "maybe delete this session", "perhaps compact"
  if ((tokens[0] === "maybe" || tokens[0] === "perhaps" || tokens[0] === "possibly") && tokens.length > 1) {
    const rest = tokens.slice(1).join(" ")
    const action = resolveSubphraseToAction(rest.split(" "), state, catalog, opts)
    if (action) {
      return clarify(`Did you want me to run that command?`, [action], "mixed")
    }
  }

  // Explicit alternative: "<cmd A> or <cmd B>"
  const orIdx = tokens.indexOf("or")
  if (orIdx > 0 && orIdx < tokens.length - 1) {
    const leftTokens = tokens.slice(0, orIdx)
    const rightTokens = tokens.slice(orIdx + 1)
    const cleanRight = rightTokens.filter((t) => t !== "maybe" && t !== "just")
    const leftRes = resolveSubphraseToAction(leftTokens, state, catalog, opts)
    let rightRes = resolveSubphraseToAction(cleanRight, state, catalog, opts)
    if (!rightRes && leftRes?.type === "switchModel") {
      rightRes = resolveSubphraseToAction(["switch", "to", ...cleanRight], state, catalog, opts)
    } else if (!rightRes && leftRes?.type === "switchAgent") {
      rightRes = resolveSubphraseToAction(["use", "the", ...cleanRight, "agent"], state, catalog, opts)
    }
    if (leftRes && rightRes) {
      return clarify("Which of those should I do?", [leftRes, rightRes], "mixed")
    }
    if (leftRes && cleanRight.length > 0) {
      return clarify("Did you mean that command, or something else?", [leftRes], "mixed")
    }
  }

  // Conflicting conjunctions like "allow once and reject" or "cancel and compact"
  const andIdx = tokens.indexOf("and")
  if (andIdx > 0 && andIdx < tokens.length - 1) {
    const leftAction = resolveSubphraseToAction(tokens.slice(0, andIdx), state, catalog, opts)
    const rightAction = resolveSubphraseToAction(tokens.slice(andIdx + 1), state, catalog, opts)
    if (leftAction && rightAction) {
      if (
        (leftAction.type === "permission" && rightAction.type === "permission") ||
        leftAction.type === "voice" ||
        rightAction.type === "voice"
      ) {
        return clarify("Those commands conflict. Which one do you want?", [leftAction, rightAction], "mixed")
      }
    }
  }

  return undefined
}

// ---------------------------------------------------------------------------
// Explicit prefixes
// ---------------------------------------------------------------------------

function matchExplicitPrefix(norm: NormalizedUtterance, state: UIState, catalog: CatalogIndex, opts: RouteOptions): RouterResult | undefined {
  const tokens = norm.tokens
  const t0 = tokens[0]
  const t1 = tokens[1]
  const t2 = tokens[2]
  const t3 = tokens[3]
  if (!t0) return undefined

  if (t0 === "attach") {
    const query = fileQuery(extractOriginalPayload(norm, t1 === "file" ? 2 : 1))
    return { kind: "actions", steps: [{ type: "openVoiceList", list: "files", filter: query }], source: "prefix", confidence: 1 }
  }
  const operation = new Map<string, import("./types.ts").VoiceOp>([
    ["code mode", "codeOn"], ["code mode on", "codeOn"], ["code mode off", "codeOff"],
    ["clear voice history", "clearHistory"], ["clear voice attachments", "clearFiles"], ["remove attachments", "clearFiles"],
  ]).get(norm.text)
  if (operation) return { kind: "actions", steps: [{ type: "voice", op: operation }], source: "control", confidence: 1 }

  if (t0 === "ask" && t1 === "a" && t2 === "side" && t3 === "question") {
    const payload = extractOriginalPayload(norm, 4)
    if (!payload) return clarify("What side question would you like to ask?", [], "ambiguous")
    if (state.surface.kind !== "session") {
      return unavailable("Open a session first to ask a side question.", "context")
    }
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.aside", input: payload }], source: "prefix", confidence: 1 }
  }
  if (t0 === "side" && t1 === "question") {
    const payload = extractOriginalPayload(norm, 2)
    if (!payload) return clarify("What side question would you like to ask?", [], "ambiguous")
    if (state.surface.kind !== "session") {
      return unavailable("Open a session first to ask a side question.", "context")
    }
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.aside", input: payload }], source: "prefix", confidence: 1 }
  }

  if (t0 === "ask") {
    let startIdx = 1
    if ((t1 === "it" || t1 === "opencode") && t2 === "to") startIdx = 3
    else if (t1 === "the" && t2 === "agent" && t3 === "to") startIdx = 4
    const payload = extractOriginalPayload(norm, startIdx)
    if (!payload) return clarify("What would you like to ask the agent?", [], "ambiguous")
    return {
      kind: "actions",
      steps: [{ type: "prompt", text: payload, delivery: "auto", target: "current" }],
      source: "prefix",
      confidence: 1,
    }
  }

  if (t0 === "dictate") {
    const payload = extractOriginalPayload(norm, 1)
    if (!payload) return { kind: "actions", steps: [{ type: "voice", op: "dictationOn" }], source: "control", confidence: 1 }
    return { kind: "actions", steps: [{ type: "stage", text: payload }], source: "prefix", confidence: 1 }
  }

  if (t0 === "literal") {
    const payload = extractOriginalPayload(norm, 1)
    if (!payload) return clarify("What text should I insert literally?", [], "ambiguous")
    return {
      kind: "actions",
      steps: [{ type: "draftEdit", op: { kind: "insert", text: payload, literal: true } }],
      source: "prefix",
      confidence: 1,
    }
  }

  if (t0 === "queue") {
    const rest = tokens.slice(1).join(" ")
    if (rest === "it" || rest === "that" || rest === "draft" || rest === "the draft" || rest === "prompt") {
      if (state.surface.kind !== "session") return unavailable("No active session to queue into.", "context")
      return { kind: "actions", steps: [{ type: "send", delivery: "queue" }], source: "prefix", confidence: 1 }
    }
    const payload = extractOriginalPayload(norm, 1)
    if (!payload) return clarify("What would you like to queue?", [], "ambiguous")
    return {
      kind: "actions",
      steps: [{ type: "prompt", text: payload, delivery: "queue", target: "current" }],
      source: "prefix",
      confidence: 1,
    }
  }

  if (t0 === "steer") {
    const rest = tokens.slice(1).join(" ")
    if (rest === "it" || rest === "that" || rest === "draft" || rest === "the draft" || rest === "prompt") {
      if (state.surface.kind !== "session") return unavailable("No active session to steer.", "context")
      return { kind: "actions", steps: [{ type: "send", delivery: "steer" }], source: "prefix", confidence: 1 }
    }
    const payload = extractOriginalPayload(norm, 1)
    if (!payload) return clarify("What steering message should I send?", [], "ambiguous")
    return {
      kind: "actions",
      steps: [{ type: "prompt", text: payload, delivery: "steer", target: "current" }],
      source: "prefix",
      confidence: 1,
    }
  }

  // "shell command X", plus "run/execute (the|a) shell command X": all go through the shell confirmation,
  // never to the agent as prose (which would let the agent run it under its own permissions).
  const shellLead =
    t0 === "shell" && t1 === "command"
      ? 2
      : (t0 === "run" || t0 === "execute") && t1 === "shell" && norm.tokens[2] === "command"
        ? 3
        : (t0 === "run" || t0 === "execute") && (t1 === "the" || t1 === "a") && norm.tokens[2] === "shell" && norm.tokens[3] === "command"
          ? 4
          : 0
  if (shellLead > 0) {
    const payload = extractOriginalPayload(norm, shellLead)
    if (!payload) return clarify("Which shell command did you want to review?", [], "ambiguous")
    return { kind: "actions", steps: [{ type: "shell", command: payload }], source: "prefix", confidence: 1 }
  }

  if (t0 === "command" && t1 !== "palette" && t1 !== "mode") {
    const payload = extractOriginalPayload(norm, 1)
    if (!payload) return clarify("Which command would you like to run?", [], "ambiguous")
    const subResult = routeCommandOnly(
      {
        turn: norm.original.length,
        text: payload,
        startedAt: 0,
        endedAt: 0,
        addressed: true,
        complete: true,
      },
      state,
      catalog,
      opts,
    )
    if (subResult.kind === "actions") {
      return { ...subResult, source: "prefix" }
    }
    return subResult
  }

  return undefined
}

// ---------------------------------------------------------------------------
// Context overlays: voiceList, nativeModal, forms
// ---------------------------------------------------------------------------

function inferVoiceListKind(hintOrID: string | undefined): VoiceListKind | undefined {
  if (!hintOrID) return undefined
  const norm = normalizeText(hintOrID)
  for (const token of norm.split(" ")) {
    const mapped = VOICE_LIST_HINT_MAP[token]
    if (mapped) return mapped
  }
  return undefined
}

function extractSelectionNumber(tokens: readonly string[]): number | undefined {
  const prefixes = ["pick option", "choose option", "select option", "option", "number", "row", "item", "pick", "choose", "select"]
  const joined = tokens.join(" ")

  for (const pref of prefixes) {
    if (joined.startsWith(`${pref} `)) {
      const rest = joined.slice(pref.length + 1).split(" ")
      const clean = rest[rest.length - 1] === "one" && rest.length > 1 ? rest.slice(0, -1) : rest
      const parsed = parseSpokenNumber(clean, true)
      if (parsed && parsed.consumed === clean.length) return parsed.value
      return undefined
    }
  }

  const withoutThe = tokens[0] === "the" ? tokens.slice(1) : tokens
  const clean =
    withoutThe.length >= 2 && withoutThe[withoutThe.length - 1] === "one" ? withoutThe.slice(0, -1) : withoutThe
  const parsed = parseSpokenNumber(clean, false)
  if (parsed && parsed.consumed === clean.length) return parsed.value
  return undefined
}

function matchVoiceListOverlay(
  norm: NormalizedUtterance,
  overlay: Extract<Overlay, { kind: "voiceList" }>,
  opts: RouteOptions,
): RouterResult | undefined {
  const tokens = norm.tokens
  const num = extractSelectionNumber(tokens)
  if (num !== undefined) {
    if (num < 1 || (opts.voiceListItems && num > opts.voiceListItems.length)) {
      return unavailable(
        opts.voiceListItems
          ? `Option ${num} is out of range (there are ${opts.voiceListItems.length} items).`
          : `Option ${num} is invalid.`,
        "out_of_range",
      )
    }
    return {
      kind: "actions",
      steps: [{ type: "voiceListPick", listID: overlay.listID, revision: overlay.revision, row: num }],
      source: "grammar",
      confidence: 0.98,
    }
  }

  // "next page", "more", "previous page", "go back a page": page the frozen list (revision-bound).
  const pageDir = /^(?:(?:show\s+)?(?:the\s+)?next(?:\s+page)?|more|show more|page down)$/.test(norm.text)
    ? "next"
    : /^(?:(?:show\s+)?(?:the\s+)?previous(?:\s+page)?|go back a page|back a page|page up)$/.test(norm.text)
      ? "previous"
      : undefined
  if (pageDir) {
    return {
      kind: "actions",
      steps: [{ type: "voiceListPage", listID: overlay.listID, revision: overlay.revision, dir: pageDir }],
      source: "grammar",
      confidence: 0.97,
    }
  }

  // "filter haiku", "filter by auth", "show only opus", "only gemini"
  const filterStart =
    tokens[0] === "filter" && tokens.length >= 2 ? (tokens[1] === "by" || tokens[1] === "for" ? 2 : 1)
    : tokens[0] === "show" && tokens[1] === "only" && tokens.length >= 3 ? 2
    : tokens[0] === "only" && tokens.length >= 2 ? 1
    : 0
  if (filterStart > 0) {
    const filter = extractOriginalPayload(norm, filterStart)
    if (filter) {
      return {
        kind: "actions",
        steps: [{ type: "voiceListFilter", listID: overlay.listID, revision: overlay.revision, filter }],
        source: "grammar",
        confidence: 0.95,
      }
    }
  }

  if (opts.voiceListItems && opts.voiceListItems.length > 0) {
    let queryTokens = tokens
    if (queryTokens[0] === "the" && queryTokens[queryTokens.length - 1] === "one" && queryTokens.length >= 3) {
      queryTokens = queryTokens.slice(1, -1)
    } else if ((queryTokens[0] === "pick" || queryTokens[0] === "select" || queryTokens[0] === "choose") && queryTokens.length >= 2) {
      queryTokens = queryTokens.slice(1)
    } else {
      queryTokens = []
    }

    if (queryTokens.length > 0) {
      const q = queryTokens.join(" ")
      const matched = opts.voiceListItems.filter((item) => {
        const label = normalizeText(item.label)
        return label === q || label.split(" ").includes(q) || label.includes(q)
      })
      if (matched.length === 1) {
        return {
          kind: "actions",
          steps: [{ type: "voiceListPick", listID: overlay.listID, revision: overlay.revision, row: matched[0]!.row }],
          source: "grammar",
          confidence: 0.95,
        }
      }
      if (matched.length > 1) {
        return clarify(
          `Multiple items match "${q}". Which row number?`,
          matched.slice(0, 4).map((m) => ({ type: "voiceListPick", listID: overlay.listID, revision: overlay.revision, row: m.row })),
          "ambiguous",
        )
      }
    }
  }

  if (norm.text === "close" || norm.text === "close list") {
    return { kind: "actions", steps: [{ type: "voice", op: "cancel" }], source: "control", confidence: 1 }
  }

  return undefined
}

function matchNativeModalSelection(
  norm: NormalizedUtterance,
  overlay: Extract<Overlay, { kind: "nativeModal" }>,
): RouterResult | undefined {
  const num = extractSelectionNumber(norm.tokens)
  const isNamedPick =
    norm.tokens[0] === "the" && norm.tokens[norm.tokens.length - 1] === "one" && norm.tokens.length >= 3
  if (num === undefined && !isNamedPick) return undefined

  const inferred = inferVoiceListKind(overlay.hint)
  if (inferred) {
    return clarify(
      "I can't see what's inside that built-in dialog. Open a numbered voice list instead?",
      [{ type: "openVoiceList", list: inferred }],
      "native_modal",
    )
  }
  return unavailable(
    "I can't see the items inside a built-in picker. Say 'show models', 'show sessions', or 'show agents' to use a voice list instead.",
    "context",
  )
}

function matchFormOrPermissionPrompt(norm: NormalizedUtterance, state: UIState): RouterResult | undefined {
  const text = norm.text
  const tokens = norm.tokens

  if (state.pendingPermissions.length > 0 && (text === "yes" || text === "no") && state.pendingForms.length === 0) {
    return clarify("A permission request is pending. Say 'allow once' or 'reject'.", [], "ambiguous")
  }

  if (state.pendingForms.length > 0) {
    const formID = state.pendingForms[0]!
    const num = extractSelectionNumber(tokens)
    if (num !== undefined) {
      return { kind: "actions", steps: [{ type: "formAnswer", formID, answer: num }], source: "grammar", confidence: 0.98 }
    }
    if (text === "skip" || text === "skip question" || text === "skip the question") {
      return { kind: "actions", steps: [{ type: "formAnswer", formID, answer: { op: "skip" } }], source: "grammar", confidence: 1 }
    }
    if (text === "cancel question" || text === "cancel the question") {
      return { kind: "actions", steps: [{ type: "formAnswer", formID, answer: { op: "cancel" } }], source: "grammar", confidence: 1 }
    }
    if (text === "back" || text === "previous question") {
      return { kind: "actions", steps: [{ type: "formAnswer", formID, answer: { op: "back" } }], source: "grammar", confidence: 1 }
    }
    if (tokens[0] === "type" && tokens.length >= 2) {
      const answer = extractOriginalPayload(norm, 1)
      if (answer) {
        return { kind: "actions", steps: [{ type: "formAnswer", formID, answer }], source: "grammar", confidence: 1 }
      }
    }
    if (text === "yes" || text === "no") {
      if (state.pendingPermissions.length > 0) {
        return clarify(
          "Do you mean the pending question or permission? Say 'option 1' or 'allow once'.",
          [],
          "ambiguous",
        )
      }
      return { kind: "actions", steps: [{ type: "formAnswer", formID, answer: text === "yes" }], source: "grammar", confidence: 0.95 }
    }
  }

  return undefined
}

// ---------------------------------------------------------------------------
// Catalog entity resolution
// ---------------------------------------------------------------------------

function resolveCatalogSlot(
  query: string,
  kinds: readonly ("model" | "agent" | "session" | "serverCommand" | "skill" | "command" | "mcp")[],
  catalog: CatalogIndex,
  label: string,
  entityMode = false,
): { readonly match?: CatalogMatch; readonly clarify?: RouterResult; readonly none?: true } {
  const cleanQuery = query.replace(/^(?:the|a|an|my|this|that)\s+/, "").trim()
  if (!cleanQuery) return { none: true }

  const minScore = entityMode ? 0.58 : 0.65
  const matches = searchCatalog(cleanQuery, catalog, { kinds, limit: 6, minScore, entityMode })
  const minCoverage = entityMode ? 0.82 : 0.78
  const good = matches.filter((m) => m.queryCoverage >= minCoverage)
  if (good.length === 0) return { none: true }

  const top = good[0]!
  const tied = good.filter((m) => m.score >= top.score - 0.03 && m.entry.key !== top.entry.key)
  if (tied.length > 0 && !top.exact) {
    const options = [top, ...tied].map((m) => m.meta.action).filter((a): a is Action => a !== undefined)
    return {
      clarify: clarify(`Which ${label} did you mean for "${cleanQuery}"?`, options.slice(0, 4), "ambiguous"),
    }
  }
  const exactTies = good.filter((m) => m.exact && m.entry.key !== top.entry.key)
  if (top.exact && exactTies.length > 0) {
    const options = [top, ...exactTies].map((m) => m.meta.action).filter((a): a is Action => a !== undefined)
    return {
      clarify: clarify(`Multiple ${label}s match "${cleanQuery}". Which one?`, options.slice(0, 4), "ambiguous"),
    }
  }

  return { match: top }
}

// ---------------------------------------------------------------------------
// Compositional Intent Layer: verb families x object slots
// ---------------------------------------------------------------------------

function matchStatusOrReadIntent(tokens: readonly string[], norm: NormalizedUtterance, state: UIState): RouterResult | undefined {
  const clean = stripIntentLeadAndTail(tokens)
    .join(" ")
    .replace(/^(?:tell me|can you tell me|let me know)\s+/, "")
  const signal = analyzeUIControlSignal(norm, state.overlay.kind)
  if (signal.hasClearCodingContext && !/\b(?:agent|session cost|last reply|last answer|last response|pending permission|pending question)\b/.test(clean)) {
    return undefined
  }

  // Activity status
  if (
    /^(?:what (?:is|are) (?:it|the agent|agent|opencode|claude|you) doing|what is (?:happening|going on|running)|(?:check |show |get )?(?:the )?(?:current )?(?:agent|session) (?:activity|status))$/.test(
      clean,
    ) ||
    /^(?:is (?:it|the agent|opencode) (?:still )?(?:busy|working|thinking|running|done|finished)|are you (?:done|finished|still working))$/.test(
      clean,
    ) ||
    /^(?:is (?:it|the agent|opencode|that|the task|the run) (?:still )?(?:busy|working|thinking|running|done|finished|ready|complete|over)(?: yet)?|has it (?:finished|stopped|completed)|what is the status|what (?:is|are) (?:it|the agent|you) (?:working on|up to|busy with)|status(?: update| report)?|any progress|how is it going|how are (?:we|things) doing|where are we)$/.test(
      clean,
    )
  ) {
    return { kind: "actions", steps: [{ type: "status", topic: "activity" }], source: "grammar", confidence: 0.96 }
  }

  // Cost
  if (
    /^(?:how much (?:has|have|did|does) (?:this|the|my|our|i|we|that|it)?\s*(?:session |chat |conversation )?(?:cost|spent|spend)(?:\s+(?:in\s+)?(?:this|the)\s+(?:session|chat|conversation))?|how much have (?:i|we) spent|(?:what is|check|show) (?:the )?(?:session |current |total )?(?:cost|spend|bill|price)|how expensive is (?:this|the) (?:session|chat))$/.test(
      clean,
    ) &&
    !/\b(?:aws|hosting|cloud|api|request|server|gpu)\b/.test(norm.text)
  ) {
    return { kind: "actions", steps: [{ type: "status", topic: "cost" }], source: "grammar", confidence: 0.96 }
  }

  // Usage / tokens
  if (
    /^(?:(?:what is|check|show) (?:my |the |our )?(?:token )?usage(?: stats| limits)?|how many tokens (?:have we used|did (?:we|i|that) use|have i used))$/.test(
      clean,
    )
  ) {
    return { kind: "actions", steps: [{ type: "status", topic: "usage" }], source: "grammar", confidence: 0.95 }
  }

  // Changes summary & history
  if (/^(?:what(?: files)? changed|(?:summarize|summarise|summary of) (?:the )?changes)$/.test(clean) && !signal.hasClearCodingContext) {
    return { kind: "actions", steps: [{ type: "status", topic: "changes" }], source: "grammar", confidence: 0.95 }
  }
  if (/^(?:what did (?:i|you) just (?:do|run|say)|(?:voice|action) history)$/.test(clean)) {
    return { kind: "actions", steps: [{ type: "status", topic: "history" }], source: "grammar", confidence: 0.95 }
  }

  // Read lastReply / summary / draft / permission / form
  if (
    /^(?:(?:read|speak|say|tell me|read out|read aloud|read back)(?:\s+(?:to\s+)?me)?\s+(?:the\s+|that\s+)?(?:last|latest|previous|agent)?\s*(?:reply|answer|response|message|output)|what did (?:it|the agent|claude|opencode) (?:just )?(?:say|reply|answer|respond)|what (?:it|the agent|you) (?:just )?(?:said|wrote|replied|answered|came back with)|read (?:that|it) (?:back|out|again)(?: to me)?|say (?:that|it) again|what (?:was|is) (?:the |its |your )?(?:last|latest|previous|most recent) (?:reply|answer|response|message))$/.test(
      clean,
    ) &&
    !/\b(?:json|stdout|stderr|error|file|http|fetch|endpoint|api)\b/.test(norm.text)
  ) {
    return { kind: "actions", steps: [{ type: "read", what: "lastReply", verbatim: true }], source: "grammar", confidence: 0.96 }
  }
  if (/^(?:summarize|summarise|give me a summary of)\s+(?:the\s+)?(?:last|latest|previous)?\s*(?:reply|answer|response|message)$/.test(clean)) {
    return { kind: "actions", steps: [{ type: "read", what: "summary" }], source: "grammar", confidence: 0.95 }
  }
  if (/^(?:read|read back|tell me|what is in)\s+(?:my |the )?draft$/.test(clean)) {
    return { kind: "actions", steps: [{ type: "read", what: "draft" }], source: "grammar", confidence: 0.96 }
  }
  if (/^(?:read|tell me|what is)\s+(?:the )?(?:pending )?permission(?: asking)?$/.test(clean)) {
    return { kind: "actions", steps: [{ type: "read", what: "permission" }], source: "grammar", confidence: 0.96 }
  }
  if (/^(?:read|tell me|what is)\s+(?:the )?(?:pending )?(?:question|form)$/.test(clean)) {
    return { kind: "actions", steps: [{ type: "read", what: "form" }], source: "grammar", confidence: 0.96 }
  }

  return undefined
}

function matchSessionLifecycleIntent(
  intentText: string,
  state: UIState,
  signal: UIControlSignal,
): RouterResult | undefined {
  if (signal.hasClearCodingContext) return undefined

  // Create / start fresh session
  if (
    /^(?:new|open|start|create|make|begin|launch|spin up|spin me up|fire up|kick off)\s+(?:a\s+|an\s+)?(?:new|fresh|clean|blank)\s+(?:session|chat|conversation|thread)$/.test(
      intentText,
    ) ||
    // Verb (optional) + quantifier + "new-ish" adjective + session noun: "fire up another session",
    // "I need a clean session", "give me a fresh chat", "another session".
    /^(?:(?:i need|i want|i would like|give me|get me|let me have|(?:can|could|may) (?:i|we) (?:get|have)|open|start|create|make|begin|launch|spin up|spin me up|fire up|kick off|set up|bring up|open up)\s+)?(?:me\s+)?(?:a\s+|an\s+|one more\s+)?(?:brand new|new|fresh|clean|blank|another|separate|second|empty)\s+(?:new\s+)?(?:session|chat|conversation|thread)$/.test(
      intentText,
    ) ||
    /^start\s+(?:over|fresh)(?:\s+in\s+(?:a\s+|an\s+)?(?:new|fresh|clean)\s+(?:session|chat|conversation))?$/.test(
      intentText,
    )
  ) {
    return { kind: "actions", steps: [{ type: "newSession" }], source: "grammar", confidence: 0.97 }
  }

  // Compact
  if (
    /^(?:compact|compress|shrink|summarize and compact|summarise and compact)\s+(?:the\s+|this\s+|current\s+)?(?:session|chat|conversation|context|history)$/.test(
      intentText,
    )
  ) {
    if (state.surface.kind !== "session") return unavailable("Open a session first to compact.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.compact" }], source: "grammar", confidence: 0.97 }
  }

  // Fork
  if (/^(?:fork|branch|split)\s+(?:the\s+|this\s+|current\s+)?(?:session|chat|conversation)$/.test(intentText)) {
    if (state.surface.kind !== "session") return unavailable("Open a session first to fork.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.fork" }], source: "grammar", confidence: 0.96 }
  }

  // Delete session (strictly anchored & requiring demonstrative so coding prose never matches)
  if (/^(?:delete|remove|trash|discard)\s+(?:the|this|current)\s+(?:session|chat|conversation)$/.test(intentText)) {
    if (state.surface.kind !== "session") return unavailable("Open a session first to delete.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.delete" }], source: "grammar", confidence: 0.97 }
  }

  // Undo / redo last turn
  if (/^(?:undo|revert|roll back)\s+(?:the\s+|that\s+)?(?:last\s+|previous\s+)?(?:message|turn|step|reply)$/.test(intentText)) {
    if (state.surface.kind !== "session") return unavailable("Open a session first to undo.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.undo" }], source: "grammar", confidence: 0.96 }
  }
  if (/^(?:redo|restore)\s+(?:the\s+|that\s+)?(?:last\s+|reverted\s+)?(?:message|turn|step)$/.test(intentText)) {
    if (state.surface.kind !== "session") return unavailable("Open a session first to redo.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.redo" }], source: "grammar", confidence: 0.96 }
  }

  return undefined
}

function matchDiffOverlayIntent(intentText: string, state: UIState, signal: UIControlSignal): RouterResult | undefined {
  // Open diff works from session surface
  if (
    /^(?:show|open|view|display|pull up|bring up|let me see|let me look at)\s+(?:me\s+)?(?:the\s+|this\s+|current\s+)?(?:diff|diffs|diff viewer|diff view|diff panel)$/.test(
      intentText,
    )
  ) {
    if (state.surface.kind !== "session") return unavailable("Open a session first to view the diff.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "diff.open" }], source: "grammar", confidence: 0.97 }
  }

  if (signal.hasClearCodingContext) return undefined

  let diffCmd: string | undefined
  if (/^(?:mark|toggle|set)\s+(?:this\s+|the\s+|current\s+)?(?:file\s+|it\s+)?(?:as\s+)?(?:reviewed|done|complete)$/.test(intentText) ||
      /^done reviewing(?:\s+(?:this|the)\s+file)?$/.test(intentText) ||
      /^unmark\s+(?:this\s+|the\s+|current\s+)?(?:file\s+|it\s+)?(?:as\s+)?reviewed$/.test(intentText)) {
    diffCmd = "diff.mark_reviewed"
  } else if (/^(?:(?:go|jump|move|skip)\s+(?:to\s+)?)?(?:the\s+)?next\s+(?:diff\s+)?hunk$/.test(intentText)) {
    diffCmd = "diff.next_hunk"
  } else if (/^(?:(?:go|jump|move|back)\s+(?:to\s+)?)?(?:the\s+)?(?:previous|prev)\s+(?:diff\s+)?hunk$/.test(intentText)) {
    diffCmd = "diff.previous_hunk"
  } else if (/^(?:(?:go|jump|move|skip)\s+(?:to\s+)?)?(?:the\s+)?next\s+(?:diff\s+)?file$/.test(intentText)) {
    diffCmd = "diff.next_file"
  } else if (/^(?:(?:go|jump|move|back)\s+(?:to\s+)?)?(?:the\s+)?(?:previous|prev)\s+(?:diff\s+)?file$/.test(intentText)) {
    diffCmd = "diff.previous_file"
  } else if (state.overlay.kind === "diff") {
    if (/^(?:close|exit|leave|hide)\s+(?:the\s+)?(?:diff|diff viewer|viewer)$/.test(intentText)) {
      diffCmd = "diff.close"
    } else if (/^(?:show|hide|toggle)\s+(?:the\s+)?(?:file tree|tree)$/.test(intentText)) {
      diffCmd = "diff.toggle_file_tree"
    } else if (/^(?:switch to|use|toggle|show)\s+(?:the\s+)?(?:split|unified)(?:\s+diff)?\s+view$/.test(intentText)) {
      diffCmd = "diff.toggle_view"
    } else if (/^(?:toggle|enter|exit|make)?\s*full\s*screen(?:\s+diff)?$/.test(intentText)) {
      diffCmd = "diff.toggle_fullscreen"
    }
  }

  if (!diffCmd) return undefined
  if (state.overlay.kind !== "diff") {
    return unavailable("The diff viewer is not open.", "context")
  }
  return { kind: "actions", steps: [{ type: "dispatch", commandID: diffCmd }], source: "grammar", confidence: 0.97 }
}

function matchScrollAndNavIntent(intentText: string, state: UIState, signal: UIControlSignal): RouterResult | undefined {
  if (signal.hasClearCodingContext) return undefined

  const inDiff = state.overlay.kind === "diff"
  const requireSession = (): RouterResult | undefined =>
    state.surface.kind !== "session" ? unavailable("Open a session first to navigate.", "context") : undefined

  // Top / bottom
  if (
    /^(?:(?:scroll|go|jump|head|move|take me|bring me)\s+(?:all the way\s+)?(?:back\s+)?(?:up\s+)?(?:to\s+)?(?:the\s+)?(?:very\s+)?(?:top|start|beginning)(?:\s+of\s+(?:the\s+)?(?:session|chat|conversation|diff|page|messages|history|list|screen))?|scroll all the way up)$/.test(
      intentText,
    )
  ) {
    if (inDiff) return { kind: "actions", steps: [{ type: "dispatch", commandID: "diff.first" }], source: "grammar", confidence: 0.96 }
    const err = requireSession()
    if (err) return err
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.first" }], source: "grammar", confidence: 0.96 }
  }

  if (
    /^(?:(?:scroll|go|jump|head|move|take me|bring me)\s+(?:all the way\s+)?(?:back\s+)?(?:down\s+)?(?:to\s+)?(?:the\s+)?(?:very\s+)?(?:bottom|end)(?:\s+of\s+(?:the\s+)?(?:session|chat|conversation|diff|page|messages|history|list|screen))?|scroll all the way down|(?:go|jump|take me|bring me|scroll|skip)\s+(?:to|down to)\s+(?:the\s+)?(?:latest|newest|last|most recent)\s+(?:message|reply|response|output))$/.test(
      intentText,
    )
  ) {
    if (inDiff) return { kind: "actions", steps: [{ type: "dispatch", commandID: "diff.last" }], source: "grammar", confidence: 0.96 }
    const err = requireSession()
    if (err) return err
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.last" }], source: "grammar", confidence: 0.96 }
  }

  // Half page / full page
  const pageMatch = intentText.match(/^(?:scroll|go|move|page)\s+(?:a\s+|one\s+)?(half\s+)?page\s+(up|down)$/)
  if (pageMatch) {
    const isHalf = Boolean(pageMatch[1])
    const dir = pageMatch[2] as "up" | "down"
    if (inDiff) {
      return {
        kind: "actions",
        steps: [{ type: "dispatch", commandID: isHalf ? `diff.half_page.${dir}` : `diff.page.${dir}` }],
        source: "grammar",
        confidence: 0.96,
      }
    }
    const err = requireSession()
    if (err) return err
    return {
      kind: "actions",
      steps: [{ type: "dispatch", commandID: isHalf ? `session.half.page.${dir}` : `session.page.${dir}` }],
      source: "grammar",
      confidence: 0.96,
    }
  }

  // Line / increment scroll
  const lineMatch = intentText.match(/^(?:scroll|move|go)\s+(up|down)$/)
  if (lineMatch) {
    const dir = lineMatch[1] as "up" | "down"
    if (inDiff) {
      return { kind: "actions", steps: [{ type: "dispatch", commandID: `diff.${dir}` }], source: "grammar", confidence: 0.96 }
    }
    const err = requireSession()
    if (err) return err
    return { kind: "actions", steps: [{ type: "dispatch", commandID: `session.line.${dir}` }], source: "grammar", confidence: 0.96 }
  }

  return undefined
}

function matchUISurfaceIntent(
  intentText: string,
  norm: NormalizedUtterance,
  state: UIState,
  signal: UIControlSignal,
): RouterResult | undefined {
  if (signal.hasClearCodingContext) return undefined

  // Explicit ambiguity guard: "can you open a new terminal in the app" -> clarify terminal.toggle vs prompt
  if (signal.hasAppAmbiguity) {
    const promptAction: Action = { type: "prompt", text: norm.cleanedOriginal, delivery: "auto", target: "current" }
    if (/\bterminal\b/.test(intentText)) {
      return clarify("Toggle terminal pane, or send that to the agent?", [{ type: "dispatch", commandID: "terminal.toggle" }, promptAction], "ambiguous")
    }
    if (/\bsidebar\b/.test(intentText)) {
      return clarify("Toggle sidebar, or send that to the agent?", [{ type: "dispatch", commandID: "session.sidebar.toggle" }, promptAction], "ambiguous")
    }
  }

  // Sidebar
  if (/^(?:toggle|show|hide|open|close|collapse|expand|display)\s+(?:the\s+|me\s+the\s+)?(?:sidebar|side panel|left panel)$/.test(intentText)) {
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.sidebar.toggle" }], source: "grammar", confidence: 0.96 }
  }

  // Terminal pane (unambiguous toggle/close)
  if (/^(?:toggle|show|open|display|pull up)\s+(?:the\s+|me\s+the\s+)?(?:terminal|terminal pane)$/.test(intentText)) {
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "terminal.toggle" }], source: "grammar", confidence: 0.96 }
  }
  if (/^(?:close|hide)\s+(?:the\s+)?(?:terminal|terminal pane)$/.test(intentText)) {
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "terminal.close" }], source: "grammar", confidence: 0.96 }
  }

  // Theme dark/light mode
  if (/^(?:switch|change|turn on|enable|set|use|toggle|put it in)\s+(?:to\s+)?(?:the\s+)?(?:dark|light)(?:\s+theme)?\s+mode$/.test(intentText)) {
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "theme.switch_mode" }], source: "grammar", confidence: 0.97 }
  }

  // Exit OpenCode
  if (/^(?:quit|exit|close|shut down)\s+(?:opencode|the app)$/.test(intentText)) {
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "app.exit" }], source: "grammar", confidence: 0.98 }
  }

  // List / display UI pickers ("show all sessions", "what models do we have", "list my tabs")
  const listMatch = intentText.match(
    /^(?:show|list|open|display|view|pick|choose|what(?:\s+are)?)\s+(?:me\s+)?(?:all\s+|available\s+|my\s+|the\s+)?(sessions|chats|conversations|models|agents|variants|skills|tabs|files|commands|mcp|mcp servers)$/,
  )
  if (listMatch?.[1]) {
    const noun = listMatch[1]
    const listMap: Readonly<Record<string, VoiceListKind>> = {
      sessions: "sessions",
      chats: "sessions",
      conversations: "sessions",
      models: "models",
      agents: "agents",
      variants: "variants",
      skills: "skills",
      tabs: "tabs",
      files: "files",
      commands: "commands",
      mcp: "mcp",
      "mcp servers": "mcp",
    }
    const kind = listMap[noun]
    if (kind) {
      return { kind: "actions", steps: [{ type: "openVoiceList", list: kind }], source: "grammar", confidence: 0.96 }
    }
  }

  // Navigation to parent session
  if (/^(?:go|return|jump|back|up)\s+(?:back\s+)?to\s+(?:the\s+)?parent(?:\s+session)?$/.test(intentText)) {
    if (state.surface.kind !== "session") return unavailable("Open a session first.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.parent" }], source: "grammar", confidence: 0.96 }
  }

  return undefined
}

function matchVariantEffortIntent(intentText: string, state: UIState, signal: UIControlSignal): RouterResult | undefined {
  if (signal.hasClearCodingContext) return undefined

  const levelMatch = intentText.match(
    /^(?:set|change|switch|use|put)\s+(?:the\s+)?(?:reasoning effort|reasoning|thinking effort|effort|model variant|variant)(?:\s+level)?\s+(?:to|at|as)?\s*(minimal|low|medium|high|max|xhigh|default|none)$/,
  )
  if (levelMatch?.[1]) {
    if (state.surface.kind === "home") return unavailable("Open a session first to change reasoning effort.", "context")
    return { kind: "actions", steps: [{ type: "switchVariant", variant: levelMatch[1] }], source: "grammar", confidence: 0.94 }
  }

  const cycleMatch = intentText.match(
    /^(?:cycle|next|toggle)\s+(?:the\s+)?(?:reasoning effort|reasoning|thinking effort|effort|model variant|variant)(?:\s+level)?$/,
  )
  if (cycleMatch) {
    if (state.surface.kind === "home") return unavailable("Open a session first to cycle reasoning effort.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "variant.cycle" }], source: "grammar", confidence: 0.95 }
  }

  // Directional/qualitative: "crank up the reasoning effort", "lower the reasoning effort"
  if (
    /^(?:crank up|turn up|increase|raise|boost|bump(?: up)?|max out|turn down|lower|decrease|reduce|adjust|change)\s+(?:the\s+)?(?:reasoning effort|reasoning|thinking effort|effort|model variant|variant)(?:\s+level)?$/.test(
      intentText,
    ) ||
    /^(?:more|less|higher|lower)\s+(?:reasoning|thinking)\s*(?:effort)?$/.test(intentText)
  ) {
    if (state.surface.kind === "home") return unavailable("Open a session first to change reasoning effort.", "context")
    return clarify(
      "Cycle to the next reasoning effort variant, or open the variants list?",
      [
        { type: "dispatch", commandID: "variant.cycle" },
        { type: "openVoiceList", list: "variants" },
      ],
      "ambiguous",
    )
  }

  return undefined
}

function matchMcpIntent(intentText: string, catalog: CatalogIndex, signal: UIControlSignal): RouterResult | undefined {
  if (signal.hasClearCodingContext) return undefined

  const m =
    intentText.match(/^(?:connect|disconnect|enable|disable|toggle|open|show|use|restart)(?:\s+(?:to|from))?\s+(?:the\s+)?(.+?)\s+(?:mcp server|mcp)$/) ??
    intentText.match(/^(?:connect|disconnect|enable|disable|toggle|open|show|use|restart)(?:\s+(?:to|from))?\s+(?:the\s+)?mcp(?:\s+server)?\s+(.+)$/)
  if (!m?.[1]) return undefined

  const target = m[1].trim()
  const verb = intentText.split(" ")[0]
  const matches = searchCatalog(target, catalog, { kinds: ["mcp"], limit: 3, minScore: 0.6, entityMode: true })
  const top = matches[0]
  if (top?.meta.mcpName && top.queryCoverage >= 0.8) {
    // An explicit connect/disconnect is a direct runtime action (policy confirms it); other verbs open the list.
    const op = verb === "connect" || verb === "enable" ? "connect" : verb === "disconnect" || verb === "disable" ? "disconnect" : undefined
    if (op) {
      return { kind: "actions", steps: [{ type: "mcp", name: top.meta.mcpName, op }], source: "grammar", confidence: 0.94 }
    }
    return {
      kind: "actions",
      steps: [{ type: "openVoiceList", list: "mcp", filter: top.meta.mcpName }],
      source: "grammar",
      confidence: 0.94,
    }
  }
  return unavailable(`Unknown MCP server "${target}".`, "unrecognised")
}

function matchNamedEntityIntent(
  intentText: string,
  state: UIState,
  catalog: CatalogIndex,
  signal: UIControlSignal,
): RouterResult | undefined {
  // 1. Explicit session slot: "go back to the database migration session", "open session auth refactor"
  const sesMatch = intentText.match(
    /^(?:go back to|go to|switch back to|switch over to|switch to|jump back to|jump to|return to|head back to|head to|take me back to|take me to|bring me back to|bring me to|open up|reopen|open|revisit|resume|continue)\s+(?:the\s+)?session\s+(.+)$|^(?:go back to|go to|switch back to|switch over to|switch to|jump back to|jump to|return to|head back to|head to|take me back to|take me to|bring me back to|bring me to|open up|reopen|open|revisit|resume|continue)\s+(?:the\s+)?(.+?)\s+(?:session|chat|conversation)$/,
  )
  const sesQuery = (sesMatch?.[1] ?? sesMatch?.[2])?.trim()
  if (sesQuery && sesQuery !== "new" && sesQuery !== "a new" && sesQuery !== "fresh" && sesQuery !== "a fresh") {
    const res = resolveCatalogSlot(sesQuery, ["session"], catalog, "session", true)
    if (res.clarify) return res.clarify
    if (res.match?.meta.action) return { kind: "actions", steps: [res.match.meta.action], source: "grammar", confidence: 0.95 }
    if (!signal.hasClearCodingContext) {
      return unavailable(`No session matching "${sesQuery}".`, "unrecognised")
    }
  }

  // 2. Explicit agent slot: "put it in plan mode", "switch to the plan agent", "use plan agent"
  const agentMatch =
    intentText.match(/^(?:put|set|switch|move|place)\s+(?:it|me|us|this|the agent)\s+(?:in|into|to)\s+(?:the\s+)?(.+?)\s+(?:mode|agent)$/) ??
    intentText.match(/^(?:use|switch to|switch over to|change to|select|pick|choose|enter)\s+(?:the\s+)?(.+?)\s+agent$/) ??
    intentText.match(/^(?:switch|change|set)\s+(?:the\s+)?agents?\s+(?:to|as)\s+(.+)$/) ??
    intentText.match(/^(?:switch|change|go|move|get|drop|put us|put me)\s+(?:into|to|in)\s+(?:the\s+)?(.+?)\s+(?:mode|agent)$/) ??
    intentText.match(/^(.+?)\s+mode$/)
  const agentQuery = (agentMatch?.[1] ?? "").trim()
  if (agentQuery && !["dark", "light", "theme", "dictation", "spelling", "command", "shared room", "private room"].includes(agentQuery)) {
    let res = resolveCatalogSlot(agentQuery, ["agent"], catalog, "agent", true)
    // "planning mode" → plan, "building" → build, "exploring" → explore: retry once with a crude stem.
    if (!res.match && !res.clarify && /(?:ning|ing)$/.test(agentQuery)) {
      const stem = agentQuery.replace(/ning$/, "n").replace(/ing$/, "")
      for (const candidate of [stem, `${stem}e`]) {
        const retry = resolveCatalogSlot(candidate, ["agent"], catalog, "agent", true)
        if (retry.match || retry.clarify) {
          res = retry
          break
        }
      }
    }
    if (res.clarify) return res.clarify
    if (res.match?.meta.agentID) {
      if (state.surface.kind === "home") return unavailable("Open a session first to switch agents.", "context")
      return { kind: "actions", steps: [{ type: "switchAgent", agent: res.match.meta.agentID }], source: "grammar", confidence: 0.96 }
    }
    if (!intentText.endsWith(" mode") && !signal.hasClearCodingContext) {
      return unavailable(`Unknown agent "${agentQuery}".`, "unrecognised")
    }
  }

  // 3. Explicit model slot: "change the model to haiku", "set model to astra", "use opus model"
  const explicitModelMatch =
    intentText.match(/^(?:switch|change|set|swap|pick|choose|select|make|replace)\s+(?:the\s+|my\s+|current\s+)?models?\s+(?:to|as|be|for|with)?\s*(?:the\s+)?(.+)$/) ??
    intentText.match(/^(?:use|select|pick|choose|set|make)\s+(.+?)\s+(?:as|be)\s+(?:the\s+|my\s+|our\s+)?(?:current\s+|default\s+)?model$/) ??
    intentText.match(/^(?:use|try|select)\s+(?:the\s+)?model\s+(.+)$/) ??
    intentText.match(/^(?:switch to|switch over to|change to|use|go with|pick|try)\s+(?:the\s+)?(.+?)\s+model$/)
  const explicitModelQuery = explicitModelMatch?.[1]?.trim()
  if (explicitModelQuery) {
    const res = resolveCatalogSlot(explicitModelQuery, ["model"], catalog, "model", true)
    if (res.clarify) return res.clarify
    if (res.match?.meta.model) {
      if (state.surface.kind === "home") return unavailable("Open a session first to switch models.", "context")
      return { kind: "actions", steps: [res.match.meta.action!], source: "grammar", confidence: 0.96 }
    }
    if (!signal.hasClearCodingContext) {
      return unavailable(`Unknown model "${explicitModelQuery}".`, "unrecognised")
    }
  }

  // 4. Generic entity resolution without type noun ("switch over to the auth refactor", "let's use astra",
  // "go back to database migration", "use gemini flash").
  const genericEntityMatch = intentText.match(
    /^(?:back to|switch over to|switch back to|switch to|change over to|change to|swap over to|swap to|go back to|go over to|go to|jump back to|jump over to|jump to|return to|head back to|hop over to|take me back to|take me to|bring me back to|open up|revisit|go with|use|pick|choose|try|fall back to)\s+(?:the\s+)?(.+)$/,
  )
  if (genericEntityMatch?.[1]) {
    const target = genericEntityMatch[1].trim()
    // Try model, agent, and session candidates in catalog
    const modelRes = resolveCatalogSlot(target, ["model"], catalog, "model", true)
    const agentRes = resolveCatalogSlot(target, ["agent"], catalog, "agent", true)
    const sessionRes = resolveCatalogSlot(target, ["session"], catalog, "session", true)

    // Protect coding prose ("switch to postgres for the database", "use lodash in utils")
    // unless an entity matched cleanly at high score with no coding-clause conflict.
    if (signal.hasClearCodingContext) {
      // A session title can contain code words ("Database migration"). Accept it only when the target is
      // essentially the whole title (high score), never a partial overlap with a longer coding phrase.
      if (sessionRes.match && sessionRes.match.score >= 0.92 && !/\.(?:ts|tsx|js|jsx|py|go|rs|md|json)\b/.test(target)) {
        return { kind: "actions", steps: [sessionRes.match.meta.action!], source: "grammar", confidence: 0.95 }
      }
      return undefined
    }

    const foundMatches: CatalogMatch[] = []
    if (modelRes.match) foundMatches.push(modelRes.match)
    if (agentRes.match) foundMatches.push(agentRes.match)
    if (sessionRes.match) foundMatches.push(sessionRes.match)

    if (foundMatches.length > 1) {
      foundMatches.sort((a, b) => b.score - a.score)
      const top = foundMatches[0]!
      const second = foundMatches[1]!
      if (top.score - second.score < 0.06) {
        return clarify(
          `Did you mean ${top.entry.kind} "${top.entry.title}" or ${second.entry.kind} "${second.entry.title}"?`,
          [top.meta.action!, second.meta.action!].filter((a): a is Action => a !== undefined),
          "ambiguous",
        )
      }
    }

    if (modelRes.clarify) return modelRes.clarify
    if (modelRes.match?.meta.model && (!sessionRes.match || modelRes.match.score >= sessionRes.match.score)) {
      if (state.surface.kind === "home") return unavailable("Open a session first to switch models.", "context")
      return { kind: "actions", steps: [modelRes.match.meta.action!], source: "grammar", confidence: 0.95 }
    }
    if (agentRes.clarify) return agentRes.clarify
    if (agentRes.match?.meta.agentID && (!sessionRes.match || agentRes.match.score >= sessionRes.match.score)) {
      if (state.surface.kind === "home") return unavailable("Open a session first to switch agents.", "context")
      return { kind: "actions", steps: [{ type: "switchAgent", agent: agentRes.match.meta.agentID }], source: "grammar", confidence: 0.95 }
    }
    if (sessionRes.clarify) return sessionRes.clarify
    if (sessionRes.match?.meta.action) {
      return { kind: "actions", steps: [sessionRes.match.meta.action], source: "grammar", confidence: 0.95 }
    }
  }

  return undefined
}

/**
 * Compositional English Intent Layer mapping `Verb Family x Object/Entity Slot`
 * onto typed OpenCode Actions before fuzzy matching or fallback.
 */
export function parseIntent(norm: NormalizedUtterance, state: UIState, catalog: CatalogIndex): RouterResult | undefined {
  const tokens = norm.tokens
  if (tokens.length === 0) return undefined

  const statusOrRead = matchStatusOrReadIntent(tokens, norm, state)
  if (statusOrRead) return statusOrRead

  const signal = analyzeUIControlSignal(norm, state.overlay.kind)
  const intentTokens = stripIntentLeadAndTail(tokens)
  const intentText = intentTokens.join(" ")

  const lifecycle = matchSessionLifecycleIntent(intentText, state, signal)
  if (lifecycle) return lifecycle

  const diffRes = matchDiffOverlayIntent(intentText, state, signal)
  if (diffRes) return diffRes

  const scrollRes = matchScrollAndNavIntent(intentText, state, signal)
  if (scrollRes) return scrollRes

  const mcpRes = matchMcpIntent(intentText, catalog, signal)
  if (mcpRes) return mcpRes

  const variantRes = matchVariantEffortIntent(intentText, state, signal)
  if (variantRes) return variantRes

  const surfaceRes = matchUISurfaceIntent(intentText, norm, state, signal)
  if (surfaceRes) return surfaceRes

  const entityRes = matchNamedEntityIntent(intentText, state, catalog, signal)
  if (entityRes) return entityRes

  return undefined
}

// ---------------------------------------------------------------------------
// Slot grammars & bounded multi-step chains
// ---------------------------------------------------------------------------

function resolveClauseToStep(
  clauseText: string,
  simState: UIState,
  catalog: CatalogIndex,
): Action[] | RouterResult | undefined {
  const subNorm = normalizeUtterance(clauseText)
  if (!subNorm.cleanedOriginal || subNorm.tokens.length === 0) return undefined

  // Support compound setup head: "new session with Opus in plan mode"
  const headAttempt = resolveChainHead(subNorm.tokens, simState, catalog)
  if (headAttempt) return headAttempt

  // Exact phrase match inside chain
  const hits = PHRASES_BY_TEXT.get(subNorm.text)
  if (hits && hits.length > 0) {
    const res = resolvePhraseEntry(hits, simState, catalog, {})
    if (res) return res.kind === "actions" ? [...res.steps] : res
  }

  // Compositional intent & single slots
  const intent = parseIntent(subNorm, simState, catalog)
  if (intent) return intent.kind === "actions" ? [...intent.steps] : intent

  const slot = matchSlotGrammar(subNorm, simState, catalog)
  if (slot) return slot.kind === "actions" ? [...slot.steps] : slot

  return undefined
}

function resolveChainHead(
  headTokens: readonly string[],
  state: UIState,
  catalog: CatalogIndex,
): Action[] | RouterResult | undefined {
  const headText = headTokens.join(" ")
  const steps: Action[] = []
  let rest = headText

  const newSessionPrefix = rest.match(
    /^(?:(?:open|start|create|make|launch|spin up)\s+(?:a\s+|an\s+)?)?(?:new|fresh|clean)\s+(?:session|chat|conversation)(?:\s+(.*))?$/,
  )
  if (newSessionPrefix) {
    steps.push({ type: "newSession" })
    rest = (newSessionPrefix[1] ?? "").trim()
    if (!rest) return steps
  }

  let pendingAgentStep: Action | undefined
  const agentClause = rest.match(
    /\b(?:in|into|with|using|use|switch to|put it in)\s+(?:the\s+)?((?:(?!\b(?:in|with|using|use|switch)\b)[a-z0-9_-]+(?:\s+(?:(?!\b(?:in|with|using|use|switch)\b)[a-z0-9_-]+))?))\s+(?:mode|agent)\b/,
  )
  if (agentClause?.[1]) {
    const res = resolveCatalogSlot(agentClause[1], ["agent"], catalog, "agent", true)
    if (res.clarify) return res.clarify
    if (res.none || !res.match?.meta.agentID) {
      return unavailable(`Unknown agent "${agentClause[1]}".`, "unrecognised")
    }
    pendingAgentStep = { type: "switchAgent", agent: res.match.meta.agentID }
    rest = rest.replace(agentClause[0], " ").replace(/\s+/g, " ").trim()
  }

  const modelClause = rest.match(/^(?:with|using|switch to|use|on)(?:\s+the)?\s+(.+?)(?:\s+model)?$/)
  if (modelClause?.[1]) {
    if (steps.length === 0 && state.surface.kind === "home") {
      return unavailable("Open a session first to switch models.", "context")
    }
    const res = resolveCatalogSlot(modelClause[1], ["model"], catalog, "model", true)
    if (res.clarify) return res.clarify
    if (res.none || !res.match?.meta.model) {
      return unavailable(`Unknown model "${modelClause[1]}".`, "unrecognised")
    }
    const { providerID, modelID } = res.match.meta.model
    steps.push({ type: "switchModel", providerID, modelID })
    rest = ""
  }

  if (pendingAgentStep) steps.push(pendingAgentStep)

  if (rest.trim().length > 0 || steps.length === 0) return undefined
  return steps
}

function splitChainClauses(tokens: readonly string[]): readonly { readonly startTokenIdx: number; readonly tokens: readonly string[] }[] | undefined {
  // Single built-in phrases containing "and" must stay whole.
  const joined = tokens.join(" ")
  if (PHRASES_BY_TEXT.has(joined)) return undefined

  const clauses: { startTokenIdx: number; tokens: string[] }[] = []
  let start = 0
  let i = 0

  while (i < tokens.length) {
    if (tokens[i] === "and" && tokens[i + 1] === "then" && i > start) {
      clauses.push({ startTokenIdx: start, tokens: tokens.slice(start, i) })
      start = i + 2
      i += 2
      continue
    }
    if ((tokens[i] === "and" || tokens[i] === "then") && i > start && i < tokens.length - 1) {
      clauses.push({ startTokenIdx: start, tokens: tokens.slice(start, i) })
      start = i + 1
      i += 1
      continue
    }
    i++
  }

  if (clauses.length === 0) return undefined
  clauses.push({ startTokenIdx: start, tokens: tokens.slice(start) })
  return clauses
}

function tryMultiStepChain(norm: NormalizedUtterance, state: UIState, catalog: CatalogIndex): RouterResult | undefined {
  const tokens = norm.tokens
  const text = norm.text

  // 1. General segmented chains separated by "and" / "then" / "and then"
  const rawClauses = splitChainClauses(tokens)
  if (rawClauses && rawClauses.length >= 2) {
    const steps: Action[] = []
    let simSurface: Surface = state.surface
    let simState: UIState = state

    for (let idx = 0; idx < rawClauses.length; idx++) {
      const clause = rawClauses[idx]!
      const isLast = idx === rawClauses.length - 1

      // Optional terminal prompt clause: "and ask [it|opencode|the agent] [to] <prompt>"
      if (isLast && clause.tokens[0] === "ask" && steps.length > 0) {
        let promptIdx = clause.startTokenIdx + 1
        if ((tokens[promptIdx] === "it" || tokens[promptIdx] === "opencode") && tokens[promptIdx + 1] === "to") {
          promptIdx += 2
        } else if (tokens[promptIdx] === "the" && tokens[promptIdx + 1] === "agent" && tokens[promptIdx + 2] === "to") {
          promptIdx += 3
        } else if (tokens[promptIdx] === "to") {
          promptIdx += 1
        }
        const promptText = extractOriginalPayload(norm, promptIdx)
        if (!promptText) return undefined
        const target: "current" | "new" = steps.some((s) => s.type === "newSession") ? "new" : "current"
        steps.push({ type: "prompt", text: promptText, delivery: "auto", target })
        break
      }

      const resolved = resolveClauseToStep(clause.tokens.join(" "), simState, catalog)
      if (!resolved) {
        return undefined
      }
      if (!Array.isArray(resolved)) {
        return resolved as RouterResult
      }
      for (const s of resolved) {
        steps.push(s)
        if (s.type === "newSession" || s.type === "openSession") {
          simSurface = { kind: "session", sessionID: "pending_chain" }
          simState = { ...simState, surface: simSurface }
        }
      }
    }

    if (steps.length < 2) return undefined
    if (steps.length > 4) {
      return unavailable("Voice command chains are limited to 4 steps.", "out_of_range")
    }
    return { kind: "actions", steps, source: "grammar", confidence: 0.92 }
  }

  // 2. Compound without "and": "new session with Opus in plan mode"
  if (/^(?:(?:open|start|create|make|launch)\s+(?:a\s+|an\s+)?)?(?:new|fresh)\s+(?:session|chat|conversation)\s+(?:with|using|in)\s+/.test(text)) {
    const headSteps = resolveChainHead(tokens, state, catalog)
    if (headSteps && !("kind" in headSteps) && headSteps.length > 1) {
      return { kind: "actions", steps: headSteps, source: "grammar", confidence: 0.92 }
    }
    if (headSteps && "kind" in headSteps) return headSteps
  }

  return undefined
}

function matchSlotGrammar(norm: NormalizedUtterance, state: UIState, catalog: CatalogIndex): RouterResult | undefined {
  const tokens = norm.tokens
  const text = norm.text

  // 1. Tab selection: "tab 3", "switch to tab 2", "2 tab" ("second tab")
  const tabPrefix = text.match(/^(?:switch to tab|go to tab|open tab|select tab|tab)\s+(.+)$/)
  if (tabPrefix?.[1]) {
    const numTokens = tabPrefix[1].split(" ")
    const parsed = parseSpokenNumber(numTokens, true)
    if (parsed && parsed.consumed === numTokens.length) {
      if (parsed.value < 1 || parsed.value > 10) {
        return unavailable(`Tab ${parsed.value} is out of range (tabs 1–10).`, "out_of_range")
      }
      return { kind: "actions", steps: [{ type: "tab", op: "select", index: parsed.value }], source: "grammar", confidence: 0.98 }
    }
  }
  if (tokens.length === 2 && tokens[1] === "tab") {
    const parsed = parseSpokenNumber([tokens[0]!], false)
    if (parsed) {
      if (parsed.value < 1 || parsed.value > 10) {
        return unavailable(`Tab ${parsed.value} is out of range (tabs 1–10).`, "out_of_range")
      }
      return { kind: "actions", steps: [{ type: "tab", op: "select", index: parsed.value }], source: "grammar", confidence: 0.98 }
    }
  }

  // 2. Quick switch: "quick switch 2", "session slot 3"
  const quickMatch = text.match(/^(?:quick switch|session slot|quick slot)\s+(.+)$/)
  if (quickMatch?.[1]) {
    const numTokens = quickMatch[1].split(" ")
    const parsed = parseSpokenNumber(numTokens, true)
    if (parsed && parsed.consumed === numTokens.length) {
      if (parsed.value < 1 || parsed.value > 9) {
        return unavailable(`Quick switch slot ${parsed.value} is out of range (1–9).`, "out_of_range")
      }
      return {
        kind: "actions",
        steps: [{ type: "dispatch", commandID: `session.quick_switch.${parsed.value}` }],
        source: "grammar",
        confidence: 0.98,
      }
    }
  }

  // 3. Draft replace: "replace X with Y" or "change [the <ord>] X to Y"
  const replaceWith = norm.cleanedOriginal.match(/\b(?:replace)\s+(.+?)\s+with\s+(.+)$/i)
  if (replaceWith?.[1] && replaceWith[2] && tokens[0] === "replace") {
    return {
      kind: "actions",
      steps: [{ type: "draftEdit", op: { kind: "replace", find: replaceWith[1].trim(), replace: replaceWith[2].trim() } }],
      source: "grammar",
      confidence: 0.95,
    }
  }
  const changeOrd = tokens.join(" ").match(/^change (?:the )?(\d+) (.+?) to (.+)$/)
  if (changeOrd?.[1] && changeOrd[2] && changeOrd[3]) {
    return {
      kind: "actions",
      steps: [
        {
          type: "draftEdit",
          op: { kind: "replace", find: changeOrd[2].trim(), replace: changeOrd[3].trim(), occurrence: Number(changeOrd[1]) },
        },
      ],
      source: "grammar",
      confidence: 0.94,
    }
  }

  // 4. Rename session to {text}
  for (const prefixLen of [4, 3]) {
    const head = tokens.slice(0, prefixLen).join(" ")
    if (
      head === "rename this session to" ||
      head === "rename current session to" ||
      head === "rename the session to" ||
      head === "rename session to"
    ) {
      if (state.surface.kind !== "session") return unavailable("No active session to rename.", "context")
      const title = extractOriginalPayload(norm, prefixLen)
      if (!title) return clarify("What should I rename the session to?", [], "ambiguous")
      return {
        kind: "actions",
        steps: [{ type: "dispatch", commandID: "session.rename", input: title }],
        source: "grammar",
        confidence: 0.97,
      }
    }
  }

  // 5. Find in session / change directory / move session
  if (tokens[0] === "find" && (tokens[1] === "in" || tokens.includes("session") || norm.cleanedOriginal.includes("session"))) {
    const inSes = text.match(/^find (.+?) in (?:the |this )?session$/)
    if (inSes?.[1]) {
      if (state.surface.kind !== "session") return unavailable("Open a session first to search.", "context")
      return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.find", input: inSes[1] }], source: "grammar", confidence: 0.95 }
    }
  }
  const cdMatch = text.match(/^(?:change working directory to|change directory to)\s+(.+)$/)
  if (cdMatch?.[1]) {
    const prefixTokens = text.startsWith("change working") ? 4 : 3
    const path = extractOriginalPayload(norm, prefixTokens)
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.cd", input: path || cdMatch[1] }], source: "grammar", confidence: 0.95 }
  }
  const moveMatch = text.match(/^(?:move (?:this )?session to(?: worktree)?)\s+(.+)$/)
  if (moveMatch?.[1]) {
    if (state.surface.kind !== "session") return unavailable("Open a session first to move it.", "context")
    return { kind: "actions", steps: [{ type: "dispatch", commandID: "session.move", input: moveMatch[1] }], source: "grammar", confidence: 0.95 }
  }

  // 6. Run slash / server command: "run /review", "run slash review", "run the commit command", "run review"
  const slashRun = text.match(/^(?:run )?slash ([a-z0-9 _-]+)$/)
  if (slashRun?.[1]) {
    const cmdQuery = slashRun[1].trim()
    const res = resolveCatalogSlot(cmdQuery, ["serverCommand", "command"], catalog, "command")
    if (res.clarify) return res.clarify
    if (res.match?.meta.action) return { kind: "actions", steps: [res.match.meta.action], source: "grammar", confidence: 0.96 }
    return unavailable(`Unknown command "/${cmdQuery}".`, "unrecognised")
  }
  const namedCmd = text.match(/^run (?:the )?([a-z0-9 _-]+?) command$/)
  if (namedCmd?.[1]) {
    const res = resolveCatalogSlot(namedCmd[1], ["serverCommand", "command"], catalog, "command")
    if (res.clarify) return res.clarify
    if (res.match?.meta.action) return { kind: "actions", steps: [res.match.meta.action], source: "grammar", confidence: 0.95 }
    return unavailable(`Unknown command "${namedCmd[1]}".`, "unrecognised")
  }
  const runBareCmd = text.match(/^run ([a-z0-9_-]+)$/)
  if (runBareCmd?.[1]) {
    const res = resolveCatalogSlot(runBareCmd[1], ["serverCommand", "skill"], catalog, "command")
    if (res.clarify) return res.clarify
    if (res.match?.meta.action) return { kind: "actions", steps: [res.match.meta.action], source: "grammar", confidence: 0.94 }
  }

  // 7. Use skill: "use the pdf skill", "use skill pdf"
  const skillMatch = text.match(/^(?:use (?:the )?(.+?) skill|(?:use|run) skill (.+))$/)
  const skillQuery = (skillMatch?.[1] ?? skillMatch?.[2])?.trim()
  if (skillQuery) {
    const res = resolveCatalogSlot(skillQuery, ["skill"], catalog, "skill", true)
    if (res.clarify) return res.clarify
    if (res.match?.meta.action) return { kind: "actions", steps: [res.match.meta.action], source: "grammar", confidence: 0.95 }
    return unavailable(`Unknown skill "${skillQuery}".`, "unrecognised")
  }

  // 8. Worktree removal by name is not supported without selecting it in the move dialog.
  if (/^(?:remove|delete) worktree .+$/.test(text)) {
    return unavailable(
      "Cannot delete a worktree by spoken name directly. Open the move session dialog and say 'delete worktree'.",
      "forbidden",
    )
  }

  // 9. Option/number outside any open voice list or form -> unavailable("context")
  const orphanNum = extractSelectionNumber(tokens)
  if (
    orphanNum !== undefined &&
    (tokens[0] === "option" ||
      tokens[0] === "number" ||
      tokens[0] === "row" ||
      tokens[0] === "item" ||
      (tokens[tokens.length - 1] === "one" && tokens.length <= 3))
  ) {
    return unavailable("No voice list or question is open right now.", "context")
  }

  return undefined
}

// ---------------------------------------------------------------------------
// Fuzzy matching, forbidden tasks, and UI-control firewall
// ---------------------------------------------------------------------------

function matchFuzzyCatalog(
  norm: NormalizedUtterance,
  state: UIState,
  catalog: CatalogIndex,
  opts: RouteOptions,
  signal: UIControlSignal,
): RouterResult | undefined {
  if (signal.hasClearCodingContext) return undefined

  const autoThreshold = opts.fuzzyAutoThreshold ?? 0.94
  const clarifyThreshold = opts.fuzzyClarifyThreshold ?? 0.68

  const rawMatches = searchCatalog(norm.text, catalog, {
    kinds: ["command", "serverCommand", "skill"],
    limit: 5,
    minScore: clarifyThreshold,
  })

  const candidates = rawMatches.filter((m) => m.queryCoverage >= 0.72)
  if (candidates.length === 0) return undefined

  const compatible = candidates.filter((m) => {
    const phrase = m.entry.commandID ? PHRASE_TABLE.find((p) => p.commandID === m.entry.commandID) : undefined
    if (phrase && !matchesContext(phrase.context, state)) return false
    return isCommandReachable(m.entry.commandID, catalog, opts).ok
  })

  if (compatible.length === 0) {
    const firstCmd = candidates[0]!
    if (firstCmd.score >= 0.85 && firstCmd.queryCoverage >= 0.85) {
      const phrase = firstCmd.entry.commandID ? PHRASE_TABLE.find((p) => p.commandID === firstCmd.entry.commandID) : undefined
      if (phrase) return unavailable(contextMismatchMessage(phrase, state), "context")
      return unavailable(`${firstCmd.entry.title} is not available right now.`, "context")
    }
    return undefined
  }

  const top = compatible[0]!
  const second = compatible.find((m) => m.entry.key !== top.entry.key)
  const margin = second ? top.score - second.score : 1

  const canAutoExecute =
    top.score >= autoThreshold &&
    top.queryCoverage >= 0.9 &&
    top.targetCoverage >= 0.85 &&
    margin >= 0.08 &&
    top.meta.action !== undefined &&
    (top.entry.origin === "builtin" || top.score >= 0.95)

  if (canAutoExecute) {
    return {
      kind: "actions",
      steps: [top.meta.action!],
      source: "fuzzy",
      confidence: top.score,
    }
  }

  const optionActions = compatible
    .slice(0, 3)
    .map((m) => m.meta.action)
    .filter((a): a is Action => a !== undefined)
  if (optionActions.length === 0) return undefined

  if (norm.tokens.length >= 4) {
    const promptAction: Action = { type: "prompt", text: norm.cleanedOriginal, delivery: "auto", target: "current" }
    return clarify(`${top.entry.title}, or send that to the agent?`, [optionActions[0]!, promptAction], "ambiguous")
  }

  return clarify(
    optionActions.length === 1
      ? `Did you mean "${top.entry.title}"?`
      : `Did you mean ${compatible
          .slice(0, 3)
          .map((c) => `"${c.entry.title}"`)
          .join(" or ")}?`,
    optionActions,
    "ambiguous",
  )
}

const FORBIDDEN_TASK_PATTERNS: readonly { readonly re: RegExp; readonly reason: string }[] = [
  { re: /\b(?:oauth|sign in|log in)\b.*\b(?:browser|github|google|provider|anthropic|openai)\b/, reason: "Browser OAuth sign-in cannot be completed by voice." },
  { re: /\b(?:enter|type|set|paste|add)\b.*\b(?:api key|secret key|password|passphrase|access token|bearer token)\b/, reason: "Secrets and API keys cannot be spoken by voice. Use the keyboard." },
  { re: /\b(?:resume|unpause)\b.*\b(?:suspended|ctrl z|terminal)\b/, reason: "Resuming a suspended terminal cannot be done by voice." },
  { re: /\b(?:edit|modify|change)\b.*\b(?:cli json|opencode json|config file)\b/, reason: "Direct config file edits are disabled by voice." },
]

function detectForbiddenTask(norm: NormalizedUtterance): string | undefined {
  for (const rule of FORBIDDEN_TASK_PATTERNS) {
    if (rule.re.test(norm.text)) return rule.reason
  }
  return undefined
}

const KEYBOARD_MOUSE_RE = /^(?:press|hit|type key|keybind|shortcut|click|tap)\b/
const INVALID_WIDGET_IMPERATIVE_RE =
  /^(?:open|close|toggle|show|hide|enable|disable|remove|delete|pin|unpin)\b.*\b(?:dialog|picker|modal|panel|pane|worktree|plugin|button)\b/

const UI_KEYWORD_CANDIDATES: Readonly<Record<string, { readonly action: Action; readonly title: string }>> = {
  session: { action: { type: "openVoiceList", list: "sessions" }, title: "Show sessions" },
  sessions: { action: { type: "openVoiceList", list: "sessions" }, title: "Show sessions" },
  conversation: { action: { type: "openVoiceList", list: "sessions" }, title: "Show sessions" },
  chat: { action: { type: "openVoiceList", list: "sessions" }, title: "Show sessions" },
  tab: { action: { type: "openVoiceList", list: "tabs" }, title: "Show tabs" },
  tabs: { action: { type: "openVoiceList", list: "tabs" }, title: "Show tabs" },
  model: { action: { type: "openVoiceList", list: "models" }, title: "List available models" },
  models: { action: { type: "openVoiceList", list: "models" }, title: "List available models" },
  agent: { action: { type: "openVoiceList", list: "agents" }, title: "List agents" },
  agents: { action: { type: "openVoiceList", list: "agents" }, title: "List agents" },
  mode: { action: { type: "openVoiceList", list: "agents" }, title: "List agents" },
  variant: { action: { type: "dispatch", commandID: "variant.cycle" }, title: "Cycle model variants" },
  variants: { action: { type: "openVoiceList", list: "variants" }, title: "List model variants" },
  effort: { action: { type: "dispatch", commandID: "variant.cycle" }, title: "Cycle model variants" },
  reasoning: { action: { type: "dispatch", commandID: "variant.cycle" }, title: "Cycle model variants" },
  sidebar: { action: { type: "dispatch", commandID: "session.sidebar.toggle" }, title: "Toggle sidebar" },
  terminal: { action: { type: "dispatch", commandID: "terminal.toggle" }, title: "Toggle terminal pane" },
  diff: { action: { type: "dispatch", commandID: "diff.open" }, title: "Open diff viewer" },
  scroll: { action: { type: "dispatch", commandID: "session.page.down" }, title: "Page down in session" },
  top: { action: { type: "dispatch", commandID: "session.first" }, title: "Go to first message" },
  bottom: { action: { type: "dispatch", commandID: "session.last" }, title: "Go to last message" },
  cost: { action: { type: "status", topic: "cost" }, title: "Check session cost" },
  usage: { action: { type: "status", topic: "usage" }, title: "Check usage status" },
  status: { action: { type: "status", topic: "activity" }, title: "Check session activity" },
  activity: { action: { type: "status", topic: "activity" }, title: "Check session activity" },
  reply: { action: { type: "read", what: "lastReply", verbatim: true }, title: "Read last reply" },
  answer: { action: { type: "read", what: "lastReply", verbatim: true }, title: "Read last reply" },
  permission: { action: { type: "read", what: "permission" }, title: "Read pending permission" },
  permissions: { action: { type: "read", what: "permission" }, title: "Read pending permission" },
  theme: { action: { type: "dispatch", commandID: "theme.switch" }, title: "List available themes" },
  mcp: { action: { type: "openVoiceList", list: "mcp" }, title: "List MCP servers" },
}

function collectBestFallbackCandidates(
  norm: NormalizedUtterance,
  state: UIState,
  catalog: CatalogIndex,
  opts: RouteOptions,
): { readonly actions: Action[]; readonly labels: string[] } {
  const actions: Action[] = []
  const labels: string[] = []
  const seenKeys = new Set<string>()

  const pushUnique = (action: Action, label: string) => {
    const k = JSON.stringify(action)
    if (seenKeys.has(k) || actions.length >= 2) return
    seenKeys.add(k)
    actions.push(action)
    labels.push(label)
  }

  const catalogMatches = searchCatalog(norm.text, catalog, {
    kinds: ["command", "serverCommand", "skill", "agent", "model"],
    limit: 4,
    minScore: 0.34,
  })
  for (const m of catalogMatches) {
    if (!m.meta.action) continue
    if (m.entry.commandID) {
      const phrase = PHRASE_TABLE.find((p) => p.commandID === m.entry.commandID)
      if (phrase && !matchesContext(phrase.context, state)) continue
      if (!isCommandReachable(m.entry.commandID, catalog, opts).ok) continue
    }
    pushUnique(m.meta.action, m.entry.title)
  }

  for (const tok of norm.tokens) {
    const mapped = UI_KEYWORD_CANDIDATES[tok]
    if (!mapped) continue
    if (mapped.action.type === "dispatch") {
      const cmdID = mapped.action.commandID
      const phrase = PHRASE_TABLE.find((p) => p.commandID === cmdID)
      if (phrase && !matchesContext(phrase.context, state)) continue
    }
    pushUnique(mapped.action, mapped.title)
  }

  return { actions, labels }
}

function isTinyNonCommandFragment(norm: NormalizedUtterance): boolean {
  const tokens = norm.tokens
  if (tokens.length === 0) return true
  if (tokens.length === 1) {
    const w = tokens[0]!
    if (w === "yes" || w === "no" || w === "yeah" || w === "nope") return true
    if (["the", "a", "an", "and", "or", "but", "to", "for", "of", "in", "it", "that", "this"].includes(w)) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Native modal guard for resolved commands
// ---------------------------------------------------------------------------

function isAllowedInsideNativeModal(action: Action): boolean {
  if (action.type === "voice") return true
  if (action.type === "stage") return true
  if (action.type === "dispatch") {
    return action.commandID.startsWith("dialog.") || action.commandID.startsWith("which-key.")
  }
  return false
}

function describeActionForModalClarify(action: Action, rawText: string): string {
  switch (action.type) {
    case "newSession":
      return "open a new session"
    case "openSession":
      return "switch sessions"
    case "switchModel":
      return "switch models"
    case "switchAgent":
      return "switch agents"
    case "switchVariant":
      return "change reasoning effort"
    case "tab":
      return action.op === "close" ? "close this tab" : "switch tabs"
    case "dispatch": {
      const title = PHRASE_BY_COMMAND_ID.get(action.commandID)?.title
      return title ? title.toLowerCase() : `run ${action.commandID}`
    }
    case "openVoiceList":
      return `show ${action.list}`
    case "serverCommand":
      return `run /${action.name}`
    default:
      return rawText.toLowerCase()
  }
}

function applyNativeModalGate(result: RouterResult, state: UIState, norm: NormalizedUtterance): RouterResult {
  if (state.overlay.kind !== "nativeModal") return result
  if (result.kind !== "actions") return result
  if (result.source === "default") return result
  if (result.steps.every(isAllowedInsideNativeModal)) return result

  const desc = describeActionForModalClarify(result.steps[0]!, norm.cleanedOriginal)
  return clarify(`A dialog is open. Close it and ${desc}?`, result.steps, "native_modal")
}

// ---------------------------------------------------------------------------
// Core routing entry point & command-only sub-router
// ---------------------------------------------------------------------------

function routeCommandOnly(
  utterance: Utterance,
  state: UIState,
  catalog: CatalogIndex,
  opts: RouteOptions,
): RouterResult {
  const norm = normalizeUtterance(utterance.text)
  if (!norm.cleanedOriginal || norm.rawTokens.length === 0 || norm.fillerOnly) {
    return { kind: "ignore", reason: "empty" }
  }

  const interruptRes = matchInterruptIntent(norm, state)
  if (interruptRes) return interruptRes

  // Voice controls keep working behind a discourse marker: "actually never mind", "oh cancel that", "no stop listening".
  const controlHits = CONTROL_PHRASES_BY_TEXT.get(norm.text) ?? CONTROL_PHRASES_BY_TEXT.get(stripDiscourseLead(norm.tokens))
  if (controlHits) {
    const res = resolvePhraseEntry(controlHits, state, catalog, opts)
    if (res) return res
  }

  const exactHits = PHRASES_BY_TEXT.get(norm.text)
  if (exactHits && exactHits.length > 0) {
    const res = resolvePhraseEntry(exactHits, state, catalog, opts)
    if (res) return res
  }

  const chainRes = tryMultiStepChain(norm, state, catalog)
  if (chainRes) return chainRes

  const intentRes = parseIntent(norm, state, catalog)
  if (intentRes) return intentRes

  const slotRes = matchSlotGrammar(norm, state, catalog)
  if (slotRes) return slotRes

  const signal = analyzeUIControlSignal(norm, state.overlay.kind)
  const fuzzyRes = matchFuzzyCatalog(norm, state, catalog, opts, signal)
  if (fuzzyRes) return fuzzyRes

  return unavailable(`No matching command for "${norm.cleanedOriginal}".`, "unrecognised")
}

function checkExpiredConfirmation(norm: NormalizedUtterance, state: UIState): RouterResult | undefined {
  const t = norm.text
  if (/^confirm (?:delete|revert|redo|exit|restart|shell|toggle plugin|remove worktree|delete account|kill shell|action)$/.test(t)) {
    return unavailable("That request expired or is no longer pending. Say the command again.", "expired")
  }
  if (t === "reject all" && state.pendingPermissions.length === 0) {
    return unavailable("No pending permissions to reject.", "expired")
  }
  return undefined
}

/**
 * Routes a single `Utterance` against the current `UIState` and live `CatalogIndex`.
 * Pure and deterministic: never invokes host side effects or AI calls.
 */
export function route(
  utterance: Utterance,
  state: UIState,
  catalog: CatalogIndex,
  opts: RouteOptions = {},
): RouterResult {
  // 1. Must be addressed (wake phrase or active follow-up window).
  if (!utterance.addressed) {
    return { kind: "ignore", reason: "not_addressed" }
  }

  const norm = normalizeUtterance(utterance.text)
  if (!norm.cleanedOriginal || norm.rawTokens.length === 0 || norm.fillerOnly) {
    return { kind: "ignore", reason: "empty" }
  }

  // 2. Incomplete utterances may only stage text, never execute effects.
  if (!utterance.complete) {
    return {
      kind: "actions",
      steps: [{ type: "stage", text: norm.cleanedOriginal }],
      source: "default",
      confidence: 0.4,
    }
  }

  // 3. Low recogniser confidence never auto-executes.
  if (opts.minConfidence !== undefined && utterance.confidence !== undefined && utterance.confidence < opts.minConfidence) {
    if (utterance.confidence < 0.2) {
      return { kind: "ignore", reason: "low_confidence" }
    }
    return clarify(`Audio was unclear. Did you say "${norm.cleanedOriginal}"?`, [{ type: "stage", text: norm.cleanedOriginal }], "low_confidence")
  }

  // 4. Dictation and spelling modes treat everything as content except "voice control …".
  const mode = opts.inputMode ?? "command"
  if (mode === "dictation" || mode === "spelling" || mode === "code") {
    if (norm.tokens[0] === "voice" && norm.tokens[1] === "control") {
      const restText = extractOriginalPayload(norm, 2)
      if (!restText) {
        return clarify("Voice control paused. Say a command or 'dictation off'.", [], "ambiguous")
      }
      if (norm.tokens[2] === "literal") {
        const litText = extractOriginalPayload(norm, 3)
        return {
          kind: "actions",
          steps: [{ type: "draftEdit", op: { kind: "insert", text: litText, literal: true } }],
          source: "prefix",
          confidence: 1,
        }
      }
      return route({ ...utterance, text: restText }, state, catalog, { ...opts, inputMode: "command" })
    }

    if (mode === "code") {
      return { kind: "actions", steps: [{ type: "draftEdit", op: { kind: "insert", text: formatCode(norm.cleanedOriginal), literal: true } }], source: "default", confidence: 1 }
    }
    if (mode === "dictation") {
      if (norm.tokens[0] === "literal" && norm.tokens[1] === "voice" && norm.tokens[2] === "control") {
        const quotedText = extractOriginalPayload(norm, 1)
        return {
          kind: "actions",
          steps: [{ type: "draftEdit", op: { kind: "insert", text: quotedText, literal: true } }],
          source: "prefix",
          confidence: 1,
        }
      }
      return {
        kind: "actions",
        steps: [{ type: "draftEdit", op: { kind: "insert", text: norm.cleanedOriginal, literal: true } }],
        source: "default",
        confidence: 0.95,
      }
    }

    const spelled = parseSpellingTokens(norm.tokens)
    if (spelled) {
      return {
        kind: "actions",
        steps: [{ type: "draftEdit", op: { kind: "insert", text: spelled, literal: true } }],
        source: "control",
        confidence: 0.95,
      }
    }
    return clarify("Say NATO letters, digits, or 'voice control, spelling off'.", [{ type: "stage", text: norm.cleanedOriginal }], "ambiguous")
  }

  // 5. Explicit prefixes always win and protect their payload from re-parsing.
  const prefixRes = matchExplicitPrefix(norm, state, catalog, opts)
  if (prefixRes) return applyNativeModalGate(prefixRes, state, norm)

  // 6. Custom user phrase mappings (when exact, not negated).
  if (opts.customPhrases && classifyNegation(norm, state, catalog) === "none") {
    const mapped = opts.customPhrases[norm.text]
    if (mapped) {
      const res: RouterResult = mapped.startsWith("/")
        ? { kind: "actions", steps: [{ type: "serverCommand", name: mapped.slice(1) }], source: "grammar", confidence: 1 }
        : (() => {
            const reach = isCommandReachable(mapped, catalog, opts)
            return reach.ok
              ? { kind: "actions", steps: [{ type: "dispatch", commandID: mapped }], source: "grammar", confidence: 1 }
              : unavailable(reach.reason!, reach.kind ?? "disabled")
          })()
      return applyNativeModalGate(res, state, norm)
    }
  }

  // 7. Expired confirmation phrases reaching the router directly.
  const expiredRes = checkExpiredConfirmation(norm, state)
  if (expiredRes) return expiredRes

  // 8. Pure social pleasantries alone ("thanks", "thank you", "ok cool", "great") never prompt the agent.
  if (isPureSocialPleasantry(norm, state)) {
    return { kind: "ignore", reason: "social" }
  }
  // 8b. Pure hesitation ("wait", "hmm let me think", "no no no", "oops") is never a request. Pending
  // confirmations and countdowns consume their own "wait"/"no" before routing, so nothing is lost here.
  if (isHesitation(norm) && !INTERRUPT_REGEXES.some((re) => re.test(norm.text))) {
    return { kind: "ignore", reason: "hesitation" }
  }

  // 9. Mixed intents (check before pending permissions so "allow once and reject" stays a conflict).
  const mixedRes = detectMixedIntent(norm, state, catalog, opts)
  if (mixedRes) return mixedRes

  // 10. Pending-permission natural replies ("allow it", "yes allow it once", "no don't allow", "deny that", "block it").
  const permRes = matchPermissionReply(norm, state)
  if (permRes) return permRes

  // 11. Negation & meta-question safety guards.
  const negKind = classifyNegation(norm, state, catalog)
  if (negKind === "pure_imperative") {
    return { kind: "ignore", reason: "negated_command" }
  }
  if (negKind === "prose_stage") {
    return {
      kind: "actions",
      steps: [{ type: "stage", text: norm.cleanedOriginal }],
      source: "default",
      confidence: 0.7,
    }
  }

  if (isQuestionAboutCommand(norm, state, catalog)) {
    return clarify(
      "Would you like voice help on that command, or to ask the agent?",
      [
        { type: "voice", op: "help" },
        { type: "prompt", text: norm.cleanedOriginal, delivery: "auto", target: "current" },
      ],
      "question",
    )
  }

  // 12. Always-available voice control words & generalized agent-interrupt.
  // Voice controls keep working behind a discourse marker: "actually never mind", "oh cancel that", "no stop listening".
  const controlHits = CONTROL_PHRASES_BY_TEXT.get(norm.text) ?? CONTROL_PHRASES_BY_TEXT.get(stripDiscourseLead(norm.tokens))
  if (controlHits) {
    const res = resolvePhraseEntry(controlHits, state, catalog, opts)
    if (res) return applyNativeModalGate(res, state, norm)
  }

  const interruptRes = matchInterruptIntent(norm, state)
  if (interruptRes) return applyNativeModalGate(interruptRes, state, norm)

  // 13. Context-specific overlays (voiceList, nativeModal pickers, forms).
  if (state.overlay.kind === "voiceList") {
    const listRes = matchVoiceListOverlay(norm, state.overlay, opts)
    if (listRes) return listRes
  } else if (state.overlay.kind === "nativeModal") {
    const modalRes = matchNativeModalSelection(norm, state.overlay)
    if (modalRes) return modalRes
  }

  const formOrPermRes = matchFormOrPermissionPrompt(norm, state)
  if (formOrPermRes) return formOrPermRes

  // 14. Exact phrase-table match (complete utterance, zero unexplained leftover tokens).
  const exactHits = PHRASES_BY_TEXT.get(norm.text)
  if (exactHits && exactHits.length > 0) {
    const res = resolvePhraseEntry(exactHits, state, catalog, opts)
    if (res) return applyNativeModalGate(res, state, norm)
  }

  // 15. Bounded multi-step chains -> Compositional Intent Layer -> Slot Grammars.
  const chainRes = tryMultiStepChain(norm, state, catalog)
  if (chainRes) return applyNativeModalGate(chainRes, state, norm)

  const intentRes = parseIntent(norm, state, catalog)
  if (intentRes) return applyNativeModalGate(intentRes, state, norm)

  const slotRes = matchSlotGrammar(norm, state, catalog)
  if (slotRes) return applyNativeModalGate(slotRes, state, norm)

  // 16. Fuzzy / phonetic catalog match.
  const signal = analyzeUIControlSignal(norm, state.overlay.kind)
  const fuzzyRes = matchFuzzyCatalog(norm, state, catalog, opts, signal)
  if (fuzzyRes) return applyNativeModalGate(fuzzyRes, state, norm)

  // 17. Forbidden voice tasks & raw hardware / nonexistent container imperatives.
  const forbiddenReason = detectForbiddenTask(norm)
  if (forbiddenReason) {
    return unavailable(forbiddenReason, "forbidden")
  }

  if (!signal.hasClearCodingContext && (KEYBOARD_MOUSE_RE.test(norm.text) || INVALID_WIDGET_IMPERATIVE_RE.test(norm.text))) {
    const fallback = collectBestFallbackCandidates(norm, state, catalog, opts)
    // Wait: if someone explicitly says "open a new terminal in the app" or mentions a known UI panel with app ambiguity,
    // prefer clarify; for raw keybinds/clicks or invented containers ("open the banana dialog"), report unrecognised.
    if (signal.hasAppAmbiguity && fallback.actions.length > 0) {
      const promptAction: Action = { type: "prompt", text: norm.cleanedOriginal, delivery: "auto", target: "current" }
      return clarify(`Did you mean "${fallback.labels[0]}", or send to the agent?`, [...fallback.actions, promptAction], "ui_fallback")
    }
    return unavailable(`I didn't recognise a matching OpenCode command for "${norm.cleanedOriginal}".`, "unrecognised")
  }

  // 18. Tiny bare acknowledgements with nothing pending -> ignore.
  if (isTinyNonCommandFragment(norm)) {
    return { kind: "ignore", reason: "no_pending_target_or_fragment" }
  }

  // 18b. Sweeping destructive imperatives with no concrete target ("delete everything", "wipe it all") never
  // reach the agent on local routing alone: a misheard or out-of-context phrase here could destroy work.
  if (isSweepingDestructive(norm)) {
    return clarify(
      'That sounds destructive and I\'m not sure what it refers to. Say "ask" followed by the request to send it to the agent.',
      [{ type: "stage", text: norm.cleanedOriginal }],
      "ambiguous",
    )
  }

  const codingByStructure = signal.hasClearCodingContext || looksLikeDevRequest(norm)

  // 19. Category A structural firewall: any default prompt containing OpenCode UI-control vocabulary
  // and NO clear coding context MUST NOT auto-send; clarify with top catalogue candidates.
  if ((signal.uiLikely && !codingByStructure) || isCommandShaped(norm, signal)) {
    const fallback = collectBestFallbackCandidates(norm, state, catalog, opts)
    const promptAction: Action = { type: "prompt", text: norm.cleanedOriginal, delivery: "auto", target: "current" }
    const question =
      fallback.labels.length > 0
        ? `Did you mean "${fallback.labels[0]}", or send to the agent?`
        : "Did you mean an OpenCode command, or should I send that to the agent?"
    return clarify(question, [...fallback.actions, promptAction], "ui_fallback")
  }

  // 20. Positive gate: only text that reads as a real task request may become an auto-sendable prompt.
  // Everything else is kept as an unsent draft the user can extend, send or discard. Failing safe here costs
  // one "send it"; failing open sends a stray fragment to an agent that can edit files and run commands.
  if (!isConfidentTaskRequest(norm, codingByStructure)) {
    return {
      kind: "actions",
      steps: [{ type: "stage", text: norm.cleanedOriginal }],
      source: "default",
      confidence: 0.6,
    }
  }

  // 21. Coding-like prose -> agent prompt under policy send rules.
  return {
    kind: "actions",
    steps: [{ type: "prompt", text: norm.cleanedOriginal, delivery: "auto", target: "current" }],
    source: "default",
    confidence: 0.75,
  }
}
