/**
 * RPC contract between the antigravity-login server plugin (which runs `agy acp`,
 * maps OpenCode sessions to Antigravity conversation IDs, and reads local swarm/subagent
 * state) and the TUI plugin (which renders the live Swarm Board, Subagents panel,
 * sidebar summary, and Antigravity commands).
 */

const tokenSummary = {
  type: "object",
  properties: {
    input: { type: "number" },
    output: { type: "number" },
    cacheRead: { type: "number" },
    cacheWrite: { type: "number" },
    total: { type: "number" },
  },
  required: ["input", "output", "cacheRead", "cacheWrite", "total"],
  additionalProperties: false,
} as const

const swarmMember = {
  type: "object",
  properties: {
    name: { type: "string" },
    conversationId: { type: "string" },
    role: { type: "string", enum: ["coordinator", "worker"] },
    state: { type: "string", enum: ["working", "waiting", "idle", "stopped", "killed"] },
    model: { type: "string" },
    workspaceMode: { type: "string" },
    taskSummary: { type: "string" },
    threadTitle: { type: "string" },
    lastPostSeq: { type: "number" },
    lastPostTime: { type: "string" },
    lastReadSeq: { type: "number" },
    unreadCount: { type: "number" },
    postCount: { type: "number" },
    stepCount: { type: "number" },
    tokens: tokenSummary,
    lastActivity: { type: "string" },
    lastModified: { type: "number" },
  },
  required: [
    "name", "conversationId", "role", "state", "model", "workspaceMode",
    "taskSummary", "threadTitle", "lastPostSeq", "lastPostTime", "lastReadSeq",
    "unreadCount", "postCount", "stepCount", "tokens", "lastActivity", "lastModified",
  ],
  additionalProperties: false,
} as const

const swarmPost = {
  type: "object",
  properties: {
    seq: { type: "number" },
    agent: { type: "string" },
    text: { type: "string" },
    time: { type: "string" },
    kind: { type: "string", enum: ["brief", "post"] },
    mentions: { type: "array", items: { type: "string" } },
    isDone: { type: "boolean" },
    screenshots: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: "string" },
          caption: { type: "string" },
        },
        required: ["path", "caption"],
        additionalProperties: false,
      },
    },
  },
  required: ["seq", "agent", "text", "time", "kind", "mentions", "isDone", "screenshots"],
  additionalProperties: false,
} as const

const swarmPlan = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        goalTitle: { type: "string" },
        goalLine: { type: "string" },
        tasks: { type: "object", additionalProperties: { type: "string" } },
        threads: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              goal: { type: "string" },
              tasks: { type: "array", items: { type: "string" } },
            },
            required: ["id", "title", "goal", "tasks"],
            additionalProperties: false,
          },
        },
      },
      required: ["goalTitle", "goalLine", "tasks", "threads"],
      additionalProperties: false,
    },
  ],
} as const

const swarmSnapshot = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        backend: { type: "string" },
        createdAt: { type: "string" },
        plan: swarmPlan,
        members: { type: "array", items: swarmMember },
        posts: { type: "array", items: swarmPost },
        totalPosts: { type: "number" },
        activeWorkers: { type: "number" },
        waitingWorkers: { type: "number" },
        killedWorkers: { type: "number" },
      },
      required: [
        "id", "title", "backend", "createdAt", "plan", "members",
        "posts", "totalPosts", "activeWorkers", "waitingWorkers", "killedWorkers",
      ],
      additionalProperties: false,
    },
  ],
} as const

const subagentInfo = {
  type: "object",
  properties: {
    conversationId: { type: "string" },
    parentId: { type: "string" },
    depth: { type: "number" },
    typeName: { type: "string" },
    role: { type: "string" },
    agentName: { type: "string" },
    state: { type: "string", enum: ["running", "alive", "idle", "done", "error", "killed"] },
    model: { type: "string" },
    stepCount: { type: "number" },
    tokens: tokenSummary,
    spawnStepIndex: { type: "number" },
    lastActivity: { type: "string" },
    lastModified: { type: "number" },
    isSwarmWorker: { type: "boolean" },
    swarmMemberName: { type: "string" },
  },
  required: [
    "conversationId", "parentId", "depth", "typeName", "role", "agentName",
    "state", "model", "stepCount", "tokens", "spawnStepIndex", "lastActivity",
    "lastModified", "isSwarmWorker", "swarmMemberName",
  ],
  additionalProperties: false,
} as const

const taskLogInfo = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    size: { type: "number" },
    updatedAt: { type: "number" },
    preview: { type: "string" },
  },
  required: ["id", "name", "size", "updatedAt", "preview"],
  additionalProperties: false,
} as const

const agentMessageInfo = {
  type: "object",
  properties: {
    id: { type: "string" },
    sender: { type: "string" },
    recipient: { type: "string" },
    title: { type: "string" },
    content: { type: "string" },
    timestamp: { type: "string" },
    priority: { type: "string" },
    unread: { type: "boolean" },
  },
  required: ["id", "sender", "recipient", "title", "content", "timestamp", "priority", "unread"],
  additionalProperties: false,
} as const

const artifactInfo = {
  type: "object",
  properties: {
    name: { type: "string" },
    path: { type: "string" },
    ownerId: { type: "string" },
    ownerLabel: { type: "string" },
    summary: { type: "string" },
    updatedAt: { type: "number" },
    kind: { type: "string", enum: ["markdown", "image", "other"] },
    size: { type: "number" },
    userFacing: { type: "boolean" },
  },
  required: ["name", "path", "ownerId", "ownerLabel", "summary", "updatedAt", "kind", "size", "userFacing"],
  additionalProperties: false,
} as const

const sessionTotals = {
  type: "object",
  properties: {
    coordinatorTokens: tokenSummary,
    subagentTokens: tokenSummary,
    totalTokens: tokenSummary,
    activeWorkers: { type: "number" },
    totalWorkers: { type: "number" },
    activeSubagents: { type: "number" },
    totalSubagents: { type: "number" },
    taskCount: { type: "number" },
    artifactCount: { type: "number" },
  },
  required: [
    "coordinatorTokens", "subagentTokens", "totalTokens",
    "activeWorkers", "totalWorkers", "activeSubagents", "totalSubagents",
    "taskCount", "artifactCount",
  ],
  additionalProperties: false,
} as const

const sessionSnapshot = {
  type: "object",
  properties: {
    available: { type: "boolean" },
    sessionID: { type: "string" },
    antigravityId: { type: "string" },
    title: { type: "string" },
    status: { type: "string", enum: ["running", "idle", "unknown"] },
    activeTurn: { type: "boolean" },
    model: { type: "string" },
    contextUsed: { type: "number" },
    contextSize: { type: "number" },
    swarm: swarmSnapshot,
    subagents: { type: "array", items: subagentInfo },
    tasks: { type: "array", items: taskLogInfo },
    messages: { type: "array", items: agentMessageInfo },
    artifacts: { type: "array", items: artifactInfo },
    totals: sessionTotals,
    updatedAt: { type: "number" },
  },
  required: [
    "available", "sessionID", "antigravityId", "title", "status", "activeTurn",
    "model", "contextUsed", "contextSize", "swarm", "subagents", "tasks",
    "messages", "artifacts", "totals", "updatedAt",
  ],
  additionalProperties: false,
} as const

const swarmListItem = {
  type: "object",
  properties: {
    conversationId: { type: "string" },
    openCodeSessionID: { type: "string" },
    title: { type: "string" },
    kind: { type: "string", enum: ["swarm", "subagents"] },
    workspace: { type: "string" },
    matchesDirectory: { type: "boolean" },
    active: { type: "boolean" },
    activeCount: { type: "number" },
    totalAgents: { type: "number" },
    postCount: { type: "number" },
    lastPostPreview: { type: "string" },
    updatedAt: { type: "number" },
  },
  required: [
    "conversationId", "openCodeSessionID", "title", "kind", "workspace",
    "matchesDirectory", "active", "activeCount", "totalAgents",
    "postCount", "lastPostPreview", "updatedAt",
  ],
  additionalProperties: false,
} as const

const transcriptEntry = {
  type: "object",
  properties: {
    stepIndex: { type: "number" },
    at: { type: "string" },
    kind: { type: "string", enum: ["user", "assistant", "thinking", "tool", "system", "checkpoint"] },
    model: { type: "string" },
    title: { type: "string" },
    text: { type: "string" },
    tokens: { type: "number" },
  },
  required: ["stepIndex", "at", "kind", "model", "title", "text", "tokens"],
  additionalProperties: false,
} as const

const transcriptResponse = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        conversationId: { type: "string" },
        title: { type: "string" },
        role: { type: "string" },
        model: { type: "string" },
        status: { type: "string" },
        tokens: tokenSummary,
        totalSteps: { type: "number" },
        entries: { type: "array", items: transcriptEntry },
      },
      required: ["conversationId", "title", "role", "model", "status", "tokens", "totalSteps", "entries"],
      additionalProperties: false,
    },
  ],
} as const

const fileReadResponse = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        path: { type: "string" },
        name: { type: "string" },
        content: { type: "string" },
        truncated: { type: "boolean" },
        size: { type: "number" },
      },
      required: ["path", "name", "content", "truncated", "size"],
      additionalProperties: false,
    },
  ],
} as const

const commandEntry = {
  type: "object",
  properties: {
    name: { type: "string" },
    target: { type: "string" },
    description: { type: "string" },
    hint: { type: "string" },
    category: { type: "string", enum: ["workflow", "skill"] },
  },
  required: ["name", "target", "description", "hint", "category"],
  additionalProperties: false,
} as const

export const AntigravityRpc = {
  id: "antigravity-login",
  methods: {
    snapshot: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          directory: { type: "string" },
          conversationId: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: sessionSnapshot,
    },
    listSwarms: {
      input: {
        type: "object",
        properties: {
          directory: { type: "string" },
          limit: { type: "number" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          items: { type: "array", items: swarmListItem },
        },
        required: ["items"],
        additionalProperties: false,
      },
    },
    transcript: {
      input: {
        type: "object",
        properties: {
          conversationId: { type: "string" },
          limit: { type: "number" },
        },
        required: ["conversationId"],
        additionalProperties: false,
      },
      output: transcriptResponse,
    },
    readFile: {
      input: {
        type: "object",
        properties: {
          conversationId: { type: "string" },
          kind: { type: "string", enum: ["task", "artifact"] },
          name: { type: "string" },
        },
        required: ["conversationId", "kind", "name"],
        additionalProperties: false,
      },
      output: fileReadResponse,
    },
    commands: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          items: { type: "array", items: commandEntry },
        },
        required: ["items"],
        additionalProperties: false,
      },
    },
    changelog: {
      input: {
        type: "object",
        properties: {
          limit: { type: "number" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          text: { type: "string" },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
  },
  events: {
    openPanel: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          view: { type: "string", enum: ["board", "subagents", "plan", "tasks", "artifacts"] },
          conversationId: { type: "string" },
        },
        required: ["sessionID", "view"],
        additionalProperties: false,
      },
    },
    activity: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          antigravityId: { type: "string" },
          reason: { type: "string" },
        },
        required: ["sessionID", "reason"],
        additionalProperties: false,
      },
    },
  },
} as const
