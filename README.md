# opencode-plugins

[![CI](https://github.com/anup2k13/opencode-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/anup2k13/opencode-plugins/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@anup2k13/opencode-plugins?label=installer)](https://www.npmjs.com/package/@anup2k13/opencode-plugins)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

A collection of OpenCode plugins.

## Install

Pick the plugins you want and install them with one command (needs Node 18+ and OpenCode 2.5.0+):

```sh
npx @anup2k13/opencode-plugins          # choose interactively
npx @anup2k13/opencode-plugins --all    # install all of them
```

Or install a single plugin with OpenCode itself:

```sh
opencode plugin add @anup2k13/antigravity-login@latest
opencode plugin add @anup2k13/opencode-tui-voice-input@latest
opencode plugin add @anup2k13/opencode-usage-limits@latest
opencode plugin add @anup2k13/opencode-copilot-fusion@latest
```

See [the installer](./opencode-plugins) for every option.

## Plugins

- [antigravity-login](./antigravity-login) (`@anup2k13/antigravity-login`): run and resume Antigravity CLI conversations from OpenCode’s model picker using your own Google login. [How this ACP integration complies with Google’s terms](./antigravity-login/README.md#google-antigravity-terms-of-service).
- [opencode-tui-voice-input](./opencode-tui-voice-input) (`@anup2k13/opencode-tui-voice-input`): private, offline voice input for the OpenCode TUI (macOS, Windows, Linux). Press a shortcut, speak, and the transcript lands in your prompt. Speech is recognised by a local model; audio never leaves your machine.
- [opencode-usage-limits](./opencode-usage-limits) (`@anup2k13/opencode-usage-limits`): 5-hour and weekly usage limits for Antigravity, Claude, ChatGPT and OpenCode Go, with estimated API values where token counts are available.
- [opencode-copilot-fusion](./opencode-copilot-fusion) (`@anup2k13/opencode-copilot-fusion`): GitHub Copilot Fusion model routing for OpenCode with Single, Cascade and Critique execution patterns across your Copilot models.

## Update or remove

OpenCode checks `@latest` plugins for updates on startup and every 24 hours. To update now, run `opencode plugin update`. To remove one, run `opencode plugin remove <package>@latest`, for example `opencode plugin remove @anup2k13/opencode-usage-limits@latest`. `opencode plugin list` shows what's installed.

## Development and releases

See [CONTRIBUTING.md](./CONTRIBUTING.md) for running the tests, opening pull requests and how releases are published. Every version is listed under [Releases](https://github.com/anup2k13/opencode-plugins/releases). Security problems: see [SECURITY.md](./SECURITY.md).

## License

[MIT](./LICENSE)
