import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { resolveOwnerEndpoint, VoiceOwnerBroker, type OwnerBrokerEvent, type OwnerStatus } from "../../src/control/owner.ts"

const WORKER_SCRIPT = path.resolve(import.meta.dir, "owner-worker.ts")

interface WorkerMessage {
  readonly type: "ready" | "reply" | "event"
  readonly op?: string
  readonly result?: { acquired?: boolean; role?: string; generation?: number; ok?: boolean; reason?: string }
  readonly status?: OwnerStatus
  readonly event?: OwnerBrokerEvent
  readonly allowed?: boolean
}

class WorkerHandle {
  readonly proc: ReturnType<typeof Bun.spawn>
  private queue: WorkerMessage[] = []
  private waiters: ((msg: WorkerMessage) => void)[] = []
  private closed = false

  constructor(baseDir: string, label: string, mode: "auto-acquire" | "watch" | "manual") {
    this.proc = Bun.spawn([process.execPath, WORKER_SCRIPT, baseDir, label, mode], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    })
    void this.pumpStdout()
  }

  private async pumpStdout(): Promise<void> {
    const stdout = this.proc.stdout
    if (!stdout || typeof stdout === "number") return
    const reader = stdout.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        for (;;) {
          const idx = buf.indexOf("\n")
          if (idx === -1) break
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (!line) continue
          const msg = JSON.parse(line) as WorkerMessage
          const waiter = this.waiters.shift()
          if (waiter) waiter(msg)
          else this.queue.push(msg)
        }
      }
    } catch {
      // Process exited or killed.
    } finally {
      this.closed = true
    }
  }

  async nextMessage(predicate?: (msg: WorkerMessage) => boolean, timeoutMs = 3_000): Promise<WorkerMessage> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      for (let i = 0; i < this.queue.length; i++) {
        const candidate = this.queue[i]!
        if (!predicate || predicate(candidate)) {
          this.queue.splice(i, 1)
          return candidate
        }
      }
      if (this.closed) {
        throw new Error("Worker closed before matching message arrived")
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error("Timed out waiting for worker message")
      }
      const msg = await new Promise<WorkerMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = this.waiters.indexOf(onMsg)
          if (idx !== -1) this.waiters.splice(idx, 1)
          reject(new Error("Timed out waiting for worker message"))
        }, remaining)
        const onMsg = (m: WorkerMessage) => {
          clearTimeout(timer)
          resolve(m)
        }
        this.waiters.push(onMsg)
      })
      if (!predicate || predicate(msg)) {
        return msg
      }
      this.queue.push(msg)
    }
  }

  send(cmd: Record<string, unknown>): void {
    const stdin = this.proc.stdin
    if (stdin && typeof stdin !== "number") {
      stdin.write(`${JSON.stringify(cmd)}\n`)
    }
  }

  async cmd(cmd: Record<string, unknown>): Promise<WorkerMessage> {
    const op = String(cmd.op)
    this.send(cmd)
    return this.nextMessage((m) => m.type === "reply" && m.op === op)
  }

  kill(signal: "SIGKILL" | "SIGTERM" = "SIGKILL"): void {
    try {
      this.proc.kill(signal)
    } catch {}
  }
}

const tempDirs: string[] = []
const workers: WorkerHandle[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "so-"))
  tempDirs.push(dir)
  return dir
}

function spawnWorker(baseDir: string, label: string, mode: "auto-acquire" | "watch" | "manual"): WorkerHandle {
  const w = new WorkerHandle(baseDir, label, mode)
  workers.push(w)
  return w
}

afterEach(async () => {
  for (const w of workers.splice(0)) {
    w.kill("SIGKILL")
    await w.proc.exited.catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("resolveOwnerEndpoint", () => {
  test("resolves Unix socket under baseDir and Windows named pipe per user", () => {
    expect(resolveOwnerEndpoint({ platform: "darwin", baseDir: "/tmp/sayso" })).toBe("/tmp/sayso/sayso-owner.sock")
    expect(resolveOwnerEndpoint({ platform: "linux", baseDir: "/tmp/sayso" })).toBe("/tmp/sayso/sayso-owner.sock")
    expect(resolveOwnerEndpoint({ platform: "win32", username: "Alice Smith" })).toBe(
      "\\\\.\\pipe\\sayso-owner-Alice_Smith",
    )
  })
})

describe("VoiceOwnerBroker multi-process ownership", () => {
  test("3 concurrent processes produce exactly 1 owner and 2 followers that never act", async () => {
    const dir = makeTempDir()
    const w1 = spawnWorker(dir, "proj-one", "auto-acquire")
    const w2 = spawnWorker(dir, "proj-two", "auto-acquire")
    const w3 = spawnWorker(dir, "proj-three", "auto-acquire")

    const readyMsgs = await Promise.all([
      w1.nextMessage((m) => m.type === "ready"),
      w2.nextMessage((m) => m.type === "ready"),
      w3.nextMessage((m) => m.type === "ready"),
    ])

    const all = [
      { worker: w1, msg: readyMsgs[0] },
      { worker: w2, msg: readyMsgs[1] },
      { worker: w3, msg: readyMsgs[2] },
    ]
    const owners = all.filter((x) => x.msg.result?.acquired === true)
    const followers = all.filter((x) => x.msg.result?.acquired === false)

    expect(owners).toHaveLength(1)
    expect(followers).toHaveLength(2)

    const ownerEntry = owners[0]!
    expect(ownerEntry.msg.status?.role).toBe("owner")
    expect(ownerEntry.msg.status?.generation).toBe(1)

    const ownerGen = ownerEntry.msg.status!.generation
    const ownerLabel = ownerEntry.msg.status!.label

    // Followers learn the owner's label and generation, have generation 0, and refuse to act.
    for (const f of followers) {
      expect(f.msg.status?.role).toBe("follower")
      expect(f.msg.status?.generation).toBe(0)
      expect(f.msg.status?.owner?.label).toBe(ownerLabel)
      expect(f.msg.status?.owner?.generation).toBe(ownerGen)

      const actWithOwnGen = await f.worker.cmd({ op: "tryAct" })
      expect(actWithOwnGen.allowed).toBe(false)
      const actWithStolenGen = await f.worker.cmd({ op: "tryAct", expectedGen: ownerGen })
      expect(actWithStolenGen.allowed).toBe(false)
    }

    // Owner acts cleanly under its active generation, and rejects stale generations.
    const ownerAct = await ownerEntry.worker.cmd({ op: "tryAct", expectedGen: ownerGen })
    expect(ownerAct.allowed).toBe(true)
    const ownerStaleAct = await ownerEntry.worker.cmd({ op: "tryAct", expectedGen: ownerGen + 1 })
    expect(ownerStaleAct.allowed).toBe(false)

    // Verify owner sees both followers registered.
    const ownerStatus = await ownerEntry.worker.cmd({ op: "status" })
    expect(ownerStatus.status?.followers.length).toBe(2)
  })

  test("SIGKILL owner notifies followers without auto-takeover; explicit takeover bumps generation", async () => {
    const dir = makeTempDir()
    const wA = spawnWorker(dir, "window-a", "auto-acquire")
    const readyA = await wA.nextMessage((m) => m.type === "ready")
    expect(readyA.result?.acquired).toBe(true)
    expect(readyA.status?.generation).toBe(1)

    const wB = spawnWorker(dir, "window-b", "auto-acquire")
    const readyB = await wB.nextMessage((m) => m.type === "ready")
    expect(readyB.result?.acquired).toBe(false)
    expect(readyB.status?.role).toBe("follower")
    expect(readyB.status?.owner?.label).toBe("window-a")

    // Kill owner A abruptly (leaves stale socket on disk).
    wA.kill("SIGKILL")
    await wA.proc.exited

    const diedEvent = await wB.nextMessage((m) => m.type === "event" && m.event?.type === "ownerDied")
    expect(diedEvent.event?.type).toBe("ownerDied")
    // Follower must NOT auto-acquire on owner death.
    expect(diedEvent.status?.role).toBe("none")
    expect(diedEvent.status?.ownerAlive).toBe(false)

    const actBeforeTakeover = await wB.cmd({ op: "tryAct", expectedGen: 1 })
    expect(actBeforeTakeover.allowed).toBe(false)

    // Explicit user action recovers the stale socket and bumps generation to 2.
    const takeover = await wB.cmd({ op: "acquire", label: "window-b" })
    expect(takeover.result?.acquired).toBe(true)
    expect(takeover.status?.role).toBe("owner")
    expect(takeover.status?.generation).toBe(2)
  })

  test("two followers racing after owner SIGKILL still elect exactly one owner (stale socket unlink race)", async () => {
    const dir = makeTempDir()
    const wA = spawnWorker(dir, "window-a", "auto-acquire")
    await wA.nextMessage((m) => m.type === "ready")

    const wB = spawnWorker(dir, "window-b", "auto-acquire")
    const wC = spawnWorker(dir, "window-c", "auto-acquire")
    await Promise.all([wB.nextMessage((m) => m.type === "ready"), wC.nextMessage((m) => m.type === "ready")])

    wA.kill("SIGKILL")
    await wA.proc.exited
    await Promise.all([
      wB.nextMessage((m) => m.type === "event" && m.event?.type === "ownerDied"),
      wC.nextMessage((m) => m.type === "event" && m.event?.type === "ownerDied"),
    ])

    // Both B and C race to recover the stale socket at the same instant.
    const [resB, resC] = await Promise.all([
      wB.cmd({ op: "acquire", label: "window-b" }),
      wC.cmd({ op: "acquire", label: "window-c" }),
    ])

    const won = [resB, resC].filter((r) => r.result?.acquired === true)
    const lost = [resB, resC].filter((r) => r.result?.acquired === false)
    expect(won).toHaveLength(1)
    expect(lost).toHaveLength(1)
    expect(won[0]!.status?.generation).toBe(2)
    expect(lost[0]!.status?.role).toBe("follower")
    expect(lost[0]!.status?.owner?.generation).toBe(2)
  })

  test("recovers from a leftover stale socket file on disk with no running owner", async () => {
    const dir = makeTempDir()
    const sockPath = resolveOwnerEndpoint({ baseDir: dir })

    // Create a genuine stale Unix domain socket by listening and ungracefully abandoning, or bind+close.
    // On macOS, server.close() unlinks? Actually node net server unlinks on close, so simulate a dead socket
    // by creating a dummy server in a short-lived child and SIGKILLing it.
    const doomed = spawnWorker(dir, "doomed", "auto-acquire")
    await doomed.nextMessage((m) => m.type === "ready")
    doomed.kill("SIGKILL")
    await doomed.proc.exited
    expect(fs.existsSync(sockPath)).toBe(true)

    // Probe directly confirms ECONNREFUSED on the stale socket.
    const probeErr = await new Promise<string | undefined>((resolve) => {
      const sock = net.connect(sockPath)
      sock.once("error", (err: NodeJS.ErrnoException) => resolve(err.code))
      sock.once("connect", () => {
        sock.destroy()
        resolve(undefined)
      })
    })
    expect(probeErr).toBe("ECONNREFUSED")

    const broker = new VoiceOwnerBroker({ baseDir: dir })
    const res = await broker.acquire("recovered")
    expect(res.acquired).toBe(true)
    expect(res.generation).toBe(2)
    expect(broker.isOwner()).toBe(true)
    await broker.release()
  })

  test("graceful release and explicit handoff(toLabel) transfer control cleanly", async () => {
    const dir = makeTempDir()
    const wA = spawnWorker(dir, "window-a", "auto-acquire")
    await wA.nextMessage((m) => m.type === "ready")

    const wB = spawnWorker(dir, "window-b", "auto-acquire")
    await wB.nextMessage((m) => m.type === "ready")
    const wC = spawnWorker(dir, "window-c", "auto-acquire")
    await wC.nextMessage((m) => m.type === "ready")

    // Handoff to unknown window fails without dropping ownership.
    const badHandoff = await wA.cmd({ op: "handoff", label: "missing" })
    expect(badHandoff.result?.ok).toBe(false)
    expect(badHandoff.result?.reason).toBe("target_not_found")
    expect(badHandoff.status?.role).toBe("owner")

    // Handoff to window-b notifies B with `handoff`, notifies C with `ownerReleased`, and releases A.
    const handoffRes = await wA.cmd({ op: "handoff", label: "window-b" })
    expect(handoffRes.result?.ok).toBe(true)
    expect(handoffRes.status?.role).toBe("none")
    expect(handoffRes.status?.generation).toBe(0)

    const [evB, evC] = await Promise.all([
      wB.nextMessage((m) => m.type === "event" && m.event?.type === "handoff"),
      wC.nextMessage((m) => m.type === "event" && m.event?.type === "ownerReleased"),
    ])
    expect(evB.event?.type).toBe("handoff")
    expect(evC.event?.type).toBe("ownerReleased")

    // Old generation on A no longer acts.
    const actA = await wA.cmd({ op: "tryAct", expectedGen: 1 })
    expect(actA.allowed).toBe(false)

    // Destination explicitly activates with bumped generation 2.
    const acqB = await wB.cmd({ op: "acquire", label: "window-b" })
    expect(acqB.result?.acquired).toBe(true)
    expect(acqB.status?.generation).toBe(2)

    // Graceful release on B notifies followers (C isn't connected since it didn't re-watch; reconnect via watch).
    await wC.cmd({ op: "watch", label: "window-c" })
    // Follower C can ask owner B for handoff, and B rejects/observes without losing ownership until B consents.
    const reqRes = await wC.cmd({ op: "requestHandoff" })
    expect(reqRes.allowed).toBe(true)
    const reqEv = await wB.nextMessage((m) => m.type === "event" && m.event?.type === "handoffRequest")
    expect(reqEv.event?.type).toBe("handoffRequest")

    await wB.cmd({ op: "release" })
    const relC = await wC.nextMessage((m) => m.type === "event" && m.event?.type === "ownerReleased")
    expect(relC.event?.type).toBe("ownerReleased")
    expect(relC.status?.role).toBe("none")
  })
})
