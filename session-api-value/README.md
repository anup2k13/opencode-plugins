# session-api-value

Shows the estimated USD value of the open session in the OpenCode 2.5+ terminal sidebar. The total follows model changes and updates as OpenCode reports token counts. Each session, including a subagent session, has its own total.

## Install

Keep this folder alongside `opencode-usage-limits` in the repository: the two plugins share `src/pricing.ts`. Add the absolute directory path to `plugins` in `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["/absolute/path/to/opencode-plugins/session-api-value"]
}
```

For five-hour and weekly values, enable [opencode-usage-limits](../opencode-usage-limits) in `opencode.json` as well. It can run independently.

## Calculation

The plugin reads the session's sanitized history once when the sidebar opens and merges live usage by message ID. It prices assistant and compaction requests separately, including reasoning, cache reads/writes and published context tiers. It uses the current [models.dev](https://models.dev/api.json) catalog, cached for six hours, and falls back to OpenCode's configured rates. No session data goes to models.dev.

The result is a list-price estimate, not a bill. `partial` means the history or some prices were unavailable; `n/a` means no subtotal could be priced. Short model aliases use the current model metadata, which can change over time.
