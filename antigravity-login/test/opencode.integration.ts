// Opt-in end-to-end check: isolated OpenCode server, local fake agent executable.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { strict as assert } from "node:assert"

const directory = await mkdtemp(join(tmpdir(), "oc-agy-"))
const dataDir = join(directory, "agy-data")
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
  const raw = (path: string, data?: object) => fetch(url + "/api" + path, {
    method: data ? "POST" : "GET", headers: { authorization, "content-type": "application/json" },
    body: data && JSON.stringify(data), signal: AbortSignal.timeout(20000),
  })
  async function call(path: string, data?: object) {
    const response = await raw(path, data)
    const text = await response.text()
    assert(response.ok, text)
    return text ? JSON.parse(text).data : undefined
  }
  return { call, raw, api: (path: string, data?: object) => call("/session" + path, data), async stop() { process.kill(); await process.exited } }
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
  await writeFile(binary, `#!/bin/sh\nBUN_BE_BUN=1 exec "${process.execPath}" "${import.meta.dir}/agent.ts" "$@"\n`, { mode: 0o700 })
  // Seed fake Antigravity swarm + subagent + task + artifact for the mock conversation ID ("saved-thread").
  const rootSys = join(dataDir, "brain", "saved-thread", ".system_generated")
  const workerSys = join(dataDir, "brain", "worker-1", ".system_generated")
  await mkdir(join(rootSys, "swarm"), { recursive: true })
  await mkdir(join(rootSys, "subagents"), { recursive: true })
  await mkdir(join(rootSys, "tasks"), { recursive: true })
  await mkdir(join(workerSys, "logs"), { recursive: true })
  await writeFile(join(rootSys, "swarm", "swarm.json"), JSON.stringify({ version: 1, backend: "local", swarm_id: "saved-thread", created_at: "2026-12-20T09:00:00Z" }))
  await writeFile(join(rootSys, "swarm", "members.json"), JSON.stringify({
    title: "Integration Swarm",
    members: {
      coordinator: { conversation_id: "saved-thread", role: "coordinator", phase: "RUNNING", wake_mode: "mentions", model: "example-low", last_read_seq: 1, killed: false },
      "worker-a": { conversation_id: "worker-1", role: "worker", phase: "RUNNING", wake_mode: "working", model: "example-low", last_read_seq: 1, killed: false },
    },
  }))
  await writeFile(join(rootSys, "swarm", "board.jsonl"), JSON.stringify({ seq: 1, agent: "coordinator", text: "@worker-a Build feature", time: "2026-12-20 14:30:00", kind: "brief" }) + "\n")
  await writeFile(join(rootSys, "subagents", "worker-1.json"), JSON.stringify({ conversationId: "worker-1", subagentDescriptor: { typeName: "worker", role: "Swarm Worker (worker-a)" }, state: "SUBAGENT_STATE_ALIVE", spawnStepIndex: 1, workspaceUris: [`file://${directory}`] }))
  await writeFile(join(rootSys, "tasks", "task-1.log"), "tests passed\n")
  await writeFile(join(dataDir, "brain", "saved-thread", "notes.md"), "# Swarm Notes\nReady.")
  await writeFile(join(workerSys, "logs", "transcript.jsonl"), JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T09:01:00Z", model: "example-low", input_tokens: 10, output_tokens: 5, response: "Worker reply" }) + "\n")

  await writeFile(join(directory, "opencode.json"), JSON.stringify({
    plugins: [{ package: resolve(import.meta.dir, ".."), options: { binary, dataDir } }],
    permissions: [
      { action: "shell", resource: "*", effect: "ask" }, { action: "edit", resource: "*", effect: "ask" },
      { action: "webfetch", resource: "*", effect: "deny" },
    ],
  }))
  server = await start()
  const parent = await server.api("", { location: { directory }, model: { providerID: "antigravity", id: "example-low" } })
  const path = "/" + parent.id
  const api = (suffix: string, body?: object) => server!.api(path + suffix, body)
  /** Answers OpenCode's own permission prompt, the one every client already renders. */
  async function permit(decision: "once" | "always" | "reject", expect?: { action: string; resources: string[] }) {
    const request = await until(async () => (await api("/permission"))[0])
    if (expect) {
      assert.equal(request.action, expect.action)
      assert.deepEqual(request.resources, expect.resources)
    }
    await api(`/permission/${request.id}/reply`, { decision })
  }
  let last = ""
  async function completed() {
    return until(async () => {
      const list = await api("/message")
      if (list[0]?.type !== "idle" || list[0].id === last) return
      last = list[0].id
      assert.equal(list[0].outcome, "succeeded", JSON.stringify(list[0]))
      return list[1]
    })
  }
  const text = (message: { content: { type: string; text?: string }[] }) =>
    message.content.filter(p => p.type === "text").map(p => p.text).join("")

  // Approvals arrive as native OpenCode permission requests with the agent's real command.
  await api("/prompt", { text: "command" })
  await permit("always", { action: "shell", resources: ["git status -sb", "ls -la"] })
  assert.equal(text(await completed()), "example-low:newonce")
  // "Always allow" is remembered by OpenCode, so the same command runs without asking.
  await api("/prompt", { text: "command" })
  assert.equal(text(await completed()), "example-low:newonce")
  assert.equal((await api("/permission")).length, 0)

  // A plain rejection ends the turn without an error.
  await api("/prompt", { text: "hello" })
  await permit("reject", { action: "edit", resources: ["example.ts"] })
  const rejected = await completed()
  assert.equal(text(rejected), "example-low:new")
  // Rejection feedback reaches the agent as guidance and the turn continues.
  await api("/prompt", { text: "hello" })
  const pending = await until(async () => (await api("/permission"))[0])
  await api(`/permission/${pending.id}/reply`, { decision: "reject", message: "edit the other file" })
  assert.equal(text(await completed()), "example-low:newsteered:edit the other file")
  // A configured deny is enforced without a prompt; the agent is told and carries on.
  await api("/prompt", { text: "fetch" })
  assert.equal(text(await completed()), "example-low:newdeny")

  // Questions become part of the conversation; nothing waits on an invisible form.
  await api("/prompt", { text: "question" })
  assert.match(text(await completed()), /\*\*Which environment\?\*\*\n\n1\. dev\n2\. test/)
  assert.equal((await api("/form")).length, 0)

  // Activity, the agent's title and its context window.
  await api("/prompt", { text: "activity" })
  const activity = await completed()
  assert.equal(activity.content[0].type, "reasoning")
  assert.match(activity.content[0].text, /Read src\/example\.ts/)
  await until(async () => (await server!.api(path)).title === "Agent title" || undefined)
  const allModels = await until(async () => {
    const list = await server!.call("/model")
    const items = (Array.isArray(list) ? list : list?.models ?? Object.values(list ?? {}).flat()) as {
      providerID?: string; id?: string; name?: string; limit?: { context?: number }; variants?: { id: string }[]
    }[]
    const model = items.find(m => m.providerID === "antigravity" && m.id === "example-low")
    return model?.limit?.context === 1048576 ? items.filter(m => m.providerID === "antigravity") : undefined
  })
  const exampleModel = allModels.find(m => m.id === "example-low")!
  assert.equal(exampleModel.limit?.context, 1048576)
  assert.deepEqual((exampleModel.variants ?? []).map(v => v.id), [])

  // Multi-tier effort models collapse into one clean model entry with effort offered once as variants.
  assert.deepEqual(allModels.map(m => m.id), ["example-low", "gemini-helium", "orchestrator-neon"])
  const helium = allModels.find(m => m.id === "gemini-helium")!
  assert.equal(helium.name, "Gemini Helium")
  assert.deepEqual((helium.variants ?? []).map(v => v.id), ["low", "medium", "high", "xhigh"])
  assert.deepEqual((allModels.find(m => m.id === "orchestrator-neon")!.variants ?? []).map(v => v.id), [])

  // Guidance typed while the agent works reaches it immediately and is not sent twice.
  await api("/prompt", { text: "wait" })
  await Bun.sleep(1500)
  await api("/prompt", { text: "use tabs", delivery: "steer" })
  await completed()
  const after = await api("/message")
  // Like a native step boundary: partial reply, the person's message, then the same turn continuing.
  const recent = after.slice(0, 5).map((m: { type: string; text?: string; content?: { type: string; text?: string }[] }) =>
    m.type === "user" ? `user:${m.text}` : m.type === "assistant" ? `assistant:${text(m as never)}` : m.type)
  assert.deepEqual(recent.filter((r: string) => r !== "idle"), ["assistant:steered:use tabs", "user:use tabs", "assistant:example-low:new", "user:wait"])
  assert(!after.some((m: { type: string; content?: unknown[] }) => m.type === "assistant" && !text(m as never) && !(m.content ?? []).length), "no empty replies")

  // Native commands from the agent are registered as OpenCode commands, without replacing OpenCode's own.
  const commands = await until(async () => {
    const list = await server!.call("/command?" + new URLSearchParams({ directory })) as { name: string; description?: string }[]
    return list.some(c => c.name === "swarm") && list.some(c => c.name === "agy-usage") ? list : undefined
  })
  const listed = JSON.stringify(commands).slice(0, 800)
  const goals = commands.filter(c => c.name === "goal")
  assert.equal(goals.length, 1, listed)
  assert(!goals[0]!.description?.includes("(Antigravity)"), listed)
  assert(commands.some(c => c.name === "agy-goal" && c.description?.includes("(Antigravity)")), listed)
  assert(commands.some(c => c.name === "agy-usage" && c.description?.includes("(Antigravity)")), listed)
  assert(commands.some(c => c.name === "plan" && c.description?.includes("(Antigravity)")), listed)
  assert(commands.some(c => c.name === "swarm" && c.description?.includes("(Antigravity)")), listed)
  assert(commands.some(c => c.name === "boost" && c.description?.includes("(Antigravity)")), listed)
  assert(!commands.some(c => c.name === "compact" && c.description?.includes("(Antigravity)")), listed)
  // OpenCode's /goal still answers, here with its usage text since no goal is set.
  const goal = await server!.raw(`/session${path}/command`, { name: "goal", text: "" })
  assert.match(await goal.text(), /Usage: \/goal/)

  // `/swarm board` opens the board UI event without triggering a new model turn.
  const beforeBoardCount = (await api("/message")).length
  const boardRes = await server!.raw(`/session${path}/command`, { name: "swarm", text: "board" })
  assert(boardRes.ok, await boardRes.text())
  await Bun.sleep(200)
  assert.equal((await api("/message")).length, beforeBoardCount, "/swarm board must not send an LLM prompt")

  // RPC endpoints expose live swarm, subagent, task, artifact, transcript, commands, and changelog data.
  const rpcCall = async (method: string, input: object) => {
    const res = await server!.raw(`/rpc/antigravity-login/${encodeURIComponent(method)}?` + new URLSearchParams({ directory }), {
      input,
    })
    const body = await res.text()
    assert(res.ok, `RPC ${method} failed (${res.status}): ${body}`)
    const parsed = JSON.parse(body)
    return parsed.output ?? parsed.data?.output
  }
  const snap = await rpcCall("snapshot", { sessionID: parent.id, directory })
  assert.equal(snap.swarm.title, "Integration Swarm")
  assert.equal(snap.swarm.totalPosts, 1)
  assert.equal(snap.subagents.length, 1)
  assert.equal(snap.tasks.length, 1)
  assert.equal(snap.artifacts.length, 1)
  const listedSwarms = await rpcCall("listSwarms", { directory })
  assert.equal(listedSwarms.items.length, 1)
  assert.equal(listedSwarms.items[0].openCodeSessionID, parent.id)
  const workerTranscript = await rpcCall("transcript", { conversationId: "worker-1" })
  assert.equal(workerTranscript.entries[0].text, "Worker reply")
  const taskFile = await rpcCall("readFile", { conversationId: "saved-thread", kind: "task", name: "task-1.log" })
  assert.match(taskFile.content, /tests passed/)
  const cmdList = await rpcCall("commands", {})
  assert(cmdList.items.some((c: { name: string }) => c.name === "swarm"))
  assert(cmdList.items.some((c: { name: string }) => c.name === "agy-usage"))
  const changelog = await rpcCall("changelog", {})
  assert.match(changelog.text, /Swarm Board/)

  await api("/compact", {})
  assert.equal((await completed()).status, "completed")
  await server.stop()
  server = await start()
  await api("/prompt", { text: "continue" })
  await permit("once")
  assert.equal(text(await completed()), "example-low:resumedonce")
  const child = await server.api("", { parentID: parent.id, agent: "antigravity-example-low" })
  await server.api(`/${child.id}/prompt`, { text: "settings" })
  const reply = await until(async () => {
    const list = await server!.api(`/${child.id}/message`)
    if (list[0]?.type === "idle") return list[1]
  })
  assert.equal(reply.model.id, "example-low")
  assert.match(reply.content[0].text, /^1:settings:default:/)

  // Grouped model variant routing, default variant fallback, and legacy effort-suffixed session migration.
  const groupedSession = await server.api("", {
    location: { directory },
    model: { providerID: "antigravity", id: "gemini-helium", variant: "xhigh" },
  })
  await server.api(`/${groupedSession.id}/prompt`, { text: "model-settings" })
  const groupedReply = await until(async () => {
    const list = await server!.api(`/${groupedSession.id}/message`)
    if (list[0]?.type === "idle") {
      assert.equal(list[0].outcome, "succeeded", JSON.stringify(list[0]))
      return list[1]
    }
  })
  assert.equal(text(groupedReply), "1:gemini-helium-xhigh:xhigh")

  const defaultVariantSession = await server.api("", {
    location: { directory },
    model: { providerID: "antigravity", id: "gemini-helium" },
  })
  await server.api(`/${defaultVariantSession.id}/prompt`, { text: "model-settings" })
  const defaultVariantReply = await until(async () => {
    const list = await server!.api(`/${defaultVariantSession.id}/message`)
    if (list[0]?.type === "idle") {
      assert.equal(list[0].outcome, "succeeded", JSON.stringify(list[0]))
      return list[1]
    }
  })
  assert.equal(text(defaultVariantReply), "1:gemini-helium-high:")

  const legacySession = await server.api("", {
    location: { directory },
    model: { providerID: "antigravity", id: "gemini-helium-low" },
  })
  await server.api(`/${legacySession.id}/prompt`, { text: "model-settings" })
  const legacyReply = await until(async () => {
    const list = await server!.api(`/${legacySession.id}/message`)
    if (list[0]?.type === "idle") {
      assert.equal(list[0].outcome, "succeeded", JSON.stringify(list[0]))
      return list[1]
    }
  })
  assert.equal(text(legacyReply), "1:gemini-helium-low:low")
  const migratedSession = await server.api(`/${legacySession.id}`)
  assert.equal(migratedSession.model.id, "gemini-helium")
  assert.equal(migratedSession.model.variant, "low")

  console.log("OpenCode: native permissions, always-allow, rejection, questions, activity, titles, context, steering, commands, compaction, restart, resume, subagents, and grouped model variants passed.")
} finally {
  await server?.stop()
  await rm(directory, { recursive: true, force: true })
}
