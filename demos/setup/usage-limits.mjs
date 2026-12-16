// Prepares a clean sandbox for recording the opencode-usage-limits demo GIF.
// Run with: BUN_BE_BUN=1 opencode demos/setup/usage-limits.mjs
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const repo = process.env.REPO
const demos = process.env.DEMOS
const home = process.env.HOME
const xdgData = process.env.XDG_DATA_HOME
const xdgConfig = process.env.XDG_CONFIG_HOME
const cwd = process.cwd()

const jwt = (claims) =>
  `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`

const claudeCredsFile = join(home, "claude-credentials.json")
writeFileSync(
  claudeCredsFile,
  JSON.stringify({
    claudeAiOauth: {
      accessToken: "sk-ant-oat01-demo",
      expiresAt: Date.now() + 86_400_000,
      subscriptionType: "pro",
      rateLimitTier: "default_claude_ai",
    },
  }),
)

mkdirSync(join(xdgData, "opencode"), { recursive: true })
writeFileSync(
  join(xdgData, "opencode", "auth.json"),
  JSON.stringify({
    anthropic: {
    type: "oauth",
    access: "sk-ant-oat01-demo",
    refresh: "rt_demo",
    expires: 1_893_456_000_000,
  },
  openai: {
      type: "oauth",
      access: jwt({ client_id: "app_codex", exp: 1_893_456_000 }),
      refresh: "rt_demo",
      expires: 1_893_456_000_000,
      accountId: "acct_demo",
    },
    openrouter: {
      type: "api",
      key: "sk-or-demo-0000",
    },
  }),
)

mkdirSync(join(xdgConfig, "opencode"), { recursive: true })
writeFileSync(
  join(xdgConfig, "opencode", "cli.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/v2/cli.json",
    session: { sidebar: "auto" },
    tabs: { mode: "off" },
  }),
)

writeFileSync(
  join(cwd, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    plugins: [
      { package: join(demos, "mocks", "usage-limits") },
      {
        package: join(repo, "opencode-usage-limits"),
        options: {
          claudeCredentialsFile: claudeCredsFile,
          codexApp: false,
          antigravityBinary: join(demos, "bin", "agy"),
        },
      },
    ],
  }),
)

const password = crypto.randomUUID()
const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
const serveEnv = { ...process.env, OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: password }
delete serveEnv.BUN_BE_BUN
const proc = Bun.spawn(["opencode", "serve", "--hostname", "127.0.0.1", "--port", "0"], {
  cwd,
  env: serveEnv,
  stdout: "pipe",
  stderr: "pipe",
})

try {
  const reader = proc.stdout.getReader()
  let url
  let buf = ""
  while (!url) {
    const { value, done } = await reader.read()
    if (done) break
    buf += new TextDecoder().decode(value)
    url = buf.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  }
  if (!url) throw new Error(`Failed to start opencode serve: ${buf}`)

  const call = async (path, body) => {
    const res = await fetch(`${url}/api${path}`, {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`${path} failed (${res.status}): ${text}`)
    return text ? JSON.parse(text) : undefined
  }

  const now = Date.now()
  const dir = cwd
  await call(`/experimental/session/import?directory=${encodeURIComponent(cwd)}`, {
    location: { directory: dir },
    info: {
      id: "ses_demo_limits",
      projectID: "global",
      agent: "build",
      model: { id: "claude-sonnet-4-6", providerID: "anthropic" },
      cost: 0,
      tokens: { input: 620_000, output: 110_000, reasoning: 0, cache: { read: 2_800_000, write: 180_000 } },
      time: { created: now - 300_000, updated: now - 10_000 },
      title: "Refactor session token cache",
      location: { directory: dir },
    },
    messages: [
      {
        id: "msg_user_1",
        time: { created: now - 240_000 },
        type: "user",
        text: "Audit our token cache for race conditions on concurrent refresh.",
      },
      {
        id: "msg_asst_1",
        time: { created: now - 230_000, completed: now - 220_000 },
        type: "assistant",
        agent: "build",
        model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
        content: [
          {
            type: "text",
            text: "Deduplicated in-flight `refresh()` promises per user key so concurrent requests await the same refresh call instead of racing.",
          },
        ],
        finish: "stop",
        cost: 0,
        tokens: { input: 500_000, output: 120_000, reasoning: 0, cache: { read: 3_000_000, write: 200_000 } },
      },
      {
        id: "msg_user_2",
        time: { created: now - 120_000 },
        type: "user",
        text: "Add unit tests covering expired and concurrent refresh paths.",
      },
      {
        id: "msg_asst_2",
        time: { created: now - 110_000, completed: now - 100_000 },
        type: "assistant",
        agent: "build",
        model: { providerID: "openai", id: "gpt-5.3-codex" },
        content: [
          {
            type: "text",
            text: "Added 4 tests in `test/cache.test.ts` verifying single-flight refresh, expiry boundary, and error recovery. All passing.",
          },
        ],
        finish: "stop",
        cost: 0,
        tokens: { input: 420_000, output: 140_000, reasoning: 0, cache: { read: 1_500_000, write: 0 } },
      },
    ],
  })
} finally {
  proc.kill()
  await proc.exited
}
