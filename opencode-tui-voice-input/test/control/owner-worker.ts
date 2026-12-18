/**
 * Small child-process fixture spawned by `owner.test.ts` to verify OS-level
 * multi-process locking, follower isolation, SIGKILL stale socket recovery,
 * and cross-process handoff.
 */
import { VoiceOwnerBroker, type OwnerBrokerEvent } from "../../src/control/owner.ts"

const [, , rawBaseDir, rawLabel, mode] = process.argv
if (!rawBaseDir || !rawLabel) {
  console.error("Usage: owner-worker.ts <baseDir> <label> [auto-acquire|watch|manual]")
  process.exit(2)
}
const baseDir: string = rawBaseDir
const defaultLabel: string = rawLabel

const events: OwnerBrokerEvent[] = []

function emit(msg: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

const broker = new VoiceOwnerBroker({
  baseDir,
  onEvent: (event) => {
    events.push(event)
    emit({ type: "event", event, status: broker.status() })
  },
})

async function runCmd(cmd: { op: string; label?: string; expectedGen?: number }) {
  switch (cmd.op) {
    case "acquire": {
      const res = await broker.acquire(cmd.label ?? defaultLabel)
      emit({ type: "reply", op: "acquire", result: res, status: broker.status() })
      break
    }
    case "watch": {
      const st = await broker.watch(cmd.label ?? defaultLabel)
      emit({ type: "reply", op: "watch", status: st })
      break
    }
    case "release": {
      await broker.release()
      emit({ type: "reply", op: "release", status: broker.status() })
      break
    }
    case "handoff": {
      const res = await broker.handoff(cmd.label ?? "")
      emit({ type: "reply", op: "handoff", result: res, status: broker.status() })
      break
    }
    case "requestHandoff": {
      const sent = await broker.requestHandoff()
      emit({ type: "reply", op: "requestHandoff", allowed: sent, status: broker.status() })
      break
    }
    case "status": {
      emit({ type: "reply", op: "status", status: broker.status() })
      break
    }
    case "tryAct": {
      // Simulates an action checking ownership + generation immediately before an effect.
      const gen = cmd.expectedGen ?? broker.generation
      const allowed = broker.isOwner() && broker.ownsGeneration(gen)
      emit({ type: "reply", op: "tryAct", allowed, status: broker.status() })
      break
    }
    case "exit": {
      await broker.release()
      emit({ type: "reply", op: "exit" })
      process.exit(0)
    }
  }
}

if (mode === "auto-acquire") {
  const res = await broker.acquire(defaultLabel)
  emit({ type: "ready", result: res, status: broker.status() })
} else if (mode === "watch") {
  const st = await broker.watch(defaultLabel)
  emit({ type: "ready", status: st })
} else {
  emit({ type: "ready", status: broker.status() })
}

let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk: string) => {
  buf += chunk
  for (;;) {
    const idx = buf.indexOf("\n")
    if (idx === -1) break
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    void runCmd(JSON.parse(line) as { op: string; label?: string; expectedGen?: number })
  }
})
