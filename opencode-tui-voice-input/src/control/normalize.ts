/**
 * ASR text normalisation for voice-control routing.
 *
 * Speech recognisers emit punctuation, filler words, inconsistent hyphens, number words,
 * contractions and predictable mishearings of OpenCode terms ("open code", "oh pus").
 * Routing operates on a normalised token stream while preserving character offsets into
 * the cleaned original text so protected payloads ("ask …", "shell command …",
 * "literal …", "{text}" slots) never lose casing, punctuation or filler words.
 */

export interface TokenSpan {
  /** Normalised sub-token string. */
  readonly token: string
  /** Start character offset in `cleanedOriginal`. */
  readonly start: number
  /** End character offset (exclusive) in `cleanedOriginal`. */
  readonly end: number
}

export interface NormalizedUtterance {
  /** Exact input text as handed to the router. */
  readonly original: string
  /** Input with non-speech ASR markers (e.g. [BLANK_AUDIO], <|en|>) stripped. */
  readonly cleanedOriginal: string
  /** Routing-normalised text (fillers removed, numbers -> digits, confusions fixed). */
  readonly text: string
  /** Routing-normalised tokens with fillers removed. */
  readonly tokens: readonly string[]
  /** Routing tokens with character offsets into `cleanedOriginal`. */
  readonly tokenSpans: readonly TokenSpan[]
  /** Normalised text before routing filler removal (used to spot questions/negations). */
  readonly withFillers: string
  /** Normalised tokens before routing filler removal. */
  readonly rawTokens: readonly TokenSpan[]
  /** True when the original utterance contained only fillers/noise/punctuation. */
  readonly fillerOnly: boolean
}

const ASR_TAG_NOISE =
  /<\|[^|]*\|>|\[(?:BLANK_AUDIO|NOISE|SILENCE|MUSIC|APPLAUSE|INAUDIBLE|LAUGH(?:TER)?|COUGH|SIGH|BEEP)\]|\(\s*(?:music|applause|laughs?|laughter|silence|noise|inaudible|coughs?|sighs?|buzzing|static|foreign|beep)\s*\)|[♪♫]+/gi

const CONTRACTIONS: Readonly<Record<string, readonly string[]>> = {
  "don't": ["do", "not"],
  dont: ["do", "not"],
  "doesn't": ["does", "not"],
  doesnt: ["does", "not"],
  "didn't": ["did", "not"],
  didnt: ["did", "not"],
  "can't": ["can", "not"],
  cant: ["can", "not"],
  cannot: ["can", "not"],
  "won't": ["will", "not"],
  wont: ["will", "not"],
  "wouldn't": ["would", "not"],
  wouldnt: ["would", "not"],
  "couldn't": ["could", "not"],
  couldnt: ["could", "not"],
  "shouldn't": ["should", "not"],
  shouldnt: ["should", "not"],
  "isn't": ["is", "not"],
  isnt: ["is", "not"],
  "aren't": ["are", "not"],
  arent: ["are", "not"],
  "wasn't": ["was", "not"],
  wasnt: ["was", "not"],
  "weren't": ["were", "not"],
  werent: ["were", "not"],
  "haven't": ["have", "not"],
  havent: ["have", "not"],
  "hasn't": ["has", "not"],
  hasnt: ["has", "not"],
  "hadn't": ["had", "not"],
  hadnt: ["had", "not"],
  "mustn't": ["must", "not"],
  mustnt: ["must", "not"],
  "needn't": ["need", "not"],
  neednt: ["need", "not"],
  "i'm": ["i", "am"],
  im: ["i", "am"],
  "you're": ["you", "are"],
  "we're": ["we", "are"],
  "they're": ["they", "are"],
  "it's": ["it", "is"],
  "that's": ["that", "is"],
  thats: ["that", "is"],
  "what's": ["what", "is"],
  whats: ["what", "is"],
  "where's": ["where", "is"],
  wheres: ["where", "is"],
  "who's": ["who", "is"],
  whos: ["who", "is"],
  "how's": ["how", "is"],
  hows: ["how", "is"],
  "there's": ["there", "is"],
  theres: ["there", "is"],
  "here's": ["here", "is"],
  heres: ["here", "is"],
  "let's": ["let", "us"],
  lets: ["let", "us"],
  "i'll": ["i", "will"],
  "you'll": ["you", "will"],
  "we'll": ["we", "will"],
  "they'll": ["they", "will"],
  "it'll": ["it", "will"],
  "that'll": ["that", "will"],
  "i'd": ["i", "would"],
  "you'd": ["you", "would"],
  "we'd": ["we", "would"],
  "they'd": ["they", "would"],
  "i've": ["i", "have"],
  "you've": ["you", "have"],
  "we've": ["we", "have"],
  "they've": ["they", "have"],
}

/** Multi-word and single-word ASR confusions for product & UI terms. */
const CONFUSION_RULES: readonly { readonly match: readonly string[]; readonly replace: readonly string[] }[] = [
  { match: ["open", "code"], replace: ["opencode"] },
  { match: ["oh", "pus"], replace: ["opus"] },
  { match: ["o", "pus"], replace: ["opus"] },
  { match: ["op", "us"], replace: ["opus"] },
  { match: ["high", "coo"], replace: ["haiku"] },
  { match: ["high", "ku"], replace: ["haiku"] },
  { match: ["hi", "coo"], replace: ["haiku"] },
  { match: ["hi", "ku"], replace: ["haiku"] },
  { match: ["hyku"], replace: ["haiku"] },
  { match: ["son", "net"], replace: ["sonnet"] },
  { match: ["saw", "net"], replace: ["sonnet"] },
  { match: ["clawed"], replace: ["claude"] },
  { match: ["claud"], replace: ["claude"] },
  { match: ["o", "lama"], replace: ["ollama"] },
  { match: ["oh", "lama"], replace: ["ollama"] },
  { match: ["open", "t", "u", "i"], replace: ["opentui"] },
  { match: ["open", "tui"], replace: ["opentui"] },
  { match: ["sub", "agent"], replace: ["subagent"] },
  { match: ["sub", "agents"], replace: ["subagents"] },
  { match: ["work", "tree"], replace: ["worktree"] },
  { match: ["work", "trees"], replace: ["worktrees"] },
  { match: ["side", "bar"], replace: ["sidebar"] },
  { match: ["key", "bind"], replace: ["keybind"] },
  { match: ["key", "binds"], replace: ["keybinds"] },
  { match: ["m", "c", "p"], replace: ["mcp"] },
  { match: ["b", "t", "w"], replace: ["btw"] },
  { match: ["o", "auth"], replace: ["oauth"] },
  { match: ["oh", "auth"], replace: ["oauth"] },
  { match: ["g", "p", "t"], replace: ["gpt"] },
  { match: ["witch", "key"], replace: ["which", "key"] },
  { match: ["div", "viewer"], replace: ["diff", "viewer"] },
  { match: ["autosend"], replace: ["auto", "send"] },
  { match: ["auto", "complete"], replace: ["autocomplete"] },
  { match: ["full", "screen"], replace: ["fullscreen"] },
  { match: ["scroll", "bar"], replace: ["scrollbar"] },
  { match: ["newline"], replace: ["new", "line"] },
  { match: ["nevermind"], replace: ["never", "mind"] },
  { match: ["re", "do"], replace: ["redo"] },
  { match: ["un", "do"], replace: ["undo"] },
  { match: ["read", "back"], replace: ["readback"] },
  { match: ["follow", "up"], replace: ["followup"] },
  { match: ["voice", "list"], replace: ["voicelist"] },
]

const ONES: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
}

const TEENS: Readonly<Record<string, number>> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}

const TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}

const ORDINAL_ONES: Readonly<Record<string, number>> = {
  zeroth: 0,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
}

const ORDINAL_TEENS: Readonly<Record<string, number>> = {
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
  thirteenth: 13,
  fourteenth: 14,
  fifteenth: 15,
  sixteenth: 16,
  seventeenth: 17,
  eighteenth: 18,
  nineteenth: 19,
}

const ORDINAL_TENS: Readonly<Record<string, number>> = {
  twentieth: 20,
  thirtieth: 30,
  fortieth: 40,
  fiftieth: 50,
  sixtieth: 60,
  seventieth: 70,
  eightieth: 80,
  ninetieth: 90,
}

const CARDINAL_WORDS: Readonly<Record<string, number>> = { ...ONES, ...TEENS, ...TENS }
const ORDINAL_WORDS: Readonly<Record<string, number>> = { ...ORDINAL_ONES, ...ORDINAL_TEENS, ...ORDINAL_TENS }

/** Words before "one" that signal it is a numeric digit ("tab one", "option one") rather than pronoun ("new one"). */
const NUMERIC_SLOT_BEFORE_ONE = new Set([
  "tab",
  "option",
  "number",
  "row",
  "item",
  "line",
  "slot",
  "page",
  "step",
  "choice",
  "pick",
  "select",
  "choose",
  "digit",
  "switch",
  "file",
  "hunk",
  "message",
])

/** Words before "second" that indicate a unit of time ("wait a second", "one second") rather than ordinal 2. */
const TIME_CONTEXT_BEFORE_SECOND = new Set(["a", "1", "one", "per", "every", "half", "split"])

/** ASR homophones accepted ONLY inside explicit numeric slots (never in general text). */
const NUMERIC_SLOT_HOMOPHONES: Readonly<Record<string, number>> = {
  to: 2,
  too: 2,
  for: 4,
  ate: 8,
  won: 1,
  tree: 3,
}

const NUMBER_WORDS_0_TO_19 = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
] as const

const NUMBER_TENS_WORDS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const

/** Converts an integer (0..999) into English words so digits and number words remain bidirectional. */
export function numberToWord(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 999) return undefined
  if (n < 20) return NUMBER_WORDS_0_TO_19[n]
  if (n < 100) {
    const tens = Math.floor(n / 10)
    const rem = n % 10
    const tensWord = NUMBER_TENS_WORDS[tens]
    if (!tensWord) return undefined
    return rem === 0 ? tensWord : `${tensWord} ${NUMBER_WORDS_0_TO_19[rem]}`
  }
  const hundreds = Math.floor(n / 100)
  const rem = n % 100
  const head = `${NUMBER_WORDS_0_TO_19[hundreds]} hundred`
  if (rem === 0) return head
  const tail = numberToWord(rem)
  return tail ? `${head} ${tail}` : undefined
}

/** Converts a single number token (digit, cardinal or ordinal) to an integer. */
export function wordToNumber(token: string, allowHomophones = false): number | undefined {
  const lower = token.toLowerCase().trim()
  if (/^\d+$/.test(lower)) return Number(lower)
  const ordSuffix = lower.match(/^(\d+)(?:st|nd|rd|th)$/)
  if (ordSuffix?.[1]) return Number(ordSuffix[1])
  if (lower in CARDINAL_WORDS) return CARDINAL_WORDS[lower]
  if (lower in ORDINAL_WORDS) return ORDINAL_WORDS[lower]
  if (allowHomophones && lower in NUMERIC_SLOT_HOMOPHONES) return NUMERIC_SLOT_HOMOPHONES[lower]
  return undefined
}

/** Parses one or two tokens at the start of `tokens` into a number (supports compounds like "twenty three"). */
export function parseSpokenNumber(
  tokens: readonly string[],
  allowHomophones = false,
): { readonly value: number; readonly consumed: number } | undefined {
  const first = tokens[0]
  if (!first) return undefined
  const lowerFirst = first.toLowerCase()
  const second = tokens[1]?.toLowerCase()

  if (lowerFirst in TENS && second) {
    const onesVal = ONES[second] ?? ORDINAL_ONES[second]
    if (onesVal !== undefined && onesVal > 0) {
      return { value: TENS[lowerFirst]! + onesVal, consumed: 2 }
    }
  }
  if ((lowerFirst === "a" || lowerFirst === "one" || lowerFirst === "1") && second === "hundred") {
    return { value: 100, consumed: 2 }
  }
  const val = wordToNumber(lowerFirst, allowHomophones)
  if (val !== undefined) return { value: val, consumed: 1 }
  return undefined
}

const HESITATION_FILLERS = new Set([
  "um",
  "uh",
  "uhm",
  "umm",
  "erm",
  "er",
  "eh",
  "ehm",
  "ah",
  "ahh",
  "hmm",
  "hm",
  "mm",
  "mhm",
  "uhhuh",
  "uhuh",
])

/** Leading wake phrases that may appear in ASR transcripts even when KWS already fired. */
const WAKE_PREFIXES: readonly (readonly string[])[] = [
  ["hey", "opencode"],
  ["ok", "opencode"],
  ["okay", "opencode"],
  ["hi", "opencode"],
]

/** Leading polite / conversational wrappers stripped ONLY when non-empty content remains. */
const LEADING_WRAPPERS: readonly (readonly string[])[] = [
  ["could", "you", "please"],
  ["can", "you", "please"],
  ["would", "you", "please"],
  ["will", "you", "please"],
  ["would", "you", "mind"],
  ["i", "would", "like", "you", "to"],
  ["i", "want", "you", "to"],
  ["i", "need", "you", "to"],
  ["i", "would", "like", "to"],
  ["i", "want", "to"],
  ["i", "need", "to"],
  ["go", "ahead", "and"],
  ["could", "you"],
  ["can", "you"],
  ["would", "you"],
  ["will", "you"],
  ["could", "we"],
  ["can", "we"],
  ["please"],
  ["okay"],
  ["ok"],
  ["alright"],
  ["well"],
  ["so"],
  ["hey"],
  ["just"],
]

const TRAILING_POLITE: readonly (readonly string[])[] = [
  ["thank", "you", "very", "much"],
  ["thank", "you"],
  ["thanks"],
  ["please"],
  ["for", "me"],
]

function matchesTokensAt(tokens: readonly TokenSpan[], idx: number, pattern: readonly string[]): boolean {
  if (idx + pattern.length > tokens.length) return false
  for (let i = 0; i < pattern.length; i++) {
    if (tokens[idx + i]!.token !== pattern[i]) return false
  }
  return true
}

function expandChunk(rawChunk: string, start: number, end: number): TokenSpan[] {
  const lower = rawChunk.toLowerCase().replace(/[’‘]/g, "'")

  // Strip leading/trailing non-word punctuation while preserving leading `/` for slash commands.
  const trimmedEdge = lower.replace(/^[^\p{L}\p{N}/]+|[^\p{L}\p{N}]+$/gu, "")
  if (!trimmedEdge) return []

  // Slash commands: "/review" -> ["slash", "review"], "/team/review" -> ["slash", "team", "review"].
  if (trimmedEdge.startsWith("/") && /^\/[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u.test(trimmedEdge)) {
    const parts = trimmedEdge
      .slice(1)
      .split(/[/\-_]+/)
      .filter(Boolean)
    if (parts.length > 0) {
      return [{ token: "slash", start, end }, ...parts.map((p) => ({ token: p, start, end }))]
    }
  }

  // Known contraction as a whole word (e.g., "don't", "what's").
  const cleanContractionKey = trimmedEdge.replace(/[^\p{L}\p{N}']/gu, "")
  const expanded = CONTRACTIONS[cleanContractionKey]
  if (expanded) {
    return expanded.map((token) => ({ token, start, end }))
  }

  // Split on internal punctuation, hyphens, underscores, slashes and apostrophes.
  const withoutPossessive = trimmedEdge.replace(/'s$/u, "")
  const parts = withoutPossessive
    .replace(/['’‘]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

  const out: TokenSpan[] = []
  for (const part of parts) {
    const subExpanded = CONTRACTIONS[part]
    if (subExpanded) {
      for (const t of subExpanded) out.push({ token: t, start, end })
    } else {
      out.push({ token: part, start, end })
    }
  }
  return out
}

function applyConfusions(spans: readonly TokenSpan[]): TokenSpan[] {
  const out: TokenSpan[] = []
  let i = 0
  while (i < spans.length) {
    let matched = false
    for (const rule of CONFUSION_RULES) {
      if (matchesTokensAt(spans, i, rule.match)) {
        const first = spans[i]!
        const last = spans[i + rule.match.length - 1]!
        for (const replacement of rule.replace) {
          out.push({ token: replacement, start: first.start, end: last.end })
        }
        i += rule.match.length
        matched = true
        break
      }
    }
    if (!matched) {
      out.push(spans[i]!)
      i++
    }
  }
  return out
}

function applyNumberNormalization(spans: readonly TokenSpan[]): TokenSpan[] {
  const out: TokenSpan[] = []
  let i = 0
  while (i < spans.length) {
    const cur = spans[i]!
    const prevToken = out[out.length - 1]?.token
    const nextToken = spans[i + 1]?.token

    // Compound tens + ones/ordinal: "twenty three", "twenty first" -> "23", "21"
    if (cur.token in TENS && nextToken) {
      const onesVal = ONES[nextToken] ?? ORDINAL_ONES[nextToken]
      if (onesVal !== undefined && onesVal > 0) {
        const nextSpan = spans[i + 1]!
        out.push({ token: String(TENS[cur.token]! + onesVal), start: cur.start, end: nextSpan.end })
        i += 2
        continue
      }
    }

    // Compound "a hundred" / "one hundred"
    if ((cur.token === "a" || cur.token === "one" || cur.token === "1") && nextToken === "hundred") {
      const nextSpan = spans[i + 1]!
      out.push({ token: "100", start: cur.start, end: nextSpan.end })
      i += 2
      continue
    }

    // Guard "wait a second", "one second", "per second", etc. so time units stay intact.
    if (cur.token === "second" && prevToken && TIME_CONTEXT_BEFORE_SECOND.has(prevToken)) {
      out.push(cur)
      i++
      continue
    }

    // Keep "one" as pronoun in "second one", "a new one", "the opus one", etc.
    // Convert "one" -> "1" when standalone or preceded by a numeric-slot introducer ("tab one", "option one").
    if (cur.token === "one") {
      const standalone = spans.length === 1
      const inNumericSlot = prevToken !== undefined && NUMERIC_SLOT_BEFORE_ONE.has(prevToken)
      out.push(standalone || inNumericSlot ? { ...cur, token: "1" } : cur)
      i++
      continue
    }

    // Ordinal suffixes like "1st", "2nd", "3rd", "4th"
    const ordSuffix = cur.token.match(/^(\d+)(?:st|nd|rd|th)$/)
    if (ordSuffix?.[1]) {
      out.push({ ...cur, token: String(Number(ordSuffix[1])) })
      i++
      continue
    }

    if (cur.token in CARDINAL_WORDS) {
      out.push({ ...cur, token: String(CARDINAL_WORDS[cur.token]!) })
      i++
      continue
    }

    if (cur.token in ORDINAL_WORDS) {
      out.push({ ...cur, token: String(ORDINAL_WORDS[cur.token]!) })
      i++
      continue
    }

    out.push(cur)
    i++
  }
  return out
}

function startsWithPayloadPrefix(work: readonly TokenSpan[]): boolean {
  const t0 = work[0]?.token
  const t1 = work[1]?.token
  if (!t0) return false
  if (t0 === "ask" || t0 === "dictate" || t0 === "literal" || t0 === "queue" || t0 === "steer" || t0 === "command") {
    return true
  }
  if (t0 === "shell" && t1 === "command") return true
  if (t0 === "side" && t1 === "question") return true
  if (t0 === "voice" && t1 === "control") return true
  return false
}

function stripRoutingFillers(spans: readonly TokenSpan[]): { readonly spans: TokenSpan[]; readonly fillerOnly: boolean } {
  // 1. Remove leading/trailing/general hesitation sounds first so wake/prefix detection is clean,
  //    except keep hesitation tokens inside an already-started explicit payload prefix.
  const firstContentIdx = spans.findIndex((s) => !HESITATION_FILLERS.has(s.token))
  if (firstContentIdx < 0) return { spans: [], fillerOnly: spans.length > 0 }

  let work: TokenSpan[] = spans.slice(firstContentIdx)

  // 2. Remove an optional wake phrase at the front if tokens follow it.
  for (const wake of WAKE_PREFIXES) {
    if (work.length > wake.length && matchesTokensAt(work, 0, wake)) {
      work = work.slice(wake.length).filter((s, idx) => idx > 0 || !HESITATION_FILLERS.has(s.token))
      while (work[0] && HESITATION_FILLERS.has(work[0].token)) work = work.slice(1)
      break
    }
  }

  // 3. Remove leading conversational wrappers while leaving at least one content token.
  let stripped = true
  while (stripped) {
    stripped = false
    while (work.length > 1 && HESITATION_FILLERS.has(work[0]!.token)) {
      work = work.slice(1)
      stripped = true
    }
    if (startsWithPayloadPrefix(work)) break
    for (const wrapper of LEADING_WRAPPERS) {
      if (work.length > wrapper.length && matchesTokensAt(work, 0, wrapper)) {
        work = work.slice(wrapper.length)
        stripped = true
        break
      }
    }
  }

  // Do not alter tokens inside explicit payload prefixes ("ask ...", "dictate ...", "literal ...").
  if (startsWithPayloadPrefix(work)) {
    return { spans: work, fillerOnly: false }
  }

  // 4. Remove hesitation fillers and standalone "please" if multiple tokens remain.
  const noHesitations = work.filter((s) => !HESITATION_FILLERS.has(s.token))
  if (noHesitations.length > 0) work = noHesitations
  if (work.length > 1) {
    const withoutPlease = work.filter((s) => s.token !== "please")
    if (withoutPlease.length > 0) work = withoutPlease
  }

  // 5. Remove trailing polite closers while leaving content tokens.
  stripped = true
  while (stripped) {
    stripped = false
    for (const closer of TRAILING_POLITE) {
      const startIdx = work.length - closer.length
      if (startIdx > 0 && matchesTokensAt(work, startIdx, closer)) {
        work = work.slice(0, startIdx)
        stripped = true
        break
      }
    }
  }

  return { spans: work, fillerOnly: false }
}

function tokenizeWithSpans(cleanedOriginal: string): TokenSpan[] {
  const spans: TokenSpan[] = []
  const chunkRe = /\S+/g
  let match: RegExpExecArray | null
  while ((match = chunkRe.exec(cleanedOriginal)) !== null) {
    const chunk = match[0]
    const start = match.index
    const end = start + chunk.length
    spans.push(...expandChunk(chunk, start, end))
  }
  return applyNumberNormalization(applyConfusions(spans))
}

/** Strips ASR non-speech markers without altering real words or code punctuation. */
export function stripAsrAnnotations(raw: string): string {
  return raw.replace(ASR_TAG_NOISE, " ").replace(/\s+/g, " ").trim()
}

/**
 * Normalises a phrase, catalog alias, or title without removing conversational words.
 * Used for both catalog indexing and phrase-table normalisation so keys match uniformly.
 */
export function normalizeText(text: string): string {
  const cleaned = stripAsrAnnotations(text)
  if (!cleaned) return ""
  return tokenizeWithSpans(cleaned)
    .map((s) => s.token)
    .join(" ")
}

/** Full utterance normalisation for routing, keeping `cleanedOriginal` and token offsets alongside. */
export function normalizeUtterance(raw: string): NormalizedUtterance {
  const cleanedOriginal = stripAsrAnnotations(raw)
  if (!cleanedOriginal) {
    return {
      original: raw,
      cleanedOriginal: "",
      text: "",
      tokens: [],
      tokenSpans: [],
      withFillers: "",
      rawTokens: [],
      fillerOnly: false,
    }
  }

  const rawTokens = tokenizeWithSpans(cleanedOriginal)
  const { spans: routed, fillerOnly } = stripRoutingFillers(rawTokens)
  const tokens = routed.map((s) => s.token)

  return {
    original: raw,
    cleanedOriginal,
    text: tokens.join(" "),
    tokens,
    tokenSpans: routed,
    withFillers: rawTokens.map((s) => s.token).join(" "),
    rawTokens,
    fillerOnly: rawTokens.length > 0 && fillerOnly,
  }
}

/**
 * Extracts the untouched substring from `cleanedOriginal` starting at token index `tokenIdx`
 * inside `tokenSpans`, trimming leading delimiter punctuation (e.g. ":" or "," after a prefix).
 */
export function extractOriginalPayload(utterance: NormalizedUtterance, tokenIdx: number): string {
  const span = utterance.tokenSpans[tokenIdx]
  if (!span) return ""
  const slice = utterance.cleanedOriginal.slice(span.start)
  return slice.replace(/^[\s,:;\-—–]+/, "").trim()
}
