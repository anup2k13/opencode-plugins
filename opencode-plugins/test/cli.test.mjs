import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { compare, parse, PLUGINS, resolve } from "../src/cli.mjs"

const bin = fileURLToPath(new URL("../bin/opencode-plugins.mjs", import.meta.url))
const root = fileURLToPath(new URL("../../", import.meta.url))

test("parse reads flags and names", () => {
  assert.deepEqual(parse(["-a", "--dry-run", "x"]), { all: true, list: false, dry: true, pin: false, help: false, names: ["x"] })
  assert.throws(() => parse(["--nope"]), /Unknown option/)
})

test("resolve accepts keys, packages and short names", () => {
  assert.equal(resolve(["antigravity-login"])[0].key, "antigravity-login")
  assert.equal(resolve(["@anup2k13/opencode-usage-limits@latest"])[0].key, "opencode-usage-limits")
  assert.equal(resolve(["voice-input"])[0].key, "opencode-tui-voice-input")
  assert.equal(resolve(["usage-limits"])[0].key, "opencode-usage-limits")
  assert.equal(resolve(["copilot-fusion"])[0].key, "opencode-copilot-fusion")
  assert.throws(() => resolve(["other"]), /Unknown plugin/)
})

test("compare orders versions", () => {
  assert.equal(compare("2.5.1", "2.5.0"), 1)
  assert.equal(compare("2.5.0", "2.5.1"), -1)
  assert.equal(compare("2.10.0", "2.9.9"), 1)
  assert.equal(compare("2.5.1", "2.5.1"), 0)
})

test("every listed package matches a plugin package.json in the repo", () => {
  for (const p of PLUGINS) {
    const manifest = JSON.parse(readFileSync(`${root}${p.key}/package.json`, "utf8"))
    assert.equal(manifest.name, p.pkg)
    assert.equal(manifest.engines.opencode, `>=${p.opencode}`)
    assert.equal(manifest.publishConfig?.access, "public")
  }
})

test("dry run prints one add command per plugin", () => {
  const r = spawnSync(process.execPath, [bin, "--all", "--dry-run"], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  for (const p of PLUGINS) assert.match(r.stdout, new RegExp(`opencode plugin add ${p.pkg}@latest`))
})

test("without a terminal it asks for --all or names", () => {
  const r = spawnSync(process.execPath, [bin], { encoding: "utf8", input: "" })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /--all|PATH/)
})
