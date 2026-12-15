/**
 * Contract between the server part (which holds the credentials and calls the
 * providers) and the TUI part (which only ever sees percentages and times).
 */

const nullableNumber = { anyOf: [{ type: "number" }, { type: "null" }] }

const usageWindow = {
  type: "object",
  properties: {
    key: { type: "string", enum: ["five_hour", "weekly"] },
    group: { type: "string" },
    usedPercent: { type: "number" },
    resetsAt: nullableNumber,
    windowMs: { type: "number" },
    limited: { type: "boolean" },
  },
  required: ["key", "usedPercent", "resetsAt", "limited"],
  additionalProperties: false,
}

export const UsageLimits = {
  id: "opencode-usage-limits",
  methods: {
    usage: {
      input: {
        type: "object",
        properties: {
          integrationID: { type: "string" },
          /** Skip the short server-side cache. */
          refresh: { type: "boolean" },
        },
        required: ["integrationID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "unsupported", "error"] },
          message: { type: "string" },
          plan: { anyOf: [{ type: "string" }, { type: "null" }] },
          via: { anyOf: [{ type: "string" }, { type: "null" }] },
          windows: { type: "array", items: usageWindow },
          checkedAt: { type: "number" },
        },
        required: ["status", "message", "plan", "via", "windows", "checkedAt"],
        additionalProperties: false,
      },
    },
  },
  events: {},
}
