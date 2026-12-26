import { expect, test } from "bun:test"
import { buildModelCatalog, family, splitEffort, stripEffortFromName } from "../src/models"

test("splitEffort and family parse effort suffixes without breaking standalone IDs", () => {
  expect(splitEffort("gemini-helium-high")).toEqual({ base: "gemini-helium", effort: "high" })
  expect(splitEffort("gemini-helium-xhigh")).toEqual({ base: "gemini-helium", effort: "xhigh" })
  expect(splitEffort("claude-opus-4-5-thinking-low")).toEqual({ base: "claude-opus-4-5-thinking", effort: "low" })
  expect(splitEffort("orchestrator-neon")).toEqual({ base: "orchestrator-neon" })
  expect(splitEffort("high")).toEqual({ base: "high" })
  expect(splitEffort("-high")).toEqual({ base: "-high" })
  expect(family("gemini-4-hydrogen-medium")).toBe("gemini-4-hydrogen")
  expect(family("orchestrator-neon")).toBe("orchestrator-neon")
})

test("stripEffortFromName removes parenthesized, combined, and space-separated effort labels", () => {
  expect(stripEffortFromName("Gemini Helium (High)", "high")).toBe("Gemini Helium")
  expect(stripEffortFromName("Gemini Helium (XHigh)", "xhigh")).toBe("Gemini Helium")
  expect(stripEffortFromName("Gemini Helium (Extra High)", "xhigh")).toBe("Gemini Helium")
  expect(stripEffortFromName("Gemini Helium (X-High)", "xhigh")).toBe("Gemini Helium")
  expect(stripEffortFromName("Claude Opus 4.5 (Thinking, High)", "high")).toBe("Claude Opus 4.5 (Thinking)")
  expect(stripEffortFromName("Claude Opus 4.5 (High, Thinking)", "high")).toBe("Claude Opus 4.5 (Thinking)")
  expect(stripEffortFromName("Claude Opus 4.5 (Thinking) (Low)", "low")).toBe("Claude Opus 4.5 (Thinking)")
  expect(stripEffortFromName("Example Low", "low")).toBe("Example")
  expect(stripEffortFromName("Gemini 4 Neon - Medium", "medium")).toBe("Gemini 4 Neon")
  expect(stripEffortFromName("Max", "max")).toBe("Max")
})

test("buildModelCatalog collapses multi-tier families into one model with sorted effort variants", () => {
  const catalog = buildModelCatalog([
    { id: "gemini-helium-high", name: "Gemini Helium (High)" },
    { id: "gemini-helium-xhigh", name: "Gemini Helium (XHigh)" },
    { id: "gemini-helium-low", name: "Gemini Helium (Low)" },
    { id: "gemini-helium-medium", name: "Gemini Helium (Medium)" },
    { id: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
    { id: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
    { id: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
    { id: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
    { id: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
    { id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
    { id: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" },
    { id: "orchestrator-neon", name: "Orchestrator (Neon)" },
    { id: "gemini-pro-agent", name: "Gemini 3.1 Pro (High)" },
    { id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" },
    { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
  ])

  expect(catalog.models.map(m => ({ id: m.id, name: m.name, variants: m.variants, defaultRawId: m.defaultRawId }))).toEqual([
    { id: "gemini-helium", name: "Gemini Helium", variants: ["low", "medium", "high", "xhigh"], defaultRawId: "gemini-helium-high" },
    { id: "gemini-4-carbon", name: "Gemini 4 Carbon", variants: ["low", "medium", "high"], defaultRawId: "gemini-4-carbon-medium" },
    { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", variants: ["low", "medium", "high", "xhigh"], defaultRawId: "gemini-4-hydrogen-high" },
    { id: "orchestrator-neon", name: "Orchestrator (Neon)", variants: [], defaultRawId: "orchestrator-neon" },
    { id: "gemini-pro-agent", name: "Gemini 3.1 Pro (High)", variants: [], defaultRawId: "gemini-pro-agent" },
    { id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)", variants: [], defaultRawId: "gemini-3.1-pro-low" },
    { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)", variants: [], defaultRawId: "gpt-oss-120b-medium" },
  ])

  // Resolving grouped models maps each variant to its exact raw ID and carries the family ID.
  expect(catalog.resolve("gemini-helium", undefined)).toEqual({
    rawModel: "gemini-helium-high",
    familyModel: "gemini-helium",
  })
  expect(catalog.resolve("gemini-helium", "default")).toEqual({
    rawModel: "gemini-helium-high",
    familyModel: "gemini-helium",
  })
  expect(catalog.resolve("gemini-helium", "xhigh")).toEqual({
    rawModel: "gemini-helium-xhigh",
    familyModel: "gemini-helium",
    effort: "xhigh",
  })
  expect(catalog.resolve("gemini-4-carbon", "default")).toEqual({
    rawModel: "gemini-4-carbon-medium",
    familyModel: "gemini-4-carbon",
  })
  expect(catalog.resolve("orchestrator-neon", "default")).toEqual({
    rawModel: "orchestrator-neon",
  })
  // Even direct resolution of a legacy suffixed ID works (e.g. during compaction).
  expect(catalog.resolve("gemini-helium-low", undefined)).toEqual({
    rawModel: "gemini-helium-low",
    familyModel: "gemini-helium",
    effort: "low",
  })
})

test("buildModelCatalog handles mixed bare + suffixed entries and deduplicates raw IDs", () => {
  const catalog = buildModelCatalog([
    { id: "gemini-4-neon", name: "Gemini 4 Neon" },
    { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
    { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
  ])
  expect(catalog.models).toHaveLength(1)
  expect(catalog.models[0]).toMatchObject({
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    variants: ["low", "high"],
    grouped: true,
    defaultRawId: "gemini-4-neon",
  })
  expect(catalog.resolve("gemini-4-neon", "default")).toEqual({
    rawModel: "gemini-4-neon",
    familyModel: "gemini-4-neon",
  })
  expect(catalog.resolve("gemini-4-neon", "high")).toEqual({
    rawModel: "gemini-4-neon-high",
    familyModel: "gemini-4-neon",
    effort: "high",
  })
})

test("migrateModel upgrades legacy effort-suffixed IDs while preserving explicit variants", () => {
  const catalog = buildModelCatalog([
    { id: "gemini-helium-low", name: "Gemini Helium (Low)" },
    { id: "gemini-helium-high", name: "Gemini Helium (High)" },
    { id: "gemini-helium-xhigh", name: "Gemini Helium (XHigh)" },
    { id: "example-low", name: "Example Low" },
  ])
  expect(catalog.migrateModel("gemini-helium-high", undefined)).toEqual({ id: "gemini-helium", variant: "high" })
  expect(catalog.migrateModel("gemini-helium-high", "default")).toEqual({ id: "gemini-helium", variant: "high" })
  expect(catalog.migrateModel("gemini-helium-high", "xhigh")).toEqual({ id: "gemini-helium", variant: "xhigh" })
  expect(catalog.migrateModel("gemini-helium-high", "invalid")).toEqual({ id: "gemini-helium", variant: "high" })
  expect(catalog.migrateModel("gemini-helium", "high")).toBeUndefined()
  expect(catalog.migrateModel("example-low", undefined)).toBeUndefined()
  expect(catalog.migrateModel("unknown-model", undefined)).toBeUndefined()
})

test("resolveSubagentModel accepts grouped IDs, model#variant syntax, and legacy effort-suffixed IDs", () => {
  const catalog = buildModelCatalog([
    { id: "gemini-helium-low", name: "Gemini Helium (Low)" },
    { id: "gemini-helium-high", name: "Gemini Helium (High)" },
    { id: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
    { id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
  ])
  expect(catalog.resolveSubagentModel(undefined)?.model.id).toBe("gemini-helium")
  expect(catalog.resolveSubagentModel(undefined)?.variant).toBeUndefined()
  expect(catalog.resolveSubagentModel("gemini-4-hydrogen")?.model.id).toBe("gemini-4-hydrogen")
  expect(catalog.resolveSubagentModel("gemini-4-hydrogen")?.variant).toBeUndefined()
  expect(catalog.resolveSubagentModel("gemini-4-hydrogen#medium")).toMatchObject({ model: { id: "gemini-4-hydrogen" }, variant: "medium" })
  expect(catalog.resolveSubagentModel("gemini-4-hydrogen-medium")).toMatchObject({ model: { id: "gemini-4-hydrogen" }, variant: "medium" })
  expect(catalog.resolveSubagentModel("missing")?.model.id).toBe("gemini-helium")
  expect(catalog.resolveSubagentModel("missing")?.variant).toBeUndefined()
  expect(buildModelCatalog([]).resolveSubagentModel("anything")).toBeUndefined()
})
