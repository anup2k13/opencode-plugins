import type { Plugin } from "@opencode/plugin"
import type { RequestPermissionRequest, ElicitationSchema, CreateElicitationResponse } from "@agentclientprotocol/sdk/unstable"

export const modes = [
  { value: "default", label: "Default", description: "Ask according to Antigravity CLI rules." },
  { value: "accept-edits", label: "Accept edits", description: "Approve workspace edits automatically." },
  { value: "auto", label: "Auto", description: "Approve edits and safe commands. Review risky commands." },
  { value: "plan", label: "Plan", description: "Plan first and decline tool permission requests." },
  { value: "turbo", label: "Turbo (skip permissions)", description: "Skip CLI approvals for this session, including commands and edits." },
] as const

export type Mode = typeof modes[number]["value"]

export function permissionMode(value: unknown): Mode {
  const mode = modes.find(m => m.value === value)
  if (!mode) throw new Error(`Unknown Antigravity permission mode. Choose ${modes.map(m => m.value).join(", ")}.`)
  return mode.value
}

type Choice = { value: string; label: string; description?: string }

export function approvalChoices(request: RequestPermissionRequest): Choice[] {
  const question = request.toolCall.toolCallId.startsWith("interaction_")
  const result = request.options.flatMap(option => {
    if (!option.optionId) return []
    if (question) return [{ value: option.optionId, label: option.name || option.optionId }]
    const label = { allow_once: "Allow once", allow_always: "Allow always", reject_once: "Deny", reject_always: "Always deny" }[option.kind]
    if (!label) return []
    const warning = option._meta?.["agy.security.warning"] as { message?: string; title?: string } | undefined
    const description = [option.name, warning?.message || warning?.title].filter(s => s && s !== label).join(" — ")
    return [{ value: option.optionId, label, description }]
  })
  // The first focused item must not accidentally persist an approval.
  if (question) return result
  const order = ["Allow once", "Deny", "Allow always", "Always deny"]
  return result.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label))
}

export async function choose(ctx: Plugin.Context, sessionID: string, signal: AbortSignal,
  title: string, options: readonly Choice[], description?: string, current?: string) {
  if (!options.length || signal.aborted) return
  const answer = await form(ctx, sessionID, signal, title,
    [{ key: "choice", type: "string", title, description, required: true, options, default: current }])
  return typeof answer?.choice === "string" ? answer.choice : undefined
}

type Fields = Parameters<Plugin.Context["session"]["form"]["create"]>[0]["fields"]
type Choices = { enum?: string[]; enumNames?: string[]; oneOf?: { const: string; title?: string }[] }

function choices(schema: Choices) {
  return schema.oneOf?.map(o => ({ value: o.const, label: o.title || o.const })) ??
    schema.enum?.map((value, i) => ({ value, label: schema.enumNames?.[i] || value }))
}

export function questionFields(schema: ElicitationSchema): Fields | undefined {
  const fields: Fields[number][] = []
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    const base = { key, title: String(prop.title || key), required: schema.required?.includes(key),
      description: typeof prop.description === "string" ? prop.description : undefined }
    switch (prop.type) {
      case "string": fields.push({ ...base, type: "string", options: choices(prop as Choices) }); break
      case "integer": case "number": case "boolean": fields.push({ ...base, type: prop.type }); break
      case "array": {
        const options = choices((prop.items ?? {}) as Choices)
        if (!options?.length) return
        fields.push({ ...base, type: "multiselect", options })
        break
      }
      default: return
    }
  }
  if (fields.length) return [fields[0], ...fields.slice(1)]
}

export async function ask(ctx: Plugin.Context, sessionID: string, signal: AbortSignal, title: string,
  schema: ElicitationSchema): Promise<CreateElicitationResponse> {
  const fields = questionFields(schema)
  const answer = fields && await form(ctx, sessionID, signal, title, fields)
  if (!answer) return { action: "cancel" }
  return { action: "accept", content: structuredClone(answer) }
}

// Subscribe before creating the form so an immediate reply can't be missed.
async function form(ctx: Plugin.Context, sessionID: string, signal: AbortSignal, title: string, fields: Fields) {
  signal.throwIfAborted()
  const stop = new AbortController()
  const events = ctx.event.subscribe({ types: ["form.replied", "form.cancelled"], signal: AbortSignal.any([signal, stop.signal]) })
  const iterator = events[Symbol.asyncIterator]()
  let next = iterator.next()
  let pending: Awaited<ReturnType<typeof ctx.session.form.create>> | undefined
  try {
    pending = await ctx.session.form.create({ sessionID, title, fields })
    while (!signal.aborted) {
      const event = await next
      if (event.done) return
      const { value } = event
      if (value.data.sessionID === sessionID && value.data.id === pending.id) {
        pending = undefined
        if (value.type === "form.replied") return value.data.answer
        return
      }
      next = iterator.next()
    }
  } finally {
    stop.abort()
    await next.catch(() => {})
    await iterator.return?.()
    if (pending) await ctx.session.form.cancel({ sessionID, formID: pending.id }).catch(() => {})
  }
}
