import { clampPercent, isFiniteNumber, isRecord, parseTime, report, type UsageReport, type UsageWindow } from "../types.ts"

/**
 * OpenCode Go limits come from OpenCode's own server (`experimental.usage.limits`),
 * so no credential is handled here. `rolling` is Go's 5-hour limit.
 */
export function parseGoLimits(data: unknown): UsageReport {
  const go = isRecord(data) && isRecord(data.go) ? data.go : undefined
  if (!go) return report("unsupported", "No OpenCode Go subscription in this workspace.")
  const meter = (key: UsageWindow["key"], value: unknown): UsageWindow | undefined =>
    isRecord(value) && isFiniteNumber(value.percent)
      ? { key, usedPercent: clampPercent(value.percent), resetsAt: parseTime(value.resetsAt), limited: value.limited === true || value.percent >= 100 }
      : undefined
  const windows = [meter("five_hour", go.rolling), meter("weekly", go.weekly)].filter((entry): entry is UsageWindow => !!entry)
  return windows.length ? report("ok", "", { plan: "OpenCode Go", windows }) : report("error", "OpenCode returned Go usage without limits.")
}
