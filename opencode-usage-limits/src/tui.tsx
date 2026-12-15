/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createMemo, createSignal, For, Match, Show, Switch, type Accessor } from "solid-js"
import { ago, bar, percent, resetLabel, severity } from "./format.ts"
import { parseGoLimits } from "./providers/opencode-go.ts"
import { UsageLimits } from "./rpc.ts"
import { WINDOW_KEYS, WINDOW_LABEL, type UsageReport, type UsageWindow, type WindowKey } from "./types.ts"

type Context = Plugin.Context
type Integration = NonNullable<ReturnType<Context["data"]["location"]["integration"]["list"]>>[number]

interface Provider {
  readonly id: string
  readonly name: string
  /** Likely to have 5-hour/weekly limits; listed first. */
  readonly metered: boolean
}

interface Entry {
  report?: UsageReport
  loading: boolean
  /** The check itself failed (e.g. the server part isn't running). */
  failure?: string
}

/** Every connected provider is re-checked this often, expanded or not. */
const POLL_MS = 5 * 60_000
/** The "resets in …" countdowns tick this often. */
const CLOCK_MS = 30_000

function metered(integration: Integration): boolean {
  if (integration.id === "claude-agent" || integration.id === "opencode") return true
  if (integration.id === "anthropic" || integration.id === "openai") {
    return integration.connections.some((connection) => connection.type === "credential" && connection.method === "oauth")
  }
  return false
}

export default Plugin.define({
  id: "opencode-usage-limits.tui",
  setup(context) {
    const location = () => context.location ?? context.data.location.default()
    const rpc = context.client.rpc(UsageLimits)

    // Kept in memory only: every provider starts collapsed each time OpenCode opens.
    const [state, update] = context.storage.memory("sidebar", {
      initial: { expanded: {} as Record<string, boolean>, entries: {} as Record<string, Entry> },
    })
    const [now, setNow] = createSignal(Date.now())

    const providers = createMemo<Provider[]>(() =>
      (context.data.location.integration.list(location()) ?? [])
        .filter((integration) => integration.connections.length > 0)
        .map((integration) => ({ id: integration.id as string, name: integration.name, metered: metered(integration) }))
        .sort((a, b) => Number(b.metered) - Number(a.metered) || a.name.localeCompare(b.name)),
    )
    const syncProviders = () => context.data.location.integration.sync(location()).catch(() => {})

    const setEntry = (id: string, patch: Partial<Entry>) =>
      update((draft) => {
        draft.entries[id] = { ...(draft.entries[id] ?? { loading: false }), ...patch }
      })

    // Per plugin generation (not in the store), so a reload mid-request can't leave a provider stuck.
    const checking = new Set<string>()

    async function check(id: string, refresh = false) {
      if (checking.has(id)) return
      checking.add(id)
      setEntry(id, { loading: true })
      try {
        const report =
          id === "opencode"
            ? parseGoLimits((await context.client.experimental.usage.limits({ location: location() }, { signal: AbortSignal.timeout(20_000) })).data)
            : ((await rpc.usage({ integrationID: id, refresh }, { location: location(), signal: AbortSignal.timeout(20_000) })) as UsageReport)
        setEntry(id, { loading: false, report, failure: undefined })
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        const missingServer = /rpc\.(unavailable|method_not_found)|not registered|unavailable/i.test(text)
        // A one-off failure keeps the numbers already on screen; the next poll retries.
        const keep = !missingServer && !!state.entries[id]?.report
        setEntry(id, {
          loading: false,
          failure: keep
            ? undefined
            : missingServer
              ? "The plugin's server part isn't running. Add the plugin to `plugins` in opencode.json (not cli.json)."
              : `Couldn't check usage: ${text}`,
        })
      } finally {
        checking.delete(id)
      }
    }

    function setExpanded(id: string, open: boolean) {
      update((draft) => {
        draft.expanded[id] = open
      })
      // Normally the numbers are already there from the background poll.
      const entry = state.entries[id]
      if (open && (!entry?.report || entry.failure)) void check(id)
    }
    const toggle = (id: string) => setExpanded(id, state.expanded[id] !== true)

    // Every connected provider is kept up to date in the background, expanded or not.
    // The server answers repeat asks from its short cache and backs off if a provider objects.
    const pollAll = () => {
      setNow(Date.now())
      for (const provider of providers()) void check(provider.id)
    }
    void syncProviders().then(pollAll)
    const timer = setInterval(pollAll, POLL_MS)
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS)

    // -------------------------------------------------------------------
    // Sidebar
    // -------------------------------------------------------------------
    function WindowRow(props: { key: WindowKey; window: UsageWindow | undefined }) {
      const color = () => {
        const level = props.window ? severity(props.window.usedPercent) : "normal"
        const t = context.theme.text
        return props.window?.limited || level === "critical" ? t.feedback.error.base : level === "warning" ? t.feedback.warning.base : t.feedback.success.base
      }
      const label = WINDOW_LABEL[props.key].padEnd(7)
      return (
        <Show
          when={props.window}
          fallback={
            <box flexDirection="row">
              <text fg={context.theme.text.muted}>{label}</text>
              <text fg={context.theme.text.faint}>not reported</text>
            </box>
          }
        >
          {(window: Accessor<UsageWindow>) => (
            <box flexDirection="column">
              <box flexDirection="row">
                <text fg={context.theme.text.muted}>{label}</text>
                <text fg={color()}>{bar(window().usedPercent)}</text>
                <text fg={color()}>{` ${percent(window().usedPercent).padStart(4)} used`}</text>
              </box>
              <text fg={window().limited ? context.theme.text.feedback.error.base : context.theme.text.faint}>
                {`${" ".repeat(7)}${window().limited ? "limit reached · " : ""}${resetLabel(window().resetsAt, now())}`}
              </text>
            </box>
          )}
        </Show>
      )
    }

    function ProviderSection(props: { provider: Provider }) {
      const open = () => state.expanded[props.provider.id] === true
      const entry = () => state.entries[props.provider.id]
      const report = () => entry()?.report
      return (
        <box flexDirection="column">
          <box
            flexDirection="row"
            onMouseUp={(event) => {
              if (event.button !== 0) return
              event.stopPropagation()
              toggle(props.provider.id)
            }}
          >
            <text fg={context.theme.text.muted} selectable={false}>
              {open() ? "▼ " : "▶ "}
            </text>
            <text fg={context.theme.text.base} selectable={false} wrapMode="none">
              {props.provider.name}
            </text>
          </box>
          <Show when={open()}>
            <box flexDirection="column" paddingLeft={2}>
              <Switch>
                <Match when={entry()?.failure}>
                  {(failure: Accessor<string>) => (
                    <text fg={context.theme.text.feedback.error.base} wrapMode="word">
                      {failure()}
                    </text>
                  )}
                </Match>
                <Match when={!report()}>
                  <text fg={context.theme.text.faint}>Checking…</text>
                </Match>
                <Match when={report()?.status !== "ok"}>
                  <text fg={report()?.status === "error" ? context.theme.text.feedback.warning.base : context.theme.text.muted} wrapMode="word">
                    {report()?.message}
                  </text>
                </Match>
                <Match when={report()}>
                  {(ok: Accessor<UsageReport>) => (
                    <box flexDirection="column">
                      <For each={WINDOW_KEYS}>{(key) => <WindowRow key={key} window={ok().windows.find((window) => window.key === key)} />}</For>
                      <text fg={context.theme.text.faint} wrapMode="word">
                        {[ok().plan, ok().via ? `via ${ok().via}` : undefined, `updated ${ago(ok().checkedAt, now())}`].filter(Boolean).join(" · ")}
                      </text>
                    </box>
                  )}
                </Match>
              </Switch>
            </box>
          </Show>
        </box>
      )
    }

    function UsageSidebar() {
      return (
        <Show when={providers().length > 0}>
          <box flexDirection="column">
            <text fg={context.theme.text.base}>
              <b>Usage limits</b>
            </text>
            <For each={providers()}>{(provider) => <ProviderSection provider={provider} />}</For>
          </box>
        </Show>
      )
    }

    const removeSlot = context.ui.slot({ append: "sidebar.content", render: () => <UsageSidebar /> })

    // -------------------------------------------------------------------
    // Commands (the sidebar can't take keyboard focus, so these cover it)
    // -------------------------------------------------------------------
    async function chooseProvider() {
      await syncProviders()
      const list = providers()
      if (list.length === 0) {
        context.ui.toast.show({ message: "No connected providers. Connect one with /connect.", variant: "info" })
        return
      }
      const picked = await context.ui.dialog.select<string>({
        title: "Usage limits: expand or collapse",
        placeholder: "Search providers…",
        options: list.map((provider) => ({
          title: `${state.expanded[provider.id] ? "▼" : "▶"} ${provider.name}`,
          value: provider.id,
          description: state.expanded[provider.id] ? "shown in the sidebar · enter to collapse" : "enter to show its 5-hour and weekly limits",
          category: provider.metered ? "Subscription plans" : "Other providers",
        })),
      })
      if (picked !== undefined) toggle(picked)
    }

    context.keymap.layer(() => ({
      commands: [
        {
          id: "usage-limits.toggle",
          title: "Usage limits: expand or collapse a provider",
          description: "Show a provider's 5-hour and weekly limits in the sidebar",
          group: "Usage limits",
          palette: true,
          slash: { name: "limits" },
          run: () => {
            void chooseProvider()
          },
        },
        {
          id: "usage-limits.refresh",
          title: "Usage limits: refresh",
          group: "Usage limits",
          palette: true,
          slash: { name: "limits-refresh" },
          run: () => {
            const open = providers().filter((provider) => state.expanded[provider.id])
            if (open.length === 0) {
              context.ui.toast.show({ message: "Expand a provider first (click it in the sidebar, or /limits).", variant: "info" })
              return
            }
            for (const provider of open) void check(provider.id, true)
          },
        },
        {
          id: "usage-limits.collapse",
          title: "Usage limits: collapse all",
          group: "Usage limits",
          palette: true,
          run: () => {
            update((draft) => {
              draft.expanded = {}
            })
          },
        },
      ],
    }))

    return () => {
      clearInterval(timer)
      clearInterval(clock)
      removeSlot()
    }
  },
})
