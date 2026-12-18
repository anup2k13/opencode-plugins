/**
 * Plugin-owned voice draft (spec §5.4, Astra §B "Working by voice").
 *
 * Plain-string model with monotonic revisions, local undo/redo, dictated
 * segments (for "scratch that"), Unicode grapheme-cluster safety via
 * `Intl.Segmenter`, and read-back helpers.
 */
import { formatProse } from "./format.ts"
import type { DraftOp } from "./types.ts"

export interface DraftSegment {
  /** UTF-16 offset where this segment (including any auto-inserted joiner) starts. */
  readonly joinStart: number
  /** UTF-16 offset where this segment's own text starts. */
  readonly textStart: number
  /** UTF-16 offset where this segment ends. */
  readonly textEnd: number
}

export interface DraftSnapshot {
  readonly text: string
  readonly revision: number
  readonly segments: readonly DraftSegment[]
  readonly canUndo: boolean
  readonly canRedo: boolean
}

export interface DraftEditResult {
  readonly changed: boolean
  readonly revision: number
  readonly text: string
  readonly reason?:
    | "empty_draft"
    | "empty_input"
    | "not_found"
    | "occurrence_out_of_range"
    | "nothing_to_undo"
    | "nothing_to_redo"
    | "ambiguous"
  readonly matchesCount?: number
  readonly replacedIndex?: number
}

export interface DraftOptions {
  readonly initialText?: string
  /** Behavior when `replace` omits `occurrence` and multiple matches exist (default "last"). */
  readonly onMultipleReplace?: "last" | "first" | "reject"
  readonly maxHistory?: number
}

interface HistoryFrame {
  readonly text: string
  readonly segments: readonly DraftSegment[]
}

const GRAPHEME_SEG = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const WORD_SEG = new Intl.Segmenter(undefined, { granularity: "word" })
const SENTENCE_SEG = new Intl.Segmenter(undefined, { granularity: "sentence" })

const WORD_CHAR_RE = /[\p{L}\p{N}]/u

/** Splits a string into grapheme clusters with exact UTF-16 start/end offsets. */
export function splitGraphemes(text: string): { readonly text: string; readonly start: number; readonly end: number }[] {
  const out: { readonly text: string; readonly start: number; readonly end: number }[] = []
  for (const seg of GRAPHEME_SEG.segment(text)) {
    out.push({ text: seg.segment, start: seg.index, end: seg.index + seg.segment.length })
  }
  return out
}

function splitSentences(text: string): { readonly start: number; readonly end: number; readonly text: string }[] {
  if (!text) return []
  const out: { readonly start: number; readonly end: number; readonly text: string }[] = []
  for (const seg of SENTENCE_SEG.segment(text)) {
    if (seg.segment.trim().length === 0) continue
    out.push({ start: seg.index, end: seg.index + seg.segment.length, text: seg.segment })
  }
  return out
}

function isGraphemeBoundary(boundaries: ReadonlySet<number>, index: number): boolean {
  return boundaries.has(index)
}

function graphemeBoundaries(text: string): Set<number> {
  const set = new Set<number>([0])
  for (const seg of GRAPHEME_SEG.segment(text)) {
    set.add(seg.index + seg.segment.length)
  }
  return set
}

function isAllUpper(text: string): boolean {
  const letters = text.replace(/[^\p{L}]/gu, "")
  if (!letters) return false
  return letters === letters.toUpperCase() && letters !== letters.toLowerCase()
}

function isTitleCase(text: string): boolean {
  const clusters = splitGraphemes(text)
  const firstLetter = clusters.find((c) => /\p{L}/u.test(c.text))
  if (!firstLetter) return false
  const firstIsUpper =
    firstLetter.text === firstLetter.text.toUpperCase() && firstLetter.text !== firstLetter.text.toLowerCase()
  if (!firstIsUpper) return false
  const rest = text.slice(firstLetter.end)
  const restLetters = rest.replace(/[^\p{L}]/gu, "")
  return restLetters.length > 0 && restLetters === restLetters.toLowerCase()
}

function hasMixedCasing(text: string): boolean {
  const letters = text.replace(/[^\p{L}]/gu, "")
  if (letters.length < 2) return false
  const clusters = splitGraphemes(letters)
  const rest = clusters.slice(1).map((c) => c.text).join("")
  return /[A-Z]/.test(rest) && /[a-z]/.test(letters)
}

function preserveCase(matched: string, replacement: string): string {
  if (!replacement) return replacement
  // Keep intentional mixed-case identifiers such as "useAuth" or "OpenCode" intact.
  if (hasMixedCasing(replacement)) return replacement

  const repLower = replacement.toLowerCase()
  if (isAllUpper(matched)) {
    const matchedLetters = matched.replace(/[^\p{L}]/gu, "")
    const repLetters = replacement.replace(/[^\p{L}]/gu, "")
    if (matchedLetters.length >= 2 || repLetters.length === 1) {
      return replacement.toUpperCase()
    }
    // Single-letter match like "I" -> capitalize first grapheme rather than shouting a whole word.
    const clusters = splitGraphemes(repLower)
    const first = clusters[0]
    return first ? first.text.toUpperCase() + repLower.slice(first.end) : replacement
  }
  if (isTitleCase(matched)) {
    const clusters = splitGraphemes(repLower)
    const first = clusters[0]
    return first ? first.text.toUpperCase() + repLower.slice(first.end) : replacement
  }
  if (matched === matched.toLowerCase() && matched !== matched.toUpperCase()) {
    return repLower
  }
  return replacement
}

function findMatches(text: string, find: string): { readonly start: number; readonly end: number; readonly matched: string }[] {
  if (!find) return []
  const boundaries = graphemeBoundaries(text)
  const needleLower = find.toLowerCase()
  const hayLower = text.toLowerCase()

  const wholeWordStartsWithWord = WORD_CHAR_RE.test(splitGraphemes(find)[0]?.text ?? "")
  const wholeWordEndsWithWord = WORD_CHAR_RE.test(splitGraphemes(find).at(-1)?.text ?? "")

  const allMatches: { readonly start: number; readonly end: number; readonly matched: string }[] = []
  const wholeWordMatches: { readonly start: number; readonly end: number; readonly matched: string }[] = []

  // Search starting only at grapheme boundaries, so we never match inside a combining cluster or surrogate pair.
  for (const pos of boundaries) {
    if (pos + needleLower.length > hayLower.length) continue
    if (!hayLower.startsWith(needleLower, pos)) continue
    const end = pos + find.length
    if (!isGraphemeBoundary(boundaries, end)) continue

    const entry = { start: pos, end, matched: text.slice(pos, end) }
    allMatches.push(entry)

    const prevChar = pos > 0 ? text.slice(Math.max(0, pos - 2), pos) : ""
    const nextChar = end < text.length ? text.slice(end, Math.min(text.length, end + 2)) : ""
    const prevCluster = prevChar ? splitGraphemes(prevChar).at(-1)?.text ?? "" : ""
    const nextCluster = nextChar ? splitGraphemes(nextChar)[0]?.text ?? "" : ""
    const leftOk = !wholeWordStartsWithWord || !prevCluster || !WORD_CHAR_RE.test(prevCluster)
    const rightOk = !wholeWordEndsWithWord || !nextCluster || !WORD_CHAR_RE.test(nextCluster)
    if (leftOk && rightOk) {
      wholeWordMatches.push(entry)
    }
  }

  return wholeWordMatches.length > 0 ? wholeWordMatches : allMatches
}

function adjustSegmentsForSplice(
  segments: readonly DraftSegment[],
  spliceStart: number,
  spliceEnd: number,
  insertedLength: number,
): DraftSegment[] {
  const delta = insertedLength - (spliceEnd - spliceStart)
  const out: DraftSegment[] = []
  for (const seg of segments) {
    if (seg.textEnd <= spliceStart) {
      out.push(seg)
      continue
    }
    if (seg.joinStart >= spliceEnd) {
      out.push({
        joinStart: seg.joinStart + delta,
        textStart: seg.textStart + delta,
        textEnd: seg.textEnd + delta,
      })
      continue
    }
    // Splice overlaps this segment: clamp or resize proportionally.
    const newJoinStart = Math.min(seg.joinStart, spliceStart)
    const newTextStart = Math.min(seg.textStart, spliceStart)
    const newTextEnd = Math.max(newTextStart, seg.textEnd + delta)
    if (newTextEnd > newTextStart) {
      out.push({ joinStart: newJoinStart, textStart: newTextStart, textEnd: newTextEnd })
    }
  }
  return out
}

export class VoiceDraft {
  private currentText: string
  private currentRevision = 0
  private currentSegments: DraftSegment[] = []
  private undoStack: HistoryFrame[] = []
  private redoStack: HistoryFrame[] = []
  private readonly onMultipleReplace: "last" | "first" | "reject"
  private readonly maxHistory: number

  constructor(options: DraftOptions = {}) {
    this.currentText = options.initialText ?? ""
    if (this.currentText) {
      this.currentSegments = [{ joinStart: 0, textStart: 0, textEnd: this.currentText.length }]
    }
    this.onMultipleReplace = options.onMultipleReplace ?? "last"
    this.maxHistory = Math.max(1, options.maxHistory ?? 100)
  }

  get text(): string {
    return this.currentText
  }

  get revision(): number {
    return this.currentRevision
  }

  get segments(): readonly DraftSegment[] {
    return this.currentSegments
  }

  snapshot(): DraftSnapshot {
    return {
      text: this.currentText,
      revision: this.currentRevision,
      segments: [...this.currentSegments],
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    }
  }

  readWhole(): string {
    return this.currentText
  }

  readLastSentence(): string {
    const sentences = splitSentences(this.currentText)
    return sentences.at(-1)?.text.trim() ?? ""
  }

  apply(op: DraftOp): DraftEditResult {
    switch (op.kind) {
      case "insert":
        return this.insert(op.text, op.literal)
      case "newline":
        return this.newline(op.paragraph)
      case "deleteLast":
        return this.deleteLast(op.unit)
      case "replace":
        return this.replace(op.find, op.replace, op.occurrence)
      case "undo":
        return this.undo()
      case "redo":
        return this.redo()
    }
  }

  insert(rawText: string, literal = false): DraftEditResult {
    const textToInsert = literal ? rawText : formatProse(rawText)
    if (!textToInsert) {
      return this.noChange("empty_input")
    }

    let joiner = ""
    if (this.currentText.length > 0) {
      const endsWithSpaceOrBreak = /[\s(\[{"'\/\\]$/.test(this.currentText)
      const startsWithPunctOrNewline = /^[,.;:!?)}\]"\n]/.test(textToInsert)
      const startsWithSpace = /^\s/.test(textToInsert)
      if (!endsWithSpaceOrBreak && !startsWithPunctOrNewline && !startsWithSpace) {
        joiner = " "
      }
    }

    const joinStart = this.currentText.length
    const textStart = joinStart + joiner.length
    const nextText = this.currentText + joiner + textToInsert
    const nextSeg: DraftSegment = {
      joinStart,
      textStart,
      textEnd: nextText.length,
    }
    return this.commit(nextText, [...this.currentSegments, nextSeg])
  }

  newline(paragraph = false): DraftEditResult {
    if (!this.currentText) {
      return this.noChange("empty_draft")
    }
    const trimmed = this.currentText.replace(/[ \t]+$/g, "")
    let suffix = "\n"
    if (paragraph) {
      if (trimmed.endsWith("\n\n")) {
        suffix = ""
      } else if (trimmed.endsWith("\n")) {
        suffix = "\n"
      } else {
        suffix = "\n\n"
      }
    }
    if (!suffix) {
      return this.noChange("empty_input")
    }
    const joinStart = trimmed.length
    const nextText = trimmed + suffix
    const nextSeg: DraftSegment = { joinStart, textStart: joinStart, textEnd: nextText.length }
    const adjusted = adjustSegmentsForSplice(this.currentSegments, trimmed.length, this.currentText.length, 0)
    return this.commit(nextText, [...adjusted, nextSeg])
  }

  deleteLast(unit: "word" | "sentence" | "phrase" | "all"): DraftEditResult {
    if (!this.currentText) {
      return this.noChange("empty_draft")
    }

    switch (unit) {
      case "all":
        return this.commit("", [])

      case "phrase": {
        const lastSeg = this.currentSegments.at(-1)
        if (lastSeg && lastSeg.textEnd === this.currentText.length && lastSeg.joinStart <= this.currentText.length) {
          const nextText = this.currentText.slice(0, lastSeg.joinStart)
          return this.commit(nextText, this.currentSegments.slice(0, -1))
        }
        // Fallback if text wasn't produced purely by phrase segments.
        return this.deleteLast("sentence")
      }

      case "sentence": {
        const sentences = splitSentences(this.currentText)
        const last = sentences.at(-1)
        if (!last) return this.commit("", [])
        let cut = last.start
        while (cut > 0 && /[ \t]/.test(this.currentText[cut - 1] ?? "")) {
          cut--
        }
        const nextText = this.currentText.slice(0, cut)
        const adjusted = adjustSegmentsForSplice(this.currentSegments, cut, this.currentText.length, 0)
        return this.commit(nextText, adjusted)
      }

      case "word": {
        const cut = this.findLastWordCut(this.currentText)
        const nextText = this.currentText.slice(0, cut)
        const adjusted = adjustSegmentsForSplice(this.currentSegments, cut, this.currentText.length, 0)
        return this.commit(nextText, adjusted)
      }
    }
  }

  replace(find: string, replacement: string, occurrence?: number): DraftEditResult {
    if (!this.currentText) return this.noChange("empty_draft")
    if (!find) return this.noChange("empty_input")

    const matches = findMatches(this.currentText, find)
    if (matches.length === 0) {
      return this.noChange("not_found")
    }

    let targetIdx: number
    if (occurrence !== undefined) {
      if (occurrence === -1) {
        targetIdx = matches.length - 1
      } else if (Number.isInteger(occurrence) && occurrence >= 1 && occurrence <= matches.length) {
        targetIdx = occurrence - 1
      } else {
        return {
          changed: false,
          revision: this.currentRevision,
          text: this.currentText,
          reason: "occurrence_out_of_range",
          matchesCount: matches.length,
        }
      }
    } else if (matches.length === 1) {
      targetIdx = 0
    } else if (this.onMultipleReplace === "reject") {
      return {
        changed: false,
        revision: this.currentRevision,
        text: this.currentText,
        reason: "ambiguous",
        matchesCount: matches.length,
      }
    } else {
      targetIdx = this.onMultipleReplace === "first" ? 0 : matches.length - 1
    }

    const match = matches[targetIdx]!
    const casedReplacement = preserveCase(match.matched, replacement)
    const nextText =
      this.currentText.slice(0, match.start) + casedReplacement + this.currentText.slice(match.end)
    const nextSegments = adjustSegmentsForSplice(
      this.currentSegments,
      match.start,
      match.end,
      casedReplacement.length,
    )
    const res = this.commit(nextText, nextSegments)
    return {
      ...res,
      matchesCount: matches.length,
      replacedIndex: targetIdx + 1,
    }
  }

  undo(): DraftEditResult {
    const prev = this.undoStack.pop()
    if (!prev) {
      return this.noChange("nothing_to_undo")
    }
    this.redoStack.push({ text: this.currentText, segments: [...this.currentSegments] })
    this.currentText = prev.text
    this.currentSegments = [...prev.segments]
    this.currentRevision += 1
    return { changed: true, revision: this.currentRevision, text: this.currentText }
  }

  redo(): DraftEditResult {
    const next = this.redoStack.pop()
    if (!next) {
      return this.noChange("nothing_to_redo")
    }
    this.undoStack.push({ text: this.currentText, segments: [...this.currentSegments] })
    this.currentText = next.text
    this.currentSegments = [...next.segments]
    this.currentRevision += 1
    return { changed: true, revision: this.currentRevision, text: this.currentText }
  }

  private commit(nextText: string, nextSegments: readonly DraftSegment[]): DraftEditResult {
    if (nextText === this.currentText) {
      return { changed: false, revision: this.currentRevision, text: this.currentText }
    }
    this.undoStack.push({ text: this.currentText, segments: [...this.currentSegments] })
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift()
    }
    this.redoStack = []
    this.currentText = nextText
    this.currentSegments = [...nextSegments]
    this.currentRevision += 1
    return { changed: true, revision: this.currentRevision, text: this.currentText }
  }

  private noChange(reason: DraftEditResult["reason"]): DraftEditResult {
    return {
      changed: false,
      revision: this.currentRevision,
      text: this.currentText,
      reason,
    }
  }

  /**
   * Computes a grapheme-cluster-safe cut index for deleting the last word.
   * Uses `Intl.Segmenter` so surrogate pairs, ZWJ emoji, combining marks, CJK
   * words, and path segments are never torn in half.
   */
  private findLastWordCut(text: string): number {
    // Strip trailing whitespace first so deleting the word behind spaces doesn't leave stray spaces.
    const trimmed = text.replace(/\s+$/u, "")
    if (!trimmed) return 0

    const wordSegs = [...WORD_SEG.segment(trimmed)]
    const lastWord = [...wordSegs].reverse().find((seg) => seg.isWordLike)
    const boundaries = graphemeBoundaries(trimmed)

    let cut: number
    if (lastWord) {
      // Check if everything after the last word is trailing non-word punctuation attached to it,
      // OR a standalone emoji/symbol run separated by whitespace (e.g. "hello 👨‍👩‍👧‍👦").
      const afterLastWord = trimmed.slice(lastWord.index + lastWord.segment.length)
      const trailingSpaceIdx = afterLastWord.search(/\s[^\s]*$/u)
      if (trailingSpaceIdx !== -1 && afterLastWord.trim().length > 0) {
        // Standalone emoji/symbol cluster after whitespace: delete only that trailing cluster run.
        const absStart = lastWord.index + lastWord.segment.length + trailingSpaceIdx
        cut = absStart
      } else {
        cut = lastWord.index
      }
    } else {
      // No word-like segment at all (e.g. just emoji/punctuation): remove the final grapheme cluster.
      const clusters = splitGraphemes(trimmed)
      cut = clusters.at(-1)?.start ?? 0
    }

    // Also pull back over whitespace right before the deleted token, except when deleting after "/" or "\".
    while (cut > 0 && /[ \t]/.test(trimmed[cut - 1] ?? "")) {
      cut--
    }
    if (cut > 0 && !isGraphemeBoundary(boundaries, cut)) {
      const clusters = splitGraphemes(trimmed)
      const containing = clusters.find((c) => c.start < cut && cut < c.end)
      if (containing) cut = containing.start
    }
    return cut
  }
}
