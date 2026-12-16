// Release notes for one package: how to install it, then the commits that touched its folder since its last release.
// Usage: node release-notes.mjs <folder> [ref]
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

const [dir, ref = "HEAD"] = process.argv.slice(2)
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim()
const { name, version } = JSON.parse(git("show", `${ref}:${dir}/package.json`))
const tag = `${dir}-v${version}`

const parse = v => v.split(/[.-]/).map(n => (/^\d+$/.test(n) ? Number(n) : n))
const older = (a, b) => {
  const [x, y] = [parse(a), parse(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}
const previous = git("tag", "--list", `${dir}-v*`).split("\n").filter(Boolean)
  .map(t => t.slice(dir.length + 2)).filter(v => /^\d/.test(v) && older(v, version))
  .sort((a, b) => (older(a, b) ? 1 : -1))[0]
const range = previous ? `${dir}-v${previous}..${ref}` : ref
const commits = git("log", "--no-merges", "--format=- %s (%h)", range, "--", dir)
const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8")
const plugin = readme.includes(`(./${dir})`) && dir !== "opencode-plugins"

console.log([
  `**npm:** [\`${name}@${version}\`](https://www.npmjs.com/package/${name}/v/${version})`,
  "",
  plugin ? `Install or update: \`opencode plugin add ${name}@latest\`, or \`npx @anup2k13/opencode-plugins ${dir}\`.`
    : `Run: \`npx ${name}@latest\``,
  "",
  "## Changes",
  "",
  commits || "- No changes in this folder.",
  "",
  previous ? `**Full diff:** https://github.com/anup2k13/opencode-plugins/compare/${dir}-v${previous}...${tag}` : "",
].join("\n").trim())
