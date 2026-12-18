import { describe, expect, test } from "bun:test"
import type { Action } from "../../src/control/types.ts"
import { VoiceLists, type ListEntry } from "../../src/control/voicelist.ts"

const model = (n: number): ListEntry => ({ label: `Model ${n}`, detail: n % 2 ? "anthropic" : "openai", action: { type: "switchModel", providerID: "p", modelID: `m${n}` } as Action })

describe("VoiceLists", () => {
  test("pages, numbers rows per page, and picks against the exact revision shown", () => {
    const lists = new VoiceLists({ entries: () => Array.from({ length: 12 }, (_, i) => model(i + 1)) }, 9)
    const first = lists.show("models")
    expect(first.ok && first.list.rows.length).toBe(9)
    expect(first.ok && first.message).toContain("Page 1 of 2")
    if (!first.ok) throw new Error()
    const second = lists.page(first.list.listID, first.list.revision, "next")
    if (!second.ok) throw new Error()
    expect(second.list.rows.map((r) => r.row)).toEqual([1, 2, 3])
    // A pick naming the old page's revision is refused rather than picking from the new page.
    expect(lists.pick(first.list.listID, first.list.revision, 2)).toEqual(expect.objectContaining({ ok: false }))
    expect(lists.pick(second.list.listID, second.list.revision, 2)).toEqual(expect.objectContaining({ ok: true, label: "Model 11" }))
  })

  test("filter narrows rows and bumps the revision; empty results explain themselves", () => {
    const lists = new VoiceLists({ entries: () => Array.from({ length: 6 }, (_, i) => model(i + 1)) })
    const shown = lists.show("models")
    if (!shown.ok) throw new Error()
    const filtered = lists.filter(shown.list.listID, shown.list.revision, "openai")
    if (!filtered.ok) throw new Error()
    expect(filtered.list.rows.map((r) => r.label)).toEqual(["Model 2", "Model 4", "Model 6"])
    expect(filtered.list.revision).toBeGreaterThan(shown.list.revision)
    expect(lists.filter(filtered.list.listID, filtered.list.revision, "zzz")).toEqual({ ok: false, message: 'No models match "zzz".' })
  })

  test("singular noun, unsupported kinds, and rows without an action", () => {
    const lists = new VoiceLists({ entries: (k) => (k === "sessions" ? [{ label: "Only one" }] : undefined) })
    const r = lists.show("sessions")
    expect(r.ok && r.message).toBe("1 session. Say a number.")
    if (!r.ok) throw new Error()
    expect(lists.pick(r.list.listID, r.list.revision, 1)).toEqual({ ok: false, message: "Only one can't be opened from here." })
    expect(lists.show("files")).toEqual({ ok: false, message: "I can't list files here." })
  })
})
