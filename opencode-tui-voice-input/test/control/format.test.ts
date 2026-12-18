import { describe, expect, test } from "bun:test"
import {
  formatCode,
  formatNumbers,
  formatProse,
  formatSpelling,
  toAllCaps,
  toCamelCase,
  toKebabCase,
  toPascalCase,
  toScreamingSnakeCase,
  toSnakeCase,
} from "../../src/control/format.ts"

describe("case helpers", () => {
  test("camel, pascal, snake, kebab, screaming snake, all caps", () => {
    expect(toCamelCase(["use", "auth"])).toBe("useAuth")
    expect(toPascalCase(["use", "auth"])).toBe("UseAuth")
    expect(toSnakeCase(["max", "retries"])).toBe("max_retries")
    expect(toKebabCase(["max", "retries"])).toBe("max-retries")
    expect(toScreamingSnakeCase(["max", "retries"])).toBe("MAX_RETRIES")
    expect(toScreamingSnakeCase(["http", "two"])).toBe("HTTP_2")
    expect(toAllCaps(["http"])).toBe("HTTP")
  })
})

describe("formatCode", () => {
  test("inline case prefixes", () => {
    expect(formatCode("camel case use auth")).toBe("useAuth")
    expect(formatCode("pascal case auth provider")).toBe("AuthProvider")
    expect(formatCode("snake case max retries")).toBe("max_retries")
    expect(formatCode("kebab case voice input")).toBe("voice-input")
    expect(formatCode("screaming snake max retries")).toBe("MAX_RETRIES")
    expect(formatCode("screaming snake http two")).toBe("HTTP_2")
    expect(formatCode("all caps http")).toBe("HTTP")
  })

  test("symbols and compound expressions", () => {
    expect(formatCode("foo dot bar open paren close paren")).toBe("foo.bar()")
    expect(formatCode("foo question mark dot bar open paren close paren")).toBe("foo?.bar()")
    expect(formatCode("src slash auth dot ts")).toBe("src/auth.ts")
    expect(formatCode("C colon backslash users backslash admin")).toBe("C:\\users\\admin")
    expect(formatCode("snake case max retries equals five")).toBe("max_retries = 5")
    expect(formatCode("x arrow x dot id")).toBe("x => x.id")
    expect(formatCode("x thin arrow y")).toBe("x -> y")
    expect(formatCode("x arrow x dot y", { arrow: "->" })).toBe("x -> x.y")
    expect(formatCode("at sign src slash auth dot ts hash twenty dash forty five")).toBe("@src/auth.ts#20-45")
    expect(formatCode("use backtick camel case use auth backtick")).toBe("use `useAuth`")
    expect(formatCode("a underscore b dash c colon d")).toBe("a_b-c: d")
    expect(formatCode("camel case get user dot name open paren close paren")).toBe("getUser.name()")
  })

  test("numbers inside code mode", () => {
    expect(formatCode("one point two zero")).toBe("1.20")
    expect(formatCode("double oh seven")).toBe("007")
    expect(formatCode("const port equals three thousand")).toBe("const port = 3000")
  })
})

describe("formatNumbers", () => {
  test("decimals, leading/trailing zeros, multipliers, and cardinals", () => {
    expect(formatNumbers("one point two zero")).toBe("1.20")
    expect(formatNumbers("double oh seven")).toBe("007")
    expect(formatNumbers("triple zero")).toBe("000")
    expect(formatNumbers("zero point zero five")).toBe("0.05")
    expect(formatNumbers("one hundred twenty three")).toBe("123")
    expect(formatNumbers("four oh four")).toBe("404")
    expect(formatNumbers("oh wait")).toBe("oh wait")
  })
})

describe("formatSpelling", () => {
  test("NATO alphabet, plain letters, capital X, digit N, and space", () => {
    expect(formatSpelling("spell: capital alpha bravo digit seven")).toBe("Ab7")
    expect(formatSpelling("Capital Alpha, Bravo, digit zero, digit seven")).toBe("Ab07")
    expect(formatSpelling("capital a b space digit three")).toBe("Ab 3")
    expect(formatSpelling("capital echo underscore digit one")).toBe("E_1")
    expect(
      formatSpelling(
        "alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey x-ray yankee zulu",
      ),
    ).toBe("abcdefghijklmnopqrstuvwxyz")
  })
})

describe("formatProse", () => {
  test("spoken punctuation in prose mode", () => {
    expect(formatProse("hello comma world period")).toBe("hello, world.")
    expect(formatProse("first line new line second line")).toBe("first line\nsecond line")
    expect(formatProse("intro period new paragraph body period")).toBe("intro.\n\nbody.")
    expect(formatProse("is it done question mark")).toBe("is it done?")
    expect(formatProse("watch out exclamation mark")).toBe("watch out!")
  })
})
