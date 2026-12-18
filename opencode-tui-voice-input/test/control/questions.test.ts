import { expect, test } from "bun:test"
import { Questions } from "../../src/control/questions.ts"
import type { FormView } from "../../src/control/compat.ts"

const form: FormView = {
  id: "f", sessionID: "s", title: "Setup",
  fields: [
    { key: "tools", type: "multiselect", required: true, hidden: false, options: [
      { label: "Lint", value: "lint" }, { label: "Tests", value: "test" },
    ] },
    { key: "notes", type: "string", required: false, hidden: false, options: [] },
  ],
}

test("answers stay local until all fields are resolved", () => {
  const q = new Questions()
  expect(q.describe(form)).toContain("1. Lint")
  expect(q.answer(form, [1, 2])).toContain("type")
  expect(q.answer(form, { op: "back" })).toContain("2. Tests")
  expect(q.answer(form, "Tests")).toContain("type")
  expect(q.answer(form, { op: "skip" })).toEqual({ tools: ["test"] })
})

test("invalid rows, required skips and stale form answers cannot submit", () => {
  const q = new Questions()
  expect(q.answer(form, 10)).toContain("Lint")
  expect(q.answer(form, { op: "skip" })).toContain("required")
  q.answer(form, [1, 2])
  expect(q.answer({ ...form, id: "replacement" }, "old answer")).toContain("Lint")
})
