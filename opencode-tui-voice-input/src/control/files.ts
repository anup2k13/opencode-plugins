import { realpathSync, statSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { PromptFile } from "./compat.ts"

/** File names come from the project index, never directly from speech or the planner. */
export function projectFile(directory: string | undefined, relative: string): PromptFile | undefined {
  if (!directory || !path.isAbsolute(directory) || !relative || relative.length > 512) return
  const parts = relative.split(/[\\/]/)
  if (parts.some(p => !p || p.startsWith(".") || /[:*?"<>|\p{C}]/u.test(p) ||
    /(?:secret|credential|password|private[-_]?key|^id_(?:rsa|dsa|ed25519)|\.(?:pem|key|pfx|p12|kdbx|env|keystore)$)/i.test(p))) return
  try {
    const root = realpathSync(directory)
    const file = path.join(root, ...parts)
    // Refuse symlinks and junctions, including those in an ancestor.
    if (realpathSync(file) !== file || !statSync(file).isFile()) return
    return { url: pathToFileURL(file).href, filename: parts.join("/") }
  } catch {
    return
  }
}

export function fileQuery(text: string): string {
  return text.trim().replace(/[.,!?]+$/, "").replace(/\s+(?:dot|period)\s+/gi, ".")
    .replace(/\s+(?:forward )?slash\s+/gi, "/").replace(/\s+dash\s+/gi, "-")
    .replace(/\s+underscore\s+/gi, "_").replace(/\.(t s|j s|t s x|j s x)$/i, ext => ext.replaceAll(" ", ""))
}
