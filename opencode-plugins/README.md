# @anup2k13/opencode-plugins

Install any of anup2k13's [OpenCode](https://opencode.ai) plugins with one command.

```sh
npx @anup2k13/opencode-plugins
```

Pick plugins with the arrow keys and space, then press enter. Each choice is added to your global OpenCode config with `opencode plugin add`. Terminal-only plugins go to `cli.json` and the rest to `opencode.json`. Plugins follow `@latest`, so OpenCode keeps them updated.

![opencode-plugins installer demo](https://raw.githubusercontent.com/anup2k13/opencode-plugins/main/demos/opencode-plugins.gif)

| Plugin | Package | What it does |
|---|---|---|
| Antigravity login | [`@anup2k13/antigravity-login`](https://www.npmjs.com/package/@anup2k13/antigravity-login) | Google Antigravity models in OpenCode's model picker, with your own Google sign-in and OpenCode's permission prompts. |
| Voice input | [`@anup2k13/opencode-tui-voice-input`](https://www.npmjs.com/package/@anup2k13/opencode-tui-voice-input) | Private, offline voice input for the OpenCode TUI. |
| Usage limits | [`@anup2k13/opencode-usage-limits`](https://www.npmjs.com/package/@anup2k13/opencode-usage-limits) | 5-hour and weekly usage limits for Antigravity, Claude, ChatGPT and OpenCode Go in the sidebar. |
| Copilot Fusion | [`@anup2k13/opencode-copilot-fusion`](https://www.npmjs.com/package/@anup2k13/opencode-copilot-fusion) | Per-prompt GitHub Copilot model routing with Single, Cascade and Critique patterns. |

## Options

```sh
npx @anup2k13/opencode-plugins --all                          # everything, no questions
npx @anup2k13/opencode-plugins antigravity-login usage-limits # just these
npx @anup2k13/opencode-plugins --list                         # show the plugins
npx @anup2k13/opencode-plugins --all --dry-run                # print the commands only
npx @anup2k13/opencode-plugins --all --pin                    # don't follow @latest
```

`bunx` and `pnpm dlx` work too. Requires Node 18+ and OpenCode 2.5.0+ on your `PATH` (Antigravity login needs 2.5.1+; Copilot Fusion needs 2.4.0+).

## Install one plugin without this tool

```sh
opencode plugin add @anup2k13/antigravity-login@latest
opencode plugin add @anup2k13/opencode-tui-voice-input@latest
opencode plugin add @anup2k13/opencode-usage-limits@latest
opencode plugin add @anup2k13/opencode-copilot-fusion@latest
```

Remove one with `opencode plugin remove <package>@latest`, and list them with `opencode plugin list`.
