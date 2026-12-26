export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type Effort = (typeof EFFORT_ORDER)[number]

export const EFFORT_SUFFIX_RE = /-(none|minimal|low|medium|high|xhigh|max)$/

const EFFORT_RANK = new Map<string, number>(EFFORT_ORDER.map((e, i) => [e, i]))

const EFFORT_LABEL_PATTERN: Record<Effort, string> = {
  none: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "(?:x[\\s-]?high|extra[\\s-]?high)",
  max: "max",
}

export interface RawModel {
  readonly id: string
  readonly name: string
}

export interface CatalogModel {
  readonly id: string
  readonly name: string
  readonly variants: readonly Effort[]
  /** True when multiple raw effort entries were collapsed into this model. */
  readonly grouped: boolean
  /** Exact raw ID from `agy models` to use when no explicit variant is selected. */
  readonly defaultRawId: string
  /** Exact raw ID from `agy models` for each advertised effort variant. */
  readonly rawByVariant: Readonly<Partial<Record<Effort, string>>>
}

export interface ResolvedTurnModel {
  /** Concrete raw `agy models` ID to send when ACP expects combined IDs (or doesn't advertise a list). */
  readonly rawModel: string
  /** Bare family ID to send when ACP advertises family IDs plus a separate `thought_level` option. */
  readonly familyModel?: string
  /** Explicit effort variant requested by the user (`undefined` for model default). */
  readonly effort?: string
}

export interface MigratedModel {
  readonly id: string
  readonly variant: Effort
}

export interface ModelCatalog {
  readonly models: readonly CatalogModel[]
  /** Resolve an OpenCode `(modelID, variant)` pair into the ACP model/effort parameters. */
  resolve(modelID: string, variant?: string): ResolvedTurnModel
  /** Map a legacy effort-suffixed model ID (e.g. `gemini-helium-high`) to its grouped model + variant. */
  migrateModel(modelID: string, variant?: string): MigratedModel | undefined
  /** Resolve `options.subagentModel` (grouped ID, `id#variant`, or legacy suffixed ID) with fallback. */
  resolveSubagentModel(configured?: string): { readonly model: CatalogModel; readonly variant?: Effort } | undefined
}

/** Strips a trailing effort suffix so effort variants of one model share one family key. */
export function family(id: string): string {
  return splitEffort(id).base
}

/** Splits an effort-suffixed raw ID like `gemini-helium-xhigh` into `{ base: "gemini-helium", effort: "xhigh" }`. */
export function splitEffort(id: string): { readonly base: string; readonly effort?: Effort } {
  const match = EFFORT_SUFFIX_RE.exec(id)
  if (!match || match.index === 0) return { base: id }
  return { base: id.slice(0, match.index), effort: match[1] as Effort }
}

/** Removes the effort tier label from a grouped model's display name (e.g. `Gemini Helium (High)` → `Gemini Helium`). */
export function stripEffortFromName(name: string, effort?: Effort): string {
  const trimmed = name.trim()
  if (!trimmed) return trimmed
  const label = effort ? EFFORT_LABEL_PATTERN[effort] : Object.values(EFFORT_LABEL_PATTERN).join("|")
  let cleaned = trimmed
    // "Gemini Helium (High)" or "Claude Opus 4.5 (Thinking) (High)"
    .replace(new RegExp(`\\s*\\(\\s*${label}\\s*\\)\\s*$`, "i"), "")
    // "Claude Opus 4.5 (Thinking, High)" or "Claude Opus 4.5 (Thinking - High)"
    .replace(new RegExp(`(?:,\\s*|\\s*[-·/]\\s*)${label}\\s*\\)\\s*$`, "i"), ")")
    // "Claude Opus 4.5 (High, Thinking)"
    .replace(new RegExp(`\\(\\s*${label}(?:,\\s*|\\s*[-·/]\\s*)([^)]+)\\)\\s*$`, "i"), "($1)")
  if (cleaned === trimmed) {
    // "Example Low" or "Gemini Helium - High"
    cleaned = trimmed.replace(new RegExp(`(?:\\s*[-·:/]\\s*|\\s+)${label}\\s*$`, "i"), "")
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim()
  return cleaned || trimmed
}

function pickDefaultRawId(entries: readonly { readonly id: string; readonly effort?: Effort }[]): string {
  const bare = entries.find(e => !e.effort)
  if (bare) return bare.id
  // If `agy models` already leads with a normal default tier (high or medium), honor its ordering;
  // otherwise prefer high → medium → first entry so ascending lists don't silently default to low.
  const first = entries[0]!
  if (first.effort === "high" || first.effort === "medium") return first.id
  return (
    entries.find(e => e.effort === "high")?.id ??
    entries.find(e => e.effort === "medium")?.id ??
    first.id
  )
}

/**
 * Collapses effort-suffixed entries from `agy models` (e.g. `gemini-helium-low`, `-medium`, `-high`, `-xhigh`)
 * into one OpenCode model per family with effort exposed once as OpenCode variants.
 * Single-entry models (including fixed-effort models such as `gpt-oss-120b-medium`) stay standalone with no variants.
 */
export function buildModelCatalog(inventory: readonly RawModel[]): ModelCatalog {
  const seen = new Set<string>()
  const groups = new Map<string, { readonly id: string; readonly name: string; readonly effort?: Effort }[]>()

  for (const item of inventory) {
    if (!item.id || !item.name || seen.has(item.id)) continue
    seen.add(item.id)
    const { base, effort } = splitEffort(item.id)
    const list = groups.get(base)
    const entry = { id: item.id, name: item.name, effort }
    if (list) list.push(entry)
    else groups.set(base, [entry])
  }

  const models: CatalogModel[] = []
  const byId = new Map<string, CatalogModel>()
  const legacyByRawId = new Map<string, { readonly model: CatalogModel; readonly effort: Effort }>()

  for (const [base, entries] of groups) {
    const suffixed = entries.filter((e): e is { readonly id: string; readonly name: string; readonly effort: Effort } => !!e.effort)
    if (entries.length === 1 || suffixed.length === 0) {
      const only = entries[0]!
      const model: CatalogModel = {
        id: only.id,
        name: only.name,
        variants: [],
        grouped: false,
        defaultRawId: only.id,
        rawByVariant: {},
      }
      models.push(model)
      byId.set(model.id, model)
      continue
    }

    const bare = entries.find(e => !e.effort)
    const rawByVariant: Partial<Record<Effort, string>> = {}
    for (const entry of suffixed) {
      if (!rawByVariant[entry.effort]) rawByVariant[entry.effort] = entry.id
    }
    const variants = (Object.keys(rawByVariant) as Effort[]).sort(
      (a, b) => (EFFORT_RANK.get(a) ?? 99) - (EFFORT_RANK.get(b) ?? 99),
    )
    const first = entries[0]!
    const name = bare?.name ?? stripEffortFromName(first.name, first.effort)
    const model: CatalogModel = {
      id: base,
      name,
      variants,
      grouped: true,
      defaultRawId: pickDefaultRawId(entries),
      rawByVariant,
    }
    models.push(model)
    byId.set(model.id, model)
    for (const entry of suffixed) {
      legacyByRawId.set(entry.id, { model, effort: entry.effort })
    }
  }

  const normalizeVariant = (variant?: string) => (variant && variant !== "default" ? variant : undefined)

  return {
    models,
    resolve(modelID: string, variant?: string): ResolvedTurnModel {
      const effort = normalizeVariant(variant)
      const direct = byId.get(modelID)
      if (direct) {
        const mapped = effort ? direct.rawByVariant[effort as Effort] : undefined
        return {
          rawModel: mapped ?? direct.defaultRawId,
          ...(direct.grouped ? { familyModel: direct.id } : {}),
          ...(effort ? { effort } : {}),
        }
      }
      const legacy = legacyByRawId.get(modelID)
      if (legacy) {
        const chosenEffort = effort ?? legacy.effort
        const mapped = legacy.model.rawByVariant[chosenEffort as Effort]
        return {
          rawModel: mapped ?? modelID,
          familyModel: legacy.model.id,
          effort: chosenEffort,
        }
      }
      return {
        rawModel: modelID,
        ...(effort ? { effort } : {}),
      }
    },
    migrateModel(modelID: string, variant?: string): MigratedModel | undefined {
      if (byId.has(modelID)) return undefined
      const legacy = legacyByRawId.get(modelID)
      if (!legacy) return undefined
      const explicit = normalizeVariant(variant)
      const chosen = explicit && legacy.model.rawByVariant[explicit as Effort] ? (explicit as Effort) : legacy.effort
      return { id: legacy.model.id, variant: chosen }
    },
    resolveSubagentModel(configured?: string) {
      const fallback = models[0]
      if (!fallback) return undefined
      if (!configured) return { model: fallback }
      const hash = configured.indexOf("#")
      const idPart = hash === -1 ? configured : configured.slice(0, hash)
      const variantPart = hash === -1 ? undefined : configured.slice(hash + 1)
      const direct = byId.get(idPart)
      if (direct) {
        const validVariant = variantPart && direct.rawByVariant[variantPart as Effort] ? (variantPart as Effort) : undefined
        return { model: direct, ...(validVariant ? { variant: validVariant } : {}) }
      }
      const legacy = legacyByRawId.get(idPart)
      if (legacy) {
        const validVariant = variantPart && legacy.model.rawByVariant[variantPart as Effort] ? (variantPart as Effort) : legacy.effort
        return { model: legacy.model, variant: validVariant }
      }
      return { model: fallback }
    },
  }
}
