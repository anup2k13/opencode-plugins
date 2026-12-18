import type { FormView, HostApi, ModelRef, PermissionView } from "../../src/control/compat.ts"

/** In-memory HostApi for executor and controller tests. Records every effect in `calls`. */
export class FakeHost implements HostApi {
  version = "2.6.3"
  calls: string[] = []
  reachable = new Set(["session.new", "session.tab.next", "session.tab.select.2", "session.compact"])
  modeValue = "base"
  current: { type: "home" } | { type: "session"; sessionID: string } = { type: "home" }
  status: Record<string, "idle" | "running"> = {}
  titles: Record<string, string> = { ses_a: "Auth refactor" }
  permissions: PermissionView[] = []
  forms: FormView[] = []
  variantList = ["low", "high"]
  replies: Record<string, string> = {}
  nextSession = 1
  failNext?: Error

  private record(call: string) {
    this.calls.push(call)
    if (this.failNext) {
      const e = this.failNext
      this.failNext = undefined
      throw e
    }
  }

  isReachable = (id: string) => this.reachable.has(id)
  dispatch = (id: string, input?: string) => {
    if (!this.reachable.has(id)) return false
    this.record(`dispatch ${id}${input ? " " + input : ""}`)
    return true
  }
  mode = () => this.modeValue
  route = () => this.current
  openSession = (sessionID: string) => {
    this.record(`open ${sessionID}`)
    this.current = { type: "session", sessionID }
  }
  goHome = () => {
    this.current = { type: "home" }
  }
  tabsEnabled = () => true
  tabs = () => []
  focusTab = () => true
  closeTab = () => true
  createSession = async (input: { title?: string; agent?: string; model?: ModelRef; id?: string }) => {
    const id = `ses_new${this.nextSession++}`
    this.record(`create ${id}${input.model ? " model=" + input.model.modelID : ""}${input.agent ? " agent=" + input.agent : ""}`)
    return { id }
  }
  sessionStatus = (sid: string) => this.status[sid] ?? "idle"
  sessionFamily = (sid: string) => [sid]
  sessionTitle = (sid: string) => this.titles[sid]
  sessionCost = () => 0.42
  prompt = async (sid: string, input: { id: string; text: string; delivery: "steer" | "queue" }) => {
    this.record(`prompt ${sid} ${input.delivery} ${input.text}`)
    return { id: input.id }
  }
  interrupt = async (sid: string) => {
    this.record(`interrupt ${sid}`)
    return { interrupted: this.status[sid] === "running" }
  }
  background = async (sid: string) => this.record(`background ${sid}`)
  compact = async (sid: string) => this.record(`compact ${sid}`)
  switchModel = async (sid: string, m: ModelRef) => this.record(`model ${sid} ${m.modelID}`)
  switchAgent = async (sid: string, a: string) => this.record(`agent ${sid} ${a}`)
  runCommand = async (sid: string, name: string, args: string) => this.record(`command ${sid} ${name} ${args}`)
  mcp = async (name: string, op: string) => this.record(`mcp ${op} ${name}`)
  shell = async (sid: string, input: { id: string; command: string }) => this.record(`shell ${sid} ${input.command}`)
  lastAssistantText = (sid: string) => this.replies[sid]
  pendingPermissions = () => this.permissions
  replyPermission = async (sid: string, rid: string, decision: "once" | "reject") => {
    this.record(`permission ${sid} ${rid} ${decision}`)
    this.permissions = decision === "reject" ? this.permissions.filter((p) => p.sessionID !== sid) : this.permissions.filter((p) => p.id !== rid)
  }
  pendingForms = () => this.forms
  replyForm = async (sid: string, fid: string, answer: Record<string, unknown>) => this.record(`form ${sid} ${fid} ${JSON.stringify(answer)}`)
  cancelForm = async (sid: string, fid: string) => this.record(`cancelForm ${sid} ${fid}`)
  currentModel = () => ({ providerID: "anthropic", modelID: "claude-opus-5-5" })
  variants = () => this.variantList
  setVariant = (v: string | undefined) => v === undefined || this.variantList.includes(v)
  generateText = async () => "{}"
}
