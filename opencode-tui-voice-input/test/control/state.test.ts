import { describe, expect, test } from "bun:test"
import { StateTracker, type StateSignals } from "../../src/control/state.ts"
import { FakeHost } from "./fake-host.ts"

function setup() {
  const host = new FakeHost()
  host.reachable.add("prompt.submit")
  host.current = { type: "session", sessionID: "ses_1" }
  const sig = { mounted: true, mode: "normal" as "normal" | "shell", text: "" as string | undefined, revert: false, agent: "build" }
  const signals: StateSignals = {
    footerMounted: () => sig.mounted,
    footerMode: () => sig.mode,
    promptText: () => sig.text,
    stagedRevert: () => sig.revert,
    agent: () => sig.agent,
  }
  return { host, sig, tracker: new StateTracker(host, signals) }
}

describe("StateTracker", () => {
  test("clean session prompt", () => {
    const { tracker } = setup()
    const s = tracker.read()
    expect(s).toEqual(
      expect.objectContaining({
        surface: { kind: "session", sessionID: "ses_1" },
        overlay: { kind: "none" },
        promptReachable: true,
        promptMode: "normal",
        nativeDraftDirty: false,
        agent: "build",
        model: { providerID: "anthropic", modelID: "claude-opus-5-5", variant: undefined },
      }),
    )
  })

  test("a permission unmounting the footer makes the prompt unreachable even though mode is base", () => {
    const { tracker, sig, host } = setup()
    host.permissions = [{ id: "per_1", sessionID: "ses_child" } as never]
    sig.mounted = false
    const s = tracker.read()
    expect(s.mode).toBe("base")
    expect(s.promptReachable).toBe(false)
    expect(s.pendingPermissions).toEqual(["per_1"])
  })

  test("shell mode only from the footer; dirty native prompt detected", () => {
    const { tracker, sig } = setup()
    sig.mode = "shell"
    sig.text = "ls -la"
    const s = tracker.read()
    expect(s.promptMode).toBe("shell")
    expect(s.nativeDraftDirty).toBe(true)
  })

  test("identifiable and opaque modals", () => {
    const { tracker, host } = setup()
    host.modeValue = "modal"
    expect(tracker.read().overlay).toEqual({ kind: "nativeModal" })
    host.reachable.add("model.dialog.provider")
    expect(tracker.read().overlay).toEqual({ kind: "nativeModal", hint: "models" })
    host.modeValue = "form"
    host.forms = [{ id: "frm_1" } as never]
    expect(tracker.read().overlay).toEqual({ kind: "form", formID: "frm_1" })
  })

  test("revision bumps on relevant changes only", () => {
    const { tracker, host, sig } = setup()
    const r1 = tracker.read().revision
    expect(tracker.read().revision).toBe(r1)
    host.status.ses_1 = "running"
    expect(tracker.read().busy).toBe(true)
    expect(tracker.read().revision).toBe(r1)
    sig.text = "x"
    const r2 = tracker.read().revision
    expect(r2).toBeGreaterThan(r1)
    host.current = { type: "home" }
    expect(tracker.poll().changed).toBe(true)
    expect(tracker.poll().changed).toBe(false)
  })
})
