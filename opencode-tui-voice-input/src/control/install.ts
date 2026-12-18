/**
 * Extra files voice control needs on top of dictation, installed only when the user turns it on:
 *  1. the sherpa-onnx C API library (from the same sherpa_onnx_core wheel dictation already downloads), loaded
 *     by the worker over FFI so audio stays in memory;
 *  2. the wake word model (sherpa-onnx gigaspeech KWS, 3.3M params), from the official GitHub release.
 * The command recogniser is the dictation model (Parakeet by default), so nothing else is downloaded.
 *
 * Everything is SHA-256 verified: the archives as downloaded, and each extracted model file again.
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { RUNTIME, type ZipPick } from "../catalog.ts"
import { download, extractZipEntry, readZipEntries, type ProgressFn } from "../download.ts"
import type { Installer } from "../install.ts"
import { IS_MAC, platformKey, type PlatformKey } from "../platform.ts"
import type { KwsConfig } from "./audio/protocol.ts"

/** Where the C API library sits inside the sherpa_onnx_core wheel. darwin-arm64 and win32-x64 verified (WP2). */
export const CONTROL_LIB: Record<PlatformKey, ZipPick> = {
  "darwin-arm64": { from: "sherpa_onnx/lib/libsherpa-onnx-c-api.dylib", to: "libsherpa-onnx-c-api.dylib" },
  "darwin-x64": { from: "sherpa_onnx/lib/libsherpa-onnx-c-api.dylib", to: "libsherpa-onnx-c-api.dylib" },
  "win32-x64": { from: "sherpa_onnx/lib/sherpa-onnx-c-api.dll", to: "sherpa-onnx-c-api.dll" },
  "win32-arm64": { from: "sherpa_onnx/lib/sherpa-onnx-c-api.dll", to: "sherpa-onnx-c-api.dll" },
  "linux-x64": { from: "sherpa_onnx/lib/libsherpa-onnx-c-api.so", to: "libsherpa-onnx-c-api.so" },
  "linux-arm64": { from: "sherpa_onnx/lib/libsherpa-onnx-c-api.so", to: "libsherpa-onnx-c-api.so" },
}

export interface KwsFile {
  readonly name: string
  readonly size: number
  readonly sha256: string
}

export const KWS_MODEL = {
  id: "kws-gigaspeech-3.3m",
  name: "Wake word model (gigaspeech KWS 3.3M)",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2",
  sha256: "f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a",
  size: 17_626_723,
  dir: "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01",
  files: [
    { name: "encoder-epoch-12-avg-2-chunk-16-left-64.onnx", size: 12_174_219, sha256: "063fbc1aeae8a9b574607a331a00e60371846ef9eaa3c1d9ea48176665dfc693" },
    { name: "decoder-epoch-12-avg-2-chunk-16-left-64.onnx", size: 1_063_189, sha256: "f61ebd3eed3773a44d088d53dfae92dbb6aec4839f4dcaee2d402414741663a3" },
    { name: "joiner-epoch-12-avg-2-chunk-16-left-64.onnx", size: 642_462, sha256: "0d7a37e749d8055223029318d6ffae82db1dae2d315d0892a68ba5dad17c1d2d" },
    { name: "tokens.txt", size: 5_006, sha256: "fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53" },
  ] as readonly KwsFile[],
} as const

/** "Hey OpenCode" in the KWS model's BPE tokens, two spellings ("open code" / "opencode"). WP2 settings. */
export const WAKE_KEYWORDS = "▁HE Y ▁O P EN ▁CO DE @HEY_OPEN_CODE\n▁HE Y ▁O P EN CO DE @HEY_OPENCODE"

const MARKER = ".installed.json"

export class ControlInstaller {
  constructor(private readonly base: Installer) {}

  controlLibPath(): string | undefined {
    const key = platformKey()
    return key ? path.join(this.base.runtimeDir(), CONTROL_LIB[key].to) : undefined
  }

  kwsDir(): string {
    return path.join(this.base.modelsDir(), KWS_MODEL.id)
  }

  kwsConfig(): KwsConfig {
    const f = (name: string) => path.join(this.kwsDir(), name)
    return {
      encoder: f(KWS_MODEL.files[0]!.name),
      decoder: f(KWS_MODEL.files[1]!.name),
      joiner: f(KWS_MODEL.files[2]!.name),
      tokens: f(KWS_MODEL.files[3]!.name),
      keywords: WAKE_KEYWORDS,
      score: 3.0,
      threshold: 0.08,
      maxActivePaths: 12,
    }
  }

  libInstalled(): boolean {
    const lib = this.controlLibPath()
    return !!lib && existsSync(lib)
  }

  kwsInstalled(): boolean {
    return existsSync(path.join(this.kwsDir(), MARKER)) && KWS_MODEL.files.every((f) => existsSync(path.join(this.kwsDir(), f.name)))
  }

  /** Bytes still to download. */
  pendingBytes(): number {
    const key = platformKey()
    let total = 0
    if (!this.libInstalled() && key) total += coreArchive(key)?.size ?? 0
    if (!this.kwsInstalled()) total += KWS_MODEL.size
    return total
  }

  async installLib(onProgress?: ProgressFn, signal?: AbortSignal): Promise<void> {
    const key = platformKey()
    if (!key) throw new Error(`Voice control has no prebuilt engine for ${process.platform}-${process.arch}.`)
    const archive = coreArchive(key)
    if (!archive) throw new Error("The sherpa-onnx core archive isn't listed for this platform.")
    const pick = CONTROL_LIB[key]
    const dir = this.base.runtimeDir()
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(this.base.dataDir, "downloads", path.basename(new URL(archive.url).pathname))
    await download({ url: archive.url, dest: file, sha256: archive.sha256, size: archive.size, label: "Voice control engine", signal, onProgress })
    try {
      const zip = new Uint8Array(await fs.readFile(file))
      const entry = readZipEntries(zip).find((candidate) => candidate.name === pick.from)
      if (!entry) throw new Error(`${pick.from} is missing from ${path.basename(file)}`)
      const target = path.join(dir, pick.to)
      await fs.writeFile(`${target}.tmp`, extractZipEntry(zip, entry))
      await fs.rm(target, { force: true })
      await fs.rename(`${target}.tmp`, target)
      if (IS_MAC) spawnSync("xattr", ["-d", "com.apple.quarantine", target], { stdio: "ignore" })
    } finally {
      await fs.rm(file, { force: true })
    }
  }

  /**
   * Downloads the KWS release archive (verified), extracts the four files we need with the system `tar`
   * (bsdtar on macOS and Windows 10+, GNU tar on Linux), verifies each file, then moves them into place.
   */
  async installKws(onProgress?: ProgressFn, signal?: AbortSignal): Promise<void> {
    const downloads = path.join(this.base.dataDir, "downloads")
    const archive = path.join(downloads, path.basename(new URL(KWS_MODEL.url).pathname))
    await download({ url: KWS_MODEL.url, dest: archive, sha256: KWS_MODEL.sha256, size: KWS_MODEL.size, label: KWS_MODEL.name, signal, onProgress })
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-voice-kws-"))
    try {
      const members = KWS_MODEL.files.map((f) => `${KWS_MODEL.dir}/${f.name}`)
      const result = spawnSync("tar", ["-xjf", archive, "-C", work, ...members], { encoding: "utf8", windowsHide: true })
      if (result.status !== 0) {
        throw new Error(`Couldn't unpack the wake word model with tar: ${(result.stderr || result.error?.message || "").trim() || `exit ${result.status}`}`)
      }
      const dir = this.kwsDir()
      await fs.mkdir(dir, { recursive: true })
      await fs.rm(path.join(dir, MARKER), { force: true })
      for (const f of KWS_MODEL.files) {
        const src = path.join(work, KWS_MODEL.dir, f.name)
        const bytes = await fs.readFile(src)
        const sha = createHash("sha256").update(bytes).digest("hex")
        if (bytes.byteLength !== f.size || sha !== f.sha256) throw new Error(`${f.name} failed verification after unpacking.`)
        await fs.writeFile(path.join(dir, f.name), bytes)
      }
      await fs.writeFile(path.join(dir, MARKER), JSON.stringify({ id: KWS_MODEL.id, sha256: KWS_MODEL.sha256, at: new Date().toISOString() }))
    } finally {
      await fs.rm(work, { recursive: true, force: true })
      await fs.rm(archive, { force: true })
    }
  }

  async removeKws(): Promise<void> {
    await fs.rm(this.kwsDir(), { recursive: true, force: true })
  }
}

/** The sherpa_onnx_core archive: the one that ships ONNX Runtime (and the C API library next to it). */
function coreArchive(key: PlatformKey) {
  return RUNTIME[key].find((archive) => archive.url.includes("sherpa_onnx_core"))
}
