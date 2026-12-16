// Prints `packages=<json>` for $GITHUB_OUTPUT: every package whose current version is not on npm yet,
// or has no GitHub release yet. Tags are `<folder>-v<version>`, such as `antigravity-login-v0.3.1`.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"

const tags = new Set(execFileSync("git", ["tag", "--list"], { encoding: "utf8" }).split("\n").filter(Boolean))

function published(name, version) {
  try {
    const out = execFileSync("npm", ["view", `${name}@${version}`, "version", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    return out.trim() !== "" && [JSON.parse(out)].flat().includes(version)
  } catch (error) {
    // A package that was never published is a 404; anything else should stop the release.
    if (String(error.stderr).includes("E404")) return false
    throw error
  }
}

const packages = []
for (const entry of readdirSync(".", { withFileTypes: true })) {
  const file = `${entry.name}/package.json`
  if (!entry.isDirectory() || entry.name.startsWith(".") || !existsSync(file)) continue
  const { name, version, private: isPrivate } = JSON.parse(readFileSync(file, "utf8"))
  if (isPrivate || !name || !version) continue
  const tag = `${entry.name}-v${version}`
  const publish = !published(name, version)
  const release = !tags.has(tag)
  if (publish || release) packages.push({ dir: entry.name, name, version, tag, publish, release })
}

console.error(packages.length ? packages.map(p => `${p.tag}: publish=${p.publish} release=${p.release}`).join("\n") : "Nothing to release.")
console.log(`packages=${JSON.stringify(packages)}`)
