// Regenerates src/vendor/acp-sdk.js, the ACP SDK bundled with `MessageChannel` compiled out.
// Run `bun run vendor` after changing the @agentclientprotocol/sdk version.
//
// The SDK's read loop waits for `nextTask()` after every message, and `nextTask()` posts on a `MessageChannel`
// shared by every connection in the process. On Bun that channel sometimes stops delivering after a connection
// closes, which stalls every ACP connection until the queue drains: https://github.com/anup2k13/opencode-plugins/issues/3
// Without `MessageChannel`, the SDK uses `setImmediate`. The global can't be patched instead, because OpenCode
// and other plugins share the process.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const root = join(import.meta.dir, "..")
const sdk = dirname(Bun.resolveSync("@agentclientprotocol/sdk/package.json", root))
const { version, license } = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"))
const out = join(root, "src", "vendor")

const banner = [
  `// @agentclientprotocol/sdk ${version} (${license}, see acp-sdk.LICENSE), bundled by scripts/vendor-acp.ts.`,
  "// MessageChannel is compiled out so nextTask() uses setImmediate on Bun:",
  "// https://github.com/anup2k13/opencode-plugins/issues/3. Generated file; don't edit it by hand.",
].join("\n")

const result = await Bun.build({
  entrypoints: [join(sdk, "dist", "v1", "unstable", "acp.js")],
  target: "bun",
  format: "esm",
  external: ["zod"],
  define: { MessageChannel: "undefined" },
  banner,
})
if (!result.success) throw new AggregateError(result.logs, "Bundling the ACP SDK failed")
const code = await result.outputs[0].text()
if (code.replace(banner, "").includes("MessageChannel")) {
  throw new Error("The bundled SDK still refers to MessageChannel")
}

mkdirSync(out, { recursive: true })
writeFileSync(join(out, "acp-sdk.js"), code)
copyFileSync(join(sdk, "LICENSE"), join(out, "acp-sdk.LICENSE"))
console.log(`src/vendor/acp-sdk.js: @agentclientprotocol/sdk ${version}, ${code.length} bytes`)
