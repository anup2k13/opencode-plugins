/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, type Accessor } from "solid-js"

type PanelInput = Parameters<Extract<Parameters<Plugin.Context["ui"]["slot"]>[0], { append: "session.panel" }>["render"]>[0]
import {
  ago,
  filterSwarmPosts,
  formatBytes,
  formatContextSummary,
  formatTokens,
  oneLine,
  shortModel,
  shortTime,
  stateGlyph,
  stateTone,
  swarmStatusSummary,
} from "./format"
import { AntigravityRpc } from "./rpc"
import type {
  AntigravitySessionSnapshot,
  ArtifactInfo,
  FileReadResponse,
  SubagentInfo,
  SwarmListItem,
  SwarmMember,
  SwarmPost,
  TaskLogInfo,
  TranscriptResponse,
} from "./state"

export type PanelTab = "board" | "subagents" | "plan" | "tasks" | "artifacts"
type BoardPane = "posts" | "roster" | "detail"

export const PANEL_NAME = "antigravity-inspector"
const POLL_MS = 2_000

const TABS: readonly { readonly id: PanelTab; readonly key: string; readonly label: string }[] = [
  { id: "board", key: "1", label: "Board" },
  { id: "subagents", key: "2", label: "Agents" },
  { id: "plan", key: "3", label: "Plan" },
  { id: "tasks", key: "4", label: "Tasks" },
  { id: "artifacts", key: "5", label: "Artifacts" },
]

interface CommandItem {
  readonly name: string
  readonly target: string
  readonly description: string
  readonly hint: string
  readonly category: "workflow" | "skill"
}

export async function resume(context: Plugin.Context) {
  const location = context.location ?? context.data.location.default()
  const options = []
  let cursor
  do {
    const page = await context.client.session.list({
      directory: location.directory, archived: false, parentID: null, order: "desc", limit: 100, cursor,
    })
    for (const session of page.data) {
      if (session.model?.providerID !== "antigravity") continue
      const variant = session.model.variant && session.model.variant !== "default" ? ` (${session.model.variant})` : ""
      options.push({
        title: session.title || session.id, value: session.id,
        description: `${session.model.id}${variant}`, footer: new Date(session.time.updated).toLocaleDateString(),
      })
    }
    cursor = page.cursor.next
  } while (cursor)
  if (!options.length) {
    context.ui.toast.show({ message: "No Antigravity conversations in this directory.", variant: "info" })
    return
  }
  const sessionID = await context.ui.dialog.select<string>({
    title: "Antigravity conversations", placeholder: "Search by title…", options,
  })
  if (sessionID) context.ui.router.navigate({ type: "session", sessionID })
}

export default Plugin.define({
  id: "antigravity-login.tui",
  setup(context) {
    const location = () => context.location ?? context.data?.location?.default?.()
    const rpc = context.client?.rpc ? context.client.rpc(AntigravityRpc) : undefined

    const [state, update] = context.storage?.memory
      ? context.storage.memory("antigravity-inspector", {
          initial: {
            snapshots: {} as Record<string, AntigravitySessionSnapshot>,
            sidebarOpen: true,
            panelTab: "board" as PanelTab,
            overrideConversationId: undefined as string | undefined,
            dismissedStripPostCount: {} as Record<string, number>,
            filterMember: undefined as string | undefined,
            selectedMember: undefined as string | undefined,
            selectedPostSeq: undefined as number | undefined,
            followBoard: true,
            boardPane: "posts" as BoardPane,
            selectedSubagentId: undefined as string | undefined,
            viewingTranscriptId: undefined as string | undefined,
            selectedTaskName: undefined as string | undefined,
            selectedArtifactKey: undefined as string | undefined,
          },
        })
      : [
          {
            snapshots: {} as Record<string, AntigravitySessionSnapshot>,
            sidebarOpen: true,
            panelTab: "board" as PanelTab,
            overrideConversationId: undefined as string | undefined,
            dismissedStripPostCount: {} as Record<string, number>,
            filterMember: undefined as string | undefined,
            selectedMember: undefined as string | undefined,
            selectedPostSeq: undefined as number | undefined,
            followBoard: true,
            boardPane: "posts" as BoardPane,
            selectedSubagentId: undefined as string | undefined,
            viewingTranscriptId: undefined as string | undefined,
            selectedTaskName: undefined as string | undefined,
            selectedArtifactKey: undefined as string | undefined,
          },
          () => {},
        ]

    const [transcriptData, setTranscriptData] = createSignal<TranscriptResponse | null>(null)
    const [transcriptLoading, setTranscriptLoading] = createSignal(false)
    const [fileData, setFileData] = createSignal<{ kind: "task" | "artifact"; file: FileReadResponse } | null>(null)
    const [fileLoading, setFileLoading] = createSignal(false)
    const [now, setNow] = createSignal(Date.now())
    let transcriptReqId = 0
    let fileReqId = 0

    const currentSessionID = (): string | undefined => {
      try {
        const route = context.ui?.router?.current?.()
        return route?.type === "session" ? route.sessionID : undefined
      } catch {
        return undefined
      }
    }

    const cacheKey = (sessionID: string, conversationId?: string) =>
      conversationId ? `cid:${conversationId}` : `ses:${sessionID}`

    const snapshotFor = (sessionID: string, conversationId?: string): AntigravitySessionSnapshot | undefined =>
      state.snapshots[cacheKey(sessionID, conversationId)]

    const inflight = new Set<string>()
    async function refreshSnapshot(sessionID: string, conversationId?: string): Promise<AntigravitySessionSnapshot | undefined> {
      if (!rpc) return undefined
      const key = cacheKey(sessionID, conversationId)
      if (inflight.has(key)) return state.snapshots[key]
      inflight.add(key)
      try {
        const loc = location()
        const snap = (await rpc.snapshot(
          {
            sessionID,
            ...(loc?.directory ? { directory: loc.directory } : {}),
            ...(conversationId ? { conversationId } : {}),
          },
          { location: loc, signal: AbortSignal.timeout(10_000) },
        )) as AntigravitySessionSnapshot
        update(draft => {
          draft.snapshots[key] = snap
          if (draft.followBoard && snap.swarm?.posts.length) {
            const visible = filterSwarmPosts(snap.swarm.posts, draft.filterMember)
            if (visible.length > 0) draft.selectedPostSeq = visible[visible.length - 1]!.seq
          }
        })
        return snap
      } catch {
        return state.snapshots[key]
      } finally {
        inflight.delete(key)
      }
    }

    async function loadTranscript(conversationId: string) {
      if (!rpc || !conversationId) return
      const reqId = ++transcriptReqId
      if (transcriptData()?.conversationId !== conversationId) setTranscriptData(null)
      setTranscriptLoading(true)
      try {
        const data = (await rpc.transcript(
          { conversationId, limit: 120 },
          { location: location(), signal: AbortSignal.timeout(10_000) },
        )) as TranscriptResponse | null
        if (reqId === transcriptReqId) setTranscriptData(data)
      } catch {
        if (reqId === transcriptReqId) setTranscriptData(null)
      } finally {
        if (reqId === transcriptReqId) setTranscriptLoading(false)
      }
    }

    async function loadFile(conversationId: string, kind: "task" | "artifact", name: string) {
      if (!rpc || !conversationId || !name) return
      const reqId = ++fileReqId
      const current = fileData()
      if (current && (current.kind !== kind || current.file.name !== name)) setFileData(null)
      setFileLoading(true)
      try {
        const data = (await rpc.readFile(
          { conversationId, kind, name },
          { location: location(), signal: AbortSignal.timeout(10_000) },
        )) as FileReadResponse | null
        if (reqId === fileReqId) setFileData(data ? { kind, file: data } : null)
      } catch {
        if (reqId === fileReqId) setFileData(null)
      } finally {
        if (reqId === fileReqId) setFileLoading(false)
      }
    }

    function openTranscript(conversationId: string) {
      update(draft => {
        draft.panelTab = "subagents"
        draft.selectedSubagentId = conversationId
        draft.viewingTranscriptId = conversationId
      })
      void loadTranscript(conversationId)
    }

    function toneColor(tone: ReturnType<typeof stateTone>) {
      const t = context.theme.text
      switch (tone) {
        case "success": return t.feedback.success.base
        case "warning": return t.feedback.warning.base
        case "error": return t.feedback.error.base
        case "faint": return t.faint
        default: return t.muted
      }
    }

    async function pickSwarm(preferredTab?: PanelTab) {
      if (!rpc) return
      let items: SwarmListItem[] = []
      try {
        const res = (await rpc.listSwarms(
          { directory: location()?.directory, limit: 30 },
          { location: location(), signal: AbortSignal.timeout(10_000) },
        )) as { items: SwarmListItem[] }
        items = res.items ?? []
      } catch {
        context.ui.toast.show({ message: "Could not list Antigravity swarms.", variant: "error" })
        return
      }
      if (!items.length) {
        context.ui.toast.show({
          message: "No Antigravity swarms or subagent sessions found yet. Start one with /swarm <task>.",
          variant: "info",
        })
        return
      }
      const picked = await context.ui.dialog.select<string>({
        title: "Antigravity swarms & subagents",
        placeholder: "Filter by title or workspace…",
        options: items.map(item => ({
          title: `${item.active ? "● " : "○ "}${item.title}`,
          value: item.conversationId,
          description: item.kind === "swarm"
            ? `${item.totalAgents} workers · ${item.postCount} posts${item.lastPostPreview ? ` · ${oneLine(item.lastPostPreview, 50)}` : ""}`
            : `${item.totalAgents} subagents${item.lastPostPreview ? ` · ${oneLine(item.lastPostPreview, 50)}` : ""}`,
          footer: item.updatedAt ? ago(item.updatedAt, Date.now()) : "",
          category: item.matchesDirectory ? "This workspace" : "Other workspaces",
        })),
      })
      if (!picked) return
      const chosen = items.find(i => i.conversationId === picked)
      const tab = preferredTab ?? (chosen?.kind === "swarm" ? "board" : "subagents")
      const sid = currentSessionID()
      if (!sid && chosen?.openCodeSessionID) {
        context.ui.router.navigate({ type: "session", sessionID: chosen.openCodeSessionID })
      }
      await openInspector(tab, { conversationId: picked, sessionID: sid ?? chosen?.openCodeSessionID ?? "" })
    }

    async function openInspector(
      tab: PanelTab,
      opts?: { conversationId?: string | null; sessionID?: string; presentation?: "panel" | "fullscreen"; focusMember?: string; transcriptId?: string },
    ) {
      const sid = opts?.sessionID ?? currentSessionID() ?? ""
      const convId = opts?.conversationId
      update(draft => {
        draft.panelTab = tab
        if (convId === null) {
          draft.overrideConversationId = undefined
        } else if (typeof convId === "string" && convId) {
          draft.overrideConversationId = convId
        }
        if (opts?.focusMember !== undefined) {
          draft.filterMember = opts.focusMember
          draft.selectedMember = opts.focusMember
        }
        if (opts?.transcriptId) {
          draft.viewingTranscriptId = opts.transcriptId
          draft.selectedSubagentId = opts.transcriptId
        } else if (tab !== "subagents") {
          draft.viewingTranscriptId = undefined
        }
      })

      const effectiveConvId = convId === null ? undefined : (convId || state.overrideConversationId)
      let snap = sid || effectiveConvId ? await refreshSnapshot(sid, effectiveConvId) : undefined
      // If opening Board on a session with no swarm yet and no explicit external override, offer recent swarms.
      if (tab === "board" && !effectiveConvId && !snap?.swarm && !snap?.subagents.length) {
        const res = rpc
          ? ((await rpc.listSwarms({ directory: location()?.directory, limit: 20 }, { location: location() }).catch(() => ({ items: [] }))) as { items: SwarmListItem[] })
          : { items: [] }
        const firstMatch = res.items.find(i => i.kind === "swarm" && i.matchesDirectory) ?? res.items.find(i => i.kind === "swarm")
        if (res.items.length === 1 && firstMatch) {
          update(draft => { draft.overrideConversationId = firstMatch.conversationId })
          snap = await refreshSnapshot(sid, firstMatch.conversationId)
        } else if (res.items.length > 0 && !sid) {
          await pickSwarm("board")
          return
        }
      }

      if (opts?.transcriptId) void loadTranscript(opts.transcriptId)

      const opened = context.ui?.panel?.open?.(PANEL_NAME, {
        presentation: opts?.presentation ?? "panel",
      })
      if (!opened) {
        // Fallback when on the Home route (where session.panel is not mounted): render inside an xlarge dialog.
        context.ui.dialog.set({ size: "xlarge" })
        context.ui.dialog.show(() => {
          const dims = useTerminalDimensions()
          // OpenCode's xlarge dialog is ~60-80 columns wide, so use the compact stacked layout inside dialogs.
          const dialogWidth = () => Math.max(52, Math.min(dims().width - 14, 78))
          const dialogHeight = () => Math.max(20, Math.min(dims().height - 6, 30))
          return (
            <box width="100%" height={dialogHeight()} flexDirection="column">
              <InspectorPanel
                name={PANEL_NAME}
                sessionID={sid}
                width={dialogWidth()}
                presentation="panel"
                focused={true}
                focus={() => {}}
                close={() => context.ui.dialog.clear()}
                toggleFullscreen={() => {}}
              />
            </box>
          )
        })
      }
    }

    async function showContextDialog() {
      const sid = currentSessionID()
      if (!sid) {
        context.ui.toast.show({ message: "Open a session to inspect Antigravity context.", variant: "info" })
        return
      }
      const snap = await refreshSnapshot(sid, state.overrideConversationId)
      if (!snap || !snap.antigravityId) {
        context.ui.toast.show({ message: "No Antigravity conversation in this session yet.", variant: "info" })
        return
      }
      await context.ui.dialog.alert({
        title: "Antigravity context & usage",
        message: formatContextSummary(snap),
      })
    }

    async function showChangelogDialog() {
      if (!rpc) return
      try {
        const res = (await rpc.changelog({ limit: 160 }, { location: location(), signal: AbortSignal.timeout(15_000) })) as { text: string }
        if (!res.text) {
          context.ui.toast.show({ message: "Could not read `agy changelog`.", variant: "warning" })
          return
        }
        await context.ui.dialog.alert({
          title: "Antigravity CLI changelog",
          message: res.text,
        })
      } catch {
        context.ui.toast.show({ message: "Could not load Antigravity changelog.", variant: "error" })
      }
    }

    async function openCommandsPicker() {
      const serverCommands: CommandItem[] = rpc
        ? ((await rpc.commands({}, { location: location(), signal: AbortSignal.timeout(10_000) }).catch(() => ({ items: [] }))) as { items: CommandItem[] }).items
        : []

      const inspectorOptions = [
        { title: "/swarm-board", value: "ui:board", description: "Open live Swarm Board (Alt+S)", footer: "Alt+S", category: "Swarms & Inspector" },
        { title: "/agy-agents", value: "ui:subagents", description: "Inspect subagents, swarm workers & transcripts", category: "Swarms & Inspector" },
        { title: "/agy-swarms", value: "ui:switch", description: "Switch between recent Antigravity swarms", category: "Swarms & Inspector" },
        { title: "/agy-tasks", value: "ui:tasks", description: "Inspect background task logs & scheduled wakeups", category: "Swarms & Inspector" },
        { title: "/agy-artifacts", value: "ui:artifacts", description: "Browse generated plans, reports & screenshots", category: "Swarms & Inspector" },
        { title: "/agy-context", value: "ui:context", description: "Show Antigravity context & token usage breakdown", category: "Swarms & Inspector" },
        { title: "/antigravity", value: "ui:resume", description: "Resume an Antigravity conversation", category: "Swarms & Inspector" },
        { title: "/agy-changelog", value: "ui:changelog", description: "View Antigravity CLI release notes", category: "Swarms & Inspector" },
      ]

      const serverOptions = serverCommands.map(c => ({
        title: `/${c.name}`,
        value: `cmd:${c.name}`,
        description: c.description,
        footer: c.hint ? `<${c.hint}>` : "",
        category: c.category === "workflow" ? "Antigravity Workflows" : "Antigravity Skills",
      }))

      const picked = await context.ui.dialog.select<string>({
        title: "Antigravity slash commands",
        placeholder: "Search commands & skills…",
        options: [...inspectorOptions, ...serverOptions],
      })
      if (!picked) return
      if (picked === "ui:board") return void openInspector("board")
      if (picked === "ui:subagents") return void openInspector("subagents")
      if (picked === "ui:switch") return void pickSwarm()
      if (picked === "ui:tasks") return void openInspector("tasks")
      if (picked === "ui:artifacts") return void openInspector("artifacts")
      if (picked === "ui:context") return void showContextDialog()
      if (picked === "ui:resume") return void resume(context)
      if (picked === "ui:changelog") return void showChangelogDialog()

      const cmdName = picked.slice(4)
      const cmd = serverCommands.find(c => c.name === cmdName)
      const sid = currentSessionID()
      if (!sid) {
        context.ui.toast.show({ message: `Open a session first to run /${cmdName}.`, variant: "info" })
        return
      }
      let argText = ""
      if (cmd?.target !== "usage") {
        const entered = await context.ui.dialog.prompt({
          title: `/${cmdName}`,
          description: cmd?.description ?? `Run /${cmdName} in Antigravity`,
          placeholder: cmd?.hint ? `Enter ${cmd.hint}…` : "Optional arguments…",
        })
        if (entered === undefined) return
        argText = entered
      }
      try {
        await context.client.session.command({ sessionID: sid, name: cmdName, text: argText })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        context.ui.toast.show({ message, variant: "error" })
      }
    }

    // -----------------------------------------------------------------
    // Live event subscriptions & lightweight active-only polling
    // -----------------------------------------------------------------
    const unsubs: (() => void)[] = []
    if (context.data?.listen) {
      unsubs.push(
        context.data.listen(({ details }) => {
          const event = details as { type?: string; data?: Record<string, unknown> }
          if (event.type === `rpc.${AntigravityRpc.id}.openPanel`) {
            const sessionID = typeof event.data?.sessionID === "string" ? event.data.sessionID : ""
            const view = (typeof event.data?.view === "string" ? event.data.view : "board") as PanelTab
            const conversationId = typeof event.data?.conversationId === "string" ? event.data.conversationId : null
            const activeSid = currentSessionID()
            if (activeSid && sessionID && activeSid !== sessionID) {
              context.ui.router.navigate({ type: "session", sessionID })
            }
            // Clear any prior external swarm override when opening for the current session.
            void openInspector(view, { sessionID, conversationId: sessionID && !conversationId ? null : conversationId })
          } else if (event.type === `rpc.${AntigravityRpc.id}.activity`) {
            const sessionID = typeof event.data?.sessionID === "string" ? event.data.sessionID : currentSessionID()
            if (!sessionID) return
            void refreshSnapshot(sessionID, state.overrideConversationId)
            if (state.viewingTranscriptId) void loadTranscript(state.viewingTranscriptId)
          }
        }),
      )
    }

    if (context.data?.on) {
      const onSessionChange = (event: { data?: { sessionID?: string } }) => {
        const sid = event.data?.sessionID ?? currentSessionID()
        if (!sid) return
        if (state.overrideConversationId && currentSessionID() === sid) {
          // Clear cross-session override when switching sessions via router.
        }
        void refreshSnapshot(sid)
      }
      unsubs.push(context.data.on("session.execution.started", onSessionChange))
      unsubs.push(context.data.on("session.execution.succeeded", onSessionChange))
      unsubs.push(context.data.on("session.execution.failed", onSessionChange))
      unsubs.push(context.data.on("session.execution.interrupted", onSessionChange))
      unsubs.push(context.data.on("session.viewed", event => {
        const sid = (event.data as { sessionID?: string })?.sessionID
        if (!sid) return
        update(draft => {
          draft.overrideConversationId = undefined
          draft.viewingTranscriptId = undefined
          draft.filterMember = undefined
        })
        void refreshSnapshot(sid)
      }))
    }

    const pollTimer = setInterval(() => {
      const sid = currentSessionID()
      if (!sid) return
      const panelOpen = context.ui?.panel?.current?.()?.name === PANEL_NAME
      const snap = snapshotFor(sid, state.overrideConversationId)
      const sessionRunning = (() => {
        try { return context.data?.session?.status?.(sid) === "running" } catch { return false }
      })()
      const hasActiveAgents =
        !!snap &&
        (snap.status === "running" || snap.totals.activeWorkers > 0 || snap.totals.activeSubagents > 0)
      if (panelOpen || sessionRunning || hasActiveAgents) {
        setNow(Date.now())
        void refreshSnapshot(sid, state.overrideConversationId)
        if (panelOpen && state.viewingTranscriptId) {
          void loadTranscript(state.viewingTranscriptId)
        }
      }
    }, POLL_MS)

    // -----------------------------------------------------------------
    // Composer top status strip (live swarm / subagents bar above prompt)
    // -----------------------------------------------------------------
    function ComposerStrip(props: { sessionID: string }) {
      createEffect(() => {
        const sid = props.sessionID
        if (sid && !snapshotFor(sid)) void refreshSnapshot(sid)
      })
      const snap = createMemo(() => snapshotFor(props.sessionID))
      const visible = createMemo(() => {
        const s = snap()
        if (!s) return false
        if (!s.swarm && s.subagents.length === 0) return false
        const active = s.status === "running" || s.totals.activeWorkers > 0 || s.totals.activeSubagents > 0
        if (active) return true
        const dismissedAt = state.dismissedStripPostCount[props.sessionID]
        if (dismissedAt !== undefined && (s.swarm?.totalPosts ?? 0) <= dismissedAt) return false
        return true
      })
      const latestPost = createMemo(() => {
        const posts = snap()?.swarm?.posts ?? []
        return posts.length > 0 ? posts[posts.length - 1] : undefined
      })
      return (
        <Show when={visible()}>
          <Show when={snap()}>
            {(s: Accessor<AntigravitySessionSnapshot>) => (
              <box
                flexDirection="column"
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={context.theme.background.raised.base}
                border={["top"]}
                borderColor={context.theme.border.base}
                onMouseUp={event => {
                  if (event.button !== 0) return
                  event.stopPropagation()
                  void openInspector(s().swarm ? "board" : "subagents", { sessionID: props.sessionID, conversationId: null })
                }}
              >
                <box flexDirection="row" justifyContent="space-between" gap={1}>
                  <box flexDirection="row" gap={1} flexGrow={1} flexShrink={1}>
                    <text
                      flexShrink={0}
                      fg={s().status === "running" || s().totals.activeWorkers > 0 || s().totals.activeSubagents > 0
                        ? context.theme.text.feedback.success.base
                        : context.theme.text.muted}
                    >
                      {s().status === "running" || s().totals.activeWorkers > 0 || s().totals.activeSubagents > 0 ? "●" : "○"}
                    </text>
                    <Show
                      when={s().swarm}
                      fallback={
                        <text fg={context.theme.text.base} flexShrink={1} wrapMode="none">
                          <b>Antigravity subagents</b>
                          {` · ${s().totals.activeSubagents > 0 ? `${s().totals.activeSubagents} running · ` : ""}${s().subagents.length} total`}
                        </text>
                      }
                    >
                      {swarm => (
                        <text fg={context.theme.text.base} flexShrink={1} wrapMode="none">
                          <b>{`Swarm: ${oneLine(swarm().title, 36)}`}</b>
                          {` · ${swarmStatusSummary(swarm().members)} · ${swarm().totalPosts} ${swarm().totalPosts === 1 ? "post" : "posts"}`}
                        </text>
                      )}
                    </Show>
                  </box>
                  <box flexDirection="row" gap={1} flexShrink={0}>
                    <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                      Alt+S board
                    </text>
                    <Show when={s().status !== "running" && s().totals.activeWorkers === 0 && s().totals.activeSubagents === 0}>
                      <text
                        fg={context.theme.text.muted}
                        selectable={false}
                        flexShrink={0}
                        onMouseUp={event => {
                          if (event.button !== 0) return
                          event.stopPropagation()
                          update(draft => {
                            draft.dismissedStripPostCount[props.sessionID] = s().swarm?.totalPosts ?? 0
                          })
                        }}
                      >
                        [×]
                      </text>
                    </Show>
                  </box>
                </box>
                <Show when={latestPost()}>
                  {post => (
                    <text fg={context.theme.text.muted} wrapMode="none">
                      {`  ↳ @${post().agent}: ${oneLine(post().text, 92)}`}
                    </text>
                  )}
                </Show>
              </box>
            )}
          </Show>
        </Show>
      )
    }

    // -----------------------------------------------------------------
    // Sidebar collapsible section (Swarm roster, subagents, tasks, artifacts)
    // -----------------------------------------------------------------
    function SidebarSection(props: { sessionID: string }) {
      createEffect(() => {
        const sid = props.sessionID
        if (sid && !snapshotFor(sid)) void refreshSnapshot(sid)
      })
      const snap = createMemo(() => snapshotFor(props.sessionID))
      const hasContent = createMemo(() => {
        const s = snap()
        return !!s && (!!s.swarm || s.subagents.length > 0 || s.tasks.length > 0 || s.artifacts.length > 0)
      })
      const standaloneSubagents = createMemo(() => (snap()?.subagents ?? []).filter(a => !a.isSwarmWorker))

      return (
        <Show when={hasContent()}>
          <Show when={snap()}>
            {(s: Accessor<AntigravitySessionSnapshot>) => (
              <box flexDirection="column">
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  onMouseUp={event => {
                    if (event.button !== 0) return
                    event.stopPropagation()
                    update(draft => { draft.sidebarOpen = !draft.sidebarOpen })
                  }}
                >
                  <box flexDirection="row">
                    <text fg={context.theme.text.muted} selectable={false}>
                      {state.sidebarOpen ? "▼ " : "▶ "}
                    </text>
                    <text fg={context.theme.text.base} selectable={false} wrapMode="none">
                      <b>Antigravity</b>
                    </text>
                  </box>
                  <text fg={context.theme.text.faint} selectable={false} wrapMode="none">
                    {s().swarm
                      ? `${s().swarm!.totalPosts}p`
                      : `${s().subagents.length}a`}
                  </text>
                </box>

                <Show when={state.sidebarOpen}>
                  <box flexDirection="column" paddingLeft={2}>
                    <Show when={s().swarm}>
                      {swarm => (
                        <box flexDirection="column">
                          <box
                            flexDirection="row"
                            justifyContent="space-between"
                            gap={1}
                            onMouseUp={event => {
                              if (event.button !== 0) return
                              event.stopPropagation()
                              void openInspector("board", { sessionID: props.sessionID, conversationId: null })
                            }}
                          >
                            <text fg={context.theme.text.base} selectable={false} flexShrink={1} wrapMode="none">
                              {`Swarm · ${oneLine(swarm().title, 20)}`}
                            </text>
                            <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                              [Board]
                            </text>
                          </box>
                          <For each={swarm().members}>
                            {member => (
                              <box
                                flexDirection="row"
                                justifyContent="space-between"
                                gap={1}
                                paddingLeft={1}
                                onMouseUp={event => {
                                  if (event.button !== 0) return
                                  event.stopPropagation()
                                  void openInspector("board", {
                                    sessionID: props.sessionID,
                                    conversationId: null,
                                    focusMember: member.name,
                                  })
                                }}
                              >
                                <box flexDirection="row" gap={1} flexShrink={1}>
                                  <text fg={toneColor(stateTone(member.state))} selectable={false} flexShrink={0}>
                                    {stateGlyph(member.state)}
                                  </text>
                                  <text fg={member.state === "killed" ? context.theme.text.faint : context.theme.text.base} selectable={false} flexShrink={1} wrapMode="none">
                                    {`@${member.name}`}
                                  </text>
                                </box>
                                <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                                  {[shortModel(member.model), member.postCount ? `${member.postCount}p` : ""].filter(Boolean).join(" ")}
                                </text>
                              </box>
                            )}
                          </For>
                        </box>
                      )}
                    </Show>

                    <Show when={standaloneSubagents().length > 0}>
                      <box flexDirection="column">
                        <text
                          fg={context.theme.text.muted}
                          selectable={false}
                          onMouseUp={event => {
                            if (event.button !== 0) return
                            event.stopPropagation()
                            void openInspector("subagents", { sessionID: props.sessionID, conversationId: null })
                          }}
                        >
                          {`Subagents (${standaloneSubagents().length})`}
                        </text>
                        <For each={standaloneSubagents()}>
                          {sub => (
                            <box
                              flexDirection="row"
                              justifyContent="space-between"
                              gap={1}
                              paddingLeft={sub.depth}
                              onMouseUp={event => {
                                if (event.button !== 0) return
                                event.stopPropagation()
                                void openInspector("subagents", {
                                  sessionID: props.sessionID,
                                  conversationId: null,
                                  transcriptId: sub.conversationId,
                                })
                              }}
                            >
                              <box flexDirection="row" gap={1} flexShrink={1}>
                                <text fg={toneColor(stateTone(sub.state))} selectable={false} flexShrink={0}>
                                  {stateGlyph(sub.state)}
                                </text>
                                <text fg={context.theme.text.base} selectable={false} flexShrink={1} wrapMode="none">
                                  {oneLine(sub.role || sub.typeName, 20)}
                                </text>
                              </box>
                              <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                                {`${sub.stepCount}s`}
                              </text>
                            </box>
                          )}
                        </For>
                      </box>
                    </Show>

                    <Show when={s().tasks.length > 0 || s().artifacts.length > 0}>
                      <box flexDirection="row" gap={1}>
                        <Show when={s().tasks.length > 0}>
                          <text
                            fg={context.theme.text.muted}
                            selectable={false}
                            onMouseUp={event => {
                              if (event.button !== 0) return
                              event.stopPropagation()
                              void openInspector("tasks", { sessionID: props.sessionID, conversationId: null })
                            }}
                          >
                            {`Tasks (${s().tasks.length})`}
                          </text>
                        </Show>
                        <Show when={s().artifacts.length > 0}>
                          <text
                            fg={context.theme.text.muted}
                            selectable={false}
                            onMouseUp={event => {
                              if (event.button !== 0) return
                              event.stopPropagation()
                              void openInspector("artifacts", { sessionID: props.sessionID, conversationId: null })
                            }}
                          >
                            {`Artifacts (${s().artifacts.length})`}
                          </text>
                        </Show>
                      </box>
                    </Show>

                    <text fg={context.theme.text.faint} wrapMode="none">
                      {`${formatTokens(s().totals.totalTokens.total)} tok · Alt+S`}
                    </text>
                  </box>
                </Show>
              </box>
            )}
          </Show>
        </Show>
      )
    }

    // -----------------------------------------------------------------
    // Main Session Panel: Live Swarm Board, Subagents, Plan, Tasks, Artifacts
    // -----------------------------------------------------------------
    function InspectorPanel(props: PanelInput) {
      createEffect(() => {
        void refreshSnapshot(props.sessionID, state.overrideConversationId)
      })

      const snap = createMemo(() => snapshotFor(props.sessionID, state.overrideConversationId))
      const swarm = createMemo(() => snap()?.swarm ?? null)
      const visiblePosts = createMemo(() => filterSwarmPosts(swarm()?.posts ?? [], state.filterMember))
      const selectedPost = createMemo<SwarmPost | undefined>(() => {
        const list = visiblePosts()
        if (!list.length) return undefined
        const found = state.selectedPostSeq !== undefined ? list.find(p => p.seq === state.selectedPostSeq) : undefined
        return found ?? list[list.length - 1]
      })
      const members = createMemo(() => swarm()?.members ?? [])
      const selectedMemberObj = createMemo<SwarmMember | undefined>(() => {
        const list = members()
        if (!list.length) return undefined
        return list.find(m => m.name === state.selectedMember) ?? list[0]
      })
      const subagents = createMemo(() => snap()?.subagents ?? [])
      const tasks = createMemo(() => snap()?.tasks ?? [])
      const artifacts = createMemo(() => snap()?.artifacts ?? [])
      const wide = createMemo(() => props.width >= 96)
      const compactTabs = createMemo(() => props.width < 68)
      let postsScroll: ScrollBoxRenderable | undefined
      let subagentsScroll: ScrollBoxRenderable | undefined
      let tasksScroll: ScrollBoxRenderable | undefined
      let artifactsScroll: ScrollBoxRenderable | undefined

      // Auto-load selected task or artifact content when switching selection, and never leak files across tabs.
      createEffect(() => {
        if (state.panelTab === "tasks") {
          const s = snap()
          const list = tasks()
          if (!s?.antigravityId || !list.length) {
            if (fileData()?.kind !== "task" || !list.length) setFileData(null)
            return
          }
          const name = state.selectedTaskName && list.some(t => t.name === state.selectedTaskName)
            ? state.selectedTaskName
            : list[0]!.name
          if (state.selectedTaskName !== name) update(d => { d.selectedTaskName = name })
          void loadFile(s.antigravityId, "task", name)
        } else if (state.panelTab === "artifacts") {
          const list = artifacts()
          if (!list.length) {
            setFileData(null)
            return
          }
          const chosen = list.find(a => `${a.ownerId}:${a.name}` === state.selectedArtifactKey) ?? list[0]!
          const key = `${chosen.ownerId}:${chosen.name}`
          if (state.selectedArtifactKey !== key) update(d => { d.selectedArtifactKey = key })
          void loadFile(chosen.ownerId, "artifact", chosen.name)
        }
      })

      function scrollPostIntoView(seq: number) {
        postsScroll?.scrollChildIntoView(`post-${seq}`, { align: "nearest" })
      }

      function movePost(delta: number) {
        const list = visiblePosts()
        if (!list.length) return
        const cur = selectedPost()
        const idx = cur ? list.findIndex(p => p.seq === cur.seq) : list.length - 1
        const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta))
        const nextSeq = list[nextIdx]!.seq
        update(draft => {
          draft.selectedPostSeq = nextSeq
          draft.followBoard = nextIdx === list.length - 1
        })
        scrollPostIntoView(nextSeq)
      }

      function moveMember(delta: number) {
        const list = members()
        if (!list.length) return
        const cur = selectedMemberObj()
        const idx = cur ? list.findIndex(m => m.name === cur.name) : 0
        const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta))
        update(draft => { draft.selectedMember = list[nextIdx]!.name })
      }

      function moveSubagent(delta: number) {
        const list = subagents()
        if (!list.length) return
        const idx = Math.max(0, list.findIndex(s => s.conversationId === state.selectedSubagentId))
        const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta))
        const nextId = list[nextIdx]!.conversationId
        update(draft => { draft.selectedSubagentId = nextId })
        subagentsScroll?.scrollChildIntoView(`sub-${nextId}`, { align: "nearest" })
      }

      function moveTask(delta: number) {
        const list = tasks()
        if (!list.length) return
        const idx = Math.max(0, list.findIndex(t => t.name === state.selectedTaskName))
        const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta))
        const nextName = list[nextIdx]!.name
        update(draft => { draft.selectedTaskName = nextName })
        tasksScroll?.scrollChildIntoView(`task-${nextName}`, { align: "nearest" })
      }

      function moveArtifact(delta: number) {
        const list = artifacts()
        if (!list.length) return
        const idx = Math.max(0, list.findIndex(a => `${a.ownerId}:${a.name}` === state.selectedArtifactKey))
        const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta))
        const next = list[nextIdx]!
        const nextKey = `${next.ownerId}:${next.name}`
        update(draft => { draft.selectedArtifactKey = nextKey })
        artifactsScroll?.scrollChildIntoView(`art-${nextKey}`, { align: "nearest" })
      }

      useKeyboard((key: KeyEvent) => {
        if (!props.focused) return
        if (key.ctrl || key.meta || key.option) return
        const name = key.name ?? ""
        const consume = (fn: () => void) => {
          key.preventDefault()
          key.stopPropagation()
          fn()
        }
        if (name === "1") return consume(() => update(d => { d.panelTab = "board"; d.viewingTranscriptId = undefined }))
        if (name === "2") return consume(() => update(d => { d.panelTab = "subagents" }))
        if (name === "3") return consume(() => update(d => { d.panelTab = "plan"; d.viewingTranscriptId = undefined }))
        if (name === "4") return consume(() => update(d => { d.panelTab = "tasks"; d.viewingTranscriptId = undefined }))
        if (name === "5") return consume(() => update(d => { d.panelTab = "artifacts"; d.viewingTranscriptId = undefined }))

        if (name === "q") return consume(() => props.close())
        if (name === "z") return consume(() => props.toggleFullscreen())
        if (name === "s") return consume(() => void pickSwarm(state.panelTab))
        if (name === "r") return consume(() => {
          void refreshSnapshot(props.sessionID, state.overrideConversationId)
          if (state.viewingTranscriptId) void loadTranscript(state.viewingTranscriptId)
        })
        if (name === "escape" || name === "backspace") {
          if (state.viewingTranscriptId) return consume(() => update(d => { d.viewingTranscriptId = undefined }))
          if (state.panelTab === "board" && state.filterMember) return consume(() => update(d => { d.filterMember = undefined }))
          if (name === "escape") return consume(() => props.close())
          return
        }

        if (state.panelTab === "board") {
          if (name === "tab") return consume(() => {
            const order: BoardPane[] = ["posts", "roster", "detail"]
            const next = order[(order.indexOf(state.boardPane) + (key.shift ? 2 : 1)) % order.length]!
            update(d => { d.boardPane = next })
          })
          if (name === "f") return consume(() => {
            update(d => {
              d.followBoard = !d.followBoard
              if (d.followBoard) {
                const list = visiblePosts()
                if (list.length) d.selectedPostSeq = list[list.length - 1]!.seq
              }
            })
          })
          if (name === "p") {
            const target = state.boardPane === "roster" ? selectedMemberObj()?.name : selectedPost()?.agent
            if (!target) return
            return consume(() => update(d => { d.filterMember = d.filterMember === target ? undefined : target }))
          }
          if (name === "o" || (name === "return" && state.boardPane === "roster")) {
            const memberName = state.boardPane === "roster" ? selectedMemberObj()?.name : selectedPost()?.agent
            const member = members().find(m => m.name === memberName)
            if (member?.conversationId) return consume(() => openTranscript(member.conversationId))
            return
          }
          if (name === "g" && !key.shift) {
            const list = visiblePosts()
            if (list.length) return consume(() => {
              const firstSeq = list[0]!.seq
              update(d => { d.selectedPostSeq = firstSeq; d.followBoard = false })
              scrollPostIntoView(firstSeq)
            })
            return
          }
          if (name === "G" || (name === "g" && key.shift)) {
            const list = visiblePosts()
            if (list.length) return consume(() => {
              const lastSeq = list[list.length - 1]!.seq
              update(d => { d.selectedPostSeq = lastSeq; d.followBoard = true })
              scrollPostIntoView(lastSeq)
            })
            return
          }
          if (name === "[") return consume(() => movePost(-1))
          if (name === "]") return consume(() => movePost(1))
          if (name === "j" || name === "down") return consume(() => {
            if (state.boardPane === "roster") moveMember(1)
            else movePost(1)
          })
          if (name === "k" || name === "up") return consume(() => {
            if (state.boardPane === "roster") moveMember(-1)
            else movePost(-1)
          })
        }

        if (state.panelTab === "subagents" && !state.viewingTranscriptId) {
          if (name === "j" || name === "down") return consume(() => moveSubagent(1))
          if (name === "k" || name === "up") return consume(() => moveSubagent(-1))
          if (name === "return" || name === "o") {
            const target = subagents().find(s => s.conversationId === state.selectedSubagentId) ?? subagents()[0]
            if (target) return consume(() => openTranscript(target.conversationId))
          }
        }

        if (state.panelTab === "tasks") {
          if (name === "j" || name === "down") return consume(() => moveTask(1))
          if (name === "k" || name === "up") return consume(() => moveTask(-1))
        }

        if (state.panelTab === "artifacts") {
          if (name === "j" || name === "down") return consume(() => moveArtifact(1))
          if (name === "k" || name === "up") return consume(() => moveArtifact(-1))
        }
      })

      function tabCount(id: PanelTab): string {
        const s = snap()
        if (!s) return ""
        if (id === "board") return s.swarm ? ` (${s.swarm.totalPosts})` : ""
        if (id === "subagents") return s.subagents.length ? ` (${s.subagents.length})` : ""
        if (id === "tasks") return s.tasks.length + s.messages.length ? ` (${s.tasks.length + s.messages.length})` : ""
        if (id === "artifacts") return s.artifacts.length ? ` (${s.artifacts.length})` : ""
        return ""
      }

      return (
        <box
          flexDirection="column"
          flexGrow={1}
          backgroundColor={context.theme.background.base}
          onMouseUp={() => { props.focus() }}
        >
          {/* Header */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            border={["bottom"]}
            borderColor={context.theme.border.base}
            backgroundColor={context.theme.background.raised.base}
          >
            <box flexDirection="row" gap={1} flexShrink={1}>
              <text
                flexShrink={0}
                fg={snap()?.status === "running" || (snap()?.totals.activeWorkers ?? 0) > 0 || (snap()?.totals.activeSubagents ?? 0) > 0
                  ? context.theme.text.feedback.success.base
                  : context.theme.text.muted}
              >
                {snap()?.status === "running" || (snap()?.totals.activeWorkers ?? 0) > 0 || (snap()?.totals.activeSubagents ?? 0) > 0 ? "● LIVE" : "○"}
              </text>
              <text fg={context.theme.text.base} flexShrink={1} wrapMode="none">
                <b>{oneLine(swarm()?.title || snap()?.title || "Antigravity Inspector", Math.max(20, props.width - 28))}</b>
              </text>
              <Show when={(snap()?.totals.totalTokens.total ?? 0) > 0}>
                <text fg={context.theme.text.faint} flexShrink={0} wrapMode="none">
                  {`${formatTokens(snap()!.totals.totalTokens.total)} tok`}
                </text>
              </Show>
            </box>
            <box flexDirection="row" gap={1} flexShrink={0}>
              <Show when={state.overrideConversationId && props.sessionID}>
                <text
                  fg={context.theme.text.feedback.info.base}
                  selectable={false}
                  flexShrink={0}
                  onMouseUp={e => {
                    e.stopPropagation()
                    update(d => { d.overrideConversationId = undefined })
                    void refreshSnapshot(props.sessionID)
                  }}
                >
                  [Session]
                </text>
              </Show>
              <text
                fg={context.theme.text.muted}
                selectable={false}
                flexShrink={0}
                onMouseUp={e => { e.stopPropagation(); void pickSwarm(state.panelTab) }}
              >
                [s]
              </text>
              <text
                fg={context.theme.text.muted}
                selectable={false}
                flexShrink={0}
                onMouseUp={e => { e.stopPropagation(); props.toggleFullscreen() }}
              >
                {props.presentation === "fullscreen" ? "[Split]" : "[Full]"}
              </text>
              <text
                fg={context.theme.text.muted}
                selectable={false}
                flexShrink={0}
                onMouseUp={e => { e.stopPropagation(); props.close() }}
              >
                [×]
              </text>
            </box>
          </box>

          {/* Tab bar */}
          <box
            flexDirection="row"
            gap={compactTabs() ? 1 : 2}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            border={["bottom"]}
            borderColor={context.theme.border.base}
          >
            <For each={TABS}>
              {tab => {
                const active = () => state.panelTab === tab.id
                const label = () => {
                  const count = tabCount(tab.id)
                  const name = compactTabs() && tab.id === "artifacts" ? "Files" : tab.label
                  return compactTabs() ? `${tab.key}:${name}${count.replace(" ", "")}` : `${tab.key} ${name}${count}`
                }
                return (
                  <text
                    fg={active() ? context.theme.text.base : context.theme.text.muted}
                    selectable={false}
                    flexShrink={0}
                    wrapMode="none"
                    onMouseUp={e => {
                      e.stopPropagation()
                      update(d => {
                        d.panelTab = tab.id
                        if (tab.id !== "subagents") d.viewingTranscriptId = undefined
                      })
                    }}
                  >
                    {active() ? <b>{label()}</b> : label()}
                  </text>
                )
              }}
            </For>
          </box>

          {/* Tab Content */}
          <box flexDirection="column" flexGrow={1} padding={1}>
            <Switch>
              {/* TAB 1: LIVE SWARM BOARD */}
              <Match when={state.panelTab === "board"}>
                <Show
                  when={swarm()}
                  fallback={
                    <box flexDirection="column" gap={1}>
                      <text fg={context.theme.text.muted} wrapMode="word">
                        No swarm in this conversation yet. Start one with /swarm &lt;task&gt;, or press [s] to inspect another Antigravity swarm.
                      </text>
                      <Show when={subagents().length > 0}>
                        <text
                          fg={context.theme.text.base}
                          selectable={false}
                          onMouseUp={() => update(d => { d.panelTab = "subagents" })}
                        >
                          {`→ This session has ${subagents().length} subagents. Click here or press [2] to inspect them.`}
                        </text>
                      </Show>
                      <text
                        fg={context.theme.text.feedback.info.base}
                        selectable={false}
                        onMouseUp={() => void pickSwarm("board")}
                      >
                        [s] Browse recent Antigravity swarms
                      </text>
                    </box>
                  }
                >
                  {sw => (
                    <box flexDirection="column" flexGrow={1} gap={1}>
                      {/* Filter / follow status row */}
                      <box flexDirection="row" justifyContent="space-between" flexShrink={0} gap={1}>
                        <box flexDirection="row" gap={1} flexShrink={1}>
                          <text fg={context.theme.text.muted} flexShrink={1} wrapMode="none">
                            {swarmStatusSummary(sw().members)}
                          </text>
                          <Show when={state.filterMember}>
                            <text
                              fg={context.theme.text.feedback.warning.base}
                              selectable={false}
                              flexShrink={0}
                              wrapMode="none"
                              onMouseUp={() => update(d => { d.filterMember = undefined })}
                            >
                              {`· @${state.filterMember} [×]`}
                            </text>
                          </Show>
                        </box>
                        <text
                          fg={state.followBoard ? context.theme.text.feedback.success.base : context.theme.text.faint}
                          selectable={false}
                          flexShrink={0}
                          wrapMode="none"
                          onMouseUp={() => update(d => { d.followBoard = !d.followBoard })}
                        >
                          {state.followBoard ? "Follow: ON" : "Follow: OFF"}
                        </text>
                      </box>

                      <box flexDirection={wide() ? "row" : "column"} flexGrow={1} gap={1}>
                        {/* Roster pane */}
                        <box
                          flexDirection="column"
                          width={wide() ? (props.width >= 112 ? 34 : 30) : undefined}
                          flexShrink={0}
                          border={wide() ? ["right"] : ["bottom"]}
                          borderColor={state.boardPane === "roster" ? context.theme.text.base : context.theme.border.base}
                          paddingRight={wide() ? 1 : 0}
                          paddingBottom={wide() ? 0 : 1}
                        >
                          <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none">
                            <b>{`ROSTER (${sw().members.length})`}</b>
                          </text>
                          <box flexDirection={wide() ? "column" : "row"} flexWrap={wide() ? "no-wrap" : "wrap"} gap={wide() ? 0 : 1}>
                            <For each={sw().members}>
                              {member => {
                                const isSelected = () => selectedMemberObj()?.name === member.name && state.boardPane === "roster"
                                const isFiltered = () => state.filterMember === member.name
                                return (
                                  <box
                                    flexDirection="column"
                                    flexShrink={0}
                                    backgroundColor={isSelected() ? context.theme.background.raised.high : undefined}
                                    onMouseUp={e => {
                                      e.stopPropagation()
                                      update(d => {
                                        d.selectedMember = member.name
                                        d.filterMember = d.filterMember === member.name ? undefined : member.name
                                      })
                                    }}
                                  >
                                    <box flexDirection="row" gap={1}>
                                      <text fg={toneColor(stateTone(member.state))} selectable={false} flexShrink={0} wrapMode="none">
                                        {stateGlyph(member.state)}
                                      </text>
                                      <text
                                        fg={isFiltered()
                                          ? context.theme.text.feedback.warning.base
                                          : member.state === "killed"
                                            ? context.theme.text.faint
                                            : context.theme.text.base}
                                        selectable={false}
                                        flexShrink={0}
                                        wrapMode="none"
                                      >
                                        {`@${member.name}`}
                                      </text>
                                      <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                                        {`${member.postCount}p${member.unreadCount > 0 ? `+${member.unreadCount}` : ""}`}
                                      </text>
                                    </box>
                                    <Show when={wide()}>
                                      <text fg={context.theme.text.faint} wrapMode="none">
                                        {`  ${member.state} · ${shortModel(member.model) || "default"} · ${formatTokens(member.tokens.total)}`}
                                      </text>
                                    </Show>
                                  </box>
                                )
                              }}
                            </For>
                          </box>
                        </box>

                        {/* Right column: Posts feed + Selected message detail */}
                        <box flexDirection="column" flexGrow={1} gap={1}>
                          {/* Posts list */}
                          <box
                            flexDirection="column"
                            flexGrow={1}
                            minHeight={5}
                            border={["bottom"]}
                            borderColor={state.boardPane === "posts" ? context.theme.text.base : context.theme.border.base}
                          >
                            <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none">
                              <b>{`BOARD POSTS (${visiblePosts().length}/${sw().totalPosts})`}</b>
                            </text>
                            <scrollbox ref={el => { postsScroll = el }} flexGrow={1} scrollY={true} stickyScroll={state.followBoard} stickyStart="bottom">
                              <For each={visiblePosts()}>
                                {post => {
                                  const selected = () => selectedPost()?.seq === post.seq
                                  const previewText = () => (post.isDone ? post.text.replace(/^\[done\]\s*/i, "") : post.text)
                                  const badgeLen = (post.kind === "brief" ? 8 : 0) + (post.isDone ? 7 : 0)
                                  const rosterCols = wide() ? (props.width >= 112 ? 36 : 32) : 0
                                  const snippetBudget = () => Math.max(16, props.width - rosterCols - 20 - post.agent.length - badgeLen)
                                  return (
                                    <box
                                      id={`post-${post.seq}`}
                                      flexDirection="row"
                                      flexShrink={0}
                                      gap={1}
                                      backgroundColor={selected() ? context.theme.background.raised.high : undefined}
                                      onMouseUp={e => {
                                        e.stopPropagation()
                                        update(d => {
                                          d.selectedPostSeq = post.seq
                                          d.followBoard = false
                                          d.boardPane = "posts"
                                        })
                                      }}
                                    >
                                      <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                                        {`#${String(post.seq).padStart(2, " ")}`}
                                      </text>
                                      <text
                                        fg={post.agent === "coordinator" ? context.theme.text.feedback.info.base : context.theme.text.base}
                                        selectable={false}
                                        flexShrink={0}
                                        wrapMode="none"
                                      >
                                        <b>{`@${post.agent}`}</b>
                                      </text>
                                      <Show when={post.kind === "brief"}>
                                        <text fg={context.theme.text.feedback.warning.base} selectable={false} flexShrink={0} wrapMode="none">
                                          [brief]
                                        </text>
                                      </Show>
                                      <Show when={post.isDone}>
                                        <text fg={context.theme.text.feedback.success.base} selectable={false} flexShrink={0} wrapMode="none">
                                          [done]
                                        </text>
                                      </Show>
                                      <text
                                        fg={selected() ? context.theme.text.base : context.theme.text.muted}
                                        selectable={false}
                                        flexGrow={1}
                                        flexShrink={1}
                                        wrapMode="none"
                                      >
                                        {oneLine(previewText(), snippetBudget())}
                                      </text>
                                      <Show when={post.time}>
                                        <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                                          {shortTime(post.time)}
                                        </text>
                                      </Show>
                                    </box>
                                  )
                                }}
                              </For>
                            </scrollbox>
                          </box>

                          {/* Message detail */}
                          <box flexDirection="column" flexGrow={1} minHeight={6}>
                            <Show
                              when={selectedPost()}
                              fallback={<text fg={context.theme.text.faint}>No board posts yet.</text>}
                            >
                              {post => (
                                <box flexDirection="column" flexGrow={1}>
                                  <box flexDirection="row" justifyContent="space-between" flexShrink={0} gap={1}>
                                    <text fg={context.theme.text.base} flexGrow={1} flexShrink={1} wrapMode="none">
                                      <b>{`#${post().seq} @${post().agent}`}</b>
                                      {post().mentions.length ? ` → ${post().mentions.map(m => `@${m}`).join(" ")}` : ""}
                                    </text>
                                    <box flexDirection="row" gap={1} flexShrink={0}>
                                      <text fg={context.theme.text.faint} flexShrink={0} wrapMode="none">{shortTime(post().time)}</text>
                                      <text
                                        fg={context.theme.text.feedback.info.base}
                                        selectable={false}
                                        flexShrink={0}
                                        wrapMode="none"
                                        onMouseUp={e => {
                                          e.stopPropagation()
                                          const m = members().find(x => x.name === post().agent)
                                          if (m?.conversationId) openTranscript(m.conversationId)
                                        }}
                                      >
                                        [o:log]
                                      </text>
                                    </box>
                                  </box>
                                  <scrollbox flexGrow={1} scrollY={true}>
                                    <text fg={context.theme.text.base} wrapMode="word">
                                      {post().text}
                                    </text>
                                    <Show when={post().screenshots.length > 0}>
                                      <box flexDirection="column" paddingTop={1}>
                                        <For each={post().screenshots}>
                                          {shot => (
                                            <text fg={context.theme.text.feedback.info.base} wrapMode="word">
                                              {`Screenshot: ${shot.path}${shot.caption ? ` — ${shot.caption}` : ""}`}
                                            </text>
                                          )}
                                        </For>
                                      </box>
                                    </Show>
                                  </scrollbox>
                                </box>
                              )}
                            </Show>
                          </box>
                        </box>
                      </box>
                    </box>
                  )}
                </Show>
              </Match>

              {/* TAB 2: SUBAGENTS & WORKERS + LIVE TRANSCRIPT VIEWER */}
              <Match when={state.panelTab === "subagents"}>
                <Show
                  when={state.viewingTranscriptId}
                  fallback={
                    <Show
                      when={subagents().length > 0 || !!snap()?.antigravityId}
                      fallback={<text fg={context.theme.text.muted}>No Antigravity subagents in this session.</text>}
                    >
                      <box flexDirection="column" flexGrow={1} gap={1}>
                        <box flexDirection="row" justifyContent="space-between" flexShrink={0} gap={1}>
                          <text fg={context.theme.text.muted} flexShrink={1} wrapMode="none">
                            <b>{`SUBAGENTS & WORKERS (${subagents().length})`}</b>
                          </text>
                          <Show when={snap()?.antigravityId}>
                            <text
                              fg={context.theme.text.feedback.info.base}
                              selectable={false}
                              flexShrink={0}
                              wrapMode="none"
                              onMouseUp={() => openTranscript(snap()!.antigravityId)}
                            >
                              [Coordinator log]
                            </text>
                          </Show>
                        </box>
                        <scrollbox ref={el => { subagentsScroll = el }} flexGrow={1} scrollY={true}>
                          <Show
                            when={subagents().length > 0}
                            fallback={<text fg={context.theme.text.faint}>No child subagents or workers spawned yet.</text>}
                          >
                            <For each={subagents()}>
                              {(sub: SubagentInfo) => {
                                const selected = () => state.selectedSubagentId === sub.conversationId
                                const indent = "  ".repeat(Math.max(0, sub.depth - 1))
                                const stepLabel = `${sub.stepCount} ${sub.stepCount === 1 ? "step" : "steps"}`
                                return (
                                  <box
                                    id={`sub-${sub.conversationId}`}
                                    flexDirection="column"
                                    flexShrink={0}
                                    paddingBottom={1}
                                    backgroundColor={selected() ? context.theme.background.raised.high : undefined}
                                    onMouseUp={e => {
                                      e.stopPropagation()
                                      openTranscript(sub.conversationId)
                                    }}
                                  >
                                    <box flexDirection="row" justifyContent="space-between" gap={1}>
                                      <box flexDirection="row" gap={1} flexShrink={1}>
                                        <text fg={toneColor(stateTone(sub.state))} selectable={false} flexShrink={0} wrapMode="none">
                                          {`${indent}${sub.depth > 1 ? "└─ " : ""}${stateGlyph(sub.state)}`}
                                        </text>
                                        <text fg={context.theme.text.base} selectable={false} flexShrink={1} wrapMode="none">
                                          <b>{sub.isSwarmWorker ? `@${sub.swarmMemberName}` : sub.role}</b>
                                        </text>
                                        <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                                          {wide() ? `[${sub.typeName}] · ${sub.state}` : sub.state}
                                        </text>
                                      </box>
                                      <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">
                                        {[shortModel(sub.model), stepLabel, `${formatTokens(sub.tokens.total)} tok`].filter(Boolean).join(" · ")}
                                      </text>
                                    </box>
                                    <Show when={sub.lastActivity}>
                                      <text fg={context.theme.text.muted} wrapMode="none">
                                        {`${indent}  ↳ ${oneLine(sub.lastActivity, Math.max(24, props.width - 10))}`}
                                      </text>
                                    </Show>
                                  </box>
                                )
                              }}
                            </For>
                          </Show>
                        </scrollbox>
                      </box>
                    </Show>
                  }
                >
                  <box flexDirection="column" flexGrow={1} gap={1}>
                    <box flexDirection="row" justifyContent="space-between" flexShrink={0} gap={1} border={["bottom"]} borderColor={context.theme.border.base}>
                      <box flexDirection="row" gap={1} flexGrow={1} flexShrink={1}>
                        <text
                          fg={context.theme.text.feedback.info.base}
                          selectable={false}
                          flexShrink={0}
                          wrapMode="none"
                          onMouseUp={() => update(d => { d.viewingTranscriptId = undefined })}
                        >
                          [← Back]
                        </text>
                        <text fg={context.theme.text.base} flexGrow={1} flexShrink={1} wrapMode="none">
                          <b>{transcriptData()?.title || state.viewingTranscriptId?.slice(0, 8)}</b>
                          {transcriptData()?.model ? ` · ${shortModel(transcriptData()!.model)}` : ""}
                          {transcriptData() ? ` · ${transcriptData()!.status} · ${transcriptData()!.totalSteps}s · ${formatTokens(transcriptData()!.tokens.total)}` : ""}
                        </text>
                      </box>
                      <text
                        fg={context.theme.text.muted}
                        selectable={false}
                        flexShrink={0}
                        wrapMode="none"
                        onMouseUp={() => state.viewingTranscriptId && void loadTranscript(state.viewingTranscriptId)}
                      >
                        [r]
                      </text>
                    </box>
                    <Show
                      when={!transcriptLoading() || transcriptData()}
                      fallback={<text fg={context.theme.text.faint}>Loading transcript…</text>}
                    >
                      <Show
                        when={transcriptData() && transcriptData()!.entries.length > 0}
                        fallback={<text fg={context.theme.text.muted}>No transcript entries recorded yet.</text>}
                      >
                        <scrollbox flexGrow={1} scrollY={true} stickyScroll={true} stickyStart="bottom">
                          <For each={transcriptData()!.entries}>
                            {entry => (
                              <box flexDirection="column" paddingBottom={1}>
                                <box flexDirection="row" gap={1}>
                                  <text fg={context.theme.text.faint}>{`#${entry.stepIndex}`}</text>
                                  <text
                                    fg={entry.kind === "assistant"
                                      ? context.theme.text.feedback.success.base
                                      : entry.kind === "tool"
                                        ? context.theme.text.feedback.info.base
                                        : entry.kind === "user"
                                          ? context.theme.text.feedback.warning.base
                                          : context.theme.text.muted}
                                  >
                                    <b>{`[${entry.kind}] ${entry.title}`}</b>
                                  </text>
                                  <text fg={context.theme.text.faint}>{shortTime(entry.at)}</text>
                                </box>
                                <text fg={entry.kind === "thinking" || entry.kind === "system" ? context.theme.text.muted : context.theme.text.base} wrapMode="word">
                                  {entry.text}
                                </text>
                              </box>
                            )}
                          </For>
                        </scrollbox>
                      </Show>
                    </Show>
                  </box>
                </Show>
              </Match>

              {/* TAB 3: SWARM PLAN & THREADS */}
              <Match when={state.panelTab === "plan"}>
                <Show
                  when={swarm()?.plan}
                  fallback={<text fg={context.theme.text.muted}>No swarm plan recorded for this conversation.</text>}
                >
                  {plan => (
                    <scrollbox flexGrow={1} scrollY={true}>
                      <box flexDirection="column" gap={1}>
                        <box flexDirection="column">
                          <text fg={context.theme.text.base}>
                            <b>{plan().goalTitle || swarm()?.title}</b>
                          </text>
                          <Show when={plan().goalLine}>
                            <text fg={context.theme.text.muted} wrapMode="word">{plan().goalLine}</text>
                          </Show>
                        </box>
                        <For each={plan().threads}>
                          {thread => (
                            <box flexDirection="column" border={["top"]} borderColor={context.theme.border.base} paddingTop={1}>
                              <text fg={context.theme.text.base}><b>{thread.title}</b></text>
                              <Show when={thread.goal}>
                                <text fg={context.theme.text.muted} wrapMode="word">{thread.goal}</text>
                              </Show>
                              <For each={thread.tasks}>
                                {workerName => {
                                  const m = () => members().find(x => x.name === workerName)
                                  return (
                                    <box
                                      flexDirection="column"
                                      paddingLeft={2}
                                      onMouseUp={() => {
                                        const found = m()
                                        if (found?.conversationId) openTranscript(found.conversationId)
                                      }}
                                    >
                                      <box flexDirection="row" gap={1}>
                                        <text fg={toneColor(stateTone(m()?.state ?? "idle"))}>
                                          {stateGlyph(m()?.state ?? "idle")}
                                        </text>
                                        <text fg={context.theme.text.base}><b>{`@${workerName}`}</b></text>
                                        <text fg={context.theme.text.faint}>
                                          {`${m()?.state ?? "unknown"}${m()?.model ? ` · ${shortModel(m()!.model)}` : ""}`}
                                        </text>
                                      </box>
                                      <Show when={plan().tasks[workerName]}>
                                        <text fg={context.theme.text.muted} wrapMode="word">
                                          {`  ${plan().tasks[workerName]}`}
                                        </text>
                                      </Show>
                                    </box>
                                  )
                                }}
                              </For>
                            </box>
                          )}
                        </For>
                      </box>
                    </scrollbox>
                  )}
                </Show>
              </Match>

              {/* TAB 4: BACKGROUND TASKS & MESSAGES */}
              <Match when={state.panelTab === "tasks"}>
                <Show
                  when={tasks().length > 0 || (snap()?.messages.length ?? 0) > 0}
                  fallback={<text fg={context.theme.text.muted}>No background tasks or timer messages in this conversation.</text>}
                >
                  <box flexDirection={wide() ? "row" : "column"} flexGrow={1} gap={1}>
                    <box
                      flexDirection="column"
                      width={wide() ? 32 : undefined}
                      height={wide() ? undefined : 10}
                      flexShrink={0}
                      border={wide() ? ["right"] : ["bottom"]}
                      borderColor={context.theme.border.base}
                      paddingRight={wide() ? 1 : 0}
                      paddingBottom={wide() ? 0 : 1}
                    >
                      <scrollbox ref={el => { tasksScroll = el }} flexGrow={1} scrollY={true}>
                        <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none"><b>{`TASKS (${tasks().length})`}</b></text>
                        <For each={tasks()}>
                          {(task: TaskLogInfo) => {
                            const selected = () => state.selectedTaskName === task.name
                            return (
                              <box
                                id={`task-${task.name}`}
                                flexDirection="column"
                                flexShrink={0}
                                backgroundColor={selected() ? context.theme.background.raised.high : undefined}
                                onMouseUp={() => update(d => { d.selectedTaskName = task.name })}
                              >
                                <box flexDirection="row" justifyContent="space-between" gap={1}>
                                  <text fg={context.theme.text.base} selectable={false} flexShrink={1} wrapMode="none">{task.id}</text>
                                  <text fg={context.theme.text.faint} selectable={false} flexShrink={0} wrapMode="none">{formatBytes(task.size)}</text>
                                </box>
                                <Show when={task.preview}>
                                  <text fg={context.theme.text.muted} wrapMode="none">{oneLine(task.preview, wide() ? 28 : Math.max(28, props.width - 6))}</text>
                                </Show>
                              </box>
                            )
                          }}
                        </For>
                        <Show when={(snap()?.messages.length ?? 0) > 0}>
                          <box flexDirection="column" flexShrink={0} paddingTop={1}>
                            <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none"><b>{`MESSAGES & TIMERS (${snap()!.messages.length})`}</b></text>
                            <For each={snap()!.messages.slice(0, 12)}>
                              {msg => (
                                <box flexDirection="column" flexShrink={0}>
                                  <text fg={msg.unread ? context.theme.text.feedback.warning.base : context.theme.text.base} wrapMode="none">
                                    {`${msg.unread ? "● " : "○ "}${oneLine(msg.title, wide() ? 28 : Math.max(28, props.width - 8))}`}
                                  </text>
                                  <text fg={context.theme.text.faint} wrapMode="none">{oneLine(msg.content, wide() ? 28 : Math.max(28, props.width - 6))}</text>
                                </box>
                              )}
                            </For>
                          </box>
                        </Show>
                      </scrollbox>
                    </box>
                    <box flexDirection="column" flexGrow={1}>
                      <Show
                        when={!fileLoading() || fileData()?.kind === "task"}
                        fallback={<text fg={context.theme.text.faint}>Loading task output…</text>}
                      >
                        <Show
                          when={fileData()?.kind === "task" ? fileData()!.file : null}
                          fallback={<text fg={context.theme.text.faint}>Select a background task log to view output.</text>}
                        >
                          {file => (
                            <box flexDirection="column" flexGrow={1}>
                              <text fg={context.theme.text.base} flexShrink={0} wrapMode="none">
                                <b>{file().name}</b>
                                {` · ${formatBytes(file().size)}${file().truncated ? " (tail)" : ""}`}
                              </text>
                              <scrollbox flexGrow={1} scrollY={true} stickyScroll={true} stickyStart="bottom">
                                <text fg={context.theme.text.muted} wrapMode="word">{file().content}</text>
                              </scrollbox>
                            </box>
                          )}
                        </Show>
                      </Show>
                    </box>
                  </box>
                </Show>
              </Match>

              {/* TAB 5: ARTIFACTS */}
              <Match when={state.panelTab === "artifacts"}>
                <Show
                  when={artifacts().length > 0}
                  fallback={<text fg={context.theme.text.muted}>No artifacts generated by this session or its subagents yet.</text>}
                >
                  <box flexDirection={wide() ? "row" : "column"} flexGrow={1} gap={1}>
                    <box
                      flexDirection="column"
                      width={wide() ? 32 : undefined}
                      height={wide() ? undefined : 8}
                      flexShrink={0}
                      border={wide() ? ["right"] : ["bottom"]}
                      borderColor={context.theme.border.base}
                      paddingRight={wide() ? 1 : 0}
                      paddingBottom={wide() ? 0 : 1}
                    >
                      <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none"><b>{`ARTIFACTS (${artifacts().length})`}</b></text>
                      <scrollbox ref={el => { artifactsScroll = el }} flexGrow={1} scrollY={true}>
                        <For each={artifacts()}>
                          {(art: ArtifactInfo) => {
                            const key = `${art.ownerId}:${art.name}`
                            const selected = () => state.selectedArtifactKey === key
                            return (
                              <box
                                id={`art-${key}`}
                                flexDirection="column"
                                flexShrink={0}
                                backgroundColor={selected() ? context.theme.background.raised.high : undefined}
                                onMouseUp={() => update(d => { d.selectedArtifactKey = key })}
                              >
                                <text fg={context.theme.text.base} selectable={false} wrapMode="none">
                                  {`${art.kind === "image" ? "▣ " : "▤ "}${oneLine(art.name, wide() ? 26 : Math.max(26, props.width - 8))}`}
                                </text>
                                <text fg={context.theme.text.faint} selectable={false} wrapMode="none">
                                  {`  ${art.ownerLabel} · ${formatBytes(art.size)}`}
                                </text>
                              </box>
                            )
                          }}
                        </For>
                      </scrollbox>
                    </box>
                    <box flexDirection="column" flexGrow={1}>
                      <Show
                        when={!fileLoading() || fileData()?.kind === "artifact"}
                        fallback={<text fg={context.theme.text.faint}>Loading artifact…</text>}
                      >
                        <Show
                          when={fileData()?.kind === "artifact" ? fileData()!.file : null}
                          fallback={<text fg={context.theme.text.faint}>Select an artifact to inspect.</text>}
                        >
                          {file => (
                            <box flexDirection="column" flexGrow={1}>
                              <text fg={context.theme.text.base} flexShrink={0} wrapMode="none">
                                <b>{file().name}</b>
                                {` · ${formatBytes(file().size)}`}
                              </text>
                              <text fg={context.theme.text.faint} flexShrink={0} wrapMode="none">{file().path}</text>
                              <scrollbox flexGrow={1} scrollY={true}>
                                <text fg={context.theme.text.base} wrapMode="word">{file().content}</text>
                              </scrollbox>
                            </box>
                          )}
                        </Show>
                      </Show>
                    </box>
                  </box>
                </Show>
              </Match>
            </Switch>
          </box>

          {/* Footer key hints */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            flexShrink={0}
            gap={1}
            paddingLeft={1}
            paddingRight={1}
            border={["top"]}
            borderColor={context.theme.border.base}
            backgroundColor={context.theme.background.raised.base}
          >
            <text fg={context.theme.text.faint} flexGrow={1} flexShrink={1} wrapMode="none">
              {state.viewingTranscriptId
                ? "Esc back · r refresh · z full · q close"
                : state.panelTab === "board"
                  ? (wide()
                    ? "1-5 tabs · j/k move · Tab pane · p filter · o log · f follow · z full · s switch · q close"
                    : "1-5 · j/k · p filter · o log · f follow · z full · s switch · q")
                  : (wide()
                    ? "1-5 tabs · j/k move · Enter inspect · z fullscreen · s switch · r refresh · q close"
                    : "1-5 · j/k · Enter · z full · s switch · r refresh · q")}
            </text>
            <Show when={snap()?.updatedAt}>
              <text fg={context.theme.text.faint} flexShrink={0} wrapMode="none">
                {ago(snap()!.updatedAt, now())}
              </text>
            </Show>
          </box>
        </box>
      )
    }

    // Register UI slots if available on context (keeps unit tests with minimal mock contexts safe).
    const removeSlots: (() => void)[] = []
    if (context.ui?.slot) {
      removeSlots.push(
        context.ui.slot({
          append: "session.composer.top",
          render: ({ sessionID }) => <ComposerStrip sessionID={sessionID} />,
        }),
      )
      removeSlots.push(
        context.ui.slot({
          append: "sidebar.content",
          render: ({ sessionID }) => <SidebarSection sessionID={sessionID} />,
        }),
      )
      removeSlots.push(
        context.ui.slot({
          append: "session.panel",
          render: input => (
            <Show when={input.name === PANEL_NAME}>
              <InspectorPanel {...input} />
            </Show>
          ),
        }),
      )
    }

    // Global: a base-mode layer's slash and palette commands aren't offered in OpenCode 2.6.4+.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "antigravity-login.resume",
          title: "Resume Antigravity conversation",
          description: "Search and reopen an Antigravity conversation in this directory",
          group: "Antigravity",
          palette: true,
          slash: { name: "antigravity" },
          run: () => {
            void resume(context).catch(() =>
              context.ui.toast.show({ message: "Could not list Antigravity sessions.", variant: "error" }),
            )
          },
        },
        {
          id: "antigravity-login.swarm-board",
          title: "Antigravity: open live Swarm Board",
          description: "Monitor swarm roster, shared board posts, plan, and worker transcripts",
          group: "Antigravity",
          palette: true,
          bind: "alt+s",
          slash: { name: "swarm-board", aliases: ["agy-board", "agy-swarm"] },
          run: (_input, event) => {
            if (event && context.ui?.panel?.current?.()?.name === PANEL_NAME && state.panelTab === "board") {
              context.ui.panel.close()
              return
            }
            void openInspector("board")
          },
        },
        {
          id: "antigravity-login.agents",
          title: "Antigravity: inspect subagents & workers",
          description: "View active and completed Antigravity subagents, nested subagents, and live transcripts",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-agents", aliases: ["subagents", "agy-subagents"] },
          run: () => {
            void openInspector("subagents")
          },
        },
        {
          id: "antigravity-login.swarms",
          title: "Antigravity: switch swarm / subagent session",
          description: "Browse and inspect any recent Antigravity swarm or subagent run",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-swarms" },
          run: () => {
            void pickSwarm()
          },
        },
        {
          id: "antigravity-login.tasks",
          title: "Antigravity: inspect background tasks & timers",
          description: "View Antigravity background command task logs and scheduled wakeup messages",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-tasks", aliases: ["agy-jobs"] },
          run: () => {
            void openInspector("tasks")
          },
        },
        {
          id: "antigravity-login.artifacts",
          title: "Antigravity: browse artifacts & screenshots",
          description: "Inspect generated plans, walkthroughs, reports, and screenshots",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-artifacts", aliases: ["agy-artifact"] },
          run: () => {
            void openInspector("artifacts")
          },
        },
        {
          id: "antigravity-login.context",
          title: "Antigravity: context & token breakdown",
          description: "Show Antigravity session context window and coordinator/subagent token totals",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-context" },
          run: () => {
            void showContextDialog()
          },
        },
        {
          id: "antigravity-login.commands",
          title: "Antigravity: browse all slash commands",
          description: "Search and run all Antigravity workflows, inspector panels, and skills",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-commands" },
          run: () => {
            void openCommandsPicker()
          },
        },
        {
          id: "antigravity-login.changelog",
          title: "Antigravity: CLI release notes",
          description: "View recent Antigravity CLI changelog entries",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-changelog" },
          run: () => {
            void showChangelogDialog()
          },
        },
      ],
    }))

    return () => {
      clearInterval(pollTimer)
      for (const unsub of unsubs) unsub()
      for (const remove of removeSlots) remove()
    }
  },
})
