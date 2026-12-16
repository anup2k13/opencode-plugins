# Security policy

## Supported versions

Only the latest published version of each package receives fixes. OpenCode updates `@latest` plugins automatically, or run `opencode plugin update`.

## Reporting a vulnerability

Please report security problems privately through [GitHub's vulnerability reporting](https://github.com/anup2k13/opencode-plugins/security/advisories/new), not as a public issue. Include the plugin, its version, and steps to reproduce.

You'll get a reply as soon as possible. Once a fix is released, the advisory is published with credit to you unless you'd rather stay anonymous.

## Verifying releases

New versions are published from this repository by GitHub Actions with [npm provenance](https://docs.npmjs.com/generating-provenance-statements). Versions released before December 2026 were published by hand and have no provenance. Run `npm audit signatures` in a project that depends on them to check that each package was built from this repository.
