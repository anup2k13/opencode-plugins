import { homedir } from "node:os"
import { join } from "node:path"
import { isFiniteNumber, isRecord, parseTime, report, type UsageReport, type UsageWindow } from "../types.ts"

export function parseAntigravityUsage(payload: unknown): UsageReport {
  const command = isRecord(payload) && payload.status === "SUCCESS" ? payload.command : undefined
  const data = isRecord(command) && command.name === "usage" ? command.data : undefined
  const groups = isRecord(data) && Array.isArray(data.groups) ? data.groups : []
  const windows: UsageWindow[] = []
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue
    const name = typeof group.name === "string" && group.name.trim() ? group.name.trim() : "Antigravity"
    for (const bucket of group.buckets) {
      if (!isRecord(bucket)) continue
      const key = bucket.window === "5h" ? "five_hour" : bucket.window === "weekly" ? "weekly" : undefined
      const left = bucket.remaining_fraction
      if (!key || !isFiniteNumber(left) || left < 0 || left > 1) continue
      windows.push({ group: name, key, usedPercent: (1 - left) * 100, resetsAt: parseTime(bucket.reset_time), limited: left === 0 })
    }
  }
  return windows.length
    ? report("ok", "", { windows })
    : report("error", "No Antigravity limits found. Check `agy usage --json`.")
}

export async function readAntigravityUsage(binary?: string): Promise<UsageReport> {
  const agy = binary ?? Bun.which("agy") ?? join(homedir(), ".local", "bin", "agy")
  let proc
  try {
    proc = Bun.spawn([agy, "usage", "--json"], {
      stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 15_000,
    })
  } catch {
    return report("error", "Antigravity isn't installed on this computer, or the antigravityBinary option is wrong.")
  }
  const [status, text] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  if (status !== 0) throw new Error("Couldn't read Antigravity usage. Check your sign-in with `agy login`.")
  try {
    return parseAntigravityUsage(JSON.parse(text))
  } catch {
    return report("error", "Unexpected Antigravity output. Check `agy usage --json`.")
  }
}
