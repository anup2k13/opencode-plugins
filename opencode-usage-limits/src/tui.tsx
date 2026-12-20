/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createMemo, createResource, createSignal, For, Match, Show, Switch, type Accessor } from "solid-js"
import { ago, bar, percent, resetLabel, severity } from "./format.ts"
import {
  buildMonthlySnapshot,
  formatMonthDetail,
  formatTokens,
  formatUsd,
  mergeAntigravityStats,
  monthKey,
  monthLabel,
  monthRange,
  parseMonthKey,
  previousMonths,
  shortMonthLabel,
  type MonthlyProviderEntry,
  type MonthlyRecord,
  type StatsLike,
} from "./monthly.ts"
import { catalog, estimate, inQuotaGroup, tokenCount } from "./pricing.ts"
import { parseGoLimits } from "./providers/opencode-go.ts"
import { UsageLimits } from "./rpc.ts"
import { WINDOW_KEYS, WINDOW_LABEL, type UsageReport, type UsageWindow, type WindowKey } from "./types.ts"
import { baseline, claudeReset, windowStart, windowValue, type Baseline } from "./windows.ts"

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

interface MonthlyHistoryResponse {
  readonly months: MonthlyRecord[]
  readonly closedMonths: string[]
  readonly unmigratedClosedMonths?: string[]
  readonly dbPath: string
}

interface AntigravityTranscriptStatsLike extends StatsLike {
  readonly available?: boolean
}

/** Every connected provider is re-checked this often, expanded or not. */
const POLL_MS = 5 * 60_000
/** The "resets in …" countdowns tick this often. */
const CLOCK_MS = 30_000
/** Debounce delay for refreshing monthly cost after a session finishes or is deleted. */
const SESSION_SYNC_DEBOUNCE_MS = 4_000
/** How many prior calendar months to backfill into the history DB on first load. */
const BACKFILL_MONTHS = 12
/** Antigravity transcript steps log start time a few seconds before quota window start. */
const ANTIGRAVITY_WINDOW_LEAD_MS = 10_000

const SECTION_PICK = "__section__"
const MONTHLY_PICK = "__monthly__"

function metered(integration: Integration): boolean {
  if (integration.id === "claude-agent" || integration.id === "opencode") return true
  if (integration.id === "anthropic" || integration.id === "openai") {
    return integration.connections.some((connection) => connection.type === "credential" && connection.method === "oauth")
  }
  return false
}

function isMissingServerError(text: string): boolean {
  return /rpc\.(unavailable|method_not_found)|not registered|unavailable/i.test(text)
}

export default Plugin.define({
  id: "opencode-usage-limits.tui",
  setup(context) {
    const location = () => context.location ?? context.data.location.default()
    const rpc = context.client.rpc(UsageLimits)

    // Kept in memory only: the section and every provider start collapsed each time OpenCode opens.
    const [state, update] = context.storage.memory("sidebar", {
      initial: {
        sectionOpen: false,
        monthlyOpen: false,
        expanded: {} as Record<string, boolean>,
        entries: {} as Record<string, Entry>,
        monthly: undefined as MonthlyRecord | undefined,
        monthlyLoading: false,
        monthlyFailure: undefined as string | undefined,
      },
    })
    const [now, setNow] = createSignal(Date.now())
    const [history, save] = context.storage.store("api-baselines", {
      initial: { windows: {} as Record<string, Baseline> },
    })
    const meterID = (id: string, key: WindowKey, group?: string) => `${id}:${key}${group ? `:${group}` : ""}`

    async function remember(id: string, report: UsageReport) {
      const at = report.checkedAt
      const windows = new Map<string, UsageWindow>()
      const next = new Map<string, Baseline>()
      for (const w of report.windows) {
        const key = meterID(id, w.key, w.group)
        windows.set(key, w)
        next.set(key, baseline(history.windows[key], w, at))
      }
      // Claude restarts both limits when a reset is used. Price the weekly API
      // value from the 5-hour reset so the two values count the same spend.
      const fiveKey = meterID(id, "five_hour")
      const weekKey = meterID(id, "weekly")
      const five = windows.get(fiveKey)
      const week = windows.get(weekKey)
      if (five && week) {
        const aligned = claudeReset(id, five, week, next.get(fiveKey)!, next.get(weekKey)!, at)
        if (aligned) {
          next.set(fiveKey, aligned.five)
          next.set(weekKey, aligned.week)
        }
      }
      const changed = [...next].filter(([key, base]) => base !== history.windows[key])
      if (!changed.length) return
      await save((draft) => {
        for (const [key, base] of changed) draft.windows[key] = base
      })
    }

    async function readAntigravityTranscripts(from: number, to: number): Promise<AntigravityTranscriptStatsLike | undefined> {
      if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return undefined
      try {
        return (await rpc.antigravityStats({ from, to }, { location: location(), signal: AbortSignal.timeout(15_000) })) as AntigravityTranscriptStatsLike
      } catch {
        return undefined
      }
    }

    async function combinedStats(
      from: number,
      to: number,
      includeAntigravity: boolean,
      options?: { readonly transcriptFrom?: number; readonly allowTranscriptOnlyFallback?: boolean },
    ): Promise<{ stats: StatsLike; antigravityFromTranscripts: boolean }> {
      const transcriptFrom = options?.transcriptFrom ?? from
      const [ocResult, agyTranscripts] = await Promise.all([
        context.client.experimental.session
          .stats({ from, to, tools: "none" }, { signal: AbortSignal.timeout(15_000) })
          .then(
            (value) => ({ ok: true as const, value }),
            (error) => ({ ok: false as const, error }),
          ),
        includeAntigravity ? readAntigravityTranscripts(transcriptFrom, to) : Promise.resolve(undefined),
      ])
      const hasTranscripts =
        !!agyTranscripts &&
        (agyTranscripts.available === true || agyTranscripts.models.length > 0 || tokenCount(agyTranscripts.tokens) > 0)
      if (!ocResult.ok) {
        if (options?.allowTranscriptOnlyFallback && hasTranscripts && agyTranscripts) {
          return { stats: agyTranscripts, antigravityFromTranscripts: true }
        }
        throw ocResult.error
      }
      return {
        stats: hasTranscripts ? mergeAntigravityStats(ocResult.value, agyTranscripts) : ocResult.value,
        antigravityFromTranscripts: hasTranscripts,
      }
    }

    async function apiValue(id: string, w: UsageWindow, at: number, base: Baseline): Promise<{ used: string; full?: string }> {
      // After an early reset the window starts at that reset, possibly right now.
      const from = windowStart(w, at, base)
      if (from > at || (w.resetsAt !== null && w.resetsAt <= at)) return { used: "n/a" }
      if (from === at) return windowValue(base, w.usedPercent, { usd: 0, priced: 0, missing: 0 })
      try {
        const includeAgy = id === "antigravity"
        const lead = includeAgy && w.resetsAt !== null && base.since === undefined ? ANTIGRAVITY_WINDOW_LEAD_MS : 0
        const stats = (start: number, transcriptStart = start) =>
          combinedStats(start, at, includeAgy, {
            transcriptFrom: transcriptStart,
            allowTranscriptOnlyFallback: includeAgy,
          }).then((res) => res.stats)
        const sample = !base.complete && w.usedPercent > base.percent && base.at >= from && base.at < at
        const [prices, all, recent] = await Promise.all([
          catalog(),
          stats(from, Math.max(0, from - lead)),
          sample && base.at > from ? stats(base.at) : undefined,
        ])
        const models = context.data.location.model.list(location()) ?? []
        const provider = id === "opencode" ? "opencode-go" : id
        const cost = (data: StatsLike) =>
          estimate(
            data.models.filter((row) => inQuotaGroup(row.model, provider, w.group)),
            prices,
            models,
            true,
          )
        const recorded = cost(all)
        if (id === "antigravity" && !recorded.priced && (w.usedPercent > 0 || recorded.missing > 0)) return { used: "n/a" }
        // Counting from a reset point, the whole recorded window is the sample.
        const measured = sample ? cost(recent ?? all) : undefined
        // Older agy versions recorded zero tokens. A fully priced sample since
        // installation can still calibrate the missing part of that window.
        if (id === "antigravity" && recorded.missing && measured && !measured.missing && measured.usd > 0) {
          return windowValue(base, w.usedPercent, { ...recorded, missing: 0 }, measured)
        }
        return windowValue(base, w.usedPercent, recorded, measured)
      } catch {
        return { used: "n/a" }
      }
    }

    const providers = createMemo<Provider[]>(() => {
      const connected = (context.data.location.integration.list(location()) ?? [])
        .filter((integration) => integration.connections.length > 0 && integration.id !== "antigravity")
        .map((integration) => ({ id: integration.id as string, name: integration.name, metered: metered(integration) }))
      // antigravity-login registers a provider; agy owns the connection.
      const agy = context.data.location.provider.list(location())?.find((p) => p.id === "antigravity" && p.activation !== "disabled")
      if (agy) connected.push({ id: agy.id, name: agy.name, metered: true })
      return connected.sort((a, b) => Number(b.metered) - Number(a.metered) || a.name.localeCompare(b.name))
    })

    const providerNames = () => {
      const map = new Map<string, string>()
      for (const p of providers()) map.set(p.id, p.name)
      for (const p of context.data.location.provider.list(location()) ?? []) {
        if (!map.has(p.id)) map.set(p.id, p.name)
      }
      if (!map.has("opencode-go")) map.set("opencode-go", "OpenCode Go")
      return map
    }

    const syncProviders = () =>
      Promise.allSettled([context.data.location.integration.sync(location()), context.data.location.provider.sync(location())])

    const setEntry = (id: string, patch: Partial<Entry>) =>
      update((draft) => {
        draft.entries[id] = { ...(draft.entries[id] ?? { loading: false }), ...patch }
      })

    // -------------------------------------------------------------------
    // Persistent monthly API cost & history sync
    // -------------------------------------------------------------------
    let syncPromise: Promise<void> | undefined
    let pendingMonthlySync = false
    let backfilled = false
    let backfillPromise: Promise<void> | undefined
    let lastSyncedMonth = state.monthly?.month

    async function computeAndPersistMonth(month: string, toMs: number, closed: boolean, allowEmpty = false): Promise<MonthlyRecord | undefined> {
      const range = monthRange(month)
      const [prices, { stats, antigravityFromTranscripts }] = await Promise.all([
        catalog(),
        combinedStats(range.start, Math.min(toMs, range.end), true),
      ])
      if (closed && !allowEmpty && stats.sessions === 0 && stats.subagents === 0 && tokenCount(stats.tokens) === 0 && stats.models.length === 0) {
        return undefined
      }
      const models = context.data.location.model.list(location()) ?? []
      const snapshot = buildMonthlySnapshot({
        month,
        stats,
        catalog: prices,
        models,
        providerNames: providerNames(),
        updatedAt: Date.now(),
      })
      try {
        return (await rpc.recordMonthly(
          antigravityFromTranscripts ? { snapshot, closed, antigravityFromTranscripts: true } : { snapshot, closed },
          { location: location(), signal: AbortSignal.timeout(15_000) },
        )) as MonthlyRecord
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        if (!closed && isMissingServerError(text)) {
          return { ...snapshot, closed }
        }
        throw error
      }
    }

    async function runMonthlySyncPass() {
      update((draft) => {
        draft.monthlyLoading = true
      })
      try {
        const currentAt = Date.now()
        const currentMonth = monthKey(currentAt)
        // If we crossed a calendar month boundary, finalize the previous month first.
        if (lastSyncedMonth && lastSyncedMonth !== currentMonth) {
          await computeAndPersistMonth(lastSyncedMonth, monthRange(lastSyncedMonth).end, true).catch(() => {})
        }
        const record = await computeAndPersistMonth(currentMonth, currentAt, false)
        lastSyncedMonth = currentMonth
        update((draft) => {
          draft.monthly = record
          draft.monthlyLoading = false
          draft.monthlyFailure = undefined
        })
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        update((draft) => {
          draft.monthlyLoading = false
          if (!draft.monthly) {
            draft.monthlyFailure = isMissingServerError(text)
              ? "Server plugin not running; monthly history isn't persisted."
              : `Couldn't calculate monthly API cost: ${text}`
          }
        })
      }
    }

    function syncCurrentMonth(): Promise<void> {
      if (syncPromise) {
        pendingMonthlySync = true
        return syncPromise
      }
      syncPromise = (async () => {
        do {
          pendingMonthlySync = false
          await runMonthlySyncPass()
        } while (pendingMonthlySync)
      })().finally(() => {
        syncPromise = undefined
      })
      return syncPromise
    }

    function backfillHistory(): Promise<void> {
      if (backfilled) return Promise.resolve()
      if (backfillPromise) return backfillPromise
      backfillPromise = (async () => {
        try {
          const existing = (await rpc.monthlyHistory({ limit: 36 }, { location: location(), signal: AbortSignal.timeout(15_000) })) as MonthlyHistoryResponse
          const closedSet = new Set(existing.closedMonths)
          const unmigratedSet = new Set(existing.unmigratedClosedMonths ?? [])
          const currentMonth = monthKey(Date.now())
          for (const prior of previousMonths(currentMonth, BACKFILL_MONTHS)) {
            const migrating = unmigratedSet.has(prior)
            if (closedSet.has(prior) && !migrating) continue
            const range = monthRange(prior)
            await computeAndPersistMonth(prior, range.end, true, migrating).catch(() => {})
          }
          backfilled = true
        } catch {
          // Allow retry if server wasn't ready yet.
        } finally {
          backfillPromise = undefined
        }
      })()
      return backfillPromise
    }

    let monthlyDebounce: ReturnType<typeof setTimeout> | undefined
    const scheduleMonthlySync = () => {
      if (monthlyDebounce) clearTimeout(monthlyDebounce)
      monthlyDebounce = setTimeout(() => {
        monthlyDebounce = undefined
        void syncCurrentMonth()
      }, SESSION_SYNC_DEBOUNCE_MS)
    }

    const unsubEvents = [
      context.data.on("session.execution.succeeded", scheduleMonthlySync),
      context.data.on("session.execution.failed", scheduleMonthlySync),
      context.data.on("session.execution.interrupted", scheduleMonthlySync),
      context.data.on("session.deleted", scheduleMonthlySync),
    ]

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
        if (report.status === "ok") await remember(id, report).catch(() => {})
        setEntry(id, { loading: false, report, failure: undefined })
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        const missingServer = isMissingServerError(text)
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

    function setSectionOpen(open: boolean) {
      update((draft) => {
        draft.sectionOpen = open
      })
      if (open && !state.monthly && !state.monthlyLoading) {
        void syncCurrentMonth()
      }
    }
    const toggleSection = () => setSectionOpen(!state.sectionOpen)

    function setMonthlyOpen(open: boolean) {
      update((draft) => {
        if (open) draft.sectionOpen = true
        draft.monthlyOpen = open
      })
      if (open && (!state.monthly || state.monthlyFailure)) {
        void syncCurrentMonth()
      }
    }
    const toggleMonthly = () => setMonthlyOpen(!state.monthlyOpen)

    function setExpanded(id: string, open: boolean) {
      update((draft) => {
        if (open) draft.sectionOpen = true
        draft.expanded[id] = open
      })
      // Normally the numbers are already there from the background poll.
      const entry = state.entries[id]
      if (open && (!entry?.report || entry.failure)) void check(id)
    }
    const toggle = (id: string) => setExpanded(id, state.expanded[id] !== true)

    // Every connected provider and the monthly ledger are kept up to date in the background.
    // The server answers repeat asks from its short cache and backs off if a provider objects.
    const pollAll = () => {
      setNow(Date.now())
      for (const provider of providers()) void check(provider.id)
      void syncCurrentMonth()
    }
    void Promise.allSettled([syncProviders(), context.data.location.model.sync(location())]).then(() => {
      pollAll()
      void backfillHistory()
    })
    const timer = setInterval(pollAll, POLL_MS)
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS)

    // -------------------------------------------------------------------
    // Sidebar
    // -------------------------------------------------------------------
    function WindowRow(props: { id: string; key: WindowKey; window: UsageWindow | undefined; at: number }) {
      const [value] = createResource(
        () => props.window && { id: props.id, w: { ...props.window }, at: props.at, base: history.windows[meterID(props.id, props.key, props.window.group)] },
        ({ id, w, at, base }) => apiValue(id, w, at, baseline(base, w, at)),
      )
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
              <text fg={context.theme.text.muted}>{`       API ${value.loading ? "…" : value()?.used ?? "n/a"}`}</text>
              <text fg={context.theme.text.muted}>{`       At 100% ${value.loading ? "…" : value()?.full ?? "n/a"}`}</text>
              <text fg={window().limited ? context.theme.text.feedback.error.base : context.theme.text.faint}>
                {`${" ".repeat(7)}${window().limited ? "limit reached · " : ""}${resetLabel(window().resetsAt, now())}`}
              </text>
            </box>
          )}
        </Show>
      )
    }

    function MonthlySection() {
      const open = () => state.monthlyOpen
      const record = () => state.monthly
      const currentMonthShort = () => shortMonthLabel(record()?.month ?? monthKey(now()))
      const costSummary = () => {
        const m = record()
        if (!m) return state.monthlyLoading ? "…" : "n/a"
        return formatUsd(m.usd, m.missing, m.priced)
      }
      return (
        <box flexDirection="column">
          <box
            flexDirection="row"
            onMouseUp={(event) => {
              if (event.button !== 0) return
              event.stopPropagation()
              toggleMonthly()
            }}
          >
            <text fg={context.theme.text.muted} selectable={false}>
              {open() ? "▼ " : "▶ "}
            </text>
            <text fg={context.theme.text.base} selectable={false} wrapMode="none">
              {`Monthly API (${currentMonthShort()}) `}
            </text>
            <text fg={context.theme.text.muted} selectable={false} wrapMode="none">
              {costSummary()}
            </text>
          </box>
          <Show when={open()}>
            <box flexDirection="column" paddingLeft={2}>
              <Switch>
                <Match when={!record() && state.monthlyFailure}>
                  <text fg={context.theme.text.feedback.warning.base} wrapMode="word">
                    {state.monthlyFailure}
                  </text>
                </Match>
                <Match when={!record()}>
                  <text fg={context.theme.text.faint}>Calculating…</text>
                </Match>
                <Match when={record()}>
                  {(m: Accessor<MonthlyRecord>) => (
                    <box flexDirection="column">
                      <text fg={context.theme.text.muted} wrapMode="word">
                        {`${m().sessions} ${m().sessions === 1 ? "session" : "sessions"}${m().subagents > 0 ? ` · ${m().subagents} ${m().subagents === 1 ? "subagent" : "subagents"}` : ""} · ${formatTokens(m().tokens.total)} tokens`}
                      </text>
                      <Show
                        when={m().providers.length > 0}
                        fallback={<text fg={context.theme.text.faint}>No sessions recorded this month yet.</text>}
                      >
                        <For each={m().providers}>
                          {(p) => (
                            <box flexDirection="row">
                              <text fg={context.theme.text.muted} wrapMode="none">
                                {`${p.providerName} `}
                              </text>
                              <text fg={context.theme.text.base} wrapMode="none">
                                {formatUsd(p.usd, p.missing, p.priced)}
                              </text>
                              <text fg={context.theme.text.faint} wrapMode="none">
                                {` (${formatTokens(p.tokens.total)})`}
                              </text>
                            </box>
                          )}
                        </For>
                      </Show>
                      <text fg={context.theme.text.faint} wrapMode="word">
                        {`updated ${ago(m().updatedAt, now())} · /limits-history`}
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

    function ProviderSection(props: { provider: Provider }) {
      const open = () => state.expanded[props.provider.id] === true
      const entry = () => state.entries[props.provider.id]
      const report = () => entry()?.report
      const monthlyProvider = createMemo(() => {
        const m = state.monthly
        if (!m) return undefined
        const target = props.provider.id === "opencode" ? "opencode-go" : props.provider.id
        return m.providers.find((p) => p.providerID === target || p.providerID === props.provider.id)
      })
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
                  <box flexDirection="column">
                    <text fg={report()?.status === "error" ? context.theme.text.feedback.warning.base : context.theme.text.muted} wrapMode="word">
                      {report()?.message}
                    </text>
                    <Show when={monthlyProvider()}>
                      {(p: Accessor<MonthlyProviderEntry>) => (
                        <box flexDirection="row">
                          <text fg={context.theme.text.muted}>{"Month  "}</text>
                          <text fg={context.theme.text.base}>
                            {`${formatUsd(p().usd, p().missing, p().priced)} (${formatTokens(p().tokens.total)} tok)`}
                          </text>
                        </box>
                      )}
                    </Show>
                  </box>
                </Match>
                <Match when={report()}>
                  {(ok: Accessor<UsageReport>) => (
                    <box flexDirection="column">
                      <For each={[...new Set(ok().windows.map((w) => w.group ?? ""))]}>
                        {(group) => (
                          <box flexDirection="column">
                            <Show when={group}>
                              <text fg={context.theme.text.muted}>{group}</text>
                            </Show>
                            <For each={WINDOW_KEYS}>
                              {(key) => (
                                <WindowRow
                                  id={props.provider.id}
                                  at={ok().checkedAt}
                                  key={key}
                                  window={ok().windows.find((w) => w.key === key && (w.group ?? "") === group)}
                                />
                              )}
                            </For>
                          </box>
                        )}
                      </For>
                      <Show when={monthlyProvider()}>
                        {(p: Accessor<MonthlyProviderEntry>) => (
                          <box flexDirection="row">
                            <text fg={context.theme.text.muted}>{"Month  "}</text>
                            <text fg={context.theme.text.base}>
                              {`${formatUsd(p().usd, p().missing, p().priced)} (${formatTokens(p().tokens.total)} tok)`}
                            </text>
                          </box>
                        )}
                      </Show>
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
        <Show when={providers().length > 0 || !!state.monthly}>
          <box flexDirection="column">
            <box
              flexDirection="row"
              onMouseUp={(event) => {
                if (event.button !== 0) return
                event.stopPropagation()
                toggleSection()
              }}
            >
              <text fg={context.theme.text.muted} selectable={false}>
                {state.sectionOpen ? "▼ " : "▶ "}
              </text>
              <text fg={context.theme.text.base} selectable={false} wrapMode="none">
                <b>Usage limits</b>
              </text>
            </box>
            <Show when={state.sectionOpen}>
              <box flexDirection="column" paddingLeft={2}>
                <MonthlySection />
                <For each={providers()}>{(provider) => <ProviderSection provider={provider} />}</For>
              </box>
            </Show>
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
      const currentMonthShort = shortMonthLabel(state.monthly?.month ?? monthKey(Date.now()))
      const monthlyUsd = state.monthly ? formatUsd(state.monthly.usd, state.monthly.missing, state.monthly.priced) : "…"
      const picked = await context.ui.dialog.select<string>({
        title: "Usage limits: expand or collapse",
        placeholder: "Search providers…",
        options: [
          {
            title: `${state.sectionOpen ? "▼" : "▶"} Usage limits (entire section)`,
            value: SECTION_PICK,
            description: state.sectionOpen ? "shown in the sidebar · enter to collapse" : "enter to expand the Usage limits section",
            category: "Section",
          },
          {
            title: `${state.monthlyOpen ? "▼" : "▶"} Monthly API (${currentMonthShort}) · ${monthlyUsd}`,
            value: MONTHLY_PICK,
            description: state.monthlyOpen ? "shown in the sidebar · enter to collapse" : "enter to show monthly total & provider breakdown",
            category: "Section",
          },
          ...list.map((provider) => ({
            title: `${state.expanded[provider.id] ? "▼" : "▶"} ${provider.name}`,
            value: provider.id,
            description: state.expanded[provider.id] ? "shown in the sidebar · enter to collapse" : "enter to show its 5-hour and weekly limits",
            category: provider.metered ? "Subscription plans" : "Other providers",
          })),
        ],
      })
      if (picked === undefined) return
      if (picked === SECTION_PICK) {
        toggleSection()
      } else if (picked === MONTHLY_PICK) {
        toggleMonthly()
      } else {
        toggle(picked)
      }
    }

    async function showMonthlyHistory(rawInput?: string) {
      await syncCurrentMonth()
      await backfillHistory()

      const arg = rawInput?.trim() ?? ""
      const monthArg = parseMonthKey(arg) ? arg : undefined
      const providerArg = arg && !monthArg ? arg : undefined

      let response: MonthlyHistoryResponse
      try {
        response = (await rpc.monthlyHistory(
          { month: monthArg, provider: providerArg, limit: 36 },
          { location: location(), signal: AbortSignal.timeout(15_000) },
        )) as MonthlyHistoryResponse
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        context.ui.toast.show({
          message: isMissingServerError(text)
            ? "Server plugin not running. Add opencode-usage-limits to `plugins` in opencode.json."
            : `Couldn't load monthly history: ${text}`,
          variant: "error",
        })
        return
      }

      if (response.months.length === 0) {
        context.ui.toast.show({
          message: monthArg
            ? `No API usage recorded for ${monthArg}.`
            : providerArg
              ? `No monthly API usage recorded for provider "${providerArg}".`
              : "No monthly API usage recorded yet.",
          variant: "info",
        })
        return
      }

      if (monthArg || response.months.length === 1) {
        const record = response.months[0]!
        await context.ui.dialog.alert({
          title: `Monthly API usage · ${monthLabel(record.month)}`,
          message: formatMonthDetail(record, { includeModels: true, dbPath: response.dbPath }),
        })
        return
      }

      const selectedMonth = await context.ui.dialog.select<string>({
        title: providerArg ? `Monthly API history · ${providerArg}` : "Monthly API usage history",
        placeholder: "Filter months (e.g. 2026-12)…",
        options: response.months.map((m) => ({
          title: `${m.month} · ${monthLabel(m.month)}${m.closed ? "" : " (current)"}`,
          value: m.month,
          description: `${formatUsd(m.usd, m.missing, m.priced)} · ${m.sessions} ${m.sessions === 1 ? "session" : "sessions"} · ${formatTokens(m.tokens.total)} tokens`,
          footer: m.providers
            .slice(0, 3)
            .map((p) => `${p.providerName} ${formatUsd(p.usd, p.missing, p.priced)}`)
            .join(" · "),
          category: m.closed ? "Past months" : "Current month",
        })),
      })

      if (!selectedMonth) return
      const picked = response.months.find((m) => m.month === selectedMonth)
      if (!picked) return
      await context.ui.dialog.alert({
        title: `Monthly API usage · ${monthLabel(picked.month)}`,
        message: formatMonthDetail(picked, { includeModels: true, dbPath: response.dbPath }),
      })
    }

    // Global: a base-mode layer's slash and palette commands aren't offered in OpenCode 2.6.4+
    // because prompt slash autocomplete runs in "autocomplete" mode and the palette runs in "modal" mode.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "usage-limits.toggle",
          title: "Usage limits: expand or collapse",
          description: "Toggle the Usage limits section, monthly cost, or a provider in the sidebar",
          group: "Usage limits",
          palette: true,
          slash: { name: "limits" },
          run: () => {
            void chooseProvider()
          },
        },
        {
          id: "usage-limits.history",
          title: "Usage limits: monthly API history",
          description: "View persistent monthly API cost and token history across months",
          group: "Usage limits",
          palette: true,
          slash: { name: "limits-history", aliases: ["usage-history"], arguments: true },
          run: (input) => {
            void showMonthlyHistory(input)
          },
        },
        {
          id: "usage-limits.refresh",
          title: "Usage limits: refresh",
          description: "Refresh monthly API cost and usage limits for expanded providers",
          group: "Usage limits",
          palette: true,
          slash: { name: "limits-refresh" },
          run: () => {
            setNow(Date.now())
            void syncCurrentMonth()
            if (!backfilled) void backfillHistory()
            const open = providers().filter((provider) => state.expanded[provider.id])
            for (const provider of open) void check(provider.id, true)
            if (open.length === 0) {
              context.ui.toast.show({ message: "Refreshed monthly API cost. Expand a provider to refresh its limits too.", variant: "info" })
            }
          },
        },
        {
          id: "usage-limits.collapse",
          title: "Usage limits: collapse all",
          description: "Collapse Usage limits, Monthly API, and all providers in the sidebar",
          group: "Usage limits",
          palette: true,
          run: () => {
            update((draft) => {
              draft.sectionOpen = false
              draft.monthlyOpen = false
              draft.expanded = {}
            })
          },
        },
      ],
    }))

    return () => {
      clearInterval(timer)
      clearInterval(clock)
      if (monthlyDebounce) clearTimeout(monthlyDebounce)
      for (const unsub of unsubEvents) unsub()
      removeSlot()
    }
  },
})
