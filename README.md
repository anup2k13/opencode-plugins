# opencode-plugins

[![CI](https://github.com/anup2k13/opencode-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/anup2k13/opencode-plugins/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@anup2k13/opencode-plugins?label=installer)](https://www.npmjs.com/package/@anup2k13/opencode-plugins)
[![OpenCode Market: Verified](https://img.shields.io/badge/OpenCode%20Market-4%20verified-2ea44f)](https://awesome-market.github.io/awesome-opencode-market/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

OpenCode v2 plugins for Google Antigravity, offline TUI voice input, subscription usage limits with monthly API history, and GitHub Copilot Fusion routing — all published on npm and verified on [Awesome OpenCode Market](https://awesome-market.github.io/awesome-opencode-market/).

| Plugin | Version | OpenCode Market | Highlights |
| --- | --- | --- | --- |
| [**antigravity-login**](./antigravity-login) | [![npm](https://img.shields.io/npm/v/@anup2k13/antigravity-login)](https://www.npmjs.com/package/@anup2k13/antigravity-login) | [Verified](https://awesome-market.github.io/awesome-opencode-market/p/anup2k13/opencode-plugins.html) | Google Antigravity models in `/models` via official `agy acp` (ToS-compliant) |
| [**opencode-tui-voice-input**](./opencode-tui-voice-input) | [![npm](https://img.shields.io/npm/v/@anup2k13/opencode-tui-voice-input)](https://www.npmjs.com/package/@anup2k13/opencode-tui-voice-input) | [Verified](https://awesome-market.github.io/awesome-opencode-market/p/%40anup2k13/opencode-tui-voice-input.html) | Private offline TUI dictation + experimental `"Hey OpenCode"` voice control |
| [**opencode-usage-limits**](./opencode-usage-limits) | [![npm](https://img.shields.io/npm/v/@anup2k13/opencode-usage-limits)](https://www.npmjs.com/package/@anup2k13/opencode-usage-limits) | [Verified](https://awesome-market.github.io/awesome-opencode-market/p/%40anup2k13/opencode-usage-limits.html) | 5-hour & weekly provider quotas + persistent SQLite monthly API cost history |
| [**opencode-copilot-fusion**](./opencode-copilot-fusion) | [![npm](https://img.shields.io/npm/v/@anup2k13/opencode-copilot-fusion)](https://www.npmjs.com/package/@anup2k13/opencode-copilot-fusion) | [Verified](https://awesome-market.github.io/awesome-opencode-market/p/%40anup2k13/opencode-copilot-fusion.html) | GitHub Copilot Fusion routing with Single, Cascade, and Critique patterns |

## Install

Pick the plugins you want and install them with one command (needs Node 18+ and OpenCode 2.5.0+):

```sh
npx @anup2k13/opencode-plugins          # choose interactively
npx @anup2k13/opencode-plugins --all    # install all of them
```

![opencode-plugins interactive installer demo](./demos/opencode-plugins.gif)

Or install a single plugin with OpenCode itself:

```sh
opencode plugin add @anup2k13/antigravity-login@latest
opencode plugin add @anup2k13/opencode-tui-voice-input@latest
opencode plugin add @anup2k13/opencode-usage-limits@latest
opencode plugin add @anup2k13/opencode-copilot-fusion@latest
```

See [the installer](./opencode-plugins) for every option.

## Plugins

### [antigravity-login](./antigravity-login) (`@anup2k13/antigravity-login`)

Run and resume Google Antigravity conversations straight from OpenCode's `/models` picker using your own Google login. Powered by Antigravity's official `agy acp` / `agy models` integration — newly launched models (including Gemini Helium) show up after `/reload`, with streaming replies, thinking output, token/context reporting, and OpenCode's own permission prompts. [How this ACP integration complies with Google's terms](./antigravity-login/README.md#google-antigravity-terms-of-service) · [OpenCode Market listing](https://awesome-market.github.io/awesome-opencode-market/p/anup2k13/opencode-plugins.html).

![Antigravity login demo in OpenCode](./demos/antigravity-login.gif)

### [opencode-tui-voice-input](./opencode-tui-voice-input) (`@anup2k13/opencode-tui-voice-input`)

Private, offline voice input for the OpenCode TUI on macOS, Windows, and Linux — no ffmpeg, Python, or compiler required. Press a shortcut, speak, and a clean transcript lands in your prompt using local `sherpa-onnx` speech models (default: NVIDIA Parakeet TDT 0.6B v3 across 25 languages; audio never leaves your machine). Includes offline speech cleanup, optional AI cleanup, and experimental **Sayso** hands-free `"Hey OpenCode"` voice control (`/voice-control`). [Docs](./opencode-tui-voice-input/README.md) · [OpenCode Market listing](https://awesome-market.github.io/awesome-opencode-market/p/%40anup2k13/opencode-tui-voice-input.html).

![Voice input demo in OpenCode](./demos/voice-input.gif)

### [opencode-usage-limits](./opencode-usage-limits) (`@anup2k13/opencode-usage-limits`)

Live 5-hour and weekly usage limits for Antigravity, Claude, ChatGPT/Codex, and OpenCode Go right in the OpenCode sidebar, with public-API dollar value estimates where token counts are available. Includes a collapsible **Monthly API** tracker backed by persistent SQLite history (`/limits-history` and the `usage_monthly_history` chat tool) that survives session deletion and month rollovers. [Docs](./opencode-usage-limits/README.md) · [OpenCode Market listing](https://awesome-market.github.io/awesome-opencode-market/p/%40anup2k13/opencode-usage-limits.html).

![Usage limits demo in OpenCode](./demos/usage-limits.gif)

### [opencode-copilot-fusion](./opencode-copilot-fusion) (`@anup2k13/opencode-copilot-fusion`)

GitHub Copilot Fusion model routing for OpenCode with **Standard**, **High**, and **Max** effort tiers and **Single**, **Cascade**, and **Critique** execution patterns across the models in your GitHub Copilot subscription — with optional anchor models and full per-step model visibility. [Docs](./opencode-copilot-fusion/README.md) · [OpenCode Market listing](https://awesome-market.github.io/awesome-opencode-market/p/%40anup2k13/opencode-copilot-fusion.html).

![Copilot Fusion demo in OpenCode](./demos/copilot-fusion.gif)

## Update or remove

OpenCode checks `@latest` plugins for updates on startup and every 24 hours. To update now, run `opencode plugin update`. To remove one, run `opencode plugin remove <package>@latest`, for example `opencode plugin remove @anup2k13/opencode-usage-limits@latest`. `opencode plugin list` shows what's installed.

## Development and releases

See [CONTRIBUTING.md](./CONTRIBUTING.md) for running the tests, opening pull requests and how releases are published. Every version is listed under [Releases](https://github.com/anup2k13/opencode-plugins/releases). Security problems: see [SECURITY.md](./SECURITY.md).

## License

[MIT](./LICENSE)
