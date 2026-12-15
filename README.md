# opencode-plugins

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
```

See [the installer](./opencode-plugins) for every option.

## Plugins

- [antigravity-login](./antigravity-login) (`@anup2k13/antigravity-login`): run and resume Antigravity CLI conversations from OpenCode’s model picker using your own Google login. [How this ACP integration complies with Google’s terms](./antigravity-login/README.md#google-antigravity-terms-of-service).
- [opencode-tui-voice-input](./opencode-tui-voice-input) (`@anup2k13/opencode-tui-voice-input`): private, offline voice input for the OpenCode TUI (macOS, Windows, Linux). Press a shortcut, speak, and the transcript lands in your prompt. Speech is recognised by a local model; audio never leaves your machine.
- [opencode-usage-limits](./opencode-usage-limits) (`@anup2k13/opencode-usage-limits`): 5-hour and weekly usage limits for Antigravity CLI, Claude, ChatGPT and OpenCode Go, with estimated API values where token counts are available.
