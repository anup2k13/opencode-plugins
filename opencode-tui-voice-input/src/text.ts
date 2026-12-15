/** Turns raw recognizer output into text ready for the prompt. */

export interface CleanOptions {
  readonly removeFillers: boolean
  readonly voiceCommands: boolean
  /** Spoken phrase → replacement, e.g. { "open code": "OpenCode" }. */
  readonly replacements: Readonly<Record<string, string>>
  /** Seconds of detected speech; used to spot phantom phrases on near-silence. */
  readonly speechSeconds: number
}

export interface Cleaned {
  readonly text: string
  /** True when the user ended with a spoken "send it" style command. */
  readonly submit: boolean
}

// Phrases models (especially Whisper) invent from silence or noise.
const PHANTOMS = new Set([
  "you",
  "thank you",
  "thanks",
  "thank you very much",
  "thanks for watching",
  "thank you for watching",
  "thanks for watching and see you next time",
  "please subscribe",
  "subscribe",
  "like and subscribe",
  "bye",
  "bye bye",
  "goodbye",
  "okay",
  "so",
  "the end",
  "music",
  "applause",
  "silence",
  "foreign",
  "subtitles by the amara org community",
])

const FILLERS = /(^|[\s,.;!?])(?:u+h+m*|u+m+|e+r+m+|h+m+|m+h*m+|a+h+m*)(?=$|[\s,.;!?])[,.]?/gi

const SEND_COMMANDS = /[\s,.;!?]*\b(?:send it|send that|send now|submit it|submit|over and out)[\s.!?]*$/i

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Builds a matcher that tolerates spaces, hyphens and case differences: "use auth" ≈ "Use-Auth" ≈ "useauth". */
export function phraseRegExp(phrase: string): RegExp | undefined {
  const words = phrase
    .trim()
    .split(/[\s\-_]+/)
    .filter(Boolean)
    .map(escapeRegExp)
  if (words.length === 0) return undefined
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.join("[\\s\\-_]*")}(?![\\p{L}\\p{N}])`, "giu")
}

function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function fixShouting(text: string): string {
  const letters = text.replace(/[^\p{L}]/gu, "")
  const latin = letters.replace(/[^A-Za-z]/g, "")
  if (latin.length < 12 || latin.length < letters.length * 0.8) return text
  const upper = latin.replace(/[^A-Z]/g, "").length
  if (upper < latin.length * 0.9) return text
  const lower = text.toLowerCase()
  return lower.replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (_, lead: string, letter: string) => lead + letter.toUpperCase()).replace(/\bi\b/g, "I")
}

export function cleanTranscript(raw: string, options: CleanOptions): Cleaned {
  let text = raw
    // Model tags and annotations: [BLANK_AUDIO], (music), <|en|>, ♪ ...
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/\[[^\]]{0,40}\]/g, " ")
    .replace(/\((?:music|applause|laughs?|laughter|silence|noise|inaudible|coughs?|sighs?|buzzing|static|foreign|beep)[^)]{0,20}\)/gi, " ")
    .replace(/[♪♫]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  text = fixShouting(text)

  const compare = normalizeForCompare(text)
  if (!compare) return { text: "", submit: false }
  if (PHANTOMS.has(compare) && options.speechSeconds < 2.5) return { text: "", submit: false }

  if (options.removeFillers) {
    text = text
      .replace(FILLERS, "$1")
      .replace(/\s+([,.;!?])/g, "$1")
      .replace(/^[,.;\s]+/, "")
      .replace(/([,.;!?])[,.;]+/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
    // Re-capitalise when a leading filler was removed.
    text = text.replace(/^\p{Ll}/u, (letter) => (raw.trim().match(/^\p{Lu}/u) ? letter.toUpperCase() : letter))
  }

  let submit = false
  if (options.voiceCommands) {
    if (SEND_COMMANDS.test(text)) {
      submit = true
      text = text.replace(SEND_COMMANDS, "").trim()
    }
    text = text
      .replace(/[\s,;]*\bnew paragraph\b[\s,.;]*/gi, "\n\n")
      .replace(/[\s,;]*\bnew line\b[\s,.;]*/gi, "\n")
      .replace(/^\n+|\n+$/g, "")
  }

  for (const [phrase, replacement] of Object.entries(options.replacements)) {
    const matcher = phraseRegExp(phrase)
    if (matcher) text = text.replace(matcher, () => replacement)
  }

  return { text: text.trim(), submit }
}

/** Joins transcript pieces, avoiding doubled spaces or a space before punctuation. */
export function joinPieces(pieces: readonly string[]): string {
  return pieces
    .map((piece) => piece.trim())
    .filter(Boolean)
    .reduce((acc, piece) => (acc ? (/^[,.;:!?]/.test(piece) ? acc + piece : `${acc} ${piece}`) : piece), "")
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length
}
