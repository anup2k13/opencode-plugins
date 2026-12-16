// Fails when the npm package in the current folder would ship anything outside its `files` list,
// such as tests, research notes, lockfiles or node_modules.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

const pkg = JSON.parse(readFileSync("package.json", "utf8"))
const allowed = new Set(["package.json", "README.md", "LICENSE", ...(pkg.files ?? [])])
const [report] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }))
const paths = report.files.map(f => f.path)
const unexpected = paths.filter(p => !allowed.has(p) && !allowed.has(p.split("/")[0]))
const research = paths.filter(p => p.split("/").includes(".research"))

console.log(`${pkg.name}@${pkg.version}: ${paths.length} files, ${report.size} bytes`)
if (unexpected.length || research.length) {
  console.error("Unexpected files in the package:\n" + [...new Set([...unexpected, ...research])].join("\n"))
  process.exit(1)
}
