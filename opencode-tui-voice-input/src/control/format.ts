/**
 * Pure spoken-to-written formatters for code mode, spelling mode, numbers,
 * and prose punctuation (spec §5.4, Astra §B "Working by voice").
 */

export interface CodeFormatOptions {
  /** Symbol emitted for spoken "arrow" (default "=>"; "thin arrow" is always "->"). */
  readonly arrow?: "=>" | "->"
}

type CaseKind = "camel" | "pascal" | "snake" | "kebab" | "screamingSnake" | "allCaps"

const DIGIT_WORDS: Readonly<Record<string, string>> = {
  zero: "0",
  oh: "0",
  o: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
}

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

const MULTIPLIERS: Readonly<Record<string, number>> = {
  double: 2,
  triple: 3,
}

const NATO_MAP: Readonly<Record<string, string>> = {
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
  juliett: "j",
  juliet: "j",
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
  whisky: "w",
  xray: "x",
  "x-ray": "x",
  yankee: "y",
  zulu: "z",
}

function capitalizeWord(word: string): string {
  if (!word) return ""
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
}

function normalizeIdentifierWords(words: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of words) {
    const cleaned = raw.trim()
    if (!cleaned) continue
    const lower = cleaned.toLowerCase()
    const numWord = ONES[lower]
    if (numWord !== undefined && lower !== "zero") {
      out.push(String(numWord))
    } else if (lower === "zero") {
      out.push("0")
    } else {
      out.push(cleaned)
    }
  }
  return out
}

export function toCamelCase(words: readonly string[]): string {
  const parts = normalizeIdentifierWords(words)
  if (parts.length === 0) return ""
  return parts
    .map((word, idx) => (idx === 0 ? word.toLowerCase() : capitalizeWord(word)))
    .join("")
}

export function toPascalCase(words: readonly string[]): string {
  const parts = normalizeIdentifierWords(words)
  return parts.map(capitalizeWord).join("")
}

export function toSnakeCase(words: readonly string[]): string {
  return normalizeIdentifierWords(words)
    .map((w) => w.toLowerCase())
    .join("_")
}

export function toKebabCase(words: readonly string[]): string {
  return normalizeIdentifierWords(words)
    .map((w) => w.toLowerCase())
    .join("-")
}

export function toScreamingSnakeCase(words: readonly string[]): string {
  return normalizeIdentifierWords(words)
    .map((w) => w.toUpperCase())
    .join("_")
}

export function toAllCaps(words: readonly string[]): string {
  return words
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => w.toUpperCase())
    .join(" ")
}

function applyCaseKind(kind: CaseKind, words: readonly string[]): string {
  switch (kind) {
    case "camel":
      return toCamelCase(words)
    case "pascal":
      return toPascalCase(words)
    case "snake":
      return toSnakeCase(words)
    case "kebab":
      return toKebabCase(words)
    case "screamingSnake":
      return toScreamingSnakeCase(words)
    case "allCaps":
      return toAllCaps(words)
  }
}

function stripEdgePunct(token: string): string {
  return token.replace(/^[.,!?;:]+|[.,!?;:]+$/g, "")
}

function isStrictDigitWord(lower: string): boolean {
  return lower in ONES && ONES[lower]! <= 9
}

function isNumberTokenStart(tokens: readonly string[], index: number): boolean {
  const tok = stripEdgePunct(tokens[index] ?? "").toLowerCase()
  if (!tok) return false
  if (tok in ONES || tok in TENS || tok in MULTIPLIERS) return true
  if (/^\d+$/.test(tok)) return true
  if (tok === "oh" || tok === "o") {
    const next = stripEdgePunct(tokens[index + 1] ?? "").toLowerCase()
    const prev = stripEdgePunct(tokens[index - 1] ?? "").toLowerCase()
    return (
      next in ONES ||
      next === "oh" ||
      next === "point" ||
      /^\d+$/.test(next) ||
      prev in ONES ||
      prev === "oh" ||
      prev === "point" ||
      /^\d+$/.test(prev)
    )
  }
  return false
}

/**
 * Parses a sequence of spoken number words starting at `startIndex`.
 * Preserves leading/trailing zeros for digit-by-digit and decimal sequences
 * (e.g. "one point two zero" -> "1.20", "double oh seven" -> "007").
 */
function consumeSpokenNumber(
  tokens: readonly string[],
  startIndex: number,
): { readonly value: string; readonly nextIndex: number } | undefined {
  if (!isNumberTokenStart(tokens, startIndex)) return undefined

  let i = startIndex
  const wholeRes = consumeIntegerOrDigits(tokens, i)
  if (!wholeRes) return undefined
  i = wholeRes.nextIndex

  const maybePoint = stripEdgePunct(tokens[i] ?? "").toLowerCase()
  if (maybePoint === "point" && i + 1 < tokens.length) {
    const fracRes = consumeFractionDigits(tokens, i + 1)
    if (fracRes) {
      return { value: `${wholeRes.value}.${fracRes.value}`, nextIndex: fracRes.nextIndex }
    }
  }

  return wholeRes
}

function consumeIntegerOrDigits(
  tokens: readonly string[],
  startIndex: number,
): { readonly value: string; readonly nextIndex: number } | undefined {
  // First check if this begins with multipliers ("double oh seven") or explicit digits ("zero zero seven").
  const first = stripEdgePunct(tokens[startIndex] ?? "").toLowerCase()
  const next = stripEdgePunct(tokens[startIndex + 1] ?? "").toLowerCase()

  const digitSeqMode =
    first in MULTIPLIERS ||
    first === "zero" ||
    first === "oh" ||
    first === "o" ||
    (isStrictDigitWord(first) &&
      (isStrictDigitWord(next) || next === "oh" || next === "o" || next in MULTIPLIERS))

  if (digitSeqMode) {
    let i = startIndex
    let out = ""
    while (i < tokens.length) {
      const tok = stripEdgePunct(tokens[i] ?? "").toLowerCase()
      if (!tok) break
      if (tok in MULTIPLIERS && i + 1 < tokens.length) {
        const rep = MULTIPLIERS[tok]!
        const target = stripEdgePunct(tokens[i + 1] ?? "").toLowerCase()
        const digit = DIGIT_WORDS[target] ?? (/^\d$/.test(target) ? target : undefined)
        if (digit !== undefined) {
          out += digit.repeat(rep)
          i += 2
          continue
        }
        break
      }
      const digit = DIGIT_WORDS[tok] ?? (/^\d+$/.test(tok) ? tok : undefined)
      if (digit !== undefined) {
        out += digit
        i += 1
        continue
      }
      break
    }
    return out ? { value: out, nextIndex: i } : undefined
  }

  // Standard cardinal integer ("twenty five", "one hundred twenty three", "two thousand").
  let i = startIndex
  let total = 0
  let current = 0
  let consumed = false

  while (i < tokens.length) {
    const tok = stripEdgePunct(tokens[i] ?? "").toLowerCase()
    if (!tok) break
    if (tok === "and" && consumed && current > 0) {
      const peek = stripEdgePunct(tokens[i + 1] ?? "").toLowerCase()
      if (peek in ONES || peek in TENS) {
        i++
        continue
      }
      break
    }
    if (/^\d+$/.test(tok) && !consumed) {
      return { value: tok, nextIndex: i + 1 }
    }
    if (tok in ONES) {
      current += ONES[tok]!
      consumed = true
      i++
      continue
    }
    if (tok in TENS) {
      current += TENS[tok]!
      consumed = true
      i++
      continue
    }
    if (tok === "hundred") {
      current = (current === 0 ? 1 : current) * 100
      consumed = true
      i++
      continue
    }
    if (tok === "thousand" || tok === "million") {
      const scale = tok === "thousand" ? 1_000 : 1_000_000
      total += (current === 0 ? 1 : current) * scale
      current = 0
      consumed = true
      i++
      continue
    }
    break
  }

  if (!consumed) return undefined
  return { value: String(total + current), nextIndex: i }
}

function consumeFractionDigits(
  tokens: readonly string[],
  startIndex: number,
): { readonly value: string; readonly nextIndex: number } | undefined {
  let i = startIndex
  let out = ""
  while (i < tokens.length) {
    const tok = stripEdgePunct(tokens[i] ?? "").toLowerCase()
    if (!tok) break
    if (tok in MULTIPLIERS && i + 1 < tokens.length) {
      const rep = MULTIPLIERS[tok]!
      const target = stripEdgePunct(tokens[i + 1] ?? "").toLowerCase()
      const digit = DIGIT_WORDS[target] ?? (/^\d$/.test(target) ? target : undefined)
      if (digit !== undefined) {
        out += digit.repeat(rep)
        i += 2
        continue
      }
      break
    }
    const digit = DIGIT_WORDS[tok]
    if (digit !== undefined) {
      out += digit
      i++
      continue
    }
    if (tok in TENS) {
      const next = stripEdgePunct(tokens[i + 1] ?? "").toLowerCase()
      if (next in ONES && ONES[next]! >= 1 && ONES[next]! <= 9) {
        out += String(TENS[tok]! + ONES[next]!)
        i += 2
      } else {
        out += String(TENS[tok]!)
        i++
      }
      continue
    }
    if (tok in ONES) {
      out += String(ONES[tok]!)
      i++
      continue
    }
    if (/^\d+$/.test(tok)) {
      out += tok
      i++
      continue
    }
    break
  }
  return out ? { value: out, nextIndex: i } : undefined
}

/** Formats spoken number sequences in a string (e.g. "one point two zero" -> "1.20", "double oh seven" -> "007"). */
export function formatNumbers(input: string): string {
  const tokens = input.trim().split(/\s+/).filter(Boolean)
  const out: string[] = []
  let i = 0
  while (i < tokens.length) {
    const parsed = consumeSpokenNumber(tokens, i)
    if (parsed) {
      out.push(parsed.value)
      i = parsed.nextIndex
    } else {
      out.push(tokens[i]!)
      i++
    }
  }
  return out.join(" ")
}

interface SymbolRule {
  readonly words: readonly string[]
  readonly text: string
  readonly tightLeft: boolean
  readonly tightRight: boolean
  readonly pairToggle?: boolean
  readonly spaceBeforeOperator?: boolean
}

const CODE_SYMBOL_RULES: readonly SymbolRule[] = [
  // Multi-word symbols first (longest match wins).
  { words: ["question", "mark", "dot"], text: "?.", tightLeft: true, tightRight: true },
  { words: ["screaming", "snake"], text: "", tightLeft: false, tightRight: false }, // handled separately
  { words: ["exclamation", "mark"], text: "!", tightLeft: true, tightRight: false },
  { words: ["exclamation", "point"], text: "!", tightLeft: true, tightRight: false },
  { words: ["question", "mark"], text: "?", tightLeft: true, tightRight: false },
  { words: ["open", "parenthesis"], text: "(", tightLeft: true, tightRight: true },
  { words: ["close", "parenthesis"], text: ")", tightLeft: true, tightRight: false },
  { words: ["open", "paren"], text: "(", tightLeft: true, tightRight: true },
  { words: ["left", "paren"], text: "(", tightLeft: true, tightRight: true },
  { words: ["close", "paren"], text: ")", tightLeft: true, tightRight: false },
  { words: ["right", "paren"], text: ")", tightLeft: true, tightRight: false },
  { words: ["open", "bracket"], text: "[", tightLeft: true, tightRight: true },
  { words: ["left", "bracket"], text: "[", tightLeft: true, tightRight: true },
  { words: ["open", "square"], text: "[", tightLeft: true, tightRight: true },
  { words: ["close", "bracket"], text: "]", tightLeft: true, tightRight: false },
  { words: ["right", "bracket"], text: "]", tightLeft: true, tightRight: false },
  { words: ["close", "square"], text: "]", tightLeft: true, tightRight: false },
  { words: ["open", "brace"], text: "{", tightLeft: false, tightRight: true },
  { words: ["left", "brace"], text: "{", tightLeft: false, tightRight: true },
  { words: ["open", "curly"], text: "{", tightLeft: false, tightRight: true },
  { words: ["close", "brace"], text: "}", tightLeft: true, tightRight: false },
  { words: ["right", "brace"], text: "}", tightLeft: true, tightRight: false },
  { words: ["close", "curly"], text: "}", tightLeft: true, tightRight: false },
  { words: ["open", "angle"], text: "<", tightLeft: true, tightRight: true },
  { words: ["close", "angle"], text: ">", tightLeft: true, tightRight: false },
  { words: ["less", "than"], text: "<", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["greater", "than"], text: ">", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["fat", "arrow"], text: "=>", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["double", "arrow"], text: "=>", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["thin", "arrow"], text: "->", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["skinny", "arrow"], text: "->", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["triple", "equals"], text: "===", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["double", "equals"], text: "==", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["not", "equals"], text: "!=", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["bang", "equals"], text: "!=", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["equal", "sign"], text: "=", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["at", "sign"], text: "@", tightLeft: false, tightRight: true },
  { words: ["at", "symbol"], text: "@", tightLeft: false, tightRight: true },
  { words: ["pound", "sign"], text: "#", tightLeft: true, tightRight: true },
  { words: ["dollar", "sign"], text: "$", tightLeft: false, tightRight: true },
  { words: ["back", "slash"], text: "\\", tightLeft: true, tightRight: true },
  { words: ["forward", "slash"], text: "/", tightLeft: true, tightRight: true },
  { words: ["back", "tick"], text: "`", tightLeft: false, tightRight: false, pairToggle: true },
  { words: ["single", "quote"], text: "'", tightLeft: false, tightRight: false, pairToggle: true },
  { words: ["double", "quote"], text: '"', tightLeft: false, tightRight: false, pairToggle: true },
  { words: ["semi", "colon"], text: ";", tightLeft: true, tightRight: false },
  { words: ["new", "paragraph"], text: "\n\n", tightLeft: true, tightRight: true },
  { words: ["new", "line"], text: "\n", tightLeft: true, tightRight: true },
  // Single-word symbols.
  { words: ["dot"], text: ".", tightLeft: true, tightRight: true },
  { words: ["period"], text: ".", tightLeft: true, tightRight: true },
  { words: ["underscore"], text: "_", tightLeft: true, tightRight: true },
  { words: ["dash"], text: "-", tightLeft: true, tightRight: true },
  { words: ["hyphen"], text: "-", tightLeft: true, tightRight: true },
  { words: ["minus"], text: "-", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["plus"], text: "+", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["star"], text: "*", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["asterisk"], text: "*", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["slash"], text: "/", tightLeft: true, tightRight: true },
  { words: ["backslash"], text: "\\", tightLeft: true, tightRight: true },
  { words: ["colon"], text: ":", tightLeft: true, tightRight: false },
  { words: ["semicolon"], text: ";", tightLeft: true, tightRight: false },
  { words: ["comma"], text: ",", tightLeft: true, tightRight: false },
  { words: ["equals"], text: "=", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["equal"], text: "=", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["arrow"], text: "=>", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["hash"], text: "#", tightLeft: true, tightRight: true },
  { words: ["hashtag"], text: "#", tightLeft: true, tightRight: true },
  { words: ["backtick"], text: "`", tightLeft: false, tightRight: false, pairToggle: true },
  { words: ["grave"], text: "`", tightLeft: false, tightRight: false, pairToggle: true },
  { words: ["quote"], text: '"', tightLeft: false, tightRight: false, pairToggle: true },
  { words: ["apostrophe"], text: "'", tightLeft: false, tightRight: false, pairToggle: true },
  { words: ["bang"], text: "!", tightLeft: true, tightRight: false },
  { words: ["percent"], text: "%", tightLeft: true, tightRight: false },
  { words: ["ampersand"], text: "&", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["pipe"], text: "|", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["tilde"], text: "~", tightLeft: false, tightRight: true },
  { words: ["caret"], text: "^", tightLeft: false, tightRight: false, spaceBeforeOperator: true },
  { words: ["dollar"], text: "$", tightLeft: false, tightRight: true },
  { words: ["newline"], text: "\n", tightLeft: true, tightRight: true },
  { words: ["space"], text: " ", tightLeft: true, tightRight: true },
].filter((r) => r.text !== "")

const CASE_PREFIXES: readonly { readonly words: readonly string[]; readonly kind: CaseKind }[] = [
  { words: ["screaming", "snake", "case"], kind: "screamingSnake" },
  { words: ["screaming", "snake"], kind: "screamingSnake" },
  { words: ["constant", "case"], kind: "screamingSnake" },
  { words: ["camel", "case"], kind: "camel" },
  { words: ["camelcase"], kind: "camel" },
  { words: ["pascal", "case"], kind: "pascal" },
  { words: ["pascalcase"], kind: "pascal" },
  { words: ["snake", "case"], kind: "snake" },
  { words: ["snakecase"], kind: "snake" },
  { words: ["kebab", "case"], kind: "kebab" },
  { words: ["kebabcase"], kind: "kebab" },
  { words: ["all", "caps"], kind: "allCaps" },
]

function matchWordsAt(tokens: readonly string[], index: number, words: readonly string[]): boolean {
  if (index + words.length > tokens.length) return false
  for (let j = 0; j < words.length; j++) {
    const clean = stripEdgePunct(tokens[index + j] ?? "").toLowerCase()
    if (clean !== words[j]) return false
  }
  return true
}

function matchCasePrefix(
  tokens: readonly string[],
  index: number,
): { readonly kind: CaseKind; readonly len: number } | undefined {
  for (const prefix of CASE_PREFIXES) {
    if (matchWordsAt(tokens, index, prefix.words)) {
      return { kind: prefix.kind, len: prefix.words.length }
    }
  }
  return undefined
}

function matchCodeSymbol(
  tokens: readonly string[],
  index: number,
  options: CodeFormatOptions,
): { readonly rule: SymbolRule; readonly len: number } | undefined {
  for (const rule of CODE_SYMBOL_RULES) {
    if (matchWordsAt(tokens, index, rule.words)) {
      if (rule.words.length === 1 && rule.words[0] === "arrow" && options.arrow) {
        return { rule: { ...rule, text: options.arrow }, len: 1 }
      }
      return { rule, len: rule.words.length }
    }
  }
  return undefined
}

interface EmittedPiece {
  readonly text: string
  readonly tightLeft: boolean
  readonly tightRight: boolean
  readonly isOpOrKeyword?: boolean
}

const OP_OR_KEYWORD_WORDS = new Set([
  "return",
  "if",
  "else",
  "for",
  "while",
  "throw",
  "await",
  "yield",
  "new",
  "typeof",
  "case",
  "export",
  "import",
  "const",
  "let",
  "var",
])

/**
 * Formats code-mode dictation:
 * - Case transforms ("camel case use auth" -> "useAuth", "snake case max retries" -> "max_retries", ...)
 * - Symbols ("question mark dot" -> "?.", "open paren" -> "(", "backslash" -> "\\", ...)
 * - Spoken numbers ("one point two zero" -> "1.20", "double oh seven" -> "007")
 */
export function formatCode(input: string, options: CodeFormatOptions = {}): string {
  const tokens = input.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return ""

  const pieces: EmittedPiece[] = []
  const openPairs = new Set<string>()
  let i = 0

  while (i < tokens.length) {
    const casePrefix = matchCasePrefix(tokens, i)
    if (casePrefix) {
      i += casePrefix.len
      const words: string[] = []
      while (i < tokens.length) {
        if (matchCasePrefix(tokens, i) || matchCodeSymbol(tokens, i, options)) break
        const clean = stripEdgePunct(tokens[i]!)
        if (clean) words.push(clean)
        i++
      }
      const formatted = applyCaseKind(casePrefix.kind, words)
      if (formatted) {
        pieces.push({ text: formatted, tightLeft: false, tightRight: false })
      }
      continue
    }

    const sym = matchCodeSymbol(tokens, i, options)
    if (sym) {
      i += sym.len
      let { tightLeft, tightRight } = sym.rule
      const text = sym.rule.text

      if (sym.rule.pairToggle) {
        if (openPairs.has(text)) {
          openPairs.delete(text)
          tightLeft = true
          tightRight = false
        } else {
          openPairs.add(text)
          tightLeft = false
          tightRight = true
        }
      }

      // Open paren/bracket or hash keeps a space after operators/keywords (`x = (a, b)`, `x = #1`),
      // while attaching tight after identifiers/paths (`foo.bar()`, `auth.ts#20-45`).
      const prev = pieces.at(-1)
      if ((text === "(" || text === "[" || text === "#") && prev?.isOpOrKeyword) {
        tightLeft = false
      }

      pieces.push({
        text,
        tightLeft,
        tightRight,
        isOpOrKeyword: sym.rule.spaceBeforeOperator || text === "," || text === ";",
      })
      continue
    }

    const num = consumeSpokenNumber(tokens, i)
    if (num) {
      pieces.push({ text: num.value, tightLeft: false, tightRight: false })
      i = num.nextIndex
      continue
    }

    const rawTok = tokens[i]!
    const lower = stripEdgePunct(rawTok).toLowerCase()
    if (lower === "capital" && i + 1 < tokens.length && !matchCodeSymbol(tokens, i + 1, options)) {
      const nextTok = stripEdgePunct(tokens[i + 1]!)
      if (nextTok.length === 1) {
        pieces.push({ text: nextTok.toUpperCase(), tightLeft: false, tightRight: false })
        i += 2
        continue
      }
    }

    pieces.push({
      text: rawTok,
      tightLeft: false,
      tightRight: false,
      isOpOrKeyword: OP_OR_KEYWORD_WORDS.has(lower),
    })
    i++
  }

  let out = ""
  for (let p = 0; p < pieces.length; p++) {
    const piece = pieces[p]!
    const prev = pieces[p - 1]
    if (!prev) {
      out += piece.text
      continue
    }
    if (piece.text === " ") {
      if (!out.endsWith(" ") && !out.endsWith("\n")) {
        out += " "
      }
      continue
    }
    if (prev.text === " " || prev.tightRight || piece.tightLeft) {
      out += piece.text
    } else {
      out += ` ${piece.text}`
    }
  }
  return out
}

const SPELLING_SYMBOLS: readonly { readonly words: readonly string[]; readonly text: string }[] = [
  { words: ["at", "sign"], text: "@" },
  { words: ["question", "mark"], text: "?" },
  { words: ["exclamation", "mark"], text: "!" },
  { words: ["exclamation", "point"], text: "!" },
  { words: ["open", "paren"], text: "(" },
  { words: ["close", "paren"], text: ")" },
  { words: ["back", "slash"], text: "\\" },
  { words: ["forward", "slash"], text: "/" },
  { words: ["dot"], text: "." },
  { words: ["period"], text: "." },
  { words: ["underscore"], text: "_" },
  { words: ["dash"], text: "-" },
  { words: ["hyphen"], text: "-" },
  { words: ["slash"], text: "/" },
  { words: ["backslash"], text: "\\" },
  { words: ["colon"], text: ":" },
  { words: ["hash"], text: "#" },
  { words: ["at"], text: "@" },
  { words: ["plus"], text: "+" },
  { words: ["equals"], text: "=" },
  { words: ["space"], text: " " },
]

/**
 * Formats spelling mode: NATO phonetic alphabet, plain letters, one-letter
 * `"capital X"`, `"digit N"`, `"space"`, and basic symbols.
 * Output preserves exact character concatenation without auto-spacing.
 */
export function formatSpelling(input: string): string {
  const withoutPrefix = input.trim().replace(/^spell\s*:\s*/i, "")
  const rawTokens = withoutPrefix.split(/\s+/).filter(Boolean)
  let out = ""
  let capitalizeNext = false
  let expectDigit = false
  let i = 0

  while (i < rawTokens.length) {
    const clean = stripEdgePunct(rawTokens[i]!)
    const lower = clean.toLowerCase()
    if (!lower) {
      i++
      continue
    }

    if (lower === "capital" || lower === "cap" || lower === "uppercase") {
      capitalizeNext = true
      expectDigit = false
      i++
      continue
    }

    if (lower === "digit" || lower === "number") {
      expectDigit = true
      capitalizeNext = false
      i++
      continue
    }

    // Support spoken "x ray" as "x-ray" -> x.
    if (lower === "x" && stripEdgePunct(rawTokens[i + 1] ?? "").toLowerCase() === "ray") {
      out += capitalizeNext ? "X" : "x"
      capitalizeNext = false
      expectDigit = false
      i += 2
      continue
    }

    if (expectDigit) {
      expectDigit = false
      const d = DIGIT_WORDS[lower] ?? (/^\d+$/.test(lower) ? lower : undefined)
      if (d !== undefined) {
        out += d
        i++
        continue
      }
    }

    const nato = NATO_MAP[lower]
    if (nato !== undefined) {
      out += capitalizeNext ? nato.toUpperCase() : nato
      capitalizeNext = false
      i++
      continue
    }

    // Check symbols ("space", "at sign", "dot", ...).
    let matchedSym = false
    for (const sym of SPELLING_SYMBOLS) {
      if (matchWordsAt(rawTokens, i, sym.words)) {
        out += sym.text
        capitalizeNext = false
        i += sym.words.length
        matchedSym = true
        break
      }
    }
    if (matchedSym) continue

    const digit = DIGIT_WORDS[lower] ?? (/^\d+$/.test(lower) ? lower : undefined)
    if (digit !== undefined) {
      out += digit
      capitalizeNext = false
      i++
      continue
    }

    if (/^[a-zA-Z]$/.test(lower)) {
      out += capitalizeNext ? lower.toUpperCase() : lower
      capitalizeNext = false
      i++
      continue
    }

    // Unknown token: pass through lowercased/original cleanly.
    out += capitalizeNext ? capitalizeWord(clean) : clean
    capitalizeNext = false
    i++
  }

  return out
}

interface ProseRule {
  readonly words: readonly string[]
  readonly text: string
  readonly isNewline?: boolean
}

const PROSE_RULES: readonly ProseRule[] = [
  { words: ["new", "paragraph"], text: "\n\n", isNewline: true },
  { words: ["new", "line"], text: "\n", isNewline: true },
  { words: ["newline"], text: "\n", isNewline: true },
  { words: ["exclamation", "mark"], text: "!" },
  { words: ["exclamation", "point"], text: "!" },
  { words: ["question", "mark"], text: "?" },
  { words: ["full", "stop"], text: "." },
  { words: ["semi", "colon"], text: ";" },
  { words: ["period"], text: "." },
  { words: ["comma"], text: "," },
  { words: ["semicolon"], text: ";" },
  { words: ["colon"], text: ":" },
  { words: ["ellipsis"], text: "..." },
]

/**
 * Formats spoken punctuation words in prose mode ("period", "comma", "new line",
 * "new paragraph", "question mark", "exclamation mark", "colon", "semicolon").
 */
export function formatProse(input: string): string {
  const tokens = input.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return ""

  let out = ""
  let afterNewline = false
  let i = 0

  while (i < tokens.length) {
    let matched: ProseRule | undefined
    for (const rule of PROSE_RULES) {
      if (matchWordsAt(tokens, i, rule.words)) {
        matched = rule
        break
      }
    }

    if (matched) {
      // Trim trailing horizontal space before attaching punctuation or newline.
      out = out.replace(/[ \t]+$/g, "")
      out += matched.text
      afterNewline = Boolean(matched.isNewline)
      i += matched.words.length
      continue
    }

    const tok = tokens[i]!
    if (!out || afterNewline) {
      out += tok
      afterNewline = false
    } else if (/^[,.;:!?]/.test(tok)) {
      out += tok
    } else {
      out += ` ${tok}`
    }
    i++
  }

  return out
}
