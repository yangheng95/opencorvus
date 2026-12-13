import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import {
  isBunExecutable,
  packagedBrowserNodeRuntimePaths,
  resolveBrowserNodeSidecarRuntime,
} from "@/browser/runtime/node-sidecar"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { SessionEventLog } from "@/session/event-log"
import {
  BrowserUseError,
  type BrowserScreencastFrameEvent,
  type BrowserWorkerEvent,
  type BrowserWorkerRequest,
  type BrowserWorkerResponse,
} from "./protocol"

type PendingCall = {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: unknown) => void
  timer: ReturnType<typeof setTimeout>
}

export type BrowserScreencastListener = (frame: BrowserScreencastFrameEvent["payload"]) => void

interface SessionScreencast {
  started: Promise<Record<string, unknown>>
  consumers: Set<{ frame: BrowserScreencastListener; close?: () => void }>
  latest?: BrowserScreencastFrameEvent["payload"]
}

export interface BrowserOwnershipState {
  sessionId: string
  ownerSessionID: string
  ownership: "agent" | "human"
  freshObservationRequired?: boolean
  mode?: string
  url?: string
  title?: string
}

const DEFAULT_RPC_TIMEOUT_MS = 60_000
const WORKER_BUILD_KEY_FILES = [
  "worker-entry.ts",
  "protocol.ts",
  "security.ts",
]

async function resolveWorkerBundle(): Promise<{ node: string; bundle: string; packaged: boolean }> {
  const runtime = await resolveBrowserNodeSidecarRuntime()
  if (runtime.packaged) {
    const packaged = packagedBrowserNodeRuntimePaths()
    return { node: runtime.nodeExecutable, bundle: packaged.workerBundle, packaged: true }
  }

  // Dev/source mode: build a cached Node ESM bundle from worker-entry.ts
  const sourceDir = import.meta.dir
  const hash = createHash("sha256")
  for (const rel of WORKER_BUILD_KEY_FILES) {
    const filePath = path.join(sourceDir, rel)
    const content = await fs.readFile(filePath, "utf8").catch(() => "")
    hash.update(rel).update("\0").update(content).update("\0")
  }
  const runtimeFile = path.resolve(sourceDir, "../browser/runtime/index.ts")
  hash.update("runtime/index.ts").update("\0").update(await fs.readFile(runtimeFile, "utf8").catch(() => ""))
  const digest = hash.digest("hex").slice(0, 16)

  const cacheDir = path.join(Global.Path.cache, "browser-runtime-worker")
  await fs.mkdir(cacheDir, { recursive: true })
  const bundlePath = path.join(cacheDir, `worker-${digest}.mjs`)

  const exists = await fs
    .access(bundlePath)
    .then(() => true)
    .catch(() => false)

  if (!exists) {
    if (!isBunExecutable(process.execPath) && typeof Bun === "undefined") {
      throw new BrowserUseError(
        "BROWSER_WORKER_ERROR",
        "Cannot compile browser runtime worker outside Bun dev runtime when packaged bundle is missing.",
      )
    }
    const buildResult = await Bun.build({
      entrypoints: [path.join(sourceDir, "worker-entry.ts")],
      outdir: cacheDir,
      target: "node",
      format: "esm",
      naming: `worker-${digest}.mjs`,
      external: ["playwright", "playwright-core"],
    })
    if (!buildResult.success) {
      const detail = buildResult.logs.map((entry) => entry.message).join("; ")
      throw new BrowserUseError("BROWSER_WORKER_ERROR", `Failed to build browser runtime worker: ${detail}`)
    }
  }

  return { node: runtime.nodeExecutable, bundle: bundlePath, packaged: false }
}

export class BrowserRuntimeHost {
  private child: ProcessSupervisor.Handle | null = null
  private starting: Promise<ProcessSupervisor.Handle> | null = null
  private stdoutBuffer = ""
  private readonly pending = new Map<string, PendingCall>()
  private readonly screencasts = new Map<string, SessionScreencast>()
  private readonly ownership = new Map<string, BrowserOwnershipState>()
  private readonly sessionToOwnerKey = new Map<string, string>()
  private disposed = false

  private async ensureWorker(): Promise<ProcessSupervisor.Handle> {
    if (this.disposed) {
      throw new BrowserUseError("BROWSER_WORKER_ERROR", "BrowserRuntimeHost has been disposed.")
    }
    if (this.child) return this.child
    if (this.starting) return this.starting

    this.starting = (async () => {
      const { node, bundle, packaged } = await resolveWorkerBundle()
      const packageRoot = path.resolve(import.meta.dir, "../..")
      const env: Record<string, string> = {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        ),
        ...(packaged
          ? { OPENCORVUS_BROWSER_NODE_PACKAGED: "1" }
          : { OPENCORVUS_BROWSER_NODE_SOURCE_PACKAGE_DIR: packageRoot }),
      }

      const handle = await ProcessSupervisor.spawnHostCommand({
        executable: node,
        args: [bundle],
        cwd: process.cwd(),
        env,
        stdin: "pipe",
        gracefulTerminationMs: 3_000,
        owner: "browser-runtime-host",
      })
      if (!handle.stdin || !handle.stdout || !handle.stderr) {
        await handle.dispose()
        throw new BrowserUseError("BROWSER_WORKER_ERROR", "Browser runtime worker did not expose stdio pipes.")
      }

      handle.stdout.setEncoding?.("utf8")
      handle.stdout.on("data", (chunk: string) => this.handleStdoutChunk(chunk))
      handle.stderr.setEncoding?.("utf8")
      handle.stderr.on("data", () => {
        // Worker diagnostics stay out of protocol stdout
      })

      void handle.exited.finally(() => {
        if (this.child && this.child !== handle) return
        this.child = null
        for (const id of this.ownership.keys()) this.unregisterSessionOwnership(id)
        this.stdoutBuffer = ""
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer)
          this.pending.delete(id)
          entry.reject(new BrowserUseError("BROWSER_WORKER_ERROR", "Browser runtime worker exited unexpectedly."))
        }
      })

      this.child = handle
      return handle
    })()

    try {
      return await this.starting
    } finally {
      this.starting = null
    }
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk
    let newlineIndex = this.stdoutBuffer.indexOf("\n")
    while (newlineIndex >= 0) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1)
      if (line) this.dispatchLine(line)
      newlineIndex = this.stdoutBuffer.indexOf("\n")
    }
  }

  private dispatchLine(line: string): void {
    let parsed: BrowserWorkerResponse | BrowserWorkerEvent
    try {
      parsed = JSON.parse(line) as BrowserWorkerResponse | BrowserWorkerEvent
    } catch {
      return
    }
    if (parsed.type === "response") {
      const entry = this.pending.get(parsed.id)
      if (!entry) return
      clearTimeout(entry.timer)
      this.pending.delete(parsed.id)
      if (parsed.ok) {
        entry.resolve(parsed.result ?? {})
      } else {
        entry.reject(
          new BrowserUseError(
            parsed.error?.code ?? "BROWSER_WORKER_ERROR",
            parsed.error?.message ?? "Browser worker call failed.",
            parsed.error?.details ?? {},
          ),
        )
      }
      return
    }
    if (parsed.type === "event") {
      if (parsed.event === "screencast.frame") {
        const stream = this.screencasts.get(parsed.payload.sessionId)
        if (stream) {
          stream.latest = parsed.payload
          for (const consumer of stream.consumers) {
            try {
              consumer.frame(parsed.payload)
            } catch {}
          }
        }
      } else if (parsed.event === "screencast.closed") {
        this.finishScreencast(parsed.payload.sessionId)
      } else if (parsed.event === "session.closed") {
        this.unregisterSessionOwnership(parsed.payload.sessionId)
      }
    }
  }

  async request(
    ownerKey: string,
    method: BrowserWorkerRequest["method"],
    params: Record<string, unknown> = {},
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const worker = await this.ensureWorker()
    const id = randomUUID()
    const message: BrowserWorkerRequest = {
      type: "request",
      id,
      method,
      ownerKey,
      params,
    }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new BrowserUseError("BROWSER_WORKER_ERROR", `Browser worker request ${method} timed out after ${timeoutMs}ms.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        worker.stdin!.write(`${JSON.stringify(message)}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new BrowserUseError("BROWSER_WORKER_ERROR", `Failed to write to browser worker: ${String(error)}`))
      }
    })
  }

  registerSessionOwnership(
    browserSessionId: string,
    ownerSessionID: string,
    ownerKey: string,
    meta?: { mode?: string; url?: string; title?: string },
  ): void {
    this.sessionToOwnerKey.set(browserSessionId, ownerKey)
    this.ownership.set(browserSessionId, {
      sessionId: browserSessionId,
      ownerSessionID,
      ownership: "agent",
      ...(meta?.mode ? { mode: meta.mode } : {}),
      ...(meta?.url ? { url: meta.url } : {}),
      ...(meta?.title ? { title: meta.title } : {}),
    })
  }

  updateSessionMetadata(browserSessionId: string, meta: { url?: string; title?: string; freshObservationRequired?: false }): void {
    const current = this.ownership.get(browserSessionId)
    if (!current) return
    this.ownership.set(browserSessionId, {
      ...current,
      ...(meta.url !== undefined ? { url: meta.url } : {}),
      ...(meta.title !== undefined ? { title: meta.title } : {}),
      ...(meta.freshObservationRequired === false ? { freshObservationRequired: false } : {}),
    })
  }

  unregisterSessionOwnership(browserSessionId: string): void {
    this.ownership.delete(browserSessionId)
    this.sessionToOwnerKey.delete(browserSessionId)
    this.finishScreencast(browserSessionId)
  }

  listAllSessions(): BrowserOwnershipState[] {
    return [...this.ownership.values()]
  }

  getOwnership(browserSessionId: string): BrowserOwnershipState | undefined {
    return this.ownership.get(browserSessionId)
  }

  listSessionsForConversation(ownerSessionID: string): BrowserOwnershipState[] {
    return [...this.ownership.values()].filter((entry) => entry.ownerSessionID === ownerSessionID)
  }

  assertAgentOwned(browserSessionId: string): void {
    const state = this.ownership.get(browserSessionId)
    if (state?.ownership === "human") {
      throw new BrowserUseError(
        "BROWSER_HUMAN_TAKEOVER",
        `Browser session ${browserSessionId} is currently under human takeover. Wait for the user to return control.`,
        { sessionId: browserSessionId },
      )
    }
  }

  async takeover(browserSessionId: string): Promise<BrowserOwnershipState> {
    const state = this.ownership.get(browserSessionId)
    if (!state) {
      throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", `Browser session ${browserSessionId} not found.`)
    }
    const next: BrowserOwnershipState = { ...state, ownership: "human", freshObservationRequired: false }
    this.ownership.set(browserSessionId, next)
    this.recordOwnershipEvent(next)
    return next
  }

  async returnControl(browserSessionId: string): Promise<BrowserOwnershipState> {
    const state = this.ownership.get(browserSessionId)
    const ownerKey = this.sessionToOwnerKey.get(browserSessionId)
    if (!state || !ownerKey) {
      throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", `Browser session ${browserSessionId} not found.`)
    }
    await this.request(ownerKey, "invalidate_snapshot", { session_id: browserSessionId })
    if (!this.ownership.has(browserSessionId)) {
      throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", `Browser session ${browserSessionId} not found.`)
    }
    const next: BrowserOwnershipState = { ...state, ownership: "agent", freshObservationRequired: true }
    this.ownership.set(browserSessionId, next)
    this.recordOwnershipEvent(next)
    return next
  }

  private recordOwnershipEvent(state: BrowserOwnershipState): void {
    try {
      SessionEventLog.append({
        sessionID: state.ownerSessionID,
        kind: "session_control",
        refID: `browser:${state.sessionId}:${Date.now()}`,
        payload: {
          control: "browser_ownership_changed",
          browserSessionId: state.sessionId,
          ownership: state.ownership,
          freshObservationRequired: Boolean(state.freshObservationRequired),
        },
      })
    } catch {
      // Event log persistence is best-effort when session row is synthetic in unit tests
    }
  }

  private finishScreencast(browserSessionId: string): void {
    const stream = this.screencasts.get(browserSessionId)
    if (!stream) return
    this.screencasts.delete(browserSessionId)
    for (const consumer of stream.consumers) consumer.close?.()
    stream.consumers.clear()
  }

  async subscribeScreencast(
    browserSessionId: string,
    listener: BrowserScreencastListener,
    onClose?: () => void,
  ): Promise<() => Promise<void>> {
    const ownerKey = this.sessionToOwnerKey.get(browserSessionId)
    if (!ownerKey) {
      throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", `Browser session ${browserSessionId} not found.`)
    }
    let stream = this.screencasts.get(browserSessionId)
    if (!stream) {
      stream = {
        consumers: new Set(),
        started: this.request(ownerKey, "start_screencast", { session_id: browserSessionId }),
      }
      this.screencasts.set(browserSessionId, stream)
    }
    const consumer = { frame: listener, close: onClose }
    stream.consumers.add(consumer)
    try {
      if (stream.latest) listener(stream.latest)
      await stream.started
    } catch (error) {
      stream.consumers.delete(consumer)
      if (this.screencasts.get(browserSessionId) === stream && stream.consumers.size === 0) {
        this.screencasts.delete(browserSessionId)
      }
      throw error
    }
    return async () => {
      if (this.screencasts.get(browserSessionId) !== stream || !stream.consumers.delete(consumer)) return
      if (stream.consumers.size > 0) return
      this.screencasts.delete(browserSessionId)
      if (this.child) {
        await this.request(ownerKey, "stop_screencast", { session_id: browserSessionId }).catch(() => {})
      }
    }
  }

  async disposeOwner(ownerKey: string): Promise<void> {
    for (const [sessionId, mappedOwnerKey] of [...this.sessionToOwnerKey.entries()]) {
      if (mappedOwnerKey === ownerKey) {
        this.unregisterSessionOwnership(sessionId)
      }
    }
    if (!this.child) return
    await this.request(ownerKey, "dispose_owner", {}).catch(() => {})
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const id of this.ownership.keys()) this.unregisterSessionOwnership(id)
    const current = this.child
    this.child = null
    if (!current) return
    try {
      current.stdin?.end()
    } catch {}
    await ProcessSupervisor.disposeAndWaitForExit(current, "browser runtime host worker").catch(() => {})
  }
}

let sharedHost: BrowserRuntimeHost | null = null

export function getBrowserRuntimeHost(): BrowserRuntimeHost {
  sharedHost ??= new BrowserRuntimeHost()
  return sharedHost
}

export async function disposeBrowserRuntimeHost(): Promise<void> {
  const current = sharedHost
  sharedHost = null
  if (current) await current.dispose()
}
