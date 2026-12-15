import { describe, expect, test } from "bun:test"
import { acceptPolished, buildPrompt, formatAiChoice, isLocalEndpoint, parseAiChoice, PolishRejected } from "../src/polish.ts"

describe("model choice", () => {
  test("parses settings values", () => {
    expect(parseAiChoice("")).toBeUndefined()
    expect(parseAiChoice("off")).toBe("off")
    expect(parseAiChoice("current")).toBe("current")
    expect(parseAiChoice("claude-agent/haiku")).toEqual({ providerID: "claude-agent", id: "haiku" })
    // OpenRouter model IDs contain slashes themselves.
    expect(parseAiChoice("openrouter/deepseek/deepseek-v4.1-flash")).toEqual({ providerID: "openrouter", id: "deepseek/deepseek-v4.1-flash" })
    expect(parseAiChoice("nope")).toBeUndefined()
    expect(formatAiChoice({ providerID: "openrouter", id: "a/b" })).toBe("openrouter/a/b")
  })

  test("detects models running on this computer", () => {
    expect(isLocalEndpoint("http://localhost:11434/v1", "custom")).toBe(true)
    expect(isLocalEndpoint("http://127.0.0.1:1234/v1", "custom")).toBe(true)
    expect(isLocalEndpoint("http://[::1]:8080", "custom")).toBe(true)
    expect(isLocalEndpoint("http://my-mac.local:8080", "custom")).toBe(true)
    expect(isLocalEndpoint(undefined, "ollama")).toBe(true)
    expect(isLocalEndpoint("https://openrouter.ai/api/v1", "openrouter")).toBe(false)
    expect(isLocalEndpoint(undefined, "anthropic")).toBe(false)
    expect(isLocalEndpoint("not a url", "x")).toBe(false)
  })
})

describe("prompt", () => {
  test("wraps the transcript and forbids answering it", () => {
    const prompt = buildPrompt("how do I reverse a list", { vocabulary: ["useAuth"], instructions: "Use British spelling." })
    expect(prompt).toContain("<transcript>\nhow do I reverse a list\n</transcript>")
    expect(prompt).toContain("do NOT answer")
    expect(prompt).toContain("useAuth")
    expect(prompt).toContain("Use British spelling.")
  })
})

describe("accepting the model's answer", () => {
  const input = "Okay so um I want to, I want you to uh refactor the the login page, no wait, the signup page."

  test("normal rewrite", () => {
    expect(acceptPolished(input, "I want you to refactor the signup page.")).toBe("I want you to refactor the signup page.")
  })

  test("strips wrappers", () => {
    expect(acceptPolished(input, "Here is the rewritten message:\nI want you to refactor the signup page.")).toBe("I want you to refactor the signup page.")
    expect(acceptPolished(input, '"I want you to refactor the signup page."')).toBe("I want you to refactor the signup page.")
    expect(acceptPolished(input, "<transcript>I want you to refactor the signup page.</transcript>")).toBe("I want you to refactor the signup page.")
  })

  test("rejects an answer instead of a rewrite", () => {
    const essay = "Sure! To reverse a list in Python you can use slicing, for example items[::-1], or call the reverse method, which works in place and returns None. ".repeat(3)
    expect(() => acceptPolished("um how do I reverse a list in python", essay)).toThrow(PolishRejected)
  })

  test("rejects empty or gutted output", () => {
    expect(() => acceptPolished(input, "  ")).toThrow(PolishRejected)
    expect(() => acceptPolished(input, "Okay.")).toThrow(PolishRejected)
  })
})
