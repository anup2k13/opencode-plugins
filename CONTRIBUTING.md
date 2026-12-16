# Contributing

Thanks for helping. Bug reports and feature ideas go in [issues](https://github.com/anup2k13/opencode-plugins/issues/new/choose). Report security problems privately as described in [SECURITY.md](./SECURITY.md).

## Development

Each plugin folder is a separate package with its own tests:

```sh
cd antigravity-login        # or opencode-tui-voice-input, opencode-usage-limits, opencode-copilot-fusion
bun install --frozen-lockfile
bun test
bun run typecheck
```

Without a standalone Bun, use OpenCode's: `BUN_BE_BUN=1 opencode test`. The installer in `opencode-plugins/` needs only Node: `npm test`.

To try a local change in OpenCode, point the `plugins` entry at the plugin folder's absolute path instead of the npm package.

## Pull requests

`main` is protected: every change goes through a pull request, and the **CI passed** check must succeed before it can merge. CI runs the tests and type checks of every plugin on the Bun version inside OpenCode, the installer's tests on Node 20, 22 and 24, and checks that each npm package contains only its `files`. PRs are squash-merged, so the PR title becomes the commit message.

## Releasing

Each package is versioned and published on its own under the `@anup2k13` npm scope.

1. In your PR, bump `version` in the plugin's `package.json` (patch for fixes, minor for features).
2. Merge it. The [Release workflow](./.github/workflows/release.yml) runs the package's tests, publishes it to npm with provenance, tags the commit `<folder>-v<version>` (for example `antigravity-login-v0.3.1`) and creates a [GitHub release](https://github.com/anup2k13/opencode-plugins/releases) listing the commits that touched the folder.
3. Users on `@latest` receive the update within 24 hours.

Publishing uses npm trusted publishing, so there are no npm tokens in the repository and no 2FA prompt. If a run fails, fix the cause and re-run it from the Actions tab: packages and releases that already exist are skipped.

When you add a plugin, add it to `PLUGINS` in [`opencode-plugins/src/cli.mjs`](./opencode-plugins/src/cli.mjs) and bump the installer's version. Its tests check that every entry matches a package in this repository. A brand-new package must be published once by hand (`npm publish` in its folder) and then connected to the workflow with `npm trust github <package> --file release.yml --repository anup2k13/opencode-plugins --environment npm --allow-publish`, and added to the CI matrix and Dependabot config.
