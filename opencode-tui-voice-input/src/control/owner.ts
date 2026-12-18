/**
 * Single microphone owner lock across all OpenCode TUI processes for this OS user
 * (spec FR-A5, Astra §B "Ownership and recovery").
 *
 * Uses an OS-enforced IPC endpoint:
 * - macOS / Linux: Unix domain socket under baseDir (`sayso-owner.sock`)
 * - Windows: named pipe (`\\.\pipe\sayso-owner-<user>`)
 *
 * If the endpoint is already listening, the process connects as a follower over
 * a newline-delimited JSON protocol, learns the active owner's label/project and
 * generation, and receives notifications on release, handoff, or unexpected
 * owner death — never auto-acquiring without explicit user action.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { defaultDataDir } from "../platform.ts"

export type OwnerRole = "none" | "owner" | "follower"

export interface OwnerPeerInfo {
  readonly label: string
  readonly pid: number
  readonly generation: number
}

export interface FollowerPeerInfo {
  readonly id: string
  readonly label: string
  readonly pid: number
}

export interface OwnerStatus {
  readonly role: OwnerRole
  readonly label: string
  readonly pid: number
  /** Active owned generation (> 0) only when `role === "owner"`; 0 otherwise. */
  readonly generation: number
  readonly endpoint: string
  readonly owner?: OwnerPeerInfo
  readonly followers: readonly FollowerPeerInfo[]
  readonly lastOwner?: OwnerPeerInfo
  readonly ownerAlive: boolean
}

export type OwnerBrokerEvent =
  | { readonly type: "acquired"; readonly owner: OwnerPeerInfo }
  | { readonly type: "following"; readonly owner: OwnerPeerInfo; readonly followers: readonly FollowerPeerInfo[] }
  | { readonly type: "ownerUpdated"; readonly owner: OwnerPeerInfo }
  | { readonly type: "followersChanged"; readonly followers: readonly FollowerPeerInfo[] }
  | {
      readonly type: "ownerReleased"
      readonly reason: "release" | "handoff"
      readonly previousOwner?: OwnerPeerInfo
      readonly toLabel?: string
    }
  | { readonly type: "ownerDied"; readonly previousOwner?: OwnerPeerInfo }
  | { readonly type: "handoff"; readonly toLabel: string; readonly from: OwnerPeerInfo }
  | { readonly type: "handoffRequest"; readonly from: FollowerPeerInfo }

export interface AcquireResult {
  readonly acquired: boolean
  readonly role: OwnerRole
  readonly generation: number
  readonly owner?: OwnerPeerInfo
  readonly followers: readonly FollowerPeerInfo[]
}

export interface HandoffResult {
  readonly ok: boolean
  readonly reason?: "not_owner" | "target_not_found" | "closed"
  readonly fromGeneration?: number
  readonly toLabel?: string
}

export interface EndpointOptions {
  readonly baseDir?: string
  readonly platform?: NodeJS.Platform
  readonly username?: string
  readonly pipeName?: string
}

export interface OwnerBrokerOptions {
  readonly baseDir?: string
  readonly platform?: NodeJS.Platform
  readonly username?: string
  readonly pipeName?: string
  readonly connectTimeoutMs?: number
  readonly onEvent?: (event: OwnerBrokerEvent) => void
  readonly onStatusChange?: (status: OwnerStatus) => void
}

type ServerToFollowerMsg =
  | { readonly type: "welcome"; readonly owner: OwnerPeerInfo; readonly followers: readonly FollowerPeerInfo[] }
  | { readonly type: "owner"; readonly owner: OwnerPeerInfo }
  | { readonly type: "followers"; readonly followers: readonly FollowerPeerInfo[] }
  | { readonly type: "released"; readonly reason: "release" | "handoff"; readonly owner: OwnerPeerInfo; readonly toLabel?: string }
  | { readonly type: "handoff"; readonly toLabel: string; readonly from: OwnerPeerInfo }

type FollowerToServerMsg =
  | { readonly type: "register"; readonly id: string; readonly label: string; readonly pid: number }
  | { readonly type: "handoffRequest"; readonly id: string; readonly label: string; readonly pid: number }

interface ConnectedFollower {
  readonly socket: net.Socket
  id: string
  label: string
  pid: number
}

const DEFAULT_CONNECT_TIMEOUT_MS = 1_000
const STALE_PROBE_LOCK_MS = 2_500

function sanitizePipeUser(username: string): string {
  const cleaned = username.replace(/[^A-Za-z0-9_.-]+/g, "_")
  return cleaned || "user"
}

function resolveUsername(): string {
  try {
    const info = os.userInfo()
    if (info.username) return info.username
  } catch {
    // Fallback to environment if os.userInfo throws (e.g. minimal containers).
  }
  return process.env.USER || process.env.USERNAME || "user"
}

/** Resolves the platform-specific IPC endpoint for the single mic owner lock. */
export function resolveOwnerEndpoint(options: EndpointOptions = {}): string {
  const platform = options.platform ?? process.platform
  if (platform === "win32") {
    if (options.pipeName) return options.pipeName
    const user = sanitizePipeUser(options.username ?? resolveUsername())
    return `\\\\.\\pipe\\sayso-owner-${user}`
  }
  const baseDir = path.resolve(options.baseDir ?? defaultDataDir())
  return path.join(baseDir, "sayso-owner.sock")
}

function errCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code
  }
  return undefined
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errCode(error) === "EPERM"
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function writeLine(socket: net.Socket, msg: ServerToFollowerMsg | FollowerToServerMsg): Promise<void> {
  if (socket.destroyed || !socket.writable) return Promise.resolve()
  const payload = `${JSON.stringify(msg)}\n`
  return new Promise((resolve) => {
    try {
      socket.write(payload, () => resolve())
    } catch {
      resolve()
    }
  })
}

function attachLineReader(socket: net.Socket, onLine: (parsed: unknown) => void): void {
  let buffer = ""
  socket.setEncoding("utf8")
  socket.on("data", (chunk: string) => {
    buffer += chunk
    for (;;) {
      const idx = buffer.indexOf("\n")
      if (idx === -1) break
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      try {
        onLine(JSON.parse(line) as unknown)
      } catch {
        // Ignore malformed lines rather than crashing the broker.
      }
    }
  })
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null
}

function parsePeerInfo(val: unknown): OwnerPeerInfo | undefined {
  if (!isRecord(val)) return undefined
  if (typeof val.label !== "string" || typeof val.pid !== "number" || typeof val.generation !== "number") {
    return undefined
  }
  return { label: val.label, pid: val.pid, generation: val.generation }
}

function parseFollowers(val: unknown): FollowerPeerInfo[] {
  if (!Array.isArray(val)) return []
  const out: FollowerPeerInfo[] = []
  for (const item of val) {
    if (!isRecord(item)) continue
    if (typeof item.id === "string" && typeof item.label === "string" && typeof item.pid === "number") {
      out.push({ id: item.id, label: item.label, pid: item.pid })
    }
  }
  return out
}

export class VoiceOwnerBroker {
  readonly endpoint: string
  private readonly baseDir: string
  private readonly platform: NodeJS.Platform
  private readonly genFilePath: string
  private readonly probeLockPath: string
  private readonly connectTimeoutMs: number
  private readonly onEvent?: (event: OwnerBrokerEvent) => void
  private readonly onStatusChange?: (status: OwnerStatus) => void
  private readonly instanceId: string

  private role: OwnerRole = "none"
  private label = ""
  private ownedGeneration = 0
  private lastSeenGeneration = 0
  private remoteOwner: OwnerPeerInfo | undefined
  private lastOwner: OwnerPeerInfo | undefined
  private ownerAlive = false
  private remoteFollowers: FollowerPeerInfo[] = []

  private server: net.Server | undefined
  private serverClients = new Map<net.Socket, ConnectedFollower>()
  private clientSocket: net.Socket | undefined
  private opChain: Promise<unknown> = Promise.resolve()

  constructor(options: OwnerBrokerOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.baseDir = path.resolve(options.baseDir ?? defaultDataDir())
    this.endpoint = resolveOwnerEndpoint({
      baseDir: this.baseDir,
      platform: this.platform,
      username: options.username,
      pipeName: options.pipeName,
    })
    this.genFilePath = path.join(this.baseDir, "sayso-owner.gen")
    this.probeLockPath = path.join(this.baseDir, "sayso-owner.probe.lock")
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    this.onEvent = options.onEvent
    this.onStatusChange = options.onStatusChange
    this.instanceId = crypto.randomUUID()
  }

  get generation(): number {
    return this.role === "owner" ? this.ownedGeneration : 0
  }

  isOwner(): boolean {
    return this.role === "owner"
  }

  /**
   * Verifies right before executing an effect that this process still holds
   * ownership under the expected generation (prevents follower/stale actions).
   */
  ownsGeneration(expectedGeneration: number): boolean {
    return this.role === "owner" && expectedGeneration > 0 && this.ownedGeneration === expectedGeneration
  }

  status(): OwnerStatus {
    const followers = this.role === "owner" ? this.snapshotServerFollowers() : [...this.remoteFollowers]
    const owner =
      this.role === "owner"
        ? this.selfOwnerInfo()
        : this.role === "follower"
          ? this.remoteOwner
          : undefined
    return {
      role: this.role,
      label: this.label,
      pid: process.pid,
      generation: this.generation,
      endpoint: this.endpoint,
      ...(owner ? { owner } : {}),
      followers,
      ...(this.lastOwner ? { lastOwner: this.lastOwner } : {}),
      ownerAlive: this.ownerAlive,
    }
  }

  /**
   * Attempts to acquire the OS-level single microphone owner lock.
   * If another process owns it, connects as a follower instead and never steals
   * ownership automatically.
   */
  acquire(label: string): Promise<AcquireResult> {
    return this.enqueue(() => this.acquireInternal(label))
  }

  /**
   * Connects as a passive follower if an owner is currently active, without
   * attempting to claim ownership if the lock is free.
   */
  watch(label: string): Promise<OwnerStatus> {
    return this.enqueue(async () => {
      if (this.role === "owner") return this.status()
      this.label = label
      await this.closeFollowerSocket()
      const connected = await this.tryFollow(label)
      if (!connected) {
        this.role = "none"
        this.remoteOwner = undefined
        this.remoteFollowers = []
        this.ownerAlive = false
        this.emitStatus()
      }
      return this.status()
    })
  }

  /** Releases ownership (notifying followers) or disconnects as a follower. */
  release(): Promise<void> {
    return this.enqueue(() => this.releaseInternal("release"))
  }

  /**
   * Requests handoff from the current owner to a connected follower with `toLabel`.
   * Ownership is only released once the target follower is found and notified.
   */
  handoff(toLabel: string): Promise<HandoffResult> {
    return this.enqueue(async () => {
      if (this.role !== "owner" || !this.server) {
        return { ok: false, reason: "not_owner" }
      }
      const target = this.findFollowerByLabel(toLabel)
      if (!target) {
        return { ok: false, reason: "target_not_found" }
      }
      const from = this.selfOwnerInfo()
      const fromGeneration = this.ownedGeneration

      const writes: Promise<void>[] = []
      for (const peer of this.serverClients.values()) {
        if (peer.socket === target.socket) {
          writes.push(writeLine(peer.socket, { type: "handoff", toLabel, from }))
        } else {
          writes.push(
            writeLine(peer.socket, {
              type: "released",
              reason: "handoff",
              owner: from,
              toLabel,
            }),
          )
        }
      }
      await Promise.all(writes)
      await this.teardownServer()

      this.role = "none"
      this.ownedGeneration = 0
      this.ownerAlive = false
      this.lastOwner = from
      this.emitStatus()

      return { ok: true, fromGeneration, toLabel }
    })
  }

  /** Follower asks the current owner for a handoff (never forces takeover). */
  async requestHandoff(): Promise<boolean> {
    if (this.role !== "follower" || !this.clientSocket || this.clientSocket.destroyed) {
      return false
    }
    await writeLine(this.clientSocket, {
      type: "handoffRequest",
      id: this.instanceId,
      label: this.label || `pid-${process.pid}`,
      pid: process.pid,
    })
    return true
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn)
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async acquireInternal(label: string): Promise<AcquireResult> {
    this.label = label

    // Re-acquiring while already owner bumps generation cleanly in place.
    if (this.role === "owner" && this.server) {
      this.ownedGeneration = this.allocateNextGeneration()
      const owner = this.selfOwnerInfo()
      this.lastOwner = owner
      this.ownerAlive = true
      await this.broadcast({ type: "owner", owner })
      this.emitStatus()
      this.onEvent?.({ type: "acquired", owner })
      return {
        acquired: true,
        role: "owner",
        generation: this.ownedGeneration,
        owner,
        followers: this.snapshotServerFollowers(),
      }
    }

    await this.closeFollowerSocket()
    if (this.platform !== "win32") {
      fs.mkdirSync(this.baseDir, { recursive: true })
    }

    const maxAttempts = 24
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const listenRes = await this.tryListen((server) => this.finishBecomeOwner(server, label))
      if (listenRes.ok) {
        return listenRes.result
      }

      const code = errCode(listenRes.error)
      const addrInUse =
        code === "EADDRINUSE" ||
        code === "EEXIST" ||
        (this.platform === "win32" && code === "EACCES")
      if (!addrInUse) {
        throw listenRes.error
      }

      // Address is in use: try connecting to see if an active owner is listening.
      const followed = await this.tryFollow(label)
      if (followed) {
        return {
          acquired: false,
          role: "follower",
          generation: 0,
          owner: this.remoteOwner,
          followers: [...this.remoteFollowers],
        }
      }

      // On Windows, named pipes vanish automatically when the owner dies.
      if (this.platform === "win32") {
        await sleepMs(10)
        continue
      }

      // Unix: guard stale socket unlink + bind with a short-lived atomic probe lock
      // so two racing followers never unlink a newly rebound live socket.
      const recovered = await this.recoverStaleUnixSocket(label)
      if (recovered) {
        return recovered
      }
      await sleepMs(15)
    }

    throw new Error(`Failed to acquire or follow owner lock at ${this.endpoint}`)
  }

  private async recoverStaleUnixSocket(label: string): Promise<AcquireResult | undefined> {
    const acquiredProbe = this.tryAcquireProbeLock()
    if (!acquiredProbe) return undefined

    try {
      // Re-verify inside the probe lock in case a peer just rebound the socket.
      const connectable = await this.probeConnectable()
      if (connectable) {
        return undefined
      }

      try {
        fs.unlinkSync(this.endpoint)
      } catch (error) {
        if (errCode(error) !== "ENOENT") throw error
      }

      const listenRes = await this.tryListen((server) => this.finishBecomeOwner(server, label))
      if (listenRes.ok) {
        return listenRes.result
      }
      return undefined
    } finally {
      this.releaseProbeLock()
    }
  }

  private tryAcquireProbeLock(): boolean {
    try {
      const fd = fs.openSync(this.probeLockPath, "wx")
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      } finally {
        fs.closeSync(fd)
      }
      return true
    } catch (error) {
      if (errCode(error) !== "EEXIST") return false
      // Break an abandoned probe lock if its holder died or stalled too long.
      try {
        const raw = fs.readFileSync(this.probeLockPath, "utf8")
        const parsed = JSON.parse(raw) as { pid?: number; at?: number }
        const pidDead = typeof parsed.pid === "number" && !isPidAlive(parsed.pid)
        const expired = typeof parsed.at === "number" && Date.now() - parsed.at > STALE_PROBE_LOCK_MS
        if (pidDead || expired) {
          fs.unlinkSync(this.probeLockPath)
        }
      } catch {
        // Another process may have just cleaned it up.
      }
      return false
    }
  }

  private releaseProbeLock(): void {
    try {
      fs.unlinkSync(this.probeLockPath)
    } catch {
      // Best-effort cleanup.
    }
  }

  private finishBecomeOwner(server: net.Server, label: string): AcquireResult {
    if (this.platform !== "win32") {
      // Only this OS user may talk to the broker: the data dir is often world-readable (umask 022).
      try {
        fs.chmodSync(this.endpoint, 0o600)
      } catch {
        // Best effort; the socket still works.
      }
    }
    this.server = server
    this.role = "owner"
    this.label = label
    this.ownedGeneration = this.allocateNextGeneration()
    const owner = this.selfOwnerInfo()
    this.lastOwner = owner
    this.ownerAlive = true
    this.remoteOwner = undefined
    this.remoteFollowers = []

    server.on("connection", (socket) => this.handleFollowerConnection(socket))
    server.on("error", () => {
      // Runtime socket errors are handled per-connection.
    })

    this.emitStatus()
    this.onEvent?.({ type: "acquired", owner })
    return {
      acquired: true,
      role: "owner",
      generation: this.ownedGeneration,
      owner,
      followers: [],
    }
  }

  private handleFollowerConnection(socket: net.Socket): void {
    const peer: ConnectedFollower = {
      socket,
      id: `anon-${crypto.randomUUID().slice(0, 8)}`,
      label: "unknown",
      pid: 0,
    }
    this.serverClients.set(socket, peer)

    void writeLine(socket, {
      type: "welcome",
      owner: this.selfOwnerInfo(),
      followers: this.snapshotServerFollowers(),
    })

    attachLineReader(socket, (raw) => {
      if (!isRecord(raw) || typeof raw.type !== "string") return
      const msg = raw as unknown as FollowerToServerMsg
      if (msg.type === "register" && typeof msg.label === "string" && typeof msg.pid === "number") {
        peer.id = typeof msg.id === "string" ? msg.id : peer.id
        peer.label = msg.label
        peer.pid = msg.pid
        const followers = this.snapshotServerFollowers()
        void this.broadcast({ type: "followers", followers })
        this.emitStatus()
        this.onEvent?.({ type: "followersChanged", followers })
      } else if (msg.type === "handoffRequest" && typeof msg.label === "string" && typeof msg.pid === "number") {
        this.onEvent?.({
          type: "handoffRequest",
          from: {
            id: typeof msg.id === "string" ? msg.id : peer.id,
            label: msg.label,
            pid: msg.pid,
          },
        })
      }
    })

    const cleanup = () => {
      if (!this.serverClients.delete(socket)) return
      const followers = this.snapshotServerFollowers()
      if (this.role === "owner") {
        void this.broadcast({ type: "followers", followers })
        this.emitStatus()
        this.onEvent?.({ type: "followersChanged", followers })
      }
    }
    socket.on("close", cleanup)
    socket.on("error", cleanup)
  }

  private async tryListen(
    onBound: (server: net.Server) => AcquireResult,
  ): Promise<{ ok: true; result: AcquireResult } | { ok: false; error: unknown }> {
    const server = net.createServer()
    return new Promise((resolve) => {
      let settled = false
      const fail = (error: unknown) => {
        if (settled) return
        settled = true
        server.removeListener("error", onError)
        server.removeListener("listening", onListening)
        try {
          server.close()
        } catch {}
        resolve({ ok: false, error })
      }
      const onError = (error: unknown) => fail(error)
      const onListening = () => {
        if (settled) return
        settled = true
        server.removeListener("error", onError)
        const result = onBound(server)
        resolve({ ok: true, result })
      }
      server.once("error", onError)
      server.once("listening", onListening)
      try {
        server.listen(this.endpoint)
      } catch (error) {
        // Bun's node:net throws synchronously on Unix socket bind conflicts (EEXIST / EADDRINUSE).
        fail(error)
      }
    })
  }

  private probeConnectable(): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false
      const socket = net.connect(this.endpoint)
      const done = (ok: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.destroy()
        resolve(ok)
      }
      const timer = setTimeout(() => done(false), Math.min(300, this.connectTimeoutMs))
      socket.once("connect", () => done(true))
      socket.once("error", () => done(false))
    })
  }

  private tryFollow(label: string): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false
      let receivedRelease: { reason: "release" | "handoff"; owner?: OwnerPeerInfo; toLabel?: string } | undefined
      let receivedHandoff: { toLabel: string; from: OwnerPeerInfo } | undefined
      let welcomed = false

      const socket = net.connect(this.endpoint)
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (!ok) {
          socket.destroy()
        }
        resolve(ok)
      }

      const timer = setTimeout(() => finish(false), this.connectTimeoutMs)

      socket.once("error", () => {
        if (!welcomed) {
          finish(false)
        }
      })

      socket.once("connect", () => {
        void writeLine(socket, {
          type: "register",
          id: this.instanceId,
          label,
          pid: process.pid,
        })
      })

      attachLineReader(socket, (raw) => {
        if (!isRecord(raw) || typeof raw.type !== "string") return
        switch (raw.type) {
          case "welcome": {
            const owner = parsePeerInfo(raw.owner)
            if (!owner) return
            const followers = parseFollowers(raw.followers)
            welcomed = true
            this.clientSocket = socket
            this.role = "follower"
            this.ownedGeneration = 0
            this.remoteOwner = owner
            this.lastOwner = owner
            this.ownerAlive = true
            this.remoteFollowers = followers
            this.lastSeenGeneration = Math.max(this.lastSeenGeneration, owner.generation)
            this.emitStatus()
            this.onEvent?.({ type: "following", owner, followers })
            finish(true)
            break
          }
          case "owner": {
            const owner = parsePeerInfo(raw.owner)
            if (!owner) return
            this.remoteOwner = owner
            this.lastOwner = owner
            this.lastSeenGeneration = Math.max(this.lastSeenGeneration, owner.generation)
            this.emitStatus()
            this.onEvent?.({ type: "ownerUpdated", owner })
            break
          }
          case "followers": {
            const followers = parseFollowers(raw.followers)
            this.remoteFollowers = followers
            this.emitStatus()
            this.onEvent?.({ type: "followersChanged", followers })
            break
          }
          case "released": {
            const owner = parsePeerInfo(raw.owner) ?? this.remoteOwner
            const reason = raw.reason === "handoff" ? "handoff" : "release"
            const toLabel = typeof raw.toLabel === "string" ? raw.toLabel : undefined
            receivedRelease = { reason, owner, toLabel }
            break
          }
          case "handoff": {
            const from = parsePeerInfo(raw.from) ?? this.remoteOwner
            const toLabel = typeof raw.toLabel === "string" ? raw.toLabel : label
            if (from) {
              receivedHandoff = { toLabel, from }
            }
            break
          }
        }
      })

      socket.on("close", () => {
        if (!welcomed) {
          finish(false)
          return
        }
        // Only react if this socket is still our active follower connection.
        if (this.clientSocket !== socket) return
        this.clientSocket = undefined
        const previousOwner = this.remoteOwner ?? this.lastOwner
        this.role = "none"
        this.remoteOwner = undefined
        this.remoteFollowers = []
        this.ownerAlive = false
        this.emitStatus()

        if (receivedHandoff) {
          this.onEvent?.({ type: "handoff", toLabel: receivedHandoff.toLabel, from: receivedHandoff.from })
        } else if (receivedRelease) {
          this.onEvent?.({
            type: "ownerReleased",
            reason: receivedRelease.reason,
            previousOwner: receivedRelease.owner ?? previousOwner,
            ...(receivedRelease.toLabel ? { toLabel: receivedRelease.toLabel } : {}),
          })
        } else {
          // Socket closed without a graceful release/handoff -> owner process died.
          this.onEvent?.({ type: "ownerDied", previousOwner })
        }
      })
    })
  }

  private async releaseInternal(reason: "release" | "handoff"): Promise<void> {
    if (this.role === "owner") {
      const owner = this.selfOwnerInfo()
      await this.broadcast({ type: "released", reason, owner })
      await this.teardownServer()
      this.role = "none"
      this.ownedGeneration = 0
      this.ownerAlive = false
      this.lastOwner = owner
      this.emitStatus()
      return
    }
    if (this.role === "follower") {
      await this.closeFollowerSocket()
      this.role = "none"
      this.remoteOwner = undefined
      this.remoteFollowers = []
      this.ownerAlive = false
      this.emitStatus()
    }
  }

  private async teardownServer(): Promise<void> {
    const server = this.server
    this.server = undefined

    const sockets = [...this.serverClients.keys()]
    this.serverClients.clear()
    for (const sock of sockets) {
      try {
        sock.end()
        sock.destroy()
      } catch {}
    }

    if (server) {
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve())
        } catch {
          resolve()
        }
      })
    }

    if (this.platform !== "win32") {
      try {
        fs.unlinkSync(this.endpoint)
      } catch {
        // Already removed or never created.
      }
    }
  }

  private async closeFollowerSocket(): Promise<void> {
    const sock = this.clientSocket
    this.clientSocket = undefined
    if (!sock) return
    await new Promise<void>((resolve) => {
      if (sock.destroyed) {
        resolve()
        return
      }
      sock.once("close", () => resolve())
      try {
        sock.destroy()
      } catch {
        resolve()
      }
    })
  }

  private allocateNextGeneration(): number {
    let fileGen = 0
    try {
      const raw = fs.readFileSync(this.genFilePath, "utf8").trim()
      const parsed = Number.parseInt(raw, 10)
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        fileGen = parsed
      }
    } catch {
      // Missing or unreadable generation file starts from 0.
    }
    const nextGen = Math.max(this.ownedGeneration, this.lastSeenGeneration, fileGen) + 1
    this.lastSeenGeneration = nextGen
    try {
      fs.mkdirSync(this.baseDir, { recursive: true })
      fs.writeFileSync(this.genFilePath, String(nextGen))
    } catch {
      // Generation stays monotonic in-memory even if baseDir is unwritable.
    }
    return nextGen
  }

  private selfOwnerInfo(): OwnerPeerInfo {
    return {
      label: this.label || `pid-${process.pid}`,
      pid: process.pid,
      generation: this.ownedGeneration,
    }
  }

  private snapshotServerFollowers(): FollowerPeerInfo[] {
    return [...this.serverClients.values()]
      .filter((peer) => peer.pid > 0)
      .map((peer) => ({ id: peer.id, label: peer.label, pid: peer.pid }))
  }

  private findFollowerByLabel(label: string): ConnectedFollower | undefined {
    let fallback: ConnectedFollower | undefined
    for (const peer of this.serverClients.values()) {
      if (peer.label === label) {
        fallback = peer
      }
    }
    return fallback
  }

  private async broadcast(msg: ServerToFollowerMsg): Promise<void> {
    const writes = [...this.serverClients.keys()].map((sock) => writeLine(sock, msg))
    await Promise.all(writes)
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.status())
  }
}
