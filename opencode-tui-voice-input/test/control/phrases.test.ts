import { describe, expect, test } from "bun:test"
import {
  BUILTIN_COMMAND_IDS,
  COMMAND_RISK_BY_ID,
  PHRASE_BY_COMMAND_ID,
  PHRASE_TABLE,
  SLOT_GRAMMARS,
} from "../../src/control/phrases/en.ts"

describe("phrases/en", () => {
  test("covers the documented built-in OpenCode command inventory", () => {
    expect(BUILTIN_COMMAND_IDS.size).toBeGreaterThanOrEqual(235)
    expect(BUILTIN_COMMAND_IDS.has("session.new")).toBe(true)
    expect(BUILTIN_COMMAND_IDS.has("diff.next_file")).toBe(true)
    expect(BUILTIN_COMMAND_IDS.has("app.exit")).toBe(true)
    expect(BUILTIN_COMMAND_IDS.has("terminal.suspend")).toBe(true)
  })

  test("every phrase entry has unique ID, non-empty normalised phrases and valid risk tier", () => {
    const ids = new Set<string>()
    for (const entry of PHRASE_TABLE) {
      expect(ids.has(entry.id)).toBe(false)
      ids.add(entry.id)
      expect(entry.phrases.length).toBeGreaterThan(0)
      for (const phrase of entry.phrases) {
        expect(phrase.length).toBeGreaterThan(0)
        expect(phrase).toBe(phrase.toLowerCase())
      }
      expect(["low", "medium", "high", "forbidden"]).toContain(entry.risk)
      if (entry.risk === "forbidden") {
        expect(entry.action).toBeNull()
        expect(entry.forbiddenReason).toBeTruthy()
      }
    }
  })

  test("includes required natural phrasings and risk tiers", () => {
    const sessionNew = PHRASE_BY_COMMAND_ID.get("session.new")
    expect(sessionNew?.phrases).toContain("new session")
    expect(sessionNew?.phrases).toContain("open a new session")
    expect(sessionNew?.phrases).toContain("start fresh")
    expect(sessionNew?.phrases).toContain("new chat")
    expect(sessionNew?.risk).toBe("low")

    expect(COMMAND_RISK_BY_ID["session.delete"]).toBe("high")
    expect(COMMAND_RISK_BY_ID["app.exit"]).toBe("high")
    expect(COMMAND_RISK_BY_ID["service.restart"]).toBe("high")
    expect(COMMAND_RISK_BY_ID["session.undo"]).toBe("high")
    expect(COMMAND_RISK_BY_ID["terminal.suspend"]).toBe("forbidden")

    const always = PHRASE_TABLE.find((e) => e.id === "permission.always")
    expect(always?.risk).toBe("forbidden")
    expect(always?.action).toBeNull()
    expect(always?.phrases).toContain("always allow")
  })

  test("marks context-dependent diff navigation phrases as diff-only", () => {
    const diffNext = PHRASE_TABLE.find((e) => e.id === "diff.next_file.context")
    expect(diffNext?.commandID).toBe("diff.next_file")
    expect(diffNext?.phrases).toContain("next")
    expect(diffNext?.context?.overlay).toBe("diff")
  })

  test("exports slot grammars for models, agents, sessions, tabs and numbers", () => {
    const kinds = new Set(SLOT_GRAMMARS.map((g) => g.kind))
    expect(kinds.has("switchModel")).toBe(true)
    expect(kinds.has("switchAgent")).toBe(true)
    expect(kinds.has("openSession")).toBe(true)
    expect(kinds.has("tabSelect")).toBe(true)
    expect(kinds.has("renameSession")).toBe(true)
    expect(kinds.has("selectNumber")).toBe(true)
  })
})
