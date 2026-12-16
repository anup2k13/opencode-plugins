import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as sdk from "@agentclientprotocol/sdk/unstable"
import * as vendored from "../src/vendor/acp-sdk.js"

const root = join(import.meta.dir, "..")
const code = readFileSync(join(root, "src", "vendor", "acp-sdk.js"), "utf8")

// https://github.com/anup2k13/opencode-plugins/issues/3
test("the bundled ACP SDK schedules its read loop without MessageChannel", () => {
  const body = code.split("\n").filter(line => !line.startsWith("//")).join("\n")
  expect(body).not.toContain("MessageChannel")
  expect(body).toMatch(/function nextTask\(\) \{\s*return new Promise\(\(resolve\) => \{\s*if \(true\) \{\s*if \(typeof setImmediate === "function"\)/)
})

test("the bundled ACP SDK matches the pinned SDK version; run `bun run vendor` after changing it", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const installed = JSON.parse(readFileSync(join(root, "node_modules", "@agentclientprotocol", "sdk", "package.json"), "utf8"))
  expect(pkg.dependencies["@agentclientprotocol/sdk"]).toBeUndefined()
  expect(installed.version).toBe(pkg.devDependencies["@agentclientprotocol/sdk"])
  expect(code).toContain(`// @agentclientprotocol/sdk ${installed.version} `)
  expect(Object.keys(vendored).sort()).toEqual(Object.keys(sdk).sort())
})

test("the plugin loads the SDK only through the bundled copy", () => {
  const files = readdirSync(join(root, "src")).filter(file => file.endsWith(".ts"))
  expect(files).toContain("acp.ts")
  for (const file of files) expect(readFileSync(join(root, "src", file), "utf8")).not.toContain("@agentclientprotocol/sdk")
})
