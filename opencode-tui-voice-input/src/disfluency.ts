/**
 * Turns spoken, rambling text into a clean written sentence using rules only
 * (no language model). Works on the punctuated output of the speech model.
 *
 * light: filler sounds (um, uh, hmm), stutters (w- we), repeated words/phrases.
 * full:  light + filler phrases (you know, like, I mean), rambling openers and
 *        closers (so, okay, basically … and stuff), self-corrections
 *        ("red, sorry, blue" → "blue", "scratch that") and false starts
 *        ("I want to, I want you to" → "I want you to").
 */

export type CleanupLevel = "off" | "light" | "full"

interface Tok {
  lead: string
  core: string
  trail: string
  /** Lower-case comparison key without punctuation. */
  key: string
  /** Was at the start of a sentence in the original text. */
  started?: boolean
}

const TERMINAL = /[.!?…]/
const PAUSE = /[,;:—–]/

function keyOf(core: string): string {
  return core
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}']/gu, "")
}

function tokenize(text: string): Tok[] {
  const out: Tok[] = []
  for (const chunk of text.split(/\s+/)) {
    if (!chunk) continue
    const match = chunk.match(/^([("'“‘[]*)(.*?)([)"'”’\],.;:!?…—–]*)$/su)
    const lead = match?.[1] ?? ""
    const core = match?.[2] ?? chunk
    const trail = match?.[3] ?? ""
    if (!core) {
      // Bare punctuation such as " - " or "—": treat as a pause after the previous word.
      const previous = out[out.length - 1]
      if (previous) previous.trail += /[-—–]/.test(chunk) ? "," : trail
      continue
    }
    out.push({ lead, core, trail, key: keyOf(core) })
  }
  out.forEach((tok, i) => (tok.started = i === 0 || TERMINAL.test(out[i - 1]!.trail)))
  return out
}

function render(toks: readonly Tok[]): string {
  return toks.map((tok) => tok.lead + tok.core + tok.trail).join(" ")
}

const isEnd = (tok: Tok | undefined) => !!tok && TERMINAL.test(tok.trail)
const hasPause = (tok: Tok | undefined) => !!tok && PAUSE.test(tok.trail)
const sentenceStart = (toks: readonly Tok[], i: number) => i === 0 || isEnd(toks[i - 1])
const pausedBefore = (toks: readonly Tok[], i: number) => sentenceStart(toks, i) || hasPause(toks[i - 1])
const pausedAfter = (toks: readonly Tok[], j: number) => j >= toks.length - 1 || hasPause(toks[j]) || isEnd(toks[j])

function terminalOf(trail: string): string {
  return trail.match(/[.!?…]+/)?.[0] ?? ""
}

/**
 * Removes toks[i..j] (inclusive), keeping the sentence punctuation sensible:
 * a sentence end moves to the previous word, and commas that wrapped the removed
 * words ("fix the, um, parser") disappear.
 */
function remove(toks: Tok[], i: number, j: number): void {
  const last = toks[j]!
  const previous = toks[i - 1]
  const next = toks[j + 1]
  const end = terminalOf(last.trail)
  if (previous) {
    if (end && !isEnd(previous)) previous.trail = previous.trail.replace(/[,;:—–]+/g, "") + end
    else if (!end && hasPause(previous) && (hasPause(last) || !next)) previous.trail = previous.trail.replace(/[,;:—–]+/g, "")
  }
  if (next && sentenceStart(toks, i)) next.started = true
  toks.splice(i, j - i + 1)
}

function matchAt(toks: readonly Tok[], i: number, words: readonly string[]): boolean {
  if (i + words.length > toks.length) return false
  return words.every((word, k) => toks[i + k]!.key === word)
}

// ---------------------------------------------------------------------------
// Light rules
// ---------------------------------------------------------------------------

const FILLER_SOUND = /^(?:u+h+m*|u+m+|e+r+m+|e+r+|e+h+m*|h+m+|m+h*m+|a+h+|a+h+m+|uhhuh|uhuh|mhm+|mmhm+|hm+)$/

/** Words that are legitimately doubled in English. */
const DOUBLE_OK = new Set(["had", "very", "really", "so", "bye", "ha", "haha", "no", "yeah", "zero", "is"])
/** "I know that that is wrong" is fine; "a function that that takes" is a stumble. */
const THAT_THAT_OK_AFTER = new Set([
  "know", "knew", "think", "thought", "say", "said", "says", "believe", "mean", "means", "meant", "sure", "realize",
  "realise", "hope", "feel", "show", "shows", "ensure", "assume", "noticed", "notice", "guess", "given", "so", "is", "was",
  "check", "verify", "confirm", "remember", "forget", "see", "saw", "found", "find", "seems", "clear", "true", "fact",
])

function lightPass(toks: Tok[]): boolean {
  let changed = false
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]!
    // "we-we" → "we", "th-the" → "the"
    const parts = tok.core.split("-")
    if (parts.length === 2 && parts[0] && parts[1] && keyOf(parts[1]).startsWith(keyOf(parts[0])) && keyOf(parts[0]).length <= 4) {
      tok.core = parts[1]
      tok.key = keyOf(tok.core)
      changed = true
    }
    // Cut-off word: "sett- settings", "w- we"
    if (tok.core.endsWith("-") && tok.core.length > 1) {
      const stem = keyOf(tok.core)
      const next = toks[i + 1]
      if (!next || next.key.startsWith(stem) || stem.length <= 3) {
        remove(toks, i, i)
        i--
        changed = true
        continue
      }
    }
    // "Hum" is a word ("the fan hums") but at the start of a sentence it is a thinking noise.
    if (FILLER_SOUND.test(tok.key) || (tok.key === "hum" && sentenceStart(toks, i))) {
      remove(toks, i, i)
      i--
      changed = true
    }
  }
  // Repeated phrases (longest first), then repeated words.
  for (let n = 4; n >= 1; n--) {
    for (let i = 0; i + 2 * n <= toks.length; i++) {
      let same = true
      for (let k = 0; k < n; k++) {
        const a = toks[i + k]!
        if (a.key !== toks[i + n + k]!.key || !/\p{L}/u.test(a.key) || (k < n - 1 && isEnd(a))) {
          same = false
          break
        }
      }
      if (!same) continue
      if (isEnd(toks[i + n - 1])) continue // "Done. Done." is two sentences
      if (n === 1 && DOUBLE_OK.has(toks[i]!.key)) continue
      if (n === 1 && toks[i]!.key === "that" && THAT_THAT_OK_AFTER.has(toks[i - 1]?.key ?? "")) continue
      const keepStart = toks[i]!.started
      remove(toks, i, i + n - 1)
      if (keepStart) toks[i]!.started = true
      changed = true
      i = Math.max(-1, i - 2)
    }
  }
  return changed
}

// ---------------------------------------------------------------------------
// Full rules
// ---------------------------------------------------------------------------

/** "scratch that": drop the sentence (or clause) being dictated. */
const CANCEL: readonly string[][] = [
  ["scratch", "that"],
  ["strike", "that"],
  ["delete", "that"],
  ["forget", "that"],
  ["ignore", "that"],
  ["never", "mind"],
  ["nevermind"],
]

interface Marker {
  readonly words: readonly string[]
  /** Must follow a pause or sentence start. */
  readonly before?: boolean
  /** Needs a pause on at least one side (speech models often drop one of the commas). */
  readonly either?: boolean
  /** Not a marker after these words ("I'm sorry", "what I mean"). */
  readonly notAfter?: ReadonlySet<string>
  /** Must be followed by a pause. */
  readonly after?: boolean
  /** A correction only inside a sentence; at a sentence start it is just dropped. */
  readonly midOnly?: boolean
}

/** "A <marker> B": B corrects the end of A. */
const CORRECTIONS: readonly Marker[] = [
  { words: ["no", "wait"] },
  { words: ["wait", "no"] },
  { words: ["no", "no", "no"] },
  { words: ["no", "no"] },
  { words: ["no", "sorry"] },
  { words: ["sorry", "no"] },
  { words: ["oh", "sorry"], before: true },
  { words: ["actually", "no"], before: true },
  { words: ["or", "rather"] },
  { words: ["let", "me", "rephrase", "that"] },
  { words: ["let", "me", "rephrase"] },
  { words: ["i", "meant"], either: true, notAfter: new Set(["what", "that", "which", "how", "you", "know", "if"]) },
  { words: ["i", "mean"], either: true, midOnly: true, notAfter: new Set(["what", "that", "which", "how", "you", "know", "if"]) },
  {
    words: ["sorry"],
    either: true,
    notAfter: new Set(["i'm", "im", "am", "so", "very", "really", "feel", "be", "was", "were", "are", "is", "i", "we're", "being", "not", "say"]),
  },
  { words: ["oops"], before: true },
  { words: ["rather"], before: true, after: true },
  { words: ["correction"], before: true, after: true },
  { words: ["wait"], before: true, after: true, midOnly: true },
  { words: ["actually"], before: true, after: true, midOnly: true },
]

/** Filler phrases dropped when set off by pauses: "it's, like, broken". */
const FILLER_PHRASES: readonly string[][] = [
  ["like", "you", "know"],
  ["you", "know", "what", "i", "mean"],
  ["you", "know"],
  ["you", "see"],
  ["i", "mean"],
  ["like"],
  ["sort", "of"],
  ["kind", "of"],
  ["i", "guess"],
  ["basically"],
  ["literally"],
  ["honestly"],
  ["actually"],
  ["essentially"],
  ["obviously"],
  ["right"],
  ["okay"],
  ["ok"],
  ["alright"],
  ["so"],
  ["well"],
  ["yeah"],
  ["anyway"],
  ["anyways"],
  ["now"],
]

const BE_VERBS = new Set(["is", "was", "are", "were", "be", "been", "being", "it's", "that's", "he's", "she's", "they're", "we're", "you're", "there's", "i'm", "seems", "looks", "feels"])
const INTENSIFIERS = new Set([
  "really", "kinda", "sorta", "kind", "sort", "super", "totally", "very", "so", "completely", "just", "way", "pretty",
  "literally", "almost", "basically", "actually", "too", "extremely", "two", "three", "four", "five",
  "six", "seven", "eight", "nine", "ten", "twenty", "thirty", "fifty", "hundred", "half", "broken", "slow", "fast",
])

/** Whole thinking-aloud phrases, dropped when set off by pauses or standing as their own sentence. */
const THINKING_ALOUD: readonly string[][] = [
  ["let", "me", "think", "about", "it"],
  ["let", "me", "think"],
  ["let", "me", "see"],
  ["let's", "see"],
  ["hold", "on"],
  ["one", "second"],
  ["one", "sec"],
  ["give", "me", "a", "second"],
  ["where", "was", "i"],
  ["what", "was", "i", "saying"],
  ["how", "do", "i", "put", "this"],
  ["how", "should", "i", "put", "it"],
  ["how", "do", "i", "say", "this"],
]

/** Words that carry nothing on their own; a sentence made only of these is dropped. */
const FILLER_ONLY = new Set(["so", "yeah", "okay", "ok", "alright", "right", "well", "anyway", "anyways", "um", "uh", "hmm", "basically", "like", "and", "then", "now"])

/** Dropped at the start of a sentence even without a following comma. */
const OPENERS = new Set(["so", "okay", "ok", "alright", "basically", "anyway", "anyways", "um"])

/** Dropped at the end of a sentence. Entries marked loose need no comma before them. */
const NOT_AFTER_GUESS = new Set(["what", "that", "which", "who", "how", "if", "would", "could", "can"])
const CLOSERS: readonly { words: string[]; loose?: boolean; notAfter?: ReadonlySet<string> }[] = [
  { words: ["you", "know", "what", "i", "mean"], loose: true },
  { words: ["if", "you", "know", "what", "i", "mean"], loose: true },
  // Needs a comma: "tell me everything you know" is not filler.
  { words: ["you", "know"] },
  { words: ["i", "guess"], loose: true, notAfter: NOT_AFTER_GUESS },
  { words: ["yeah"] },
  { words: ["right"] },
  { words: ["okay"] },
  { words: ["ok"] },
  { words: ["basically"] },
  { words: ["or", "whatever"], loose: true },
  { words: ["and", "stuff", "like", "that"], loose: true },
  { words: ["and", "stuff"], loose: true },
  { words: ["and", "everything"], loose: true },
  { words: ["and", "all", "that"], loose: true },
  { words: ["and", "things", "like", "that"], loose: true },
]

/** Words that typically open a restarted thought: "I want to, I want you to …". */
const STARTERS = new Set([
  "i", "i'm", "i'll", "i've", "i'd", "we", "we're", "we'll", "you", "you're", "it", "it's", "let's", "lets",
  "can", "could", "would", "should", "will", "do", "does", "did", "is", "are", "so", "and", "but", "what",
  "how", "why", "where", "when", "please", "maybe", "then", "there", "this", "they", "he", "she", "if", "just",
])

function sentenceBounds(toks: readonly Tok[], i: number): [number, number] {
  let start = i
  while (start > 0 && !isEnd(toks[start - 1])) start--
  let end = i
  while (end < toks.length - 1 && !isEnd(toks[end])) end++
  return [start, end]
}

function applyCancel(toks: Tok[]): boolean {
  for (let i = 0; i < toks.length; i++) {
    for (const words of CANCEL) {
      if (!matchAt(toks, i, words)) continue
      const j = i + words.length - 1
      if (!pausedAfter(toks, j)) continue
      let [start] = sentenceBounds(toks, i)
      if (start === i && i > 0) [start] = sentenceBounds(toks, i - 1)
      toks.splice(start, j - start + 1)
      if (toks[start]) toks[start]!.started = true
      return true
    }
  }
  return false
}

function applyCorrection(toks: Tok[]): boolean {
  for (let m = 0; m < toks.length; m++) {
    for (const marker of CORRECTIONS) {
      if (!matchAt(toks, m, marker.words)) continue
      const mEnd = m + marker.words.length - 1
      if (marker.before && !pausedBefore(toks, m)) continue
      if (marker.after && !pausedAfter(toks, mEnd)) continue
      if (marker.either && !pausedBefore(toks, m) && !pausedAfter(toks, mEnd)) continue
      if (marker.notAfter && m > 0 && !isEnd(toks[m - 1]) && marker.notAfter.has(toks[m - 1]!.key)) continue
      const atSentenceStart = sentenceStart(toks, m)
      if (atSentenceStart && (marker.midOnly || m === 0)) {
        remove(toks, m, mEnd)
        return true
      }
      // A: what is being corrected. B: the correction.
      let [aStart] = sentenceBounds(toks, m)
      const aEnd = m - 1
      if (atSentenceStart) [aStart] = sentenceBounds(toks, m - 1)
      const bStart = mEnd + 1
      if (bStart >= toks.length) {
        remove(toks, m, mEnd)
        return true
      }
      const [, bEnd] = sentenceBounds(toks, bStart)
      const a = toks.slice(aStart, aEnd + 1)
      const b = toks.slice(bStart, bEnd + 1)
      let anchor = -1
      for (let k = a.length - 1; k >= 0; k--) {
        if (a[k]!.key === b[0]!.key) {
          anchor = k
          break
        }
      }
      // "Fix the bug. Sorry, can you also add tests." is a new request, not a correction.
      if (atSentenceStart && anchor < 0 && b.length > 3) {
        remove(toks, m, mEnd)
        return true
      }
      let kept: Tok[]
      // Words of A after the corrected part: "make the header sticky. sorry, the footer" keeps "sticky".
      let rest: Tok[] = []
      if (anchor >= 0) {
        kept = a.slice(0, anchor)
        rest = a.slice(anchor + b.length)
      } else if (b.length <= 3 && a.length > b.length) kept = a.slice(0, a.length - b.length)
      else kept = []
      if (rest.length > 0) {
        const bLast = b[b.length - 1]!
        const restLast = rest[rest.length - 1]!
        const end = terminalOf(bLast.trail) || terminalOf(restLast.trail)
        bLast.trail = bLast.trail.replace(/[.!?…,;:—–]+/g, "")
        restLast.trail = restLast.trail.replace(/[.!?…,;:—–]+/g, "") + end
        rest[0]!.started = false
      }
      // The correction continues the sentence: clean the seam.
      const seam = kept[kept.length - 1]
      if (seam) seam.trail = seam.trail.replace(/[.!?…,;:—–]+/g, "")
      const first = b[0]!
      if (kept.length > 0 && first.started && /^\p{Lu}\p{Ll}*$/u.test(first.core) && first.key !== "i" && !first.key.startsWith("i'")) {
        first.core = first.core.toLowerCase()
      }
      first.started = kept.length === 0 ? (a[0]?.started ?? true) : false
      toks.splice(aStart, bEnd - aStart + 1, ...kept, ...b, ...rest)
      return true
    }
  }
  return false
}

function applyFillerPhrases(toks: Tok[]): boolean {
  let changed = false
  for (let i = 0; i < toks.length; i++) {
    for (const words of FILLER_PHRASES) {
      if (!matchAt(toks, i, words)) continue
      const j = i + words.length - 1
      if (!pausedBefore(toks, i) || !pausedAfter(toks, j)) continue
      // Keep a lone word that is the whole sentence ("Okay." / "Right.") only when it is all there is.
      if (toks.length === words.length) continue
      // "right" / "now" / "yes" / "well" only as interjections between pauses mid-sentence or as an opener.
      remove(toks, i, j)
      i--
      changed = true
      break
    }
  }
  // Thinking aloud: "Let me think." / "…, hold on, …"
  for (let i = 0; i < toks.length; i++) {
    for (const words of THINKING_ALOUD) {
      if (!matchAt(toks, i, words)) continue
      const j = i + words.length - 1
      if (!pausedBefore(toks, i) || !pausedAfter(toks, j)) continue
      if (toks.length === words.length) continue
      remove(toks, i, j)
      i--
      changed = true
      break
    }
  }
  // "is like really slow", "it's like kinda broken", "takes like 5 seconds": filler "like" without commas.
  for (let i = 1; i < toks.length - 1; i++) {
    if (toks[i]!.key !== "like" || hasPause(toks[i - 1]) || isEnd(toks[i - 1])) continue
    const before = toks[i - 1]!.key
    const after = toks[i + 1]!.key
    // "it like it doesn't work": a filler inside a restart.
    if (before === after && STARTERS.has(before)) {
      remove(toks, i, i)
      changed = true
      continue
    }
    const hedgeBefore = BE_VERBS.has(before) || before === "takes" || before === "take" || before === "about" || before === "around"
    const hedgeAfter = INTENSIFIERS.has(after) || /^\d/.test(after) || (after.length > 4 && after.endsWith("ly"))
    if (hedgeBefore && hedgeAfter) {
      remove(toks, i, i)
      changed = true
    }
  }
  // A sentence made only of filler words ("So yeah." / "Okay, right.") when there is real content elsewhere.
  for (let i = 0; i < toks.length; i++) {
    if (!sentenceStart(toks, i)) continue
    const [, end] = sentenceBounds(toks, i)
    if (end === toks.length - 1 && i === 0) break
    let onlyFiller = true
    for (let k = i; k <= end; k++) if (!FILLER_ONLY.has(toks[k]!.key)) onlyFiller = false
    if (onlyFiller) {
      remove(toks, i, end)
      i--
      changed = true
    }
  }
  // Openers without a comma: "So the bug is …", "Okay so basically …"
  for (let i = 0; i < toks.length; i++) {
    if (!sentenceStart(toks, i)) continue
    const [, end] = sentenceBounds(toks, i)
    while (OPENERS.has(toks[i]?.key ?? "") && end - i >= 3 && !isEnd(toks[i])) {
      remove(toks, i, i)
      changed = true
    }
  }
  // Closers: "… and stuff, you know."
  for (let i = 0; i < toks.length; i++) {
    for (const closer of CLOSERS) {
      if (!matchAt(toks, i, closer.words)) continue
      const j = i + closer.words.length - 1
      if (!(isEnd(toks[j]) || j === toks.length - 1)) continue
      if (sentenceStart(toks, i)) continue
      // "Is that something you know?" is a real question.
      if (closer.words[0] === "you" && toks[j]!.trail.includes("?")) continue
      if (!closer.loose && !hasPause(toks[i - 1])) continue
      if (closer.notAfter?.has(toks[i - 1]!.key)) continue
      remove(toks, i, j)
      i = Math.max(-1, i - 3)
      changed = true
      break
    }
  }
  return changed
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, k) => k)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!
    row[0] = i
    for (let k = 1; k <= b.length; k++) {
      const above = row[k]!
      row[k] = Math.min(row[k]! + 1, row[k - 1]! + 1, diagonal + (a[i - 1] === b[k - 1] ? 0 : 1))
      diagonal = above
    }
  }
  return row[b.length]!
}

/** A mumbled word still resembles what was meant: "watu" ≈ "want", "refacter" ≈ "refactor". */
export function soundsAlike(a: string, b: string): boolean {
  if (a === b) return true
  if (!a || !b || a[0] !== b[0] || Math.min(a.length, b.length) < 3) return false
  return editDistance(a, b) <= Math.ceil(Math.max(a.length, b.length) * 0.5)
}

function applyRestarts(toks: Tok[]): boolean {
  for (let i = 0; i < toks.length; i++) {
    if (!STARTERS.has(toks[i]!.key)) continue
    for (let k = 3; k >= 2; k--) {
      for (let j = i + k; j <= i + k + 3 && j + k <= toks.length; j++) {
        let same = true
        for (let q = 0; q < k; q++) {
          const a = toks[i + q]!.key
          const b = toks[j + q]!.key
          if (q === 0 ? a !== b : !soundsAlike(a, b)) {
            same = false
            break
          }
        }
        if (!same) continue
        let crossesSentence = false
        for (let q = i; q < j - 1; q++) if (isEnd(toks[q])) crossesSentence = true
        if (crossesSentence) continue
        const started = toks[i]!.started
        toks.splice(i, j - i)
        toks[i]!.started = started
        return true
      }
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Final formatting
// ---------------------------------------------------------------------------

const QUESTION_START = /^(what|why|how|where|when|which|who|whose|can|could|would|should|is|are|was|were|do|does|did|will|shall|may|might|have|has)\b/i

function finish(text: string): string {
  let out = text
    .replace(/\s+([,.;:!?…])/g, "$1")
    .replace(/([,;:])(?:\s*[,;:])+/g, "$1")
    .replace(/[,;:]+\s*([.!?…])/g, "$1")
    .replace(/([.!?…])\s*[,;:]+/g, "$1")
    .replace(/([.!?])\1+/g, "$1")
    .replace(/^[\s,.;:!?…—–-]+/, "")
    .replace(/[\s,;:—–-]+$/, "")
    .replace(/\s+/g, " ")
    .trim()
  if (!out) return ""
  out = out.replace(/(^|[.!?…]\s+)(\p{Ll})/gu, (_, lead: string, letter: string) => lead + letter.toUpperCase())
  out = out.replace(/\bi\b(?=$|[\s,.;:!?'’])/g, "I")
  const words = out.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length
  if (/[\p{L}\p{N}]$/u.test(out) && words >= 3) {
    const lastSentence = out.split(/(?<=[.!?…])\s+/).pop() ?? out
    out += QUESTION_START.test(lastSentence) ? "?" : "."
  }
  return out
}

/** Cleans up spoken text. Newlines (from voice commands) are preserved. */
export function tidySpeech(text: string, level: CleanupLevel = "full"): string {
  if (level === "off" || !text.trim()) return text.trim()
  return text
    .split(/(\n+)/)
    .map((part) => (part.startsWith("\n") ? part : tidyLine(part, level)))
    .join("")
    .trim()
}

function tidyLine(text: string, level: CleanupLevel): string {
  const toks = tokenize(text)
  for (let round = 0; round < 12; round++) {
    let changed = lightPass(toks)
    if (level === "full") {
      changed = applyCancel(toks) || changed
      changed = applyCorrection(toks) || changed
      changed = applyFillerPhrases(toks) || changed
      changed = applyRestarts(toks) || changed
    }
    if (!changed) break
  }
  return finish(render(toks))
}
