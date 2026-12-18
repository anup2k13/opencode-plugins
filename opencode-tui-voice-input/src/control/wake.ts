/**
 * Wake phrase verification on a recogniser transcript.
 *
 * Keyword spotting ("Hey OpenCode") is the always-on first stage; it hears near-misses such as "okay, open code
 * now" or "hey copilot, open code". The second stage decodes the audio window around the hit with the command
 * recogniser and requires the transcript itself to contain the wake phrase. WP2 measured (KWS + Parakeet,
 * synthetic voices): 43/48 clean wakes, 2 false alarms in 41 minutes, both from an adversarial near-miss file.
 *
 * Recognisers write a spoken "Hey" before "open code" as "A", "Say", "K", "Pay" or "Tay", so those are
 * accepted. "Okay" and "they" are deliberately not: they're how the near-misses were transcribed.
 */

/** Words a recogniser writes for a spoken "hey" directly before "open code". */
const HEY_LIKE = "(?:hey|hay|hei|heya|a|k|say|pay|tay)"

/**
 * Matches the wake phrase anywhere in a transcript: a hey-like word, an optional comma, then "open code",
 * "opencode", "open codes". Case-insensitive; the transcript keeps its punctuation.
 */
const WAKE_RE = new RegExp(`(?:^|[\\s.,!?;:"'(])${HEY_LIKE}[,.!]?\\s+open\\s?codes?\\b[,.!?:;]*`, "i")

export interface WakeSplit {
  /** Whether the transcript contains the wake phrase. */
  readonly verified: boolean
  /** Text after the (last) wake phrase, trimmed; empty when the user said only the wake phrase. */
  readonly command: string
}

/**
 * Verifies the wake phrase and returns what followed it. When the phrase occurs more than once ("hey opencode…
 * hey opencode, new session") the text after the last occurrence is the command.
 */
export function splitWake(transcript: string): WakeSplit {
  const text = transcript.replace(/\s+/g, " ").trim()
  let rest = text
  let verified = false
  for (let guard = 0; guard < 4; guard++) {
    const m = WAKE_RE.exec(rest)
    if (!m) break
    verified = true
    rest = rest.slice(m.index + m[0].length)
  }
  if (!verified) return { verified: false, command: "" }
  return { verified: true, command: rest.replace(/^[\s,.!?;:-]+/, "").trim() }
}
