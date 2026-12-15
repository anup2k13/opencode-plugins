// Opt-in end-to-end check: isolated OpenCode server, local fake ACP executable.
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { strict as assert } from "node:assert"

const directory = await mkdtemp(join(tmpdir(), "oc-agy-"))
const binary = join(directory, "agy")
const password = crypto.randomUUID()
const env = {
  HOME: directory, PATH: process.env.PATH, XDG_DATA_HOME: join(directory, "data"),
  XDG_CONFIG_HOME: join(directory, "config"), XDG_STATE_HOME: join(directory, "state"),
  OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: password,
}
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
const start = async () => {
  const process = Bun.spawn(["opencode", "serve", "--hostname", "127.0.0.1", "--port", "0"],
    { cwd: directory, env, stdout: "pipe", stderr: "inherit" })
  const reader = process.stdout.getReader()
  const { value } = await reader.read()
  const url = new TextDecoder().decode(value).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  if (!url) {
    process.kill()
    throw new Error("Expected OpenCode server URL on stdout")
  }
  async function api(path: string, data?: object) {
    const response = await fetch(url + "/api/session" + path, {
      method: data ? "POST" : "GET", headers: { authorization, "content-type": "application/json" },
      body: data && JSON.stringify(data), signal: AbortSignal.timeout(20000),
    })
    const text = await response.text()
    assert(response.ok, text)
    return text ? JSON.parse(text).data : undefined
  }
  return { api, async stop() { process.kill(); await process.exited } }
}

async function until<T>(read: () => Promise<T | undefined>) {
  for (let i = 0; i < 200; i++) {
    const result = await read()
    if (result !== undefined) return result
    await Bun.sleep(100)
  }
  throw new Error("OpenCode did not reach the expected state")
}

let server: Awaited<ReturnType<typeof start>> | undefined
try {
  await writeFile(binary, `#!/bin/sh\nexec "${process.execPath}" "${import.meta.dir}/agent.ts" "$@"\n`, { mode: 0o700 })
  await writeFile(join(directory, "opencode.json"), JSON.stringify({
    plugins: [{ package: resolve(import.meta.dir, ".."), options: { binary } }],
  }))
  server = await start()
  const parent = await server.api("", { location: { directory }, model: { providerID: "antigravity", id: "example-low" } })
  const path = "/" + parent.id
  const api = (suffix: string, body?: object) => server!.api(path + suffix, body)
  async function select(choice: string) {
    const form = await until(async () => (await api("/form"))[0])
    assert(form.fields[0].options.some((o: { value: string }) => o.value === choice))
    await api(`/form/${form.id}/reply`, { answer: { choice } })
  }
  let last = ""
  async function completed() {
    return until(async () => {
      const list = await api("/message")
      if (list[0]?.type !== "idle" || list[0].id === last) return
      last = list[0].id
      assert.equal(list[0].outcome, "succeeded")
      return list[1]
    })
  }
  await Promise.all([api("/command", { name: "agy-mode", text: "" }), select("auto")])
  await api("/prompt", { text: "activity" })
  await select("always")
  const first = await completed()
  assert.equal(first.content[0].type, "reasoning")
  assert.equal(first.content[1].text, "example-low:newalways")
  await api("/prompt", { text: "question" })
  await select("dev")
  assert.equal((await completed()).content[0].text, "dev")
  await api("/compact", {})
  assert.equal((await completed()).status, "completed")
  await server.stop()
  server = await start()
  await api("/prompt", { text: "continue" })
  await select("once")
  assert.equal((await completed()).content[0].text, "example-low:resumedonce")
  const child = await server.api("", { parentID: parent.id, agent: "antigravity-example-low" })
  await server.api(`/${child.id}/prompt`, { text: "settings" })
  const reply = await until(async () => {
    const list = await server!.api(`/${child.id}/message`)
    if (list[0]?.type === "idle") return list[1]
  })
  assert.equal(reply.model.id, "example-low")
  assert.equal(reply.content[0].text, "1:settings:default::false")
  console.log("OpenCode: approvals, questions, activity, compaction, restart, resume and subagent isolation passed.")
} finally {
  await server?.stop()
  await rm(directory, { recursive: true, force: true })
}
