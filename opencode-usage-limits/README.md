# opencode-usage-limits

Shows the **5-hour** and **weekly** usage limits of your connected providers and your **persistent monthly API cost** in the [OpenCode](https://opencode.ai) session sidebar. The **Usage limits** section and every provider inside it start collapsed — click **Usage limits** to expand the section, then click **Monthly API** or any provider.

![Usage limits demo in OpenCode](https://raw.githubusercontent.com/anup2k13/opencode-plugins/main/demos/usage-limits.gif)

Bars turn yellow at 75% and red at 90%, or when a limit is reached.

## API value

Each meter shows what the tokens would cost at public API rates in USD. This is not a charge against your subscription. The plugin checks percentages every five minutes, even with the sidebar collapsed. Expand a provider to calculate its dollar values, or use `/limits-refresh` to update it.

- **From a fresh window:** the plugin prices OpenCode's recorded usage directly, without extrapolation. OpenAI and Antigravity meters reset independently. Claude restarts both limits together when a reset is used, so both API values count from that reset.
- **Starting partway through:** the first check saves a separate baseline for each meter. Until both percentage and recorded cost increase, `logged` shows what OpenCode can already account for. If usage rises from 10% to 15% while OpenCode records $2, the estimate is `$2 × 15 / 5 = $6` used and `$40` at 100%. The estimate never falls below the recorded amount. `At 100%` assumes the same future cost per percentage point.
- **At 100%:** from the first reading, the forecast uses recorded cost divided by the fraction used. It can be low if OpenCode missed earlier activity. Once a mid-window sample is available, the forecast uses the observed rate for the remaining percentage.
- **Early resets:** Claude limit resets and Codex banked, granted or purchased resets can empty a window before it is due. Claude keeps the old reset time, while ChatGPT may move it. If a percentage falls by more than one point before the window ends, the plugin treats this as a reset and counts dollars only from that check. Smaller drops are treated as rounding.
  - If the meter reads 0% at that check, it is tracked like a fresh window.
  - If the provider moved the reset time later, the new window's start is used.
  - ChatGPT starts a new period at the first Codex request after a reset and moves the reset time. Until then the reset time is an estimate that moves forward at each check, and nothing is counted. Once the period starts, dollars are counted from that request, not from the check that noticed it. This also works if the reset was missed because OpenCode was closed, even if usage has since passed the old percentage.
  - If usage resumed before the plugin saw the reset, for example because OpenCode was closed, the remaining percentage is estimated as described above. The cost between the reset and that check is not counted directly.
  - A partial reset, such as a Claude reset that returns only one model family's weekly usage, is handled the same way.
  - Claude resets both limits at once. The 5-hour meter dates that reset, and the weekly API value counts from the same point, so the two values match until the 5-hour window rolls over. If the reset happened just before the plugin first saw the weekly meter, the 5-hour window is still used as the reset point.
  - Each Antigravity model group is checked separately, so resetting one does not affect the others.
  - Providers don't report when a reset happened. When the reset time doesn't move (Claude's weekly limit, or ChatGPT before its new period starts), the reset point can be up to one check (about five minutes) late, or later if OpenCode was closed. Claude's 5-hour reset time moves, which dates the shared reset exactly.
- **Missing data:** `waiting` means the percentage or recorded cost is still zero. `partial` excludes unpriced usage; `n/a` means a price or the usage data was unavailable. The plugin does not extrapolate from incomplete pricing.

Amounts use OpenCode's per-model session statistics across all projects on the connected server, filtered by provider. Window start is the reported reset minus the window's length, or the detected early reset if that is later. Claude's weekly value also follows a reset detected on the 5-hour meter, so the two match after a reset. ChatGPT reports each window's length, so an allowance longer than a week is shown in the weekly row and priced over its full length. Other providers use five hours or seven days. Without a reset time the plugin uses a trailing window. Rates come from [models.dev](https://models.dev/api.json), with OpenCode's model prices as fallback. Input, output, reasoning and cached tokens are priced separately; absent cache rates use the input rate.

The provider percentage can include other apps. OpenCode statistics cannot separate accounts on the same provider or reconstruct per-request long-context tiers, so window totals use base rates. Changes in models, rounded percentages, and activity outside OpenCode can affect projections.

## Monthly API cost & persistent history

Inside **Usage limits**, **Monthly API** tracks your cumulative API cost (at public API rates in USD) across all OpenCode sessions and tokens for the current calendar month (1st through the last day of the month, local time).

- **Live running total:** refreshes on startup, every five minutes, and shortly after each session finishes. Expanding **Monthly API** shows sessions, total tokens, and a per-provider breakdown; each expanded provider also shows its `Month` subtotal.
- **Persistent SQLite history tables:** monthly totals, per-provider totals, and per-model totals are stored in `~/.local/share/opencode/usage-limits-history.sqlite` (`$XDG_DATA_HOME/opencode/usage-limits-history.sqlite` on macOS/Linux, `%LOCALAPPDATA%\opencode\usage-limits-history.sqlite` on Windows) across `monthly_usage`, `monthly_provider_usage`, and `monthly_model_usage` tables.
- **Survives session deletion & month rollover:** deleting sessions in OpenCode never reduces a recorded month's accumulated cost or token count. When a new month starts, the previous month is closed and preserved in history. Up to 12 prior months still present in OpenCode's session history are backfilled automatically.
- **Query from the TUI or chat:**
  - Run **`/limits-history`** (or `/usage-history`), optionally with a month (`/limits-history 2026-11`) or provider name (`/limits-history antigravity`), to browse past months and open a detailed breakdown.
  - Ask OpenCode directly in chat (for example, *"What was my monthly API consumption in November?"* or *"Show my monthly API cost history"*). The plugin registers the **`usage_monthly_history`** tool so OpenCode reads the SQLite history table directly.

## Supported providers

| Provider | How it's read | Notes |
|---|---|---|
| **Antigravity CLI** | Runs `agy usage --json` on the OpenCode server using the existing CLI login | Enable [antigravity-login](https://github.com/anup2k13/opencode-plugins/tree/main/antigravity-login). The CLI reports quotas by model group. Token counts for Gemini and Claude API value and monthly spend combine OpenCode session stats with Antigravity's local transcripts (`~/.gemini/antigravity-cli/brain`), capturing Antigravity subagents, swarms, workflows, compaction checkpoints, and standalone `agy` runs without double-counting. |
| **Claude Agent** (Claude Pro/Max via Claude Code) | Claude Code's own login (macOS Keychain, or `~/.claude/.credentials.json`), sent to `api.anthropic.com/api/oauth/usage` | The token is only read. It is never refreshed, so Claude Code's session is never disturbed. |
| **Anthropic** with an OAuth (Claude subscription) login | Same endpoint, with the token OpenCode stores | |
| **OpenAI** with a Codex login ("Codex browser" or "Codex device code") | `chatgpt.com/backend-api/wham/usage`, with the token OpenCode stores and refreshes | |
| **OpenAI** with "Sign in with ChatGPT" | The **Codex app/CLI login** on this computer (`~/.codex/auth.json`, or the macOS Keychain), sent to the same endpoint | OpenAI has no usage endpoint for "Sign in with ChatGPT" tokens ([openai/codex#54219](https://github.com/openai/codex/issues/54219)), so the plugin uses the login Codex saved instead and [keeps it renewed](#codex-login-renewal). OpenCode keeps using your Sign in with ChatGPT login for models. The sidebar shows "via Codex app login". Without a Codex login, it explains how to add one (`codex login`). |
| **OpenCode Go** | OpenCode's own usage API (`rolling` is the 5-hour limit) | Listed when your OpenCode account is connected. |
| API keys (OpenRouter, Anthropic/OpenAI keys, …) and other providers | Not applicable | Listed so you can see they're connected. Expanding one explains that API keys are billed per request and have no 5-hour or weekly limits. |

The Claude and ChatGPT endpoints are the ones their own apps use. They aren't public APIs, so the plugin parses them defensively: if a format changes, it says it couldn't read the usage instead of showing wrong numbers.

## Install

```sh
opencode plugin add @anup2k13/opencode-usage-limits@latest
```

To pick it alongside the other plugins in this repository, run `npx @anup2k13/opencode-plugins`.

The plugin has a server part (which holds credentials) and a TUI part (the sidebar), so it goes in **`opencode.json`**, not `cli.json`. OpenCode loads the TUI part automatically. To edit the config yourself, or to run from a local checkout:

```jsonc
// ~/.config/opencode/opencode.json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "@anup2k13/opencode-usage-limits@latest"
    // or a local checkout: "/path/to/opencode-plugins/opencode-usage-limits"
  ]
}
```

The sidebar appears inside a session when the terminal is wide enough. If you hid it, set `"session": { "sidebar": "auto" }` in `cli.json`.

## Use

- **Click** **Usage limits** in the sidebar to expand or collapse the entire section, then click **Monthly API** or any provider.
- **`/limits`** (or <kbd>ctrl+p</kbd> → "Usage limits") opens a picker to expand or collapse the top-level section, Monthly API cost, or any provider from the keyboard.
- **`/limits-history`** (alias `/usage-history`, optional `YYYY-MM` or provider filter) opens the persistent monthly API cost history table.
- **`/limits-refresh`** re-checks the monthly API total and any expanded providers now.
- **Usage limits: collapse all** collapses the entire section, Monthly API, and all providers.
- **Ask OpenCode in chat** about current or past monthly API spend; OpenCode uses the `usage_monthly_history` tool to query the SQLite history database.

Every connected provider is checked when OpenCode starts and then **every 5 minutes**, expanded or not, so expanding one shows current numbers right away. Countdowns tick every 30 seconds.

- **Several windows share requests.** The server reuses answers under a minute old, so several OpenCode windows still cost about one request per provider.
- **"Slow down" answers are respected.** If a provider answers that way (HTTP 429), the plugin waits as long as it asks, at least 30 seconds and doubling up to 5 minutes. The last numbers stay on screen meanwhile.
- **Blips don't wipe the numbers.** A network error also keeps the last numbers, for up to 15 minutes. "Updated … ago" shows how old they are.

Expanded/collapsed state is kept in memory only, so every provider is collapsed again the next time OpenCode opens.

## Codex login renewal

Codex logins last about 10 days, and Codex renews its login itself when you use it. If you don't use Codex, the plugin renews the login for it, the same way Codex would (see `codex-rs/login/src/auth/manager.rs`):

- **When:** 8 days after the last renewal, when the token is within 5 minutes of expiring, or once if ChatGPT rejects it.
- **How:** the same request to `auth.openai.com/oauth/token`, with the OAuth client that issued the login.
- **Safe alongside Codex:**
  - No lock is held during the network request.
  - Before writing, the plugin takes Codex's own file locks (`auth.lock`, then `auth.json.lock`) and re-reads `auth.json`.
  - It writes only if the login is still the one it started from. If Codex renewed it meanwhile, Codex's newer login wins.
- **Same file format:** a private (0600) temp file is renamed over `auth.json`, pretty-printed like Codex writes it, and every other field is kept.
- **Only `auth.json` logins are renewed.** Logins Codex keeps in the macOS Keychain are only read.
- **A login that's truly ended** (refresh token expired or revoked) is reported with a hint to run `codex login`.

Turn this off with `"codexRenew": false`.

## Privacy

- Tokens stay in the server part. The TUI only receives percentages, reset times, the plan name and status messages.
- Each token is sent only to the company that issued it:
  - Claude tokens go to `api.anthropic.com`.
  - ChatGPT and Codex tokens go to `chatgpt.com`.
  - Codex renewals go to `auth.openai.com`.
- Claude Code's login is only read. It is never renewed or rewritten.
- OpenCode stores each meter's initial and highest percentage, timestamp, reset time, tracking mode and any detected early reset across restarts. The TUI downloads the public price catalog without sending model IDs, session data or credentials. Price calculations use aggregate statistics from OpenCode.

## Options

```jsonc
{
  "plugins": [
    {
      "package": "@anup2k13/opencode-usage-limits@latest",
      "options": {
        // If agy isn't on PATH or in ~/.local/bin, use the same path as antigravity-login
        "antigravityBinary": "/absolute/path/to/agy",
        // Antigravity CLI app data directory for reading subagent/session transcripts (default ~/.gemini/antigravity-cli)
        "antigravityDataDir": "/custom/path/antigravity-cli",
        // Where Claude Code keeps its login, if not the default
        // (macOS Keychain, then $CLAUDE_CONFIG_DIR/.credentials.json or ~/.claude/.credentials.json)
        "claudeCredentialsFile": "/custom/path/.credentials.json",
        // Use the Codex app's login for ChatGPT limits (default true)
        "codexApp": true,
        // Keep that login renewed so it never expires (default true)
        "codexRenew": true,
        // Codex's folder, if not $CODEX_HOME or ~/.codex
        "codexHome": "/custom/.codex",
        // Custom SQLite file path for persistent monthly API usage history
        "historyDbPath": "/custom/path/usage-limits-history.sqlite"
      }
    }
  ]
}
```

## Troubleshooting

- **"The plugin's server part isn't running"**: the plugin is in `cli.json` only. Move it to `plugins` in `opencode.json`.
- **Claude: "Couldn't find Claude Code's login"**: run `claude auth login` in a terminal.
- **Claude: "The Claude login has expired"**: use a Claude Agent model once, or run any `claude` command. Claude Code renews its own token.
- **OpenAI: "The Codex app's sign-in has ended"**: the login can't be renewed any more (for example, you signed out of Codex or changed your password). Run `codex login`.
- **OpenAI: "The Codex app's login has expired"**: only happens with `"codexRenew": false` or a Keychain-stored login. Use Codex once, or run `codex login`.
- **OpenAI: no Codex login found on Windows**: Codex keeps its login in an encrypted store there. Set `cli_auth_credentials_store = "file"` in `~/.codex/config.toml` and run `codex login` again.

## Development

```sh
bun install
bun test
bunx tsc --noEmit
```

Without a standalone Bun, use OpenCode's: `BUN_BE_BUN=1 opencode test`.
