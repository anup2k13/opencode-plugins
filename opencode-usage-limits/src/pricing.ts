export interface Usage {
  model: { providerID: string; id: string }
  tokens: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
}

export function tokenCount(t: Usage["tokens"]) {
  return t.input + t.output + t.reasoning + t.cache.read + t.cache.write
}

// The CLI appends effort to its model IDs. Keep the actual model version;
// never substitute another Gemini/Claude model when a price is missing.
function antigravityModel(id: string) {
  const name = id.toLowerCase().replace(/-(?:low|medium|high|xhigh|max|thinking)$/, "")
  if (name.startsWith("gemini-")) return { provider: "google", id: name, family: "gemini" }
  if (name.startsWith("claude-")) return { provider: "anthropic", id: name, family: "claude" }
}

export function inQuotaGroup(model: Usage["model"], provider: string, group?: string) {
  if (model.providerID !== provider) return false
  if (provider !== "antigravity") return true
  const family = antigravityModel(model.id)?.family
  return !!family && group?.toLowerCase().split(/\s+/)[0] === family
}

type Model = Usage["model"] & {
  name: string
  modelID: string
  canonical?: string
  cost: Array<{ input: number; output: number; cache: { read: number; write: number }; tier?: { size: number } }>
}

interface Rate {
  input: number
  output: number
  cache_read?: number
  cache_write?: number
  tier?: { size: number }
  tiers?: Rate[]
  context_over_200k?: Rate
}
export type Catalog = Record<string, { models: Record<string, { cost?: Rate }> }>

let cached: Promise<Catalog> | undefined
let expires = 0

/** One public request for all providers. No model IDs or session data leave OpenCode. */
export function catalog(): Promise<Catalog> {
  if (cached && Date.now() < expires) return cached
  expires = Date.now() + 6 * 3600_000
  cached = fetch("https://models.dev/api.json", { signal: AbortSignal.timeout(12_000) })
    .then(async (response) => {
      if (!response.ok) throw new Error("Price catalog unavailable")
      const data = (await response.json()) as Catalog
      if (!data?.anthropic?.models) throw new Error("Invalid price catalog")
      return data
    })
    .catch(() => {
      expires = Date.now() + 60_000
      return {}
    })
  return cached
}

function rates(data: Catalog, ref: Usage["model"], models: readonly Model[]): Rate | undefined {
  const model = models.find((m) => m.providerID === ref.providerID && m.id === ref.id)
  const provider = ref.providerID === "claude-agent" ? "anthropic" : ref.providerID
  let id = model?.modelID ?? ref.id
  if (provider === "antigravity") {
    const api = antigravityModel(id)
    const price = api && data[api.provider]?.models?.[api.id]?.cost
    if (price) return price
  }
  // Claude Agent exposes short, moving aliases such as "opus" (display name "Opus 5.5").
  if (ref.providerID === "claude-agent" && !id.startsWith("claude-") && model) {
    id = "claude-" + model.name.toLowerCase().replace(/^claude /, "").replace(/[ .]+/g, "-")
  }
  const prices = data[provider]?.models
  const rate = prices?.[ref.id]?.cost ?? prices?.[id]?.cost ?? (model?.canonical && data[model.canonical]?.models?.[id]?.cost)
  if (rate) return rate
  const local = model?.cost.map((r) => ({ ...r, cache_read: r.cache.read, cache_write: r.cache.write }))
  const base = local?.find((r) => !r.tier)
  if (base) return { ...base, tiers: local?.filter((r) => r.tier) }
}

export interface Estimate {
  usd: number
  priced: number
  missing: number
}

export function estimate(rows: Iterable<Usage>, data: Catalog, models: readonly Model[], aggregate = false): Estimate {
  const total = { usd: 0, priced: 0, missing: 0 }
  for (const { model, tokens: t } of rows) {
    if (model.providerID === "antigravity" && !tokenCount(t)) {
      total.missing++
      continue
    }
    const base = rates(data, model, models)
    let rate = base
    // A week's combined input is not one long-context request.
    if (base && !aggregate) {
      const size = t.input + t.cache.read + t.cache.write
      if (!base.tiers?.length && size > 200_000) rate = base.context_over_200k ?? base
      for (const tier of base.tiers ?? []) {
        if (tier.tier && size > tier.tier.size && tier.tier.size > (rate?.tier?.size ?? 0)) rate = tier
      }
    }
    if (!rate || ![rate.input, rate.output, rate.cache_read ?? 0, rate.cache_write ?? 0].every((x) => Number.isFinite(x) && x >= 0)) {
      total.missing++
      continue
    }
    total.usd += (t.input * rate.input + (t.output + t.reasoning) * rate.output +
      t.cache.read * (rate.cache_read ?? rate.input) + t.cache.write * (rate.cache_write ?? rate.input)) / 1_000_000
    total.priced++
  }
  return total
}

export function dollars(value: Estimate | undefined): string {
  if (!value || (!value.priced && value.missing)) return "n/a"
  const amount = value.usd > 0 && value.usd < 0.01 ? "<$0.01" : `~$${value.usd.toFixed(2)}`
  return value.missing ? `${amount} (partial)` : amount
}
