/**
 * Contract between the server part (which holds credentials, calls providers,
 * and persists the SQLite monthly history) and the TUI part.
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

const usageTokens = {
  type: "object",
  properties: {
    input: { type: "number" },
    output: { type: "number" },
    reasoning: { type: "number" },
    cache: {
      type: "object",
      properties: {
        read: { type: "number" },
        write: { type: "number" },
      },
      required: ["read", "write"],
      additionalProperties: false,
    },
  },
  required: ["input", "output", "reasoning", "cache"],
  additionalProperties: false,
}

const statsModelRow = {
  type: "object",
  properties: {
    model: {
      type: "object",
      properties: {
        providerID: { type: "string" },
        id: { type: "string" },
      },
      required: ["providerID", "id"],
      additionalProperties: false,
    },
    steps: { type: "number" },
    tokens: usageTokens,
  },
  required: ["model", "steps", "tokens"],
  additionalProperties: false,
}

const statsLike = {
  type: "object",
  properties: {
    sessions: { type: "number" },
    subagents: { type: "number" },
    prompts: { type: "number" },
    steps: { type: "number" },
    tokens: usageTokens,
    models: { type: "array", items: statsModelRow },
  },
  required: ["sessions", "subagents", "prompts", "steps", "tokens", "models"],
  additionalProperties: false,
}

const tokenTotals = {
  type: "object",
  properties: {
    input: { type: "number" },
    output: { type: "number" },
    reasoning: { type: "number" },
    cacheRead: { type: "number" },
    cacheWrite: { type: "number" },
    total: { type: "number" },
  },
  required: ["input", "output", "reasoning", "cacheRead", "cacheWrite", "total"],
  additionalProperties: false,
}

const monthlyProvider = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    providerName: { type: "string" },
    usd: { type: "number" },
    priced: { type: "number" },
    missing: { type: "number" },
    steps: { type: "number" },
    tokens: tokenTotals,
  },
  required: ["providerID", "providerName", "usd", "priced", "missing", "steps", "tokens"],
  additionalProperties: false,
}

const monthlyModel = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    modelID: { type: "string" },
    usd: { type: "number" },
    priced: { type: "number" },
    missing: { type: "number" },
    steps: { type: "number" },
    tokens: tokenTotals,
  },
  required: ["providerID", "modelID", "usd", "priced", "missing", "steps", "tokens"],
  additionalProperties: false,
}

const monthlySnapshotFields = {
  month: { type: "string" },
  periodStart: { type: "number" },
  periodEnd: { type: "number" },
  usd: { type: "number" },
  priced: { type: "number" },
  missing: { type: "number" },
  sessions: { type: "number" },
  subagents: { type: "number" },
  prompts: { type: "number" },
  steps: { type: "number" },
  tokens: tokenTotals,
  providers: { type: "array", items: monthlyProvider },
  models: { type: "array", items: monthlyModel },
  updatedAt: { type: "number" },
}

const monthlySnapshotRequired = [
  "month",
  "periodStart",
  "periodEnd",
  "usd",
  "priced",
  "missing",
  "sessions",
  "subagents",
  "prompts",
  "steps",
  "tokens",
  "providers",
  "models",
  "updatedAt",
]

const monthlySnapshot = {
  type: "object",
  properties: monthlySnapshotFields,
  required: monthlySnapshotRequired,
  additionalProperties: false,
}

const monthlyRecord = {
  type: "object",
  properties: {
    ...monthlySnapshotFields,
    closed: { type: "boolean" },
  },
  required: [...monthlySnapshotRequired, "closed"],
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
    antigravityStats: {
      input: {
        type: "object",
        properties: {
          from: { type: "number" },
          to: { type: "number" },
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
      output: {
        ...statsLike,
        properties: {
          ...statsLike.properties,
          available: { type: "boolean" },
        },
      },
    },
    recordMonthly: {
      input: {
        type: "object",
        properties: {
          snapshot: monthlySnapshot,
          closed: { type: "boolean" },
          antigravityFromTranscripts: { type: "boolean" },
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      output: monthlyRecord,
    },
    monthlyHistory: {
      input: {
        type: "object",
        properties: {
          month: { type: "string" },
          fromMonth: { type: "string" },
          toMonth: { type: "string" },
          provider: { type: "string" },
          limit: { type: "number" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          months: { type: "array", items: monthlyRecord },
          closedMonths: { type: "array", items: { type: "string" } },
          unmigratedClosedMonths: { type: "array", items: { type: "string" } },
          dbPath: { type: "string" },
        },
        required: ["months", "closedMonths", "dbPath"],
        additionalProperties: false,
      },
    },
  },
  events: {},
}
