import { describe, expect, test } from "bun:test"
import { cleanTranscript, joinPieces, phraseRegExp, wordCount } from "../src/text.ts"

const base = { cleanup: "full" as const, voiceCommands: false, replacements: {}, speechSeconds: 5 }

describe("cleanTranscript", () => {
  test("strips model annotations", () => {
    expect(cleanTranscript("[BLANK_AUDIO] hello there (music) <|en|>", base).text).toBe("Hello there")
  })

  test("drops phantom phrases on near-silence only", () => {
    expect(cleanTranscript("Thank you for watching!", { ...base, speechSeconds: 1 }).text).toBe("")
    expect(cleanTranscript("Thank you.", { ...base, speechSeconds: 1 }).text).toBe("")
    expect(cleanTranscript("Thank you.", { ...base, speechSeconds: 4 }).text).toBe("Thank you.")
  })

  test("removes filler words and tidies punctuation", () => {
    expect(cleanTranscript("Um, so, uh, run the tests.", base).text).toBe("Run the tests.")
    expect(cleanTranscript("Fix the bug uhm in the parser", base).text).toBe("Fix the bug in the parser.")
    expect(cleanTranscript("Fix the bug uhm in the parser", { ...base, cleanup: "off" as const }).text).toBe("Fix the bug uhm in the parser")
  })

  test("does not eat words that merely contain filler letters", () => {
    expect(cleanTranscript("The umbrella and humble hummus", base).text).toBe("The umbrella and humble hummus.")
  })

  test("applies vocabulary replacements ignoring case, spaces and hyphens", () => {
    const replacements = { "use auth": "useAuth", "open code": "OpenCode", "type script": "TypeScript" }
    const out = cleanTranscript("Refactor the Use-Auth hook in open code using typescript", { ...base, replacements }).text
    expect(out).toBe("Refactor the useAuth hook in OpenCode using TypeScript.")
  })

  test("replacements do not match inside other words", () => {
    expect(cleanTranscript("the cartoon is fun", { ...base, replacements: { car: "automobile" } }).text).toBe("The cartoon is fun.")
  })

  test("voice commands: new line, paragraph, send it", () => {
    const options = { ...base, voiceCommands: true }
    expect(cleanTranscript("First point new line second point", options)).toEqual({ text: "First point\nSecond point", submit: false })
    expect(cleanTranscript("Intro. New paragraph. Body.", options).text).toBe("Intro.\n\nBody.")
    expect(cleanTranscript("Run all the tests, send it.", options)).toEqual({ text: "Run all the tests.", submit: true })
    expect(cleanTranscript("Run all the tests, send it.", base)).toEqual({ text: "Run all the tests, send it.", submit: false })
  })

  test("fixes ALL-CAPS output (SenseVoice)", () => {
    expect(cleanTranscript("REFACTOR THE HOOK. THEN RUN THE TESTS", base).text).toBe("Refactor the hook. Then run the tests.")
  })

  test("keeps non-latin text untouched", () => {
    expect(cleanTranscript("मुझे टेस्ट चलाने हैं", base).text).toBe("मुझे टेस्ट चलाने हैं")
    expect(cleanTranscript("请运行测试", base).text).toBe("请运行测试")
  })
})

describe("helpers", () => {
  test("joinPieces", () => {
    expect(joinPieces(["Hello there.", " ", "How are you?"])).toBe("Hello there. How are you?")
    expect(joinPieces(["Hello", ", world"])).toBe("Hello, world")
  })

  test("wordCount", () => {
    expect(wordCount("run the tests now")).toBe(4)
    expect(wordCount(" , . ")).toBe(0)
  })

  test("phraseRegExp escapes regex characters", () => {
    expect("c++ rocks".replace(phraseRegExp("c++")!, "C++")).toBe("C++ rocks")
    expect(phraseRegExp("   ")).toBeUndefined()
  })
})
