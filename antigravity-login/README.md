# antigravity-login

Use Google Antigravity models in OpenCode like any other model. Pick one in `/models` and work as usual: replies stream into the transcript, tool activity shows in the thinking view, and approvals use OpenCode's own permission prompt. Each person signs in with their own Google account, which determines the available models and usage limits.

Requires OpenCode **2.5.1+** and [Google Antigravity](https://antigravity.google/download) **1.5.1+** on the machine running the OpenCode server. A source install also needs [Bun](https://bun.sh). Tested on macOS with Antigravity 1.5.25 and 1.5.31.

![Antigravity login demo in OpenCode](https://raw.githubusercontent.com/anup2k13/opencode-plugins/main/demos/antigravity-login.gif)

## Install

1. Install Antigravity, sign in, and check your models:

   ```sh
   agy login
   agy models
   ```

2. Add the plugin to your global OpenCode config:

   ```sh
   opencode plugin add @anup2k13/antigravity-login@latest
   ```

   To pick it alongside the other plugins in this repository, run `npx @anup2k13/opencode-plugins`. To use it in one project only, add `"@anup2k13/antigravity-login@latest"` to `plugins` in that project's `opencode.json`.

3. Use `/reload`, open `/models`, and choose an **Antigravity** model, then pick its effort variant (`low`, `medium`, `high`, `xhigh`) below when offered. From a terminal, run `opencode models` and use an `antigravity/…` ID (optionally with `#<effort>`):

   ```sh
   opencode run -m antigravity/MODEL_ID "Summarize this repository"
   opencode run -m antigravity/MODEL_ID#high "Summarize this repository"
   ```

If OpenCode can't find Antigravity, set its path:

```json
{
  "package": "@anup2k13/antigravity-login@latest",
  "options": { "binary": "/absolute/path/to/agy" }
}
```

## How it works in OpenCode

- **Permissions.** When Antigravity wants to run a command, edit a file, read outside the project or fetch a URL, the plugin asks OpenCode exactly as OpenCode's own tools do: `shell` with the command (each part of `a && b` separately), `edit` and `read` with paths relative to the project, `external_directory` for paths outside it, and `webfetch` with the URL. Your [permission rules](https://opencode.ai/docs/permissions), saved **Allow always** approvals and `--auto` apply unchanged. Other tools use the `antigravity` action with the tool's title as the resource.
- **OpenCode allows everything by default.** To be asked before commands or edits, add rules such as:

  ```json
  {
    "permissions": [
      { "action": "shell", "resource": "*", "effect": "ask" },
      { "action": "shell", "resource": "git status *", "effect": "allow" },
      { "action": "edit", "resource": "*", "effect": "ask" }
    ]
  }
  ```

  **Allow always** is saved by OpenCode for the project and never changes Antigravity's own settings. **Reject** stops the turn, like rejecting a built-in tool. Rejecting with feedback sends your feedback to Antigravity and lets it continue. Antigravity's own permission settings can still allow some actions without asking. Set `permissionMode` to choose its native mode.
- **Questions.** When Antigravity asks you something, the question and its options appear as a message and the turn ends. Reply in your next message.
- **Guidance while it works.** Send a message while Antigravity is working and it arrives in the same turn, the way OpenCode delivers guidance between steps: the reply so far, your message, then Antigravity continuing with it. The message reaches Antigravity once. While an approval is waiting, the message is delivered after the turn.
- **Titles, context and usage.** New conversations get a title from your first message, then Antigravity's own title unless you renamed the conversation. The context window comes from Antigravity after your first conversation, so OpenCode's context meter and automatic compaction use the real size. Each turn reports token usage, including cached and reasoning tokens.
- **Antigravity commands.** All Antigravity workflow and skill commands appear in OpenCode's `/` menu right away — `/swarm`, `/plan`, `/grill-me`, `/schedule`, `/browser`, `/boost`, `/teamwork`, `/learn`, `/run-workflow`, `/antigravity-guide`, `/agy-customizations`, and your installed Antigravity skills — and automatically stay in sync with `agy acp`. Commands OpenCode already owns keep their OpenCode meaning; where Antigravity has a distinct version (such as `/goal` and `/usage`), both are offered with an `agy-` prefix (`/agy-goal`, `/agy-usage`). Run `/agy-commands` for a categorized searchable picker of every Antigravity workflow, skill, and inspector command.
- **Swarms, Swarm Board & Subagents.** When Antigravity runs a `/swarm` or spawns background subagents, a live status strip appears above the prompt and a collapsible **Antigravity** section appears in the sidebar showing the swarm roster, subagents, tasks, and artifacts. Open the interactive **Swarm Board & Inspector** panel anytime with **`Alt+S`**, **`/swarm board`**, or **`/swarm-board`** (side-by-side or full-screen with `z`):
  - **Board (`1`)**: Live roster with working/waiting/killed states, shared board posts feed, full post viewer, member filtering (`p`), follow mode (`f`), and one-key jump (`o`) to any worker's live transcript.
  - **Agents (`2` / `/agy-agents`, `/subagents`)**: Tree of swarm workers, standalone subagents, and nested subagents with model, step count, token totals, latest activity, and a live scrollable transcript viewer.
  - **Plan (`3`)**: Swarm goal, threads, and per-worker task assignments from `plan.json`.
  - **Tasks (`4` / `/agy-tasks`)**: Live background command logs (`task-*.log`) and scheduled timers/messages.
  - **Artifacts (`5` / `/agy-artifacts`)**: Generated plans, reports, walkthroughs, and screenshots across the coordinator and all workers/subagents.
  - Use **`/agy-swarms`** (or press `s` inside the panel) to switch between recent Antigravity swarms across sessions, **`/agy-context`** to inspect context usage and combined coordinator + subagent tokens, and **`/agy-changelog`** to read `agy changelog`.
- **Compaction.** `/compact` compacts Antigravity's own history and adds a short excerpt for forks and model switches.
- **Resume.** Reopen a conversation from OpenCode's session list, or run **`/antigravity`** to search only Antigravity conversations in the current directory. The next message continues the same Antigravity conversation, even after OpenCode restarts. If Antigravity no longer has that conversation, the plugin continues from the OpenCode transcript and says so.
- **Stop.** Stop interrupts the turn. A turn that is silent for 15 minutes without a pending approval ends with an explanation. Long waits for your approval don't time out.
- **Plan agent.** OpenCode's Plan and Explore agents, and agents that deny all edits, run Antigravity in its planning mode. OpenCode's permission rules still apply.

Errors are explained in plain language: not signed in, account verification needed, model not in your plan, usage limit reached (with the reset time when Antigravity reports one), and network problems.

## Subagents

From a parent agent, ask: **"Use the antigravity subagent to review the latest change."** To choose a model, use `antigravity-<model-id>`, for example `antigravity-gemini-4-hydrogen`. Each child has its own conversation and follows its own OpenCode permissions. Set `options.subagentModel` to pick the default model for `antigravity` (supports `model#effort`, e.g. `gemini-4-hydrogen#medium`, as well as legacy effort-suffixed IDs), or `options.subagents` to `false` to disable registration. Existing agents with the same names take precedence.

## Options

| Option | Values | Default |
| --- | --- | --- |
| `binary` | Path to Antigravity | `agy` on `PATH`, `~/.local/bin/agy`, or `%LOCALAPPDATA%\agy\bin\agy.exe` |
| `dataDir` | Antigravity CLI data directory read for swarm boards, subagents, tasks, and artifacts | `~/.gemini/antigravity-cli` |
| `permissionMode` | `default`, `accept-edits`, `auto`, `plan`: Antigravity's native mode. Requests it still sends go through OpenCode's rules. | `default` |
| `authMethod` | `oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform` when your Antigravity offers it. Configure credentials in Antigravity or its environment. | `oauth-personal` |
| `systemAppend` | Extra instructions for new conversations, when Antigravity supports them | none |
| `mcpServers` | Extra ACP MCP server definitions. Avoid duplicating servers from your Antigravity profile. | none |
| `subagents`, `subagentModel` | See [Subagents](#subagents) | enabled, first model |

## Google Antigravity Terms of Service

Section 6 of the [Google Antigravity Additional Terms](https://antigravity.google/terms/) allows running the unmodified Antigravity agent behind a third-party interface through supported interfaces such as the [Agent Client Protocol](https://antigravity.google/docs/ide/extensions/acp/). It forbids using Antigravity credentials outside its runtime, modifying or bypassing the runtime, using it as a raw model proxy for another agent loop or inference backend, and sharing, pooling or reselling one person's entitlement. This plugin is built around those rules:

- It starts the official `agy acp` process, which signs in, runs the agent and executes its tools. The plugin never reads, copies or forwards tokens and runs no proxy server.
- OpenCode sends only your messages and attachments. OpenCode's system prompt and tool definitions are not forwarded, and Antigravity's own tools do the work.
- OpenCode's helper requests to the model, such as title generation, summaries and `generate` calls, are refused rather than served by Antigravity. Titles come from your first message or from Antigravity's own conversation title.
- The plugin identifies itself to Antigravity as OpenCode. It does not disable telemetry or change Antigravity's data settings.
- Approvals go through OpenCode, so you supervise what the agent does. You remain responsible for its actions under section 4.

Your part:

- Sign in with your own account. Don't share your sign-in or expose an OpenCode server running this plugin to other people, because that shares your entitlement.
- Google records your interactions with Antigravity and may use them to improve its products, including human review, unless your plan or settings say otherwise (sections 3 and 5). Some third-party models require telemetry and have their own terms (sections 5 and 8). Don't send confidential data you don't want Google to process.

This is an independent community plugin, not certified or endorsed by Google. Our reading of the terms is not legal advice. Check the current terms and [FAQ](https://antigravity.google/docs/faq/) yourself.

## Upgrading from 0.2

- Approvals now use OpenCode's permission prompt and rules instead of a separate form. If you relied on being asked, add `ask` rules as shown above, because OpenCode allows everything by default.
- `/agy-mode` and Turbo were removed. Use OpenCode's permission rules, `--auto` or the `permissionMode` option.
- `/agy-steer` was removed. Send a message while Antigravity works.
- `/agy <command>` was replaced by Antigravity's own commands in the `/` menu. `/agy-status` was removed.
- `/agy-resume` is now `/antigravity`.

## What runs where

- The plugin reads `agy models` when OpenCode loads. If that fails, it offers **Antigravity (default model)**. Run `/reload` after signing in or changing accounts.
- One Antigravity process serves each active conversation and closes after 30 idle minutes. Automatic updates are paused while it runs.
- Antigravity owns sign-in, conversation history, tools, skills, rules and MCP configuration. The plugin stores each conversation's Antigravity ID, learned context sizes and the command list in OpenCode plugin storage.
- On resume only new messages are sent. Edits to earlier messages and turns with another provider aren't synchronized. A fork starts a new Antigravity conversation with the earlier text.
- Text, images (up to 10 MiB each) and PDFs are supported, up to 50 MiB per message.

## Development

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run test:opencode
bun pm pack
```

The plugin ships a bundled copy of the ACP SDK in `src/vendor/acp-sdk.js`, built without `MessageChannel` because Bun can stop delivering its messages and stall turns ([#3](https://github.com/anup2k13/opencode-plugins/issues/3)). After changing the `@agentclientprotocol/sdk` version, run `bun run vendor` and commit the result; the tests check that the copy matches.

The tests use a local mock agent and need no Google account. `test:opencode` needs OpenCode on `PATH` and a POSIX shell. It starts an isolated OpenCode server and checks native permission prompts, **Allow always**, rejection, questions, activity, titles, the context window, guidance during a turn, commands, compaction, restart, resume and subagents.

References: [OpenCode server plugins](https://opencode.ai/docs/build/plugins/server), [OpenCode permissions](https://opencode.ai/docs/permissions), [ACP](https://agentclientprotocol.com/protocol/overview), [Antigravity ACP guide](https://antigravity.google/docs/ide/extensions/acp/).
