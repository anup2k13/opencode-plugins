import { describe, expect, test } from "bun:test"
import {
  extractOriginalPayload,
  normalizeText,
  normalizeUtterance,
  numberToWord,
  parseSpokenNumber,
  wordToNumber,
} from "../../src/control/normalize.ts"

describe("normalizeUtterance", () => {
  test("lowercases, strips punctuation and preserves original text", () => {
    const out = normalizeUtterance("Open a New Session!")
    expect(out.text).toBe("open a new session")
    expect(out.tokens).toEqual(["open", "a", "new", "session"])
    expect(out.original).toBe("Open a New Session!")
    expect(out.cleanedOriginal).toBe("Open a New Session!")
  })

  test("strips ASR non-speech markers without corrupting real text", () => {
    const out = normalizeUtterance("[BLANK_AUDIO] <|en|> Open a new session (music) ♪")
    expect(out.cleanedOriginal).toBe("Open a new session")
    expect(out.text).toBe("open a new session")
  })

  test("converts number words to digits and handles ordinals", () => {
    expect(normalizeUtterance("tab three").text).toBe("tab 3")
    expect(normalizeUtterance("second").text).toBe("2")
    expect(normalizeUtterance("the second one").text).toBe("the 2 one")
    expect(normalizeUtterance("option one").text).toBe("option 1")
    expect(normalizeUtterance("twenty third").text).toBe("23")
    expect(normalizeUtterance("1st tab").text).toBe("1 tab")
    expect(normalizeUtterance("wait a second").text).toBe("wait a second")
  })

  test("bidirectional number helpers convert between words and digits", () => {
    expect(numberToWord(3)).toBe("three")
    expect(numberToWord(21)).toBe("twenty one")
    expect(wordToNumber("three")).toBe(3)
    expect(wordToNumber("second")).toBe(2)
    expect(wordToNumber("to", true)).toBe(2)
    expect(wordToNumber("to", false)).toBeUndefined()
    expect(parseSpokenNumber(["twenty", "three"])).toEqual({ value: 23, consumed: 2 })
  })

  test("normalizes ASR confusions for product terms", () => {
    expect(normalizeUtterance("Hey open code, switch to oh pus").text).toBe("switch to opus")
    expect(normalizeUtterance("open-code settings").text).toBe("opencode settings")
    expect(normalizeUtterance("switch to high coo").text).toBe("switch to haiku")
    expect(normalizeUtterance("toggle side bar").text).toBe("toggle sidebar")
    expect(normalizeUtterance("list m c p servers").text).toBe("list mcp servers")
    expect(normalizeUtterance("clawed sonnet").text).toBe("claude sonnet")
  })

  test("removes routing fillers while keeping original text and raw tokens", () => {
    const out = normalizeUtterance("Um, could you please open a new session, thanks?")
    expect(out.text).toBe("open a new session")
    expect(out.withFillers).toBe("um could you please open a new session thanks")
    expect(out.original).toBe("Um, could you please open a new session, thanks?")
  })

  test("protects payload after explicit prefixes from filler stripping", () => {
    const out = normalizeUtterance("Um, could you ask: please fix auth.ts, thanks?")
    expect(out.tokens[0]).toBe("ask")
    expect(extractOriginalPayload(out, 1)).toBe("please fix auth.ts, thanks?")
  })

  test("expands contractions cleanly", () => {
    expect(normalizeUtterance("don't open a new session").text).toBe("do not open a new session")
    expect(normalizeUtterance("what's it doing?").text).toBe("what is it doing")
    expect(normalizeUtterance("I'm done, can't run it").text).toBe("i am done can not run it")
  })

  test("recognises filler-only utterances", () => {
    const out = normalizeUtterance("um, uh, hmm")
    expect(out.text).toBe("")
    expect(out.fillerOnly).toBe(true)
  })

  test("normalizeText keeps conversational words for catalog titles", () => {
    expect(normalizeText("Can You Connect Open-Code?")).toBe("can you connect opencode")
    expect(normalizeText("/team/review")).toBe("slash team review")
  })
})
