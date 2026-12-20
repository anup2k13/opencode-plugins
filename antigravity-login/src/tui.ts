import type { Plugin } from "@opencode/plugin/tui"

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
      options.push({
        title: session.title || session.id, value: session.id,
        description: session.model.id, footer: new Date(session.time.updated).toLocaleDateString(),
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

export default {
  id: "antigravity-login.tui",
  setup(context) {
    // Global: a base-mode layer's slash and palette commands aren't offered in OpenCode 2.6.4+.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "antigravity-login.resume", title: "Resume Antigravity conversation",
        group: "Antigravity", palette: true, slash: { name: "antigravity" },
        run: () => {
          void resume(context).catch(() => context.ui.toast.show({ message: "Could not list Antigravity sessions.", variant: "error" }))
        },
      }],
    }))
  },
} satisfies Plugin.Definition
