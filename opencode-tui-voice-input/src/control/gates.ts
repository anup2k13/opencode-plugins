/**
 * Structural gates shared by the router (final fallback) and policy (defense in depth).
 *
 * Claude's review found the first router generalised poorly because coding-vs-command detection leaned on
 * topic word lists, some copied verbatim from test phrases. These gates look at sentence *structure* instead:
 * hesitation-only utterances, destructive verbs with only sweeping objects, development-verb-led clauses and
 * minimum request length. Both the router and policy apply them, so a prompt that slips past one is still held
 * by the other.
 */
import type { NormalizedUtterance } from "./normalize.ts"

const HORTATORY_OPENERS: readonly (readonly string[])[] = [
  ["i", "want", "to"],
  ["i", "would", "like", "to"],
  ["i", "need", "to"],
  ["i", "wanna"],
  ["let", "us"],
  ["how", "about", "we"],
  ["how", "about"],
  ["what", "about"],
  ["we", "could"],
  ["we", "should"],
  ["can", "we"],
  ["could", "we"],
  ["try", "to"],
  ["help", "me"],
]

const INTENT_MODIFIER_TAILS: readonly (readonly string[])[] = [
  ["for", "this", "one"],
  ["for", "this", "session"],
  ["for", "this", "chat"],
  ["for", "now"],
  ["right", "now"],
  // Bare "now" must come after "right now" so "doing right now" doesn't leave a dangling "right".
  ["now"],
  ["this", "time"],
  ["instead"],
  ["please"],
  ["yet"],
  ["a", "little", "bit"],
  ["a", "bit"],
  ["a", "little"],
  ["slightly"],
  ["some"],
  ["so", "far"],
  ["at", "all"],
  ["already"],
  ["currently"],
]

export function stripIntentLeadAndTail(tokens: readonly string[]): readonly string[] {
  let out = tokens.slice()
  let changed = true
  while (changed && out.length > 1) {
    changed = false
    for (const lead of HORTATORY_OPENERS) {
      if (out.length > lead.length && lead.every((w, i) => out[i] === w)) {
        out = out.slice(lead.length)
        changed = true
        break
      }
    }
  }
  changed = true
  while (changed && out.length > 1) {
    changed = false
    for (const tail of INTENT_MODIFIER_TAILS) {
      const start = out.length - tail.length
      if (start > 0 && tail.every((w, i) => out[start + i] === w)) {
        out = out.slice(0, start)
        changed = true
        break
      }
    }
  }
  return out
}


/** Words that only ever express hesitation or a reflex, never a request. A whole utterance made of them is noise. */
const HESITATION_TOKENS = new Set([
  "wait", "hmm", "hm", "hmmm", "oops", "whoops", "no", "nope", "nah", "uh", "um", "er", "erm", "ah", "oh",
  "huh", "actually", "sorry", "hold", "on", "hang", "let", "me", "think", "one", "sec", "second", "moment",
  "just", "a", "so", "well", "ugh", "dang", "damn", "shoot", "yikes", "see",
])

/** True when every token is hesitation vocabulary ("wait", "hmm let me think", "no no no", "oops"). */
export function isHesitation(norm: NormalizedUtterance): boolean {
  return norm.tokens.length > 0 && norm.tokens.length <= 6 && norm.tokens.every((t) => HESITATION_TOKENS.has(t))
}

const DESTRUCTIVE_VERBS = new Set(["delete", "remove", "wipe", "erase", "drop", "destroy", "nuke", "purge", "reset", "trash", "clear", "kill", "rm"])
const SWEEPING_OBJECTS = new Set([
  "everything", "all", "it", "them", "that", "this", "those", "these", "whole", "entire", "every", "anything", "stuff",
  "my", "the", "of", "sessions", "files", "data", "work", "changes", "history", "project", "repo", "repository",
])

/**
 * "delete everything", "remove all my sessions", "wipe it": a destructive verb whose object is only sweeping or
 * deictic words, with no file, identifier or code noun to pin it to something concrete.
 */
export function isSweepingDestructive(norm: NormalizedUtterance): boolean {
  const toks = norm.tokens
  const vi = toks.findIndex((t) => DESTRUCTIVE_VERBS.has(t))
  if (vi < 0 || vi > 2) return false
  const object = toks.slice(vi + 1).filter((t) => t !== "please" && t !== "now")
  if (object.length === 0) return true
  return object.every((t) => SWEEPING_OBJECTS.has(t))
}

/** Verbs that open a development request. Command verbs (open, show, switch, go) are deliberately absent. */
const DEV_REQUEST_VERBS = new Set([
  "add", "make", "create", "implement", "write", "build", "fix", "refactor", "rewrite", "update", "convert",
  "rename", "optimize", "optimise", "debug", "investigate", "migrate", "port", "extract", "split", "merge",
  "document", "test", "review", "explain", "improve", "clean", "simplify", "generate", "design", "replace",
  "modify", "remove", "delete",
])
// "change", "move", "switch", "open", "show", "go" are left out on purpose: they lead most OpenCode commands
// ("move the current model over to something lighter"), so they can't vouch for a coding request.

/**
 * Structure-based coding detection that doesn't depend on topic word lists: a development verb leading a
 * clause of five or more words ("make the sidebar collapsible on mobile"), or a later "fix/implement/…" clause
 * in a long sentence ("the diff looks wrong can you fix it"). Every command matcher has already run by the
 * time this is consulted, so a long dev-verb sentence that matched no command is almost always a task.
 */
export function looksLikeDevRequest(norm: NormalizedUtterance): boolean {
  const toks = stripIntentLeadAndTail(norm.tokens.filter((t) => t !== "please"))
  if (toks.length < 4) return false
  const lead = toks[0] === "can" || toks[0] === "could" || toks[0] === "would" ? toks.slice(2) : toks
  if (lead.length >= 4 && DEV_REQUEST_VERBS.has(lead[0]!)) return true
  return toks.length >= 6 && toks.slice(1).some((t) => DEV_REQUEST_VERBS.has(t) && t !== "remove" && t !== "delete")
}

/**
 * Defense in depth for policy: may this default-routed prompt auto-send? It must not be hesitation, must not be a
 * sweeping destructive imperative, and must read as a real task request. UI-vocabulary prompts additionally
 * need coding context (topic or structure).
 */
export interface SignalLike {
  readonly uiLikely: boolean
  readonly hasClearCodingContext: boolean
  readonly uiControlScore: number
  readonly matchedCodingTerms: readonly string[]
}

/** Verbs that lead OpenCode commands. A sentence led by one of these and naming UI things is command-shaped. */
const COMMAND_VERBS = new Set(["switch", "move", "change", "go", "open", "show", "use", "set", "put", "take", "bring", "toggle", "hide", "close", "swap", "pick", "select", "jump"])

/**
 * "move that model selector to a smaller tier", "switch the current sidebar and panel layout over": a command
 * verb leads and OpenCode UI nouns carry the sentence, so topic words like "layout" or "selector" must not
 * vouch for a coding request. Concrete code anchors (a file name, path or identifier) still do.
 */
export function isCommandShaped(norm: NormalizedUtterance, signal: SignalLike): boolean {
  const toks = stripIntentLeadAndTail(norm.tokens)
  if (!toks[0] || !COMMAND_VERBS.has(toks[0])) return false
  if (signal.uiControlScore < 0.7) return false
  if (looksLikeDevRequest(norm)) return false
  return !signal.matchedCodingTerms.some((m) => m.startsWith("file:") || m.startsWith("path:") || m.startsWith("ident:"))
}

export function promptMayAutoSend(norm: NormalizedUtterance, signal: SignalLike): boolean {
  if (isHesitation(norm) || isSweepingDestructive(norm)) return false
  if (isCommandShaped(norm, signal)) return false
  const coding = signal.hasClearCodingContext || looksLikeDevRequest(norm)
  if (signal.uiLikely && !coding) return false
  return isConfidentTaskRequest(norm, coding)
}

const PURE_FILLERS = new Set(["um", "uh", "hmm", "hm", "er", "erm", "ah", "oh", "uhh", "umm", "please"])

/** Openers that turn what follows into a request addressed to the agent ("I want you to…", "could you…"). */
const REQUEST_OPENERS: readonly (readonly string[])[] = [
  ["i", "want", "you", "to"],
  ["i", "need", "you", "to"],
  ["i", "would", "like", "you", "to"],
  ["can", "you"],
  ["could", "you"],
  ["would", "you"],
  ["will", "you"],
  ["please"],
]

/** Question words: a question addressed to OpenCode is a legitimate request even without coding words. */
const QUESTION_LEADS = new Set([
  "what", "why", "how", "where", "when", "which", "who", "whose", "is", "are", "was", "were", "does", "do", "did",
  "can", "could", "would", "should", "will", "has", "have", "tell", "explain", "show", "find", "list", "check",
])

/**
 * Words that open a statement rather than a request: pronouns, determiners, discourse markers. "I was talking to
 * someone else", "it looks fine", "that was weird", "so anyway". These are remarks, not instructions.
 */
const DECLARATIVE_LEADS = new Set([
  "i", "we", "it", "its", "that", "this", "there", "the", "a", "an", "my", "our", "he", "she", "they", "you",
  "so", "and", "but", "or", "okay", "ok", "well", "sorry", "anyway", "yeah", "yes", "no", "oh", "also", "because",
])

const NEGATION_LEADS = new Set(["not", "never", "dont", "don't"])

/**
 * "don't do that", "do not switch models", "never open a new session": short refusals, not tasks. A longer
 * negated instruction with its own object ("don't send the password in the HTTP response") is a real constraint
 * for the agent, so only short ones (five words or fewer) are held.
 */
function startsWithNegation(toks: readonly string[]): boolean {
  if (toks.length > 5) return false
  if (toks[0] === "do" && toks[1] === "not") return true
  return toks[0] !== undefined && NEGATION_LEADS.has(toks[0])
}

/**
 * Whether unmatched prose is clearly a request worth sending without an explicit "send". Short fragments,
 * refusals and statements are kept as drafts: they are far more often half-thoughts, side remarks or mishearings.
 * Coding context (topic words or a development-verb clause) vouches for the text on its own.
 */
export function isConfidentTaskRequest(norm: NormalizedUtterance, codingContext: boolean): boolean {
  const content = norm.tokens.filter((t) => !PURE_FILLERS.has(t))
  if (codingContext) return content.length >= 2
  if (content.length < 4) return false
  if (startsWithNegation(content)) return false
  let toks = content
  for (const opener of REQUEST_OPENERS) {
    if (toks.length > opener.length && opener.every((w, i) => toks[i] === w)) {
      toks = toks.slice(opener.length)
      // "Could you …" is a request whatever follows, unless it's a refusal ("could you not …").
      return !startsWithNegation(toks)
    }
  }
  const stripped = stripIntentLeadAndTail(toks)
  // A long negated instruction is judged by the verb after the negation ("do not send …" → "send").
  const afterNegation = stripped[0] === "do" && stripped[1] === "not" ? stripped.slice(2) : NEGATION_LEADS.has(stripped[0] ?? "") ? stripped.slice(1) : stripped
  const lead = afterNegation[0]
  if (lead === undefined) return false
  if (QUESTION_LEADS.has(lead)) return true
  return !DECLARATIVE_LEADS.has(lead)
}
