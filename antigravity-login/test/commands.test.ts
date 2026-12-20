import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  NATIVE,
  STARTER,
  commandNames,
  discoverLocalSkills,
  formatDescription,
  initialCommands,
  isSwarmBoardInvocation,
} from "../src/commands"

test("offers /plan, /swarm, /agy-usage, /agy-goal, and skills without replacing OpenCode commands", () => {
  const mapped = commandNames(
    [
      { name: "swarm" },
      { name: "plan" },
      { name: "usage" },
      { name: "goal" },
      { name: "compact" },
      { name: "boost" },
      { name: "teamwork" },
      { name: "grill-me" },
      { name: "learn" },
      { name: "browser" },
      { name: "run-workflow" },
      { name: "schedule" },
      { name: "models" },
      { name: "chrome-devtools" },
    ],
    [...NATIVE, "init", "review"],
  ).map(c => `${c.command.name}->${c.name}`)

  expect(mapped).toEqual([
    "swarm->swarm",
    "plan->plan",
    "usage->agy-usage",
    "goal->agy-goal",
    "boost->boost",
    "teamwork->teamwork",
    "grill-me->grill-me",
    "learn->learn",
    "browser->browser",
    "run-workflow->run-workflow",
    "schedule->schedule",
    "chrome-devtools->chrome-devtools",
  ])
})

test("STARTER covers all core Antigravity slash commands", () => {
  const names = STARTER.map(c => c.name)
  for (const required of ["swarm", "plan", "grill-me", "goal", "schedule", "browser", "boost", "teamwork", "learn", "run-workflow", "usage"]) {
    expect(names).toContain(required)
  }
})

test("isSwarmBoardInvocation distinguishes board commands from new swarm tasks", () => {
  expect(isSwarmBoardInvocation("board", false)).toBe(true)
  expect(isSwarmBoardInvocation("BOARD", false)).toBe(true)
  expect(isSwarmBoardInvocation("status", false)).toBe(true)
  expect(isSwarmBoardInvocation("panel", false)).toBe(true)
  expect(isSwarmBoardInvocation("", true)).toBe(true)
  expect(isSwarmBoardInvocation("", false)).toBe(false)
  expect(isSwarmBoardInvocation("Add unit tests for date utils", true)).toBe(false)
  expect(isSwarmBoardInvocation("Add unit tests for date utils", false)).toBe(false)
})

test("formatDescription normalizes multiline and long skill descriptions", () => {
  expect(formatDescription("First sentence here.\nSecond long sentence that should not crowd the slash menu and keeps going on and on forever.", "fallback", 60))
    .toBe("First sentence here.")
  expect(formatDescription("", "fallback")).toBe("fallback")
  expect(formatDescription("  Compact   whitespace\n\there  ", "fallback")).toBe("Compact whitespace here")
})

test("discoverLocalSkills parses SKILL.md frontmatter across user, plugin, and workspace dirs and honors disable-slash-command", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-skills-"))
  try {
    const configDir = join(dir, "config")
    const workspace = join(dir, "repo")
    mkdirSync(join(configDir, "skills", "my-skill"), { recursive: true })
    mkdirSync(join(configDir, "skills", "hidden-skill"), { recursive: true })
    mkdirSync(join(configDir, "plugins", "demo-plugin", "skills", "plugin-skill"), { recursive: true })
    mkdirSync(join(workspace, ".agents", "skills", "repo-skill"), { recursive: true })

    writeFileSync(
      join(configDir, "skills", "my-skill", "SKILL.md"),
      "---\nname: my-skill\ndescription: >-\n  Helpful user\n  multiline skill.\n---\n# Body\n",
    )
    writeFileSync(
      join(configDir, "skills", "hidden-skill", "SKILL.md"),
      "---\nname: hidden-skill\ndescription: Internal only.\ndisable-slash-command: true\n---\n",
    )
    writeFileSync(
      join(configDir, "plugins", "demo-plugin", "skills", "plugin-skill", "SKILL.md"),
      "---\nname: plugin-skill\ndescription: Plugin helper.\n---\n",
    )
    writeFileSync(
      join(workspace, ".agents", "skills", "repo-skill", "SKILL.md"),
      '---\nname: repo-skill\ndescription: "Workspace specific helper"\n---\n',
    )

    const skills = discoverLocalSkills(configDir, workspace)
    expect(skills.map(s => s.name)).toEqual(["my-skill", "plugin-skill", "repo-skill"])
    expect(skills.find(s => s.name === "my-skill")?.description).toBe("Helpful user multiline skill.")

    const initial = initialCommands(workspace, configDir)
    expect(initial.map(c => c.name)).toContain("swarm")
    expect(initial.map(c => c.name)).toContain("my-skill")
    expect(initial.map(c => c.name)).toContain("plugin-skill")
    expect(initial.map(c => c.name)).toContain("repo-skill")
    expect(initial.map(c => c.name)).not.toContain("hidden-skill")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
