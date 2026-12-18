import { describe, expect, test } from "bun:test"
import { buildCatalog, doubleMetaphone, searchCatalog, tokenSimilarity } from "../../src/control/catalog.ts"

describe("catalog phonetic and token matching", () => {
  test("doubleMetaphone groups phonetically similar English/tech words", () => {
    expect(doubleMetaphone("claude")[0]).toBe(doubleMetaphone("clawed")[0])
    expect(doubleMetaphone("haiku")[0]).toBe(doubleMetaphone("hyku")[0])
    expect(doubleMetaphone("phoenix")[0]).toBe(doubleMetaphone("feenix")[0])
    expect(doubleMetaphone("deploy")[0]).toBe(doubleMetaphone("diploy")[0])
    expect(tokenSimilarity("preview", "prevew")).toBeGreaterThan(0.85)
  })

  test("marks builtin vs plugin/unknown command origins accurately", () => {
    const catalog = buildCatalog({
      hostCommands: [
        { id: "session.new", title: "Create new session", enabled: true },
        { id: "acme.deploy", title: "Deploy preview", group: "Acme", enabled: true },
        { id: "mystery", title: "Mystery command", enabled: true },
        { id: "terminal.suspend", title: "Suspend", enabled: true },
      ],
      serverCommands: [
        { name: "review", description: "Review code" },
        { name: "btw", description: "Side question" },
      ],
      agents: [
        { id: "plan", name: "Plan" },
        { id: "reviewer", name: "Reviewer" },
      ],
      models: [
        { providerID: "anthropic", modelID: "claude-opus-4-6", name: "Claude Opus 4.6" },
        { providerID: "anthropic", modelID: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
      ],
      sessions: [{ id: "ses_1", title: "Auth refactor" }],
      mcpServers: [{ name: "github", description: "GitHub MCP" }],
    })

    expect(catalog.metaByKey.get("cmd:session.new")?.entry.origin).toBe("builtin")
    expect(catalog.metaByKey.get("cmd:acme.deploy")?.entry.origin).toBe("plugin")
    expect(catalog.metaByKey.get("cmd:mystery")?.entry.origin).toBe("unknown")
    // Forbidden commands are excluded from runnable entries.
    expect(catalog.metaByKey.has("cmd:terminal.suspend")).toBe(false)

    expect(catalog.metaByKey.get("slash:btw")?.entry.origin).toBe("builtin")
    expect(catalog.metaByKey.get("slash:review")?.entry.origin).toBe("project")
    expect(catalog.metaByKey.get("agent:plan")?.entry.origin).toBe("builtin")
    expect(catalog.metaByKey.get("agent:reviewer")?.entry.origin).toBe("project")
  })

  test("fuzzy and phonetic search matches plugin commands and rejects over-long coding prose", () => {
    const catalog = buildCatalog({
      hostCommands: [{ id: "acme.deploy", title: "Deploy preview", enabled: true }],
    })

    const typoHit = searchCatalog("diploy prevew", catalog, { kinds: ["command"] })
    expect(typoHit[0]?.entry.commandID).toBe("acme.deploy")
    expect(typoHit[0]?.score).toBeGreaterThan(0.8)

    const longProse = searchCatalog("open a new session handler in auth.ts", catalog, { kinds: ["command"] })
    const sessionNewHit = longProse.find((m) => m.entry.commandID === "session.new")
    // Query coverage is only ~0.5 because of unexplained trailing coding tokens.
    expect(sessionNewHit?.queryCoverage ?? 0).toBeLessThan(0.65)
  })

  test("respects disabled host commands unless includeDisabled is true", () => {
    const catalog = buildCatalog({
      hostCommands: [{ id: "diff.next_file", title: "Next diff file", enabled: false }],
    })
    expect(searchCatalog("next diff file", catalog, { kinds: ["command"] }).some((m) => m.entry.commandID === "diff.next_file")).toBe(
      false,
    )
    expect(
      searchCatalog("next diff file", catalog, { kinds: ["command"], includeDisabled: true }).some(
        (m) => m.entry.commandID === "diff.next_file",
      ),
    ).toBe(true)
  })

  test("disambiguates models accurately when multiple models share a family", () => {
    const catalog = buildCatalog({
      models: [
        { providerID: "anthropic", modelID: "claude-opus-4-5", name: "Claude Opus 4.5" },
        { providerID: "anthropic", modelID: "claude-opus-4-6", name: "Claude Opus 4.6" },
        { providerID: "anthropic", modelID: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
      ],
    })

    const opusMatches = searchCatalog("opus", catalog, { kinds: ["model"] })
    expect(opusMatches.length).toBe(2)
    expect(opusMatches[0]?.score).toBe(opusMatches[1]?.score)

    const specificOpus = searchCatalog("opus 4 6", catalog, { kinds: ["model"] })
    expect(specificOpus[0]?.meta.model?.modelID).toBe("claude-opus-4-6")
    expect(specificOpus[0]!.score).toBeGreaterThan(specificOpus[1]!.score)
  })
})
