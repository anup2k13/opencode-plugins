export type Severity = "normal" | "warning" | "critical"

/** Same thresholds Claude uses for its own usage meter. */
export function severity(usedPercent: number): Severity {
  if (usedPercent >= 90) return "critical"
  if (usedPercent >= 75) return "warning"
  return "normal"
}

/** A fixed-width meter: filled cells are the used share. */
export function bar(usedPercent: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round((usedPercent / 100) * width)))
  // Any usage at all shows at least one cell, so 1% doesn't look like 0%.
  const cells = usedPercent > 0 && filled === 0 ? 1 : filled
  return "█".repeat(cells) + "░".repeat(width - cells)
}

export function percent(usedPercent: number): string {
  if (usedPercent > 0 && usedPercent < 1) return usedPercent < 0.1 ? "<0.1%" : `${usedPercent.toFixed(1)}%`
  return `${Math.round(usedPercent)}%`
}

/** "45m", "4h 58m", "3d 12h". */
export function duration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`
}

export function resetLabel(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return "reset time unknown"
  if (resetsAt <= now) return "resetting now"
  return `resets in ${duration(resetsAt - now)}`
}

export function ago(at: number, now: number): string {
  const ms = now - at
  return ms < 60_000 ? "just now" : `${duration(ms)} ago`
}
