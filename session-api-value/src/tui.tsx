/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createMemo, createResource, createSignal, Show } from "solid-js"
import { catalog, dollars, estimate, tokenCount, type Catalog, type Usage } from "../../opencode-usage-limits/src/pricing.ts"

export default Plugin.define({
  id: "session-api-value",
  setup(context) {
    const location = () => context.location ?? context.data.location.default()
    const messages = context.data.session.message
    const [prices, setPrices] = createSignal<Catalog>()
    const refresh = () => void catalog().then(setPrices)
    refresh()
    const timer = setInterval(refresh, 60_000)
    void context.data.location.model.sync(location()).catch(() => {})

    function collect(list: ReturnType<typeof messages.list>, rows = new Map<string, Usage>()) {
      for (const message of list) {
        if (message.type !== "assistant" && !(message.type === "compaction" && message.status === "completed")) continue
        if (message.model && message.tokens) rows.set(message.id, { model: message.model, tokens: message.tokens })
      }
      return rows
    }

    function SessionValue(props: { sessionID: string }) {
      // The TUI can hold only the newest page. Keep just the usage fields from
      // the initial history, then overlay live messages by ID to avoid duplicates.
      const [history] = createResource(() => props.sessionID, async (sessionID) => {
        try {
          const data = await context.client.experimental.session.export(
            { sessionID, sanitize: true }, { signal: AbortSignal.timeout(20_000) },
          )
          return { sessionID, rows: collect(data.messages) }
        } catch {
          return undefined
        }
      })
      const total = createMemo(() => {
        const saved = history()
        const rows = collect(messages.list(props.sessionID), new Map(saved?.sessionID === props.sessionID ? saved.rows : []))
        const result = estimate(rows.values(), prices() ?? {}, context.data.location.model.list(location()) ?? [])
        if (!saved) result.missing++
        let tokens = 0
        for (const row of rows.values()) tokens += tokenCount(row.tokens)
        return { ...result, tokens }
      })
      return (
        <box flexDirection="column">
          <text fg={context.theme.text.base}><b>Session API value</b></text>
          <text fg={context.theme.text.muted}>{history.loading || !prices() ? "Calculating…" : dollars(total())}</text>
          <Show when={!history.loading && total().tokens > 0}>
            <text fg={context.theme.text.muted}>{`${total().tokens.toLocaleString("en-US")} tokens recorded`}</text>
          </Show>
          <Show when={!history.loading && prices() && total().missing > 0}>
            <text fg={context.theme.text.faint}>Some usage unavailable</text>
          </Show>
        </box>
      )
    }
    const remove = context.ui.slot({
      append: "sidebar.content",
      render: (props) => <SessionValue sessionID={props.sessionID} />,
    })
    return () => {
      clearInterval(timer)
      remove()
    }
  },
})
