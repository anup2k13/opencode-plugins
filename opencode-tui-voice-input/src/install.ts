import { existsSync } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { spawnSync } from "node:child_process"
import {
  RUNTIME,
  RUNTIME_VERSION,
  findModel,
  formatBytes,
  modelBytes,
  modelFileUrl,
  runtimeBytes,
  type ModelDef,
} from "./catalog.ts"
import { download, extractZipEntry, readZipEntries, type ProgressFn } from "./download.ts"
import { IS_MAC, IS_WINDOWS, exe, platformKey, type PlatformKey } from "./platform.ts"

const MARKER = ".installed.json"

export interface PlanItem {
  readonly label: string
  readonly bytes: number
}

export interface InstallPlan {
  readonly items: readonly PlanItem[]
  readonly totalBytes: number
}

export class Installer {
  constructor(readonly dataDir: string) {}

  get platform(): PlatformKey | undefined {
    return platformKey()
  }

  runtimeDir(): string {
    return path.join(this.dataDir, "runtime", RUNTIME_VERSION)
  }

  /** Path to sherpa-onnx-offline. A user-supplied override wins. */
  recognizerPath(override?: string): string {
    if (override) return override
    return path.join(this.runtimeDir(), exe("sherpa-onnx-offline"))
  }

  modelsDir(): string {
    return path.join(this.dataDir, "models")
  }

  modelDir(id: string, override?: string): string {
    if (override) return override
    return path.join(this.modelsDir(), id)
  }

  runtimeInstalled(override?: string): boolean {
    if (override) return existsSync(override)
    return existsSync(path.join(this.runtimeDir(), MARKER)) && existsSync(this.recognizerPath())
  }

  modelInstalled(model: ModelDef, override?: string): boolean {
    const dir = this.modelDir(model.id, override)
    if (override) return model.files.every((file) => existsSync(path.join(dir, file.name)))
    if (!existsSync(path.join(dir, MARKER))) return false
    return model.files.every((file) => existsSync(path.join(dir, file.name)))
  }

  plan(model: ModelDef, overrides: { recognizer?: string; modelDir?: string } = {}): InstallPlan {
    const items: PlanItem[] = []
    const key = this.platform
    if (!this.runtimeInstalled(overrides.recognizer) && key) {
      items.push({ label: `Speech engine (sherpa-onnx ${RUNTIME_VERSION})`, bytes: runtimeBytes(key) })
    }
    if (!this.modelInstalled(model, overrides.modelDir)) {
      items.push({ label: `Model: ${model.name}`, bytes: modelBytes(model) })
    }
    return { items, totalBytes: items.reduce((sum, item) => sum + item.bytes, 0) }
  }

  describePlan(plan: InstallPlan): string {
    return plan.items.map((item) => `• ${item.label} — ${formatBytes(item.bytes)}`).join("\n")
  }

  async installRuntime(onProgress?: ProgressFn, signal?: AbortSignal): Promise<void> {
    const key = this.platform
    if (!key) throw new Error(`Unsupported platform ${process.platform}-${process.arch}`)
    const archives = RUNTIME[key]
    const dir = this.runtimeDir()
    const downloads = path.join(this.dataDir, "downloads")
    await fs.mkdir(dir, { recursive: true })
    const grandTotal = runtimeBytes(key)
    let offset = 0
    for (const archive of archives) {
      const file = path.join(downloads, path.basename(new URL(archive.url).pathname))
      await download({
        url: archive.url,
        dest: file,
        sha256: archive.sha256,
        size: archive.size,
        label: "Speech engine",
        signal,
        offset,
        grandTotal,
        onProgress,
      })
      offset += archive.size
      const zip = new Uint8Array(await fs.readFile(file))
      const entries = readZipEntries(zip)
      for (const pick of archive.picks) {
        const entry = entries.find((candidate) => candidate.name === pick.from)
        if (!entry) throw new Error(`${pick.from} is missing from ${path.basename(file)}`)
        const target = path.join(dir, pick.to)
        const temp = `${target}.tmp`
        await fs.writeFile(temp, extractZipEntry(zip, entry))
        if (pick.executable && !IS_WINDOWS) await fs.chmod(temp, 0o755)
        await fs.rm(target, { force: true })
        await fs.rename(temp, target)
      }
      await fs.rm(file, { force: true })
    }
    if (IS_MAC) {
      // Files written by this process carry no quarantine flag, but clear it defensively.
      spawnSync("xattr", ["-dr", "com.apple.quarantine", dir], { stdio: "ignore" })
    }
    await fs.writeFile(path.join(dir, MARKER), JSON.stringify({ version: RUNTIME_VERSION, platform: key, at: new Date().toISOString() }))
  }

  async installModel(model: ModelDef, onProgress?: ProgressFn, signal?: AbortSignal): Promise<void> {
    const dir = this.modelDir(model.id)
    await fs.mkdir(dir, { recursive: true })
    await fs.rm(path.join(dir, MARKER), { force: true })
    const grandTotal = modelBytes(model)
    let offset = 0
    for (const file of model.files) {
      const dest = path.join(dir, file.name)
      if (!existsSync(dest) || (await fs.stat(dest)).size !== file.size) {
        await download({
          url: modelFileUrl(model, file),
          dest,
          sha256: file.sha256,
          size: file.size,
          label: model.name,
          signal,
          offset,
          grandTotal,
          onProgress,
        })
      }
      offset += file.size
      onProgress?.({ label: model.name, received: offset, total: grandTotal })
    }
    await fs.writeFile(path.join(dir, MARKER), JSON.stringify({ id: model.id, revision: model.revision, at: new Date().toISOString() }))
  }

  async removeModel(id: string): Promise<void> {
    if (!findModel(id)) return
    await fs.rm(this.modelDir(id), { recursive: true, force: true })
  }

  async diskUsage(): Promise<number> {
    let total = 0
    const walk = async (dir: string) => {
      let entries: import("node:fs").Dirent[]
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(full)
        else total += (await fs.stat(full).catch(() => ({ size: 0 }))).size
      }
    }
    await walk(this.dataDir)
    return total
  }
}
