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

## Development

Each plugin folder is a separate package with its own tests:

```sh
cd antigravity-login        # or opencode-tui-voice-input, opencode-usage-limits, opencode-copilot-fusion
bun install --frozen-lockfile
bun test
bunx tsc --noEmit
```

Without a standalone Bun, use OpenCode's: `BUN_BE_BUN=1 opencode test`. The installer in `opencode-plugins/` needs only Node: `npm test`.

To try a local change in OpenCode, point the `plugins` entry at the plugin folder's absolute path instead of the npm package.

## Releasing

Each package is versioned and published on its own under the `@anup2k13` npm scope.

1. Bump `version` in the plugin's `package.json` (patch for fixes, minor for features).
2. Run its tests, then check the contents with `npm pack --dry-run`. Only `src`, `README.md`, `LICENSE` and `package.json` should be listed.
3. Run `npm publish` in that folder and approve the 2FA prompt. A new package can take a few minutes to become installable.
4. Commit and push. Users on `@latest` receive the update within 24 hours.

When you add a plugin, add it to `PLUGINS` in [`opencode-plugins/src/cli.mjs`](./opencode-plugins/src/cli.mjs) and publish a new installer version. Its tests check that every entry matches a package in this repository.
