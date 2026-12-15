# opencode-usage-limits

Shows the **5-hour** and **weekly** usage limits of your connected providers in the [OpenCode](https://opencode.ai) session sidebar. Every provider starts collapsed. Click one to see its limits.

```
Usage limits
▼ Claude Agent
  5-hour █░░░░░░░░░  14% used
         resets in 4h 49m
  Weekly █████░░░░░  49% used
         resets in 3d 12h
  Claude Pro · updated just now
▶ OpenAI
▶ OpenRouter
```

Bars turn yellow at 75% and red at 90%, or when a limit is reached.

## Supported providers

| Provider | How it's read | Notes |
|---|---|---|
| **Claude Agent** (Claude Pro/Max via Claude Code) | Claude Code's own login (macOS Keychain, or `~/.claude/.credentials.json`), sent to `api.anthropic.com/api/oauth/usage` | The token is only read. It is never refreshed, so Claude Code's session is never disturbed. |
| **Anthropic** with an OAuth (Claude subscription) login | Same endpoint, with the token OpenCode stores | |
| **OpenAI** with a Codex login ("Codex browser" or "Codex device code") | `chatgpt.com/backend-api/wham/usage`, with the token OpenCode stores and refreshes | |
| **OpenAI** with "Sign in with ChatGPT" | The **Codex app/CLI login** on this computer (`~/.codex/auth.json`, or the macOS Keychain), sent to the same endpoint | OpenAI has no usage endpoint for "Sign in with ChatGPT" tokens ([openai/codex#54219](https://github.com/openai/codex/issues/54219)), so the plugin reads the login Codex saved instead. It is only read, never renewed or changed. OpenCode keeps using your Sign in with ChatGPT login for models. The sidebar shows "via Codex app login". Without a Codex login, it explains how to add one (`codex login`). |
| **OpenCode Go** | OpenCode's own usage API (`rolling` is the 5-hour limit) | Listed when your OpenCode account is connected. |
| API keys (OpenRouter, Anthropic/OpenAI keys, …) and other providers | Not applicable | Listed so you can see they're connected. Expanding one explains that API keys are billed per request and have no 5-hour or weekly limits. |

The Claude and ChatGPT endpoints are the ones their own apps use. They aren't public APIs, so the plugin parses them defensively: if a format changes, it says it couldn't read the usage instead of showing wrong numbers.

## Install

The plugin has a server part (which holds credentials) and a TUI part (the sidebar), so it goes in **`opencode.json`**, not `cli.json`. OpenCode loads the TUI part automatically.

```jsonc
// ~/.config/opencode/opencode.json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/opencode-plugins/opencode-usage-limits"
  ]
}
```

The sidebar appears inside a session when the terminal is wide enough. If you hid it, set `"session": { "sidebar": "auto" }` in `cli.json`.

## Use

- **Click** a provider in the sidebar to expand or collapse it.
- **`/limits`** (or <kbd>ctrl+p</kbd> → "Usage limits") opens a picker to expand or collapse a provider from the keyboard.
- **`/limits-refresh`** re-checks the open providers now.
- **Usage limits: collapse all** is in the command palette.

Nothing is fetched for a collapsed provider. An open provider is checked when you expand it (reusing numbers under a minute old), then every 5 minutes while it stays open. Countdowns tick every 30 seconds. Expanded/collapsed state is kept in memory only, so every provider is collapsed again the next time OpenCode opens.

## Privacy

- Tokens stay in the server part. The TUI only receives percentages, reset times, the plan name and status messages.
- Each token is sent only to the company that issued it: Claude tokens to `api.anthropic.com`, ChatGPT and Codex tokens to `chatgpt.com`.
- Claude Code's and Codex's logins are only read. The plugin never renews or rewrites them.
- Nothing is written to disk. Results are cached in memory for one minute (15 seconds for errors).

## Options

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/opencode-usage-limits",
      "options": {
        // Where Claude Code keeps its login, if not the default
        // (macOS Keychain, then $CLAUDE_CONFIG_DIR/.credentials.json or ~/.claude/.credentials.json)
        "claudeCredentialsFile": "/custom/path/.credentials.json",
        // Read the Codex app's login for ChatGPT limits (default true)
        "codexApp": true,
        // Codex's folder, if not $CODEX_HOME or ~/.codex
        "codexHome": "/custom/.codex"
      }
    }
  ]
}
```

## Troubleshooting

- **"The plugin's server part isn't running"**: the plugin is in `cli.json` only. Move it to `plugins` in `opencode.json`.
- **Claude: "Couldn't find Claude Code's login"**: run `claude auth login` in a terminal.
- **Claude: "The Claude login has expired"**: use a Claude Agent model once, or run any `claude` command. Claude Code renews its own token.
- **OpenAI: "The Codex app's login has expired"**: Codex renews its login when you use it. Open Codex once, or run `codex login`.
- **OpenAI: no Codex login found on Windows**: Codex keeps its login in an encrypted store there. Set `cli_auth_credentials_store = "file"` in `~/.codex/config.toml` and run `codex login` again.

## Development

```sh
bun install
bun test
bunx tsc --noEmit
```

Without a standalone Bun, use OpenCode's: `BUN_BE_BUN=1 opencode test`.
