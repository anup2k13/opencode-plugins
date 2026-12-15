# antigravity-login

Pick **Antigravity CLI** in OpenCode to run a conversation through Google's `agy acp` agent. Each person signs in with their own Google account. Model availability and usage limits come from that account.

Requires OpenCode **2.5.1+**, [Antigravity CLI](https://antigravity.google/docs/getting-started) with ACP session resume, and [Bun](https://bun.sh) for the source install. Tested on macOS with `agy` 1.5.25.

## Google Antigravity Terms of Service

**Based on our December 15, 2026 review, this plugin’s ACP integration complies with Section 6 of the [Google Antigravity Additional Terms of Service](https://antigravity.google/terms/).** Google expressly permits third-party interfaces to run the unmodified Antigravity agent through supported interfaces such as [ACP](https://antigravity.google/docs/ide/extensions/acp/).

OpenCode displays the conversation and permission requests. The official `agy acp` process handles Google authentication, runs the agent, and executes its tools. The plugin does not extract OAuth tokens, bypass the runtime, or expose a raw model proxy.

Each user must sign in with their own account. Do not share, pool, or resell individual account access. See [Google’s FAQ](https://antigravity.google/docs/faq/) for the permitted uses and restrictions.

This is an independent community plugin. The assessment is ours, not a certification or endorsement by Google.

## Install from GitHub

1. Install Antigravity CLI on the machine running the OpenCode server. Sign in and check your models:

   ```sh
   agy acp --login
   agy models
   ```

   If `agy models` already lists your models, skip sign-in.

2. Clone this repository and install the plugin dependencies:

   ```sh
   git clone https://github.com/anup2k13/opencode-plugins.git
   cd opencode-plugins/antigravity-login
   bun install --frozen-lockfile
   pwd
   ```

3. Add the absolute folder path printed by `pwd` to `plugins` in `~/.config/opencode/opencode.json` or a project's `opencode.json`. Keep any existing entries.

   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": ["/absolute/path/to/opencode-plugins/antigravity-login"]
   }
   ```

4. Use `/reload`, open `/models`, and choose an **Antigravity CLI** model. Send a prompt, then continue in the same OpenCode session. To start a separate conversation use `/new`.

For the terminal, run `opencode models` and copy an `antigravity/…` ID:

```sh
opencode run -m antigravity/MODEL_ID "Summarize this repository"
```

If OpenCode can't find `agy`, replace the string in `plugins` with an object:

```json
{
  "package": "/absolute/path/to/opencode-plugins/antigravity-login",
  "options": { "binary": "/absolute/path/to/agy" }
}
```

## What runs where

- The plugin reads `agy models` at load time. If discovery fails, it offers **Antigravity (CLI default)**. Verify `agy models` and use `/reload` after signing in or changing accounts.
- OpenCode streams replies and tool activity. The plugin starts `agy acp` in the session directory for each turn, authenticates with `oauth-personal`, creates or resumes the ACP thread, selects the model and mode, and forwards the prompt. Stop sends `session/cancel`.
- The CLI owns credentials, conversation history, tools, workspace instructions and MCP configuration. The plugin stores the ACP thread ID in OpenCode plugin storage. It doesn't copy tokens or start a proxy server.
- Only permission requests sent by Antigravity can be reviewed in OpenCode. The plugin requests approval under `antigravity` and selects only **allow once**. Actions already permitted by CLI settings may run without prompting. OpenCode's native tool rules do not govern those actions. In Plan mode the plugin selects ACP `plan` and declines permission requests.
- Use a dedicated OpenCode conversation for each Antigravity thread. On resume only new user messages are sent; edits to earlier history and turns with another provider aren't synchronized. A fork starts a new thread with the preceding text conversation.
- Text and inline images are supported. OpenCode auxiliary generation and compaction are unsupported; Antigravity manages its own context. If an ACP conversation was deleted, start a new OpenCode session.
- Completed turns forward the optional `session/prompt` response's `usage` counts to OpenCode, including cache and reasoning details. These are per-turn counts, not the context window size. Old turns and CLI versions that omit usage cannot be backfilled. [session-api-value](../session-api-value) and [opencode-usage-limits](../opencode-usage-limits) use these counts to estimate API value, not subscription charges.
- This uses the unmodified `agy acp` interface described in [Google's Antigravity terms, section 6](https://antigravity.google/terms). No direct Google API access or credential extraction is needed.

## Development and distribution

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun pm pack
```

The tests use a local mock ACP process and don't require Google credentials. The package contains the plugin source, manifest, README and license. To share without npm, distribute the `.tgz` or link to this directory on GitHub. For a tarball install, extract it, run `bun install --production` inside `package/`, and point `plugins` at that directory. After an npm release, users can set `"plugins": ["antigravity-login"]`.

References: [OpenCode server plugins](https://opencode.ai/docs/build/plugins/server), [ACP protocol](https://agentclientprotocol.com/protocol/overview), [T3 Code Antigravity setup](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-antigravity.md), [T3 Code's ACP adapter](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/acp/AntigravityAcpSupport.ts). This plugin uses the user's existing CLI profile rather than a managed installation.
