import { closeSync, mkdirSync, openSync } from "node:fs"
import path from "node:path"

/**
 * Exclusive advisory file locks (`flock`), the same kind Rust's `File::lock`
 * takes on macOS and Linux. Codex holds these while it rewrites its login, so
 * taking them too means the plugin and Codex never write it at the same time.
 */

const LOCK_EX = 2
const LOCK_NB = 4
const LOCK_UN = 8

type Flock = (fd: number, operation: number) => number
let flock: Flock | null | undefined

async function loadFlock(): Promise<Flock | null> {
  if (flock !== undefined) return flock
  try {
    if (process.platform !== "darwin" && process.platform !== "linux") throw new Error("unsupported platform")
    const { dlopen, FFIType } = await import("bun:ffi")
    const library = process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6"
    const { symbols } = dlopen(library, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } })
    flock = (fd, operation) => symbols.flock(fd, operation) as number
  } catch {
    flock = null
  }
  return flock
}

/** Whether real file locks are available here (false on Windows). */
export async function locksAvailable(): Promise<boolean> {
  return (await loadFlock()) !== null
}

export class LockTimeout extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Runs `fn` while holding an exclusive lock on `file` (created if missing, never truncated). */
export async function withFileLock<T>(file: string, fn: () => Promise<T> | T, timeoutMs = 5000): Promise<T> {
  const lock = await loadFlock()
  if (!lock) return fn()
  mkdirSync(path.dirname(file), { recursive: true })
  const fd = openSync(file, "a+", 0o600)
  try {
    const deadline = Date.now() + timeoutMs
    while (lock(fd, LOCK_EX | LOCK_NB) !== 0) {
      if (Date.now() >= deadline) throw new LockTimeout(`timed out waiting for ${path.basename(file)}`)
      await sleep(10)
    }
    try {
      return await fn()
    } finally {
      lock(fd, LOCK_UN)
    }
  } finally {
    closeSync(fd)
  }
}
