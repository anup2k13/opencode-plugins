import { createHash } from "node:crypto"
import { createReadStream, existsSync } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { inflateRawSync } from "node:zlib"

export interface Progress {
  readonly label: string
  readonly received: number
  readonly total: number
}

export type ProgressFn = (progress: Progress) => void

export interface DownloadOptions {
  readonly url: string
  readonly dest: string
  readonly sha256: string
  readonly size?: number
  readonly label: string
  readonly signal?: AbortSignal
  /** Bytes already counted by earlier files, so one progress bar can span several downloads. */
  readonly offset?: number
  readonly grandTotal?: number
  readonly onProgress?: ProgressFn
}

export class ChecksumError extends Error {}

async function hashFile(file: string, hash: ReturnType<typeof createHash>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("end", () => resolve())
    stream.on("error", reject)
  })
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256")
  await hashFile(file, hash)
  return hash.digest("hex")
}

/**
 * Downloads `url` to `dest` with resume support (HTTP Range), verifies SHA-256,
 * then atomically renames the partial file into place.
 */
export async function download(options: DownloadOptions): Promise<void> {
  const { url, dest, sha256, label, signal } = options
  await fs.mkdir(path.dirname(dest), { recursive: true })
  const part = `${dest}.part`
  const hash = createHash("sha256")
  let start = 0
  if (existsSync(part)) {
    start = (await fs.stat(part)).size
    if (options.size !== undefined && start > options.size) {
      await fs.rm(part, { force: true })
      start = 0
    } else if (start > 0) {
      await hashFile(part, hash)
    }
  }

  const headers: Record<string, string> = { "user-agent": "opencode-tui-voice-input" }
  if (start > 0) headers.range = `bytes=${start}-`
  const response = await fetch(url, { headers, redirect: "follow", signal })
  if (start > 0 && response.status !== 206) {
    // Server ignored the range request; start over.
    await response.body?.cancel().catch(() => {})
    await fs.rm(part, { force: true })
    return download(options)
  }
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${response.status} ${response.statusText}) for ${url}`)
  }

  const length = Number(response.headers.get("content-length") ?? 0)
  const total = options.size ?? (length ? start + length : 0)
  const offset = options.offset ?? 0
  const grandTotal = options.grandTotal ?? total
  const handle = await fs.open(part, start > 0 ? "a" : "w")
  let received = start
  let lastReport = 0
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk)
      await handle.write(chunk)
      received += chunk.byteLength
      const now = Date.now()
      if (now - lastReport > 120) {
        lastReport = now
        options.onProgress?.({ label, received: offset + received, total: grandTotal })
      }
    }
  } finally {
    await handle.close()
  }
  options.onProgress?.({ label, received: offset + received, total: grandTotal })

  if (options.size !== undefined && received !== options.size) {
    throw new Error(`Download of ${path.basename(dest)} was incomplete (${received} of ${options.size} bytes). Try again to resume.`)
  }
  const digest = hash.digest("hex")
  if (digest !== sha256.toLowerCase()) {
    await fs.rm(part, { force: true })
    throw new ChecksumError(`Checksum mismatch for ${path.basename(dest)}: expected ${sha256}, got ${digest}. The file was discarded.`)
  }
  await fs.rm(dest, { force: true })
  await fs.rename(part, dest)
}

// ---------------------------------------------------------------------------
// Minimal zip reader (stored + deflate), enough for Python wheels.
// ---------------------------------------------------------------------------

export interface ZipEntry {
  readonly name: string
  readonly method: number
  readonly compressedSize: number
  readonly size: number
  readonly localHeaderOffset: number
}

export function readZipEntries(zip: Uint8Array): ZipEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // End of central directory record: signature 0x06054b50, search backwards (comment may follow).
  let eocd = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error("Not a zip file (no end of central directory)")
  const count = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  if (offset === 0xffffffff) throw new Error("zip64 archives are not supported")
  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error("Corrupt zip central directory")
    const method = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const size = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localHeaderOffset = view.getUint32(offset + 42, true)
    const name = decoder.decode(zip.subarray(offset + 46, offset + 46 + nameLength))
    entries.push({ name, method, compressedSize, size, localHeaderOffset })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

export function extractZipEntry(zip: Uint8Array, entry: ZipEntry): Uint8Array {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  const at = entry.localHeaderOffset
  if (view.getUint32(at, true) !== 0x04034b50) throw new Error(`Corrupt zip local header for ${entry.name}`)
  const nameLength = view.getUint16(at + 26, true)
  const extraLength = view.getUint16(at + 28, true)
  const start = at + 30 + nameLength + extraLength
  const raw = zip.subarray(start, start + entry.compressedSize)
  let data: Uint8Array
  if (entry.method === 0) data = raw
  else if (entry.method === 8) data = new Uint8Array(inflateRawSync(raw))
  else throw new Error(`Unsupported zip compression method ${entry.method} for ${entry.name}`)
  if (data.byteLength !== entry.size) throw new Error(`Size mismatch while extracting ${entry.name}`)
  return data
}
