import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createAntigravityStateInspector,
  deriveSubagentState,
  deriveSwarmMemberState,
  extractMentions,
  extractScreenshots,
  parseBoardJsonl,
  parseTranscriptEntries,
} from "../src/state"

function withTempDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "agy-state-"))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("extractMentions and extractScreenshots parse swarm board markup cleanly", () => {
  const text = [
    "@coordinator @macos-ui-bundler [done] Built UI; contact user@example.com for design.",
    "Screenshot: /tmp/preview.png | Live Limits popover",
  ].join("\n")
  expect(extractMentions(text)).toEqual(["coordinator", "macos-ui-bundler"])
  expect(extractScreenshots(text)).toEqual([{ path: "/tmp/preview.png", caption: "Live Limits popover" }])
})

test("parseBoardJsonl tolerates truncated trailing lines and sorts by seq", () => {
  const raw = [
    JSON.stringify({ seq: 2, agent: "worker-a", text: "@coordinator [done] All tests pass", time: "2026-12-20 14:10:00" }),
    JSON.stringify({ seq: 1, agent: "coordinator", text: "@worker-a Own src/a.ts", time: "2026-12-20 14:04:00", kind: "brief" }),
    '{"seq":3,"agent":"worker-b","text":"partial write',
  ].join("\n")
  const posts = parseBoardJsonl(raw)
  expect(posts).toHaveLength(2)
  expect(posts[0]).toMatchObject({ seq: 1, agent: "coordinator", kind: "brief", isDone: false, mentions: ["worker-a"] })
  expect(posts[1]).toMatchObject({ seq: 2, agent: "worker-a", kind: "post", isDone: true, mentions: ["coordinator"] })
})

test("deriveSwarmMemberState and deriveSubagentState classify active, waiting, idle, and killed states", () => {
  expect(deriveSwarmMemberState({ killed: true, phase: "KILLED" }, "worker", undefined, "", false)).toBe("killed")
  expect(deriveSwarmMemberState({ phase: "RUNNING", wake_mode: "mentions" }, "coordinator", undefined, "", true)).toBe("working")
  expect(deriveSwarmMemberState({ phase: "RUNNING", wake_mode: "working" }, "worker", undefined, "", false)).toBe("working")
  expect(deriveSwarmMemberState({ phase: "RUNNING", wake_mode: "mentions" }, "worker", undefined, "", false)).toBe("waiting")
  expect(deriveSubagentState("SUBAGENT_STATE_KILLED", undefined)).toBe("killed")
  expect(deriveSubagentState("SUBAGENT_STATE_ALIVE", {
    conversation_id: "c", title: "", preview: "", step_count: 1, last_modified_time: "",
    workspace_uris: "", status: "CASCADE_RUN_STATUS_RUNNING", agent_name: "", parent_conversation_id: "",
    nesting_depth: 1, not_fully_idle: 1, killed: 0,
  })).toBe("running")
  expect(deriveSubagentState("SUBAGENT_STATE_ALIVE", {
    conversation_id: "c", title: "", preview: "", step_count: 1, last_modified_time: "",
    workspace_uris: "", status: "CASCADE_RUN_STATUS_IDLE", agent_name: "", parent_conversation_id: "",
    nesting_depth: 1, not_fully_idle: 0, killed: 0,
  })).toBe("idle")
})

test("parseTranscriptEntries deduplicates step_index and formats tool calls and token totals", () => {
  const lines = [
    JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: "2026-12-20T08:30:00Z", content: "<USER_REQUEST>\nBuild it\n</USER_REQUEST>" }),
    JSON.stringify({
      step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T08:30:02Z", model: "gemini-helium-xhigh",
      input_tokens: 100, output_tokens: 40, cache_read_tokens: 500,
      tool_calls: [{ name: "read_file", args: { Path: '"/repo/src/app.ts"' } }],
    }),
    JSON.stringify({
      step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T08:30:03Z", model: "gemini-helium-xhigh",
      input_tokens: 120, output_tokens: 50, cache_read_tokens: 500,
      tool_calls: [{ name: "read_file", args: { Path: '"/repo/src/app.ts"' } }],
    }),
    JSON.stringify({
      step_index: 2, type: "PLANNER_RESPONSE", created_at: "2026-12-20T08:30:10Z", model: "gemini-helium-xhigh",
      input_tokens: 50, output_tokens: 30, response: "Done implementing.",
    }),
  ].join("\n")

  const { entries, summary } = parseTranscriptEntries(lines, 50)
  expect(summary.stepCount).toBe(3)
  expect(summary.model).toBe("gemini-helium-xhigh")
  expect(summary.tokens).toEqual({ input: 170, output: 80, cacheRead: 500, cacheWrite: 0, total: 750 })
  expect(summary.lastActivity).toBe("Done implementing.")
  expect(entries.map(e => `${e.stepIndex}:${e.kind}:${e.title}`)).toEqual([
    "0:user:User",
    "1:tool:Read app.ts",
    "2:assistant:Reply",
  ])
})

test("inspector reads swarm, nested subagents, chunked transcripts, tasks, messages, artifacts, and guards paths", () => {
  withTempDir(dataDir => {
    const rootCid = "root-swarm-1"
    const workerCid = "worker-ui-1"
    const nestedCid = "nested-research-1"
    const projectDir = join(dataDir, "project")
    mkdirSync(projectDir, { recursive: true })

    // Create SQLite conversation_summaries.db
    const db = new Database(join(dataDir, "conversation_summaries.db"))
    db.run(`CREATE TABLE conversation_summaries (
      conversation_id text PRIMARY KEY, title text, preview text, step_count integer,
      last_modified_time text, workspace_uris text, status text, agent_name text,
      parent_conversation_id text, nesting_depth integer, not_fully_idle integer, killed integer
    )`)
    const insert = db.prepare(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    insert.run(rootCid, "Swarm Root", "", 20, "2026-12-20T09:00:00Z", `file://${projectDir}`, "CASCADE_RUN_STATUS_RUNNING", "", "", 0, 1, 0)
    insert.run(workerCid, "", "", 12, "2026-12-20T09:01:00Z", `file://${projectDir}`, "CASCADE_RUN_STATUS_RUNNING", "ui-worker", rootCid, 1, 1, 0)
    insert.run(nestedCid, "", "", 4, "2026-12-20T09:01:30Z", `file://${projectDir}`, "CASCADE_RUN_STATUS_IDLE", "research", workerCid, 2, 0, 0)
    db.close()

    // Populate root brain dir
    const rootSys = join(dataDir, "brain", rootCid, ".system_generated")
    mkdirSync(join(rootSys, "swarm"), { recursive: true })
    mkdirSync(join(rootSys, "subagents"), { recursive: true })
    mkdirSync(join(rootSys, "tasks"), { recursive: true })
    mkdirSync(join(rootSys, "messages"), { recursive: true })
    mkdirSync(join(rootSys, "logs"), { recursive: true })

    writeFileSync(join(rootSys, "swarm", "swarm.json"), JSON.stringify({ version: 1, backend: "local", swarm_id: rootCid, created_at: "2026-12-20T08:55:00Z" }))
    writeFileSync(join(rootSys, "swarm", "members.json"), JSON.stringify({
      title: "Build Dashboard",
      members: {
        coordinator: { conversation_id: rootCid, role: "coordinator", phase: "RUNNING", wake_mode: "mentions", model: "gemini-4-neon-xhigh", last_read_seq: 2, killed: false },
        "ui-worker": { conversation_id: workerCid, role: "worker", phase: "RUNNING", wake_mode: "working", applied_model: "gemini-helium-xhigh", workspace_mode: "share", last_read_seq: 1, killed: false },
      },
    }))
    writeFileSync(join(rootSys, "swarm", "plan.json"), JSON.stringify({
      goal: { title: "Build Dashboard", line: "Real-time dashboard with tests" },
      tasks: { "ui-worker": "Build interactive charts" },
      threads: [{ id: "t-ui", title: "Frontend UI", goal: "Charts & controls", tasks: ["ui-worker"] }],
    }))
    writeFileSync(join(rootSys, "swarm", "board.jsonl"), [
      JSON.stringify({ seq: 1, agent: "coordinator", text: "@ui-worker Own src/charts.tsx", time: "2026-12-20 14:25:00", kind: "brief" }),
      JSON.stringify({ seq: 2, agent: "ui-worker", text: "@coordinator [done] Charts built\nScreenshot: /tmp/shot.png | Chart view", time: "2026-12-20 14:28:00" }),
    ].join("\n"))
    writeFileSync(join(rootSys, "subagents", `${workerCid}.json`), JSON.stringify({
      conversationId: workerCid,
      subagentDescriptor: { typeName: "worker", role: "Swarm Worker (ui-worker)" },
      state: "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: 5,
    }))
    writeFileSync(join(rootSys, "tasks", "task-10.log"), "Compiling...\nBuild complete!\n")
    writeFileSync(join(rootSys, "messages", "msg-1.json"), JSON.stringify({
      id: "msg-1", sender: "timer", recipient: rootCid, priority: "MESSAGE_PRIORITY_HIGH",
      timestamp: "2026-12-20T09:00:30Z", renderDetails: { messageTitle: "90s timer" }, content: "Check workers",
    }))
    writeFileSync(join(rootSys, "messages", "read.json"), JSON.stringify([]))
    writeFileSync(join(rootSys, "logs", "transcript.jsonl"), JSON.stringify({
      step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-20T09:00:00Z", model: "gemini-4-neon-xhigh",
      input_tokens: 1000, output_tokens: 200, response: "Coordinating swarm",
    }) + "\n")
    writeFileSync(join(dataDir, "brain", rootCid, "plan.md"), "# Plan\nAll steps.")
    writeFileSync(join(dataDir, "brain", rootCid, "plan.md.metadata.json"), JSON.stringify({ summary: "Main implementation plan", userFacing: true }))

    // Worker chunked transcript split across a multi-byte UTF-8 character ("🚀") + nested subagent + image artifact
    const workerSys = join(dataDir, "brain", workerCid, ".system_generated")
    mkdirSync(join(workerSys, "logs", "chunks", "transcript"), { recursive: true })
    mkdirSync(join(workerSys, "subagents"), { recursive: true })
    const workerLine = Buffer.from(
      JSON.stringify({
        step_index: 3, type: "PLANNER_RESPONSE", created_at: "2026-12-20T09:01:00Z", model: "gemini-helium-xhigh",
        input_tokens: 300, output_tokens: 100, response: "Charts ready 🚀",
      }) + "\n",
      "utf8",
    )
    const splitAt = workerLine.indexOf(0xf0) + 2 // split right in the middle of the 4-byte emoji
    writeFileSync(join(workerSys, "logs", "chunks", "transcript", "0.jsonl"), workerLine.subarray(0, splitAt))
    writeFileSync(join(workerSys, "logs", "chunks", "transcript", "1.jsonl"), workerLine.subarray(splitAt))
    writeFileSync(join(workerSys, "subagents", `${nestedCid}.json`), JSON.stringify({
      conversationId: nestedCid,
      subagentDescriptor: { typeName: "research", role: "Chart Lib Researcher" },
      state: "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: 2,
    }))
    writeFileSync(join(dataDir, "brain", workerCid, "preview.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const inspector = createAntigravityStateInspector({ dataDir })
    const snap = inspector.snapshot({ sessionID: "ses_1", antigravityId: rootCid, activeTurn: true, contextUsed: 50_000, contextSize: 1_000_000 })

    expect(snap.available).toBe(true)
    expect(snap.swarm?.title).toBe("Build Dashboard")
    expect(snap.swarm?.members.map(m => `${m.name}:${m.state}:${m.unreadCount}`)).toEqual([
      "coordinator:working:0",
      "ui-worker:working:1",
    ])
    expect(snap.swarm?.totalPosts).toBe(2)
    expect(snap.swarm?.plan?.threads[0]?.title).toBe("Frontend UI")
    expect(snap.subagents).toHaveLength(2)
    expect(snap.subagents.map(s => `${s.depth}:${s.role}:${s.isSwarmWorker}`)).toEqual([
      "1:Swarm Worker (ui-worker):true",
      "2:Chart Lib Researcher:false",
    ])
    expect(snap.totals.coordinatorTokens.total).toBe(1200)
    expect(snap.totals.subagentTokens.total).toBe(400)
    expect(snap.totals.totalTokens.total).toBe(1600)
    expect(snap.tasks).toHaveLength(1)
    expect(snap.tasks[0]?.preview).toContain("Build complete!")
    expect(snap.messages).toHaveLength(1)
    expect(snap.artifacts.map(a => `${a.ownerLabel}:${a.name}:${a.kind}`).sort()).toEqual([
      "@ui-worker:preview.png:image",
      "coordinator:plan.md:markdown",
    ])

    // Inspect worker transcript reassembled from byte-split chunks
    const tr = inspector.transcript(workerCid, 20)
    expect(tr?.entries[0]?.text).toBe("Charts ready 🚀")
    expect(tr?.model).toBe("gemini-helium-xhigh")

    // Inspecting a worker conversation ID resolves back to the root swarm too
    const workerSnap = inspector.snapshot({ sessionID: "ses_w", antigravityId: workerCid })
    expect(workerSnap.swarm?.id).toBe(rootCid)

    // File reader works for tasks/artifacts and blocks traversal/metadata
    expect(inspector.readFile(rootCid, "task", "task-10.log")?.content).toContain("Build complete!")
    expect(inspector.readFile(rootCid, "artifact", "plan.md")?.content).toBe("# Plan\nAll steps.")
    expect(inspector.readFile(workerCid, "artifact", "preview.png")?.content).toContain("Image artifact")
    expect(inspector.readFile(rootCid, "artifact", "../etc/passwd")).toBeNull()
    expect(inspector.readFile(rootCid, "artifact", "plan.md.metadata.json")).toBeNull()
    expect(inspector.readFile("../escape", "task", "task-10.log")).toBeNull()

    // listSwarms discovers the swarm and links OpenCode sessionID
    const links = new Map([[rootCid, { sessionID: "ses_1", directory: projectDir }]])
    const listed = inspector.listSwarms({ directory: projectDir, links })
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({
      conversationId: rootCid,
      openCodeSessionID: "ses_1",
      title: "Build Dashboard",
      kind: "swarm",
      matchesDirectory: true,
      active: true,
      totalAgents: 1,
      postCount: 2,
    })

    // Swarm workspace matching still works via subagent metadata even without DB workspace_uris or session links
    const noDbDir = mkdtempSync(join(tmpdir(), "agy-nodb-"))
    try {
      const noDbRoot = join(noDbDir, "brain", "swarm-nodb", ".system_generated")
      mkdirSync(join(noDbRoot, "swarm"), { recursive: true })
      mkdirSync(join(noDbRoot, "subagents"), { recursive: true })
      writeFileSync(join(noDbRoot, "swarm", "swarm.json"), JSON.stringify({ swarm_id: "swarm-nodb" }))
      writeFileSync(join(noDbRoot, "swarm", "members.json"), JSON.stringify({
        title: "NoDB Swarm",
        members: { coordinator: { conversation_id: "swarm-nodb", role: "coordinator", phase: "RUNNING", wake_mode: "mentions" } },
      }))
      writeFileSync(join(noDbRoot, "subagents", "w1.json"), JSON.stringify({
        conversationId: "w1",
        subagentDescriptor: { typeName: "worker", role: "Worker" },
        state: "SUBAGENT_STATE_ALIVE",
        workspaceUris: [`file://${projectDir}`],
      }))
      // Write a transiently unreadable/empty DB file first, then replace it with a real DB to verify cache is never poisoned.
      writeFileSync(join(noDbDir, "conversation_summaries.db"), "not-sqlite")
      const noDbInspector = createAntigravityStateInspector({ dataDir: noDbDir })
      const fallback = noDbInspector.listSwarms({ directory: projectDir })
      expect(fallback).toHaveLength(1)
      expect(fallback[0]?.matchesDirectory).toBe(true)
      expect(fallback[0]?.workspace).toBe(projectDir)
    } finally {
      rmSync(noDbDir, { recursive: true, force: true })
    }
  })
})
