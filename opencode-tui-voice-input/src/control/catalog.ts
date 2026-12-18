/**
 * Live command and entity catalogue with phonetic (Double-Metaphone) and token-set
 * fuzzy matching.
 *
 * Merges injected host commands, server commands, skills, agents, models, sessions
 * and MCP servers with the curated English phrase table so both built-in commands
 * and plugin/project additions can be matched accurately without external deps.
 */

import { normalizeText } from "./normalize.ts"
import {
  BUILTIN_AGENT_IDS,
  BUILTIN_COMMAND_IDS,
  BUILTIN_SLASH_COMMANDS,
  COMMAND_RISK_BY_ID,
  PHRASE_BY_COMMAND_ID,
  PHRASE_TABLE,
} from "./phrases/en.ts"
import type { Action, CatalogEntry, RiskTier } from "./types.ts"

export interface HostCommandInput {
  readonly id: string
  readonly title?: string
  readonly description?: string
  readonly group?: string
  readonly enabled?: boolean
  readonly slash?: { readonly name: string; readonly aliases?: readonly string[] }
}

export interface ServerCommandInput {
  readonly name: string
  readonly description?: string
  readonly source?: CatalogEntry["origin"]
}

export interface SkillInput {
  readonly name: string
  readonly description?: string
  readonly source?: CatalogEntry["origin"]
}

export interface AgentInput {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly builtin?: boolean
  readonly mode?: string
}

export interface ModelInput {
  readonly providerID: string
  readonly modelID: string
  readonly name?: string
  readonly providerName?: string
  readonly variants?: readonly string[]
  readonly aliases?: readonly string[]
}

export interface SessionInput {
  readonly id: string
  readonly title?: string
  readonly updatedAt?: number
}

export interface McpServerInput {
  readonly name: string
  readonly description?: string
  readonly connected?: boolean
}

export interface CatalogInput {
  readonly hostCommands?: readonly HostCommandInput[]
  readonly serverCommands?: readonly ServerCommandInput[]
  readonly skills?: readonly SkillInput[]
  readonly agents?: readonly AgentInput[]
  readonly models?: readonly ModelInput[]
  readonly sessions?: readonly SessionInput[]
  readonly mcpServers?: readonly McpServerInput[]
}

export interface CatalogEntryMeta {
  readonly entry: CatalogEntry
  readonly risk: RiskTier
  readonly action?: Action
  readonly model?: { readonly providerID: string; readonly modelID: string; readonly variants?: readonly string[] }
  readonly agentID?: string
  readonly sessionID?: string
  readonly serverCommandName?: string
  readonly skillName?: string
  readonly mcpName?: string
  readonly normalizedAliases: readonly string[]
  readonly aliasTokens: readonly (readonly string[])[]
}

export interface CatalogIndex {
  readonly entries: readonly CatalogEntry[]
  /** Host command IDs present and currently enabled (`enabled !== false`). */
  readonly enabledCommandIDs: ReadonlySet<string>
  /** All host command IDs provided in `hostCommands` (including disabled ones). */
  readonly knownHostCommandIDs: ReadonlySet<string>
  /** True when `hostCommands` was explicitly supplied by the host/test. */
  readonly hasHostCommands: boolean
  /** Metadata keyed by `CatalogEntry.key`. */
  readonly metaByKey: ReadonlyMap<string, CatalogEntryMeta>
}

export interface CatalogMatch {
  readonly entry: CatalogEntry
  readonly meta: CatalogEntryMeta
  readonly matchedAlias: string
  readonly score: number
  /** Fraction of query tokens explained by the matched alias (0..1). */
  readonly queryCoverage: number
  /** Fraction of target alias tokens matched by the query (0..1). */
  readonly targetCoverage: number
  readonly exact: boolean
}

export interface SearchCatalogOptions {
  readonly kinds?: readonly CatalogEntry["kind"][]
  readonly limit?: number
  readonly minScore?: number
  readonly includeDisabled?: boolean
  /**
   * When true (inside entity slots such as sessions/models/agents/mcp), reward faithful
   * contiguous/subset matches on longer entity titles (e.g. "database migration" matching
   * "Database migration for auth v2") without relaxing open command fuzzy precision.
   */
  readonly entityMode?: boolean
}

const STOP_WORDS = new Set(["a", "an", "the", "to", "of", "for", "in", "on", "with", "my", "this", "that"])

// ---------------------------------------------------------------------------
// Double-Metaphone (compact, zero-dependency phonetic encoder)
// ---------------------------------------------------------------------------

function isVowel(ch: string | undefined): boolean {
  return ch === "A" || ch === "E" || ch === "I" || ch === "O" || ch === "U" || ch === "Y"
}

/**
 * Computes `[primary, secondary]` Double-Metaphone phonetic codes for a single word.
 * Used to catch ASR homophones and phonetic mishearings ("clawed"/"claude", "hyku"/"haiku").
 */
export function doubleMetaphone(word: string, maxLen = 6): readonly [string, string] {
  const clean = word.toUpperCase().replace(/[^A-Z]/g, "")
  if (!clean) return ["", ""]

  let primary = ""
  let secondary = ""
  const len = clean.length
  const padded = `${clean}    `
  let idx = 0

  const add = (p: string, s: string = p) => {
    primary += p
    secondary += s
  }
  const at = (i: number) => (i >= 0 && i < padded.length ? padded[i]! : " ")
  const slice = (start: number, count: number) => padded.slice(Math.max(0, start), Math.max(0, start + count))

  // Silent initial consonant clusters
  if (["GN", "KN", "PN", "WR", "PS"].includes(slice(0, 2))) {
    idx = 1
  }
  if (at(0) === "X") {
    add("S")
    idx = 1
  }

  while (idx < len && (primary.length < maxLen || secondary.length < maxLen)) {
    const ch = at(idx)
    switch (ch) {
      case "A":
      case "E":
      case "I":
      case "O":
      case "U":
      case "Y":
        if (idx === 0) add("A")
        idx++
        break
      case "B":
        add("P")
        idx += at(idx + 1) === "B" ? 2 : 1
        break
      case "C":
        if (slice(idx, 2) === "CH") {
          if (slice(idx, 4) === "CHAE") {
            add("K", "X")
          } else if (idx === 0 && (["CHARAC", "CHARIS"].includes(slice(idx, 6)) || ["CHEM", "CHOR", "CHRO", "CHRI"].includes(slice(idx, 4)))) {
            add("K")
          } else if (["ORCH", "ARCH", "TECH", "SCH"].some((p) => clean.includes(p))) {
            add("K")
          } else {
            add("X", "K")
          }
          idx += 2
        } else if (slice(idx, 2) === "CZ" && slice(idx - 2, 4) !== "WICZ") {
          add("S", "X")
          idx += 2
        } else if (slice(idx, 3) === "CIA") {
          add("X")
          idx += 3
        } else if (slice(idx, 2) === "CC" && !(idx === 1 && at(0) === "M")) {
          if (["I", "E", "H"].includes(at(idx + 2)) && slice(idx + 2, 2) !== "HU") {
            add("X")
          } else {
            add("K")
          }
          idx += 2
        } else if (["CK", "CG", "CQ"].includes(slice(idx, 2))) {
          add("K")
          idx += 2
        } else if (["CI", "CE", "CY"].includes(slice(idx, 2))) {
          add("S", ["CIO", "CIE", "CIA"].includes(slice(idx, 3)) ? "X" : "S")
          idx += 2
        } else {
          add("K")
          idx += [" C", " Q", " G"].includes(` ${at(idx + 1)}`) ? 2 : 1
        }
        break
      case "D":
        if (slice(idx, 2) === "DG") {
          if (["I", "E", "Y"].includes(at(idx + 2))) {
            add("J")
            idx += 3
          } else {
            add("TK")
            idx += 2
          }
        } else {
          add("T")
          idx += ["DT", "DD"].includes(slice(idx, 2)) ? 2 : 1
        }
        break
      case "F":
        add("F")
        idx += at(idx + 1) === "F" ? 2 : 1
        break
      case "G":
        if (at(idx + 1) === "H") {
          if (idx > 0 && !isVowel(at(idx - 1))) {
            add("K")
          } else if (idx === 0) {
            add(at(idx + 2) === "I" ? "J" : "K")
          } else {
            // Silent gh in "high", "though", etc.
          }
          idx += 2
        } else if (at(idx + 1) === "N") {
          if (idx === 1 && isVowel(at(0))) {
            add("KN", "N")
          } else {
            add("N", "KN")
          }
          idx += 2
        } else if (slice(idx, 2) === "GY" || slice(idx, 2) === "GE" || slice(idx, 2) === "GI") {
          add("J", "K")
          idx += 2
        } else {
          add("K")
          idx += at(idx + 1) === "G" ? 2 : 1
        }
        break
      case "H":
        if ((idx === 0 || isVowel(at(idx - 1))) && isVowel(at(idx + 1))) {
          add("H")
          idx += 2
        } else {
          idx++
        }
        break
      case "J":
        add("J", "H")
        idx += at(idx + 1) === "J" ? 2 : 1
        break
      case "K":
        add("K")
        idx += at(idx + 1) === "K" ? 2 : 1
        break
      case "L":
        add("L")
        idx += at(idx + 1) === "L" ? 2 : 1
        break
      case "M":
        add("M")
        idx += at(idx + 1) === "M" ? 2 : 1
        break
      case "N":
        add("N")
        idx += at(idx + 1) === "N" ? 2 : 1
        break
      case "P":
        if (at(idx + 1) === "H") {
          add("F")
          idx += 2
        } else {
          add("P")
          idx += ["P", "B"].includes(at(idx + 1)) ? 2 : 1
        }
        break
      case "Q":
        add("K")
        idx += at(idx + 1) === "Q" ? 2 : 1
        break
      case "R":
        add("R")
        idx += at(idx + 1) === "R" ? 2 : 1
        break
      case "S":
        if (slice(idx, 2) === "SH") {
          add("X")
          idx += 2
        } else if (slice(idx, 3) === "SCH") {
          add("SK", "X")
          idx += 3
        } else if (["SIO", "SIA"].includes(slice(idx, 3))) {
          add("S", "X")
          idx += 3
        } else {
          add("S")
          idx += ["S", "Z"].includes(at(idx + 1)) ? 2 : 1
        }
        break
      case "T":
        if (slice(idx, 4) === "TION" || slice(idx, 3) === "TIA" || slice(idx, 3) === "TCH") {
          add("X")
          idx += 3
        } else if (slice(idx, 2) === "TH") {
          add("0", "T")
          idx += 2
        } else {
          add("T")
          idx += ["T", "D"].includes(at(idx + 1)) ? 2 : 1
        }
        break
      case "V":
        add("F")
        idx += at(idx + 1) === "V" ? 2 : 1
        break
      case "W":
        if (at(idx + 1) === "H") {
          add("A")
          idx += 2
        } else if (idx === 0 && isVowel(at(idx + 1))) {
          add("A", "F")
          idx++
        } else {
          idx++
        }
        break
      case "X":
        add("KS")
        idx += at(idx + 1) === "X" ? 2 : 1
        break
      case "Z":
        add("S")
        idx += at(idx + 1) === "Z" ? 2 : 1
        break
      default:
        idx++
    }
  }

  return [primary.slice(0, maxLen), secondary.slice(0, maxLen)]
}

// ---------------------------------------------------------------------------
// Edit & Token-set similarity
// ---------------------------------------------------------------------------

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a) return b.length
  if (!b) return a.length
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = above
    }
  }
  return row[b.length]!
}

export function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1
  if (!a || !b) return 0

  const maxLen = Math.max(a.length, b.length)
  const minLen = Math.min(a.length, b.length)
  let sim = 1 - levenshtein(a, b) / maxLen

  if (minLen >= 3 && (a.startsWith(b) || b.startsWith(a))) {
    sim = Math.max(sim, 0.78 + 0.14 * (minLen / maxLen))
  }

  if (minLen >= 3 && !/^\d+$/.test(a) && !/^\d+$/.test(b)) {
    const [pA, sA] = doubleMetaphone(a)
    const [pB, sB] = doubleMetaphone(b)
    if (pA && pB) {
      if (pA === pB) {
        // Phonetic match scaled by edit similarity so phonetic guesses clarify rather than auto-running.
        sim = Math.max(sim, 0.74 + 0.12 * sim)
      } else if ((sA && (sA === pB || sA === sB)) || (sB && pA === sB)) {
        sim = Math.max(sim, 0.70 + 0.12 * sim)
      }
    }
  }

  return Math.min(1, Math.max(0, sim))
}

function tokenWeight(tok: string): number {
  return STOP_WORDS.has(tok) ? 0.35 : 1
}

/**
 * Computes symmetric token-set similarity plus query & target coverage.
 * Precision (queryCoverage) ensures extra non-command words ("open a new session handler in auth.ts")
 * pull the score down sharply instead of matching "open a new session".
 */
export function compareTokenSets(
  queryTokens: readonly string[],
  targetTokens: readonly string[],
): { readonly score: number; readonly queryCoverage: number; readonly targetCoverage: number; readonly exact: boolean } {
  if (queryTokens.length === 0 || targetTokens.length === 0) {
    return { score: 0, queryCoverage: 0, targetCoverage: 0, exact: false }
  }

  if (queryTokens.length === targetTokens.length && queryTokens.every((t, i) => t === targetTokens[i])) {
    return { score: 1, queryCoverage: 1, targetCoverage: 1, exact: true }
  }

  let qWeightSum = 0
  let qMatched = 0
  for (const qt of queryTokens) {
    const w = tokenWeight(qt)
    qWeightSum += w
    let best = 0
    for (const tt of targetTokens) {
      const s = tokenSimilarity(qt, tt)
      if (s > best) best = s
    }
    qMatched += w * best
  }

  let tWeightSum = 0
  let tMatched = 0
  for (const tt of targetTokens) {
    const w = tokenWeight(tt)
    tWeightSum += w
    let best = 0
    for (const qt of queryTokens) {
      const s = tokenSimilarity(qt, tt)
      if (s > best) best = s
    }
    tMatched += w * best
  }

  const queryCoverage = qWeightSum > 0 ? qMatched / qWeightSum : 0
  const targetCoverage = tWeightSum > 0 ? tMatched / tWeightSum : 0

  // Harmonic F1-like combination penalizes unexplained extra tokens on either side.
  const denom = queryCoverage + targetCoverage
  let score = denom > 0 ? (2 * queryCoverage * targetCoverage) / denom : 0

  // Also allow joined comparison for split/merged compound tokens ("open code" vs "opencode").
  const joinedQ = queryTokens.join("")
  const joinedT = targetTokens.join("")
  if (joinedQ === joinedT) {
    return { score: 0.99, queryCoverage: 1, targetCoverage: 1, exact: false }
  }
  const joinedSim = tokenSimilarity(joinedQ, joinedT)
  if (joinedSim > score && queryTokens.length === targetTokens.length) {
    score = Math.max(score, joinedSim * 0.95)
  }

  return { score, queryCoverage, targetCoverage, exact: false }
}

// ---------------------------------------------------------------------------
// Catalogue construction
// ---------------------------------------------------------------------------

function dedupeAliases(rawAliases: readonly (string | undefined)[]): {
  readonly aliases: string[]
  readonly aliasTokens: string[][]
} {
  const seen = new Set<string>()
  const aliases: string[] = []
  const aliasTokens: string[][] = []
  for (const raw of rawAliases) {
    if (!raw) continue
    const norm = normalizeText(raw)
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    aliases.push(norm)
    aliasTokens.push(norm.split(" ").filter(Boolean))
  }
  return { aliases, aliasTokens }
}

function classifyHostOrigin(id: string, group?: string): CatalogEntry["origin"] {
  if (BUILTIN_COMMAND_IDS.has(id)) return "builtin"
  if (group || id.includes(".")) return "plugin"
  return "unknown"
}

function buildModelAliases(model: ModelInput): string[] {
  const out: string[] = []
  if (model.name) out.push(model.name)
  out.push(model.modelID)
  out.push(`${model.providerID} ${model.modelID}`)
  if (model.providerName && model.name) out.push(`${model.providerName} ${model.name}`)
  if (model.aliases) out.push(...model.aliases)

  // Generate family & short aliases (e.g. "Claude Opus 4.6" -> "claude opus", "opus").
  const source = normalizeText(model.name || model.modelID)
  const tokens = source.split(" ").filter(Boolean)
  const nonNumeric = tokens.filter((t) => !/^\d+$/.test(t) && t !== "latest" && t !== "preview")
  if (nonNumeric.length >= 2) out.push(nonNumeric.join(" "))
  // Strip leading provider family name ("claude", "openai", "google", "anthropic") if >=2 tokens remain or distinctive tail exists.
  const tail = nonNumeric.filter(
    (t) => !["claude", "anthropic", "openai", "google", "meta", "mistral", "deepseek", "qwen", "gemini", "gpt"].includes(t),
  )
  if (tail.length === 1 && tail[0] && tail[0].length >= 4 && !["mini", "nano", "lite", "base", "chat", "code", "fast"].includes(tail[0])) {
    out.push(tail[0])
  } else if (tail.length >= 2) {
    out.push(tail.join(" "))
  }
  return out
}

/** Builds an indexed `CatalogIndex` merging live host/server/entity inputs with `PHRASE_TABLE`. */
export function buildCatalog(input: CatalogInput = {}): CatalogIndex {
  const entries: CatalogEntry[] = []
  const metaByKey = new Map<string, CatalogEntryMeta>()
  const enabledCommandIDs = new Set<string>()
  const knownHostCommandIDs = new Set<string>()
  const seenKeys = new Set<string>()

  const register = (meta: CatalogEntryMeta) => {
    if (seenKeys.has(meta.entry.key)) return
    seenKeys.add(meta.entry.key)
    entries.push(meta.entry)
    metaByKey.set(meta.entry.key, meta)
  }

  // 1. Live host commands merged with curated phrase table.
  for (const cmd of input.hostCommands ?? []) {
    knownHostCommandIDs.add(cmd.id)
    if (cmd.enabled !== false) enabledCommandIDs.add(cmd.id)

    const phrase = PHRASE_BY_COMMAND_ID.get(cmd.id)
    const origin = classifyHostOrigin(cmd.id, cmd.group)
    const risk = COMMAND_RISK_BY_ID[cmd.id] ?? phrase?.risk ?? (origin === "builtin" ? "low" : "medium")
    if (risk === "forbidden") continue

    const slashAliases = cmd.slash ? [cmd.slash.name, `slash ${cmd.slash.name}`, ...(cmd.slash.aliases ?? [])] : []
    const { aliases, aliasTokens } = dedupeAliases([
      cmd.title,
      phrase?.title,
      ...(phrase?.phrases ?? []),
      ...slashAliases,
      cmd.id.replace(/\./g, " "),
    ])

    const entry: CatalogEntry = {
      key: `cmd:${cmd.id}`,
      kind: "command",
      title: cmd.title ?? phrase?.title ?? cmd.id,
      aliases,
      origin,
      commandID: cmd.id,
      description: cmd.description,
    }
    register({
      entry,
      risk,
      action: phrase?.action ?? { type: "dispatch", commandID: cmd.id },
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  // 2. Curated built-in phrase-table commands not explicitly present in `hostCommands`.
  for (const phrase of PHRASE_TABLE) {
    if (phrase.risk === "forbidden") continue
    if (!phrase.commandID) continue
    const key = `cmd:${phrase.commandID}`
    if (seenKeys.has(key)) continue
    const { aliases, aliasTokens } = dedupeAliases([phrase.title, ...phrase.phrases])
    const entry: CatalogEntry = {
      key,
      kind: "command",
      title: phrase.title,
      aliases,
      origin: "builtin",
      commandID: phrase.commandID,
    }
    register({
      entry,
      risk: phrase.risk,
      action: phrase.action ?? { type: "dispatch", commandID: phrase.commandID },
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  // 3. Server / custom slash commands.
  for (const srv of input.serverCommands ?? []) {
    const origin = srv.source ?? (BUILTIN_SLASH_COMMANDS.has(srv.name) ? "builtin" : "project")
    const { aliases, aliasTokens } = dedupeAliases([srv.name, `slash ${srv.name}`, `run ${srv.name}`, `run slash ${srv.name}`])
    const entry: CatalogEntry = {
      key: `slash:${srv.name}`,
      kind: "serverCommand",
      title: `/${srv.name}`,
      aliases,
      origin,
      description: srv.description,
    }
    register({
      entry,
      risk: origin === "builtin" ? "low" : "medium",
      action: { type: "serverCommand", name: srv.name },
      serverCommandName: srv.name,
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  // 4. Skills.
  for (const skill of input.skills ?? []) {
    const origin = skill.source ?? "project"
    const { aliases, aliasTokens } = dedupeAliases([skill.name, `${skill.name} skill`])
    const entry: CatalogEntry = {
      key: `skill:${skill.name}`,
      kind: "skill",
      title: skill.name,
      aliases,
      origin,
      description: skill.description,
    }
    register({
      entry,
      risk: "medium",
      action: { type: "useSkill", name: skill.name },
      skillName: skill.name,
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  // 5. Agents.
  for (const agent of input.agents ?? []) {
    const origin = agent.builtin || BUILTIN_AGENT_IDS.has(agent.id) ? "builtin" : "project"
    const { aliases, aliasTokens } = dedupeAliases([agent.name, agent.id, `${agent.name ?? agent.id} agent`])
    const entry: CatalogEntry = {
      key: `agent:${agent.id}`,
      kind: "agent",
      title: agent.name ?? agent.id,
      aliases,
      origin,
      description: agent.description,
    }
    register({
      entry,
      risk: "medium",
      action: { type: "switchAgent", agent: agent.id },
      agentID: agent.id,
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  // 6. Models.
  for (const model of input.models ?? []) {
    const { aliases, aliasTokens } = dedupeAliases(buildModelAliases(model))
    const entry: CatalogEntry = {
      key: `model:${model.providerID}/${model.modelID}`,
      kind: "model",
      title: model.name ?? model.modelID,
      aliases,
      origin: "builtin",
    }
    register({
      entry,
      risk: "medium",
      action: { type: "switchModel", providerID: model.providerID, modelID: model.modelID },
      model: { providerID: model.providerID, modelID: model.modelID, variants: model.variants },
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  // 7. Sessions.
  for (const ses of input.sessions ?? []) {
    const title = ses.title?.trim() || ses.id
    const { aliases, aliasTokens } = dedupeAliases([ses.title, ses.id])
    const entry: CatalogEntry = {
      key: `session:${ses.id}`,
      kind: "session",
      title,
      aliases,
      origin: "user",
    }
    register({
      entry,
      risk: "low",
      action: { type: "openSession", sessionID: ses.id },
      sessionID: ses.id,
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  // 8. MCP servers.
  for (const mcp of input.mcpServers ?? []) {
    const { aliases, aliasTokens } = dedupeAliases([mcp.name, `${mcp.name} server`, `${mcp.name} mcp`])
    const entry: CatalogEntry = {
      key: `mcp:${mcp.name}`,
      kind: "mcp",
      title: mcp.name,
      aliases,
      origin: "user",
      description: mcp.description,
    }
    register({
      entry,
      risk: "medium",
      mcpName: mcp.name,
      normalizedAliases: aliases,
      aliasTokens,
    })
  }

  return {
    entries,
    enabledCommandIDs,
    knownHostCommandIDs,
    hasHostCommands: input.hostCommands !== undefined,
    metaByKey,
  }
}

/**
 * Searches `catalog` using exact alias, token-set similarity and Double-Metaphone
 * phonetic matching. Returns candidates sorted deterministically by score.
 */
export function searchCatalog(query: string, catalog: CatalogIndex, opts: SearchCatalogOptions = {}): CatalogMatch[] {
  const normQuery = normalizeText(query)
  const queryTokens = normQuery.split(" ").filter(Boolean)
  if (queryTokens.length === 0) return []

  const kindFilter = opts.kinds ? new Set(opts.kinds) : null
  const minScore = opts.minScore ?? 0.55
  const limit = opts.limit ?? 10
  const matches: CatalogMatch[] = []

  for (const entry of catalog.entries) {
    if (kindFilter && !kindFilter.has(entry.kind)) continue
    if (
      !opts.includeDisabled &&
      entry.commandID &&
      catalog.knownHostCommandIDs.has(entry.commandID) &&
      !catalog.enabledCommandIDs.has(entry.commandID)
    ) {
      continue
    }

    const meta = catalog.metaByKey.get(entry.key)
    if (!meta) continue

    let best: CatalogMatch | undefined
    for (let i = 0; i < meta.aliasTokens.length; i++) {
      const targetTokens = meta.aliasTokens[i]!
      const cmp = compareTokenSets(queryTokens, targetTokens)
      let score = cmp.score
      if (opts.entityMode && !cmp.exact && cmp.queryCoverage >= 0.9 && cmp.targetCoverage > 0) {
        const contentQuery = queryTokens.filter((t) => !STOP_WORDS.has(t))
        if (contentQuery.length > 0) {
          score = Math.max(score, Math.min(0.96, 0.78 + 0.18 * cmp.targetCoverage))
        }
      }
      if (!best || score > best.score || (score === best.score && cmp.exact && !best.exact)) {
        best = {
          entry,
          meta,
          matchedAlias: meta.normalizedAliases[i] ?? entry.title,
          score,
          queryCoverage: cmp.queryCoverage,
          targetCoverage: cmp.targetCoverage,
          exact: cmp.exact,
        }
      }
    }

    if (best && best.score >= minScore) {
      matches.push(best)
    }
  }

  matches.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score
    if (a.entry.origin !== b.entry.origin) {
      if (a.entry.origin === "builtin") return -1
      if (b.entry.origin === "builtin") return 1
    }
    return a.entry.key.localeCompare(b.entry.key)
  })

  return matches.slice(0, limit)
}
