import { expect, test } from "bun:test"
import { commandNames } from "../src/server"

const names = (list: string[], taken: string[]) =>
  commandNames(list.map(name => ({ name })), taken).map(c => `${c.command.name}->${c.name}`)

test("agent commands never replace OpenCode's own; clashing ones get a prefix", () => {
  expect(names(["goal", "schedule"], ["goal", "init"])).toEqual(["goal->agy-goal", "schedule->schedule"])
})

test("session commands OpenCode manages itself are not offered", () => {
  expect(names(["compact", "model", "goal"], [])).toEqual(["goal->goal"])
})

test("a taken prefixed name, or one the agent also has, is skipped", () => {
  expect(names(["goal"], ["goal", "agy-goal"])).toEqual([])
  expect(names(["goal", "agy-goal"], ["goal"])).toEqual(["agy-goal->agy-goal"])
  expect(names(["goal", "goal"], [])).toEqual(["goal->goal"])
})
