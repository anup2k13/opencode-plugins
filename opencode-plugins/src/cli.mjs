// Pick and install anup2k13's OpenCode plugins with `opencode plugin add`.
import { spawnSync } from "node:child_process"
import { emitKeypressEvents } from "node:readline"
import { createInterface } from "node:readline/promises"

export const PLUGINS = [
  {
    key: "antigravity-login",
    pkg: "@anup2k13/antigravity-login",
    title: "Antigravity login",
    summary: "Google Antigravity models in OpenCode, with your own Google sign-in",
    opencode: "2.5.1",
    note: "Needs Antigravity 1.5.1+ installed. Sign in once with: agy login",
  },
  {
    key: "opencode-tui-voice-input",
    pkg: "@anup2k13/opencode-tui-voice-input",
    title: "Voice input",
    summary: "Private, offline voice input for the OpenCode TUI",
    opencode: "2.5.0",
    note: "Downloads its speech model the first time you press the shortcut.",
  },
  {
    key: "opencode-usage-limits",
    pkg: "@anup2k13/opencode-usage-limits",
    title: "Usage limits",
    summary: "5-hour and weekly usage limits for Antigravity, Claude, ChatGPT and OpenCode Go in the sidebar",
    opencode: "2.5.0",
  },
  {
    key: "opencode-copilot-fusion",
    pkg: "@anup2k13/opencode-copilot-fusion",
    title: "Copilot Fusion",
    summary: "GitHub Copilot Fusion model router with Single, Cascade and Critique patterns",
    opencode: "2.4.0",
    note: "Needs a GitHub Copilot login in OpenCode (`opencode auth`) or COPILOT_GITHUB_TOKEN.",
  },
]

const HELP = `Install OpenCode plugins by anup2k13.

Usage
  npx @anup2k13/opencode-plugins              choose plugins interactively
  npx @anup2k13/opencode-plugins --all        install every plugin
  npx @anup2k13/opencode-plugins <name...>    install the named plugins

Options
  -a, --all       install every plugin without asking
  -l, --list      list the plugins and exit
  -n, --dry-run   show the commands without running them
  --pin           install the current version instead of following @latest
  -h, --help      show this help

Names: ${PLUGINS.map((p) => p.key).join(", ")}
Each plugin is added to your global OpenCode config with \`opencode plugin add\`.
Remove one later with \`opencode plugin remove <package>\`.`

export function parse(argv) {
  const opts = { all: false, list: false, dry: false, pin: false, help: false, names: [] }
  for (const arg of argv) {
    if (arg === "-a" || arg === "--all") opts.all = true
    else if (arg === "-l" || arg === "--list") opts.list = true
    else if (arg === "-n" || arg === "--dry-run") opts.dry = true
    else if (arg === "--pin") opts.pin = true
    else if (arg === "-h" || arg === "--help") opts.help = true
    else if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}. Run with --help.`)
    else opts.names.push(arg)
  }
  return opts
}

export function resolve(names) {
  return names.map((name) => {
    const n = name.replace(/@latest$/, "").toLowerCase()
    const hit = PLUGINS.find((p) => p.key === n || p.pkg === n || p.key.replace(/^opencode-(tui-)?/, "") === n)
    if (!hit) throw new Error(`Unknown plugin "${name}". Choose from: ${PLUGINS.map((p) => p.key).join(", ")}`)
    return hit
  })
}

export function compare(a, b) {
  const pa = a.split(".").map(Number)
  const pb = b.split(".").map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return Math.sign(d)
  }
  return 0
}

const win = process.platform === "win32"
const run = (cmd, args, stdio) => spawnSync(cmd, args, { stdio, encoding: "utf8", shell: win })

function opencodeVersion() {
  const r = run("opencode", ["--version"], "pipe")
  if (r.error || r.status !== 0) return undefined
  return /(\d+\.\d+\.\d+)/.exec(`${r.stdout}${r.stderr}`)?.[1]
}

async function choose() {
  const picked = new Set(PLUGINS.map((_, i) => i))
  const input = process.stdin
  if (!input.isTTY || !process.stdout.isTTY) throw new Error("No terminal to ask in. Pass --all or plugin names.")
  if (typeof input.setRawMode !== "function") return numbered()
  let cursor = 0
  const out = process.stdout
  const lines = PLUGINS.length + 2
  const draw = (first) => {
    if (!first) out.write(`\x1b[${lines}A`)
    const width = Math.max(20, (out.columns || 80) - 1)
    out.write(`\x1b[2K${"Select plugins: ↑↓ move, space toggle, a all, enter install, esc cancel".slice(0, width)}\n`)
    PLUGINS.forEach((p, i) => {
      const mark = picked.has(i) ? "\x1b[32m◉\x1b[0m" : "◯"
      const pointer = i === cursor ? "\x1b[36m›\x1b[0m" : " "
      const room = width - p.title.length - 5
      const summary = room <= 1 ? "" : p.summary.length > room ? `${p.summary.slice(0, room - 1)}…` : p.summary
      out.write(`\x1b[2K${pointer} ${mark} ${p.title} \x1b[2m${summary}\x1b[0m\n`)
    })
    out.write(`\x1b[2K\x1b[2m${picked.size} selected\x1b[0m\n`)
  }
  emitKeypressEvents(input)
  input.setRawMode(true)
  input.resume()
  out.write("\x1b[?25l")
  draw(true)
  try {
    return await new Promise((done, fail) => {
      input.on("keypress", (_s, key = {}) => {
        if (key.name === "up" || key.name === "k") cursor = (cursor + PLUGINS.length - 1) % PLUGINS.length
        else if (key.name === "down" || key.name === "j") cursor = (cursor + 1) % PLUGINS.length
        else if (key.name === "space") picked.has(cursor) ? picked.delete(cursor) : picked.add(cursor)
        else if (key.name === "a") picked.size === PLUGINS.length ? picked.clear() : PLUGINS.forEach((_, i) => picked.add(i))
        else if (key.name === "return") return done(PLUGINS.filter((_, i) => picked.has(i)))
        else if (key.name === "escape" || (key.ctrl && key.name === "c")) return fail(new Error("Cancelled."))
        draw(false)
      })
    })
  } finally {
    input.setRawMode(false)
    input.pause()
    input.removeAllListeners("keypress")
    out.write("\x1b[?25h")
  }
}

async function numbered() {
  PLUGINS.forEach((p, i) => console.log(`  ${i + 1}. ${p.title} — ${p.summary}`))
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await rl.question("Plugins to install (e.g. 1,3) [all]: ")).trim()
  rl.close()
  if (!answer || answer.toLowerCase() === "all") return PLUGINS
  return answer.split(/[\s,]+/).filter(Boolean).map((n) => {
    const p = PLUGINS[Number(n) - 1]
    if (!p) throw new Error(`No plugin numbered ${n}.`)
    return p
  })
}

export async function main() {
  const opts = parse(process.argv.slice(2))
  if (opts.help) return console.log(HELP)
  if (opts.list) {
    for (const p of PLUGINS) console.log(`${p.key.padEnd(26)} ${p.pkg}\n${"".padEnd(26)} ${p.summary}`)
    return
  }
  const version = opencodeVersion()
  if (!version && !opts.dry) {
    throw new Error("OpenCode isn't on your PATH. Install OpenCode 2.5.1 or newer from https://opencode.ai and try again.")
  }
  const selected = opts.all ? PLUGINS : opts.names.length ? resolve(opts.names) : await choose()
  const unique = [...new Set(selected)]
  if (!unique.length) return console.log("Nothing selected.")

  const failed = []
  for (const p of unique) {
    if (version && compare(version, p.opencode) < 0) {
      console.error(`✗ ${p.title}: needs OpenCode ${p.opencode}+, you have ${version}. Run \`opencode upgrade\` first.`)
      failed.push(p)
      continue
    }
    const spec = opts.pin ? p.pkg : `${p.pkg}@latest`
    console.log(`\n→ opencode plugin add ${spec}`)
    if (opts.dry) continue
    const r = run("opencode", ["plugin", "add", spec], "inherit")
    if (r.status === 0) {
      if (p.note) console.log(`  ${p.note}`)
    } else failed.push(p)
  }
  if (opts.dry) return
  const ok = unique.length - failed.length
  console.log(`\n${ok} of ${unique.length} plugin${unique.length === 1 ? "" : "s"} installed.`)
  if (ok) console.log("OpenCode picks up config changes automatically; use /reload in an open session if needed.")
  if (failed.length) process.exitCode = 1
}
