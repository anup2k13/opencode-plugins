# antigravity-login

Pick **Antigravity CLI** in OpenCode to run a conversation through Google's `agy acp` agent. Each person signs in with their own Google account. Model availability and usage limits come from that account.

Requires OpenCode **2.5.1+**, [Antigravity CLI](https://antigravity.google/docs/getting-started) **1.5.1+** with ACP session resume, and [Bun](https://bun.sh) for the source install. Tested on macOS with `agy` 1.5.25 and 1.5.31.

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

## Resume a conversation

Run **`/agy-resume`** in the OpenCode TUI to search non-archived Antigravity sessions in the current directory, or reopen the conversation in OpenCode's regular session picker. Send another message to reconnect to the same Antigravity thread, including after OpenCode exits or the idle process closes. From a terminal in the same project:

```sh
opencode session list
opencode run --session SESSION_ID "Continue where we left off"
```

Use the **OpenCode** ID from the list. `/new` starts independently. If the CLI explicitly reports that its thread no longer exists, the plugin starts a replacement with the available OpenCode text history and tells you. Other errors do not cause an automatic prompt retry.

## Permissions and commands

Run **`/agy-mode`** in the conversation to change the next turn's permissions. Your choice is saved for that OpenCode session.

| Mode | Behavior |
| --- | --- |
| Default | Follow the CLI's permission settings. |
| Accept edits | Let the CLI approve workspace edits. |
| Auto | Let the CLI handle edits and safe commands, asking about riskier operations. |
| Plan | Use the CLI's planning mode and decline tool permission requests. |
| Turbo | Start `agy acp --dangerously-skip-permissions`. Commands and edits can run without asking. Use only in a disposable or sandboxed environment. |

The CLI determines which native modes and approval options are available. When offered, **Allow always** sends the CLI's exact approval choice. Review its description and scope before selecting it. CLI rules may outlive the conversation. OpenCode's Plan agent takes precedence over the selected mode. A CLI action that runs without requesting permission does not pass through OpenCode's tool permissions.

- `/agy-status` shows the session settings and commands reported by the CLI after a turn.
- `/agy goal <objective>` sends `/goal <objective>` to the selected Antigravity session. Use `/agy <command>` for other CLI commands.
- `/agy-steer <guidance>` sends guidance during an active prompt. Stop interrupts the active turn.
- `/compact` records an OpenCode checkpoint and requests native compaction when advertised by the CLI. The OpenCode checkpoint includes a bounded excerpt of recent text; the CLI keeps its own conversation state.

## Use as an OpenCode subagent

From a parent agent with the OpenCode `subagent` tool, ask: **“Use the antigravity subagent to review the latest change.”** To choose a specific model, use `antigravity-<model-id>`, for example `antigravity-gemini-4-hydrogen-medium` when that model is available. Each child gets its own conversation. An Antigravity parent uses the CLI's own tools, not OpenCode's `subagent` tool.

Set `options.subagentModel` to a model ID from `agy models` to choose the default for `antigravity`. Otherwise the first listed model is used. Set `options.subagents` to `false` to disable registration. Existing agents with the same names take precedence.

## Plugin options

To use Auto for new sessions, set the plugin entry to:

```json
{
  "package": "/absolute/path/to/opencode-plugins/antigravity-login",
  "options": { "permissionMode": "auto" }
}
```

`permissionMode` accepts `default`, `accept-edits`, `auto`, or `plan`. Turbo is only available through the session picker. `authMethod` selects `oauth-personal` (default), `oauth-business`, `gemini-api-key`, or `agent-platform` when supported by your CLI. Configure credentials through the CLI or its environment. Model discovery uses the current `agy models` profile. `systemAppend` adds instructions to new threads on compatible runtimes. `mcpServers` can supply extra ACP server definitions; avoid duplicating servers in the CLI profile.

## What runs where

- The plugin reads `agy models` at load time. If discovery fails, it offers **Antigravity (CLI default)**. Verify `agy models` and use `/reload` after signing in or changing accounts.
- OpenCode streams replies as Markdown and shows activity separately in its thinking view. The plugin reuses one `agy acp` process per active conversation for up to 30 idle minutes. Stop sends `session/cancel`.
- The CLI owns credentials, conversation history, tools, workspace instructions and MCP configuration. The plugin stores the ACP thread ID in OpenCode plugin storage. It doesn't copy tokens or start a proxy server.
- Use a dedicated OpenCode conversation for each Antigravity thread. On resume only new user messages are sent; edits to earlier history and turns with another provider aren't synchronized. A fork starts a new thread with the preceding text conversation.
- Text, inline images and PDF attachments are supported by the bridge. Images are limited to 10 MiB each and attachments to 50 MiB total. OpenCode auxiliary generation is unsupported. Activity after a turn ends is not streamed to the transcript.
- Completed turns forward the optional `session/prompt` response's `usage` counts to OpenCode, including cache and reasoning details. These are per-turn counts, not the context window size. Old turns and CLI versions that omit usage cannot be backfilled. [opencode-usage-limits](../opencode-usage-limits) uses these counts to estimate API value, not subscription charges.
- This uses the unmodified `agy acp` interface described in [Google's Antigravity terms, section 6](https://antigravity.google/terms). No direct Google API access or credential extraction is needed.

## Development and distribution

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run test:opencode
bun pm pack
```

The tests use a local mock ACP process and don't require Google credentials. The optional `test:opencode` check requires OpenCode on PATH and a POSIX shell. It creates an isolated project and verifies permissions, compaction, restart, resume and subagent isolation. The package contains the plugin source, manifest, README and license. To share without npm, distribute the `.tgz` or link to this directory on GitHub. For a tarball install, extract it, run `bun install --production` inside `package/`, and point `plugins` at that directory. After an npm release, users can set `"plugins": ["antigravity-login"]`.

References: [OpenCode server plugins](https://opencode.ai/docs/build/plugins/server), [ACP protocol](https://agentclientprotocol.com/protocol/overview), [Google’s Antigravity ACP guide](https://antigravity.google/docs/ide/extensions/acp/). This plugin uses your existing CLI profile.
