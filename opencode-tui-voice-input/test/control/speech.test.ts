import { describe, expect, test } from "bun:test"
import { MuteGate, spokenForm } from "../../src/control/speech.ts"
import { FakeClock } from "./fake-clock.ts"

describe("MuteGate", () => {
  test("overlapping holders keep the mic muted until the last tail ends", () => {
    const clock = new FakeClock()
    const states: boolean[] = []
    const gate = new MuteGate((m) => states.push(m), clock, 250)
    const a = gate.acquire()
    const b = gate.acquire()
    a()
    a()
    clock.advance(300)
    expect(gate.muted).toBe(true)
    b()
    clock.advance(249)
    expect(gate.muted).toBe(true)
    clock.advance(1)
    expect(gate.muted).toBe(false)
    expect(states).toEqual([true, false])
  })
})

describe("spokenForm", () => {
  test("strips markdown, ids, long paths and code blocks", () => {
    expect(spokenForm("Edited `src/a.ts` in **/Users/me/project/src/control/session.ts** for ses_ABCDEF123")).toBe("Edited src/a.ts in session.ts for")
    expect(spokenForm("Here:\n```ts\nconst x = 1\n```\nDone.")).toBe("Here: (code block) Done.")
  })
})
