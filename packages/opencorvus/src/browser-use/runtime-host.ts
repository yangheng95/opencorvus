import { browserWorkerEnvironment } from "@/browser/runtime/worker-environment"
import type { OriginPolicy } from "./security"
import { awaitWithAbort } from "../util/abort"
import { createHash, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { Filesystem } from "@/util/filesystem"
import path from "node:path"
import { Global } from "@/global"
import {
  isBunExecutable,
  packagedBrowserNodeRuntimePaths,
  resolveBrowserNodeSidecarRuntime,
} from "@/browser/runtime/node-sidecar"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { processSettlementDeadline } from "@opencorvus-ai/util/process"
import { SessionEventLog } from "@/session/event-log"
import {
  BROWSER_RPC_TIMEOUT_MS,
  BrowserUseError,
  browserCancellation,
  type BrowserWorkerCancel,
  type BrowserScreencastFrameEvent,
  type BrowserWorkerEvent,
  type BrowserWorkerRequest,
  type BrowserWorkerResponse,
} from "./protocol"

const MAX_LATE_LIFECYCLE_RECEIPTS = 128
const WORKER_SUPERVISOR_RESERVE_MS = 1_000
const LATE_LIFECYCLE_TTL_MS = BROWSER_RPC_TIMEOUT_MS * 2

type PendingCall = {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: unknown) => void
  finish: () => void
}

export type BrowserScreencastListener = (frame: BrowserScreencastFrameEvent["payload"]) => void

interface SessionScreencast {
  occurrence: string
  stop: () => Promise<void>
  started: Promise<Record<string, unknown>>
  closed: AbortController
  following?: AbortSignal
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

async function resolveWorkerBundle(): Promise<{ node: string; bundle: string; packaged: boolean }> {
  const runtime = await resolveBrowserNodeSidecarRuntime()
  if (runtime.packaged) {
    const packaged = packagedBrowserNodeRuntimePaths()
    return { node: runtime.nodeExecutable, bundle: packaged.workerBundle, packaged: true }
  }

  if (!isBunExecutable(process.execPath) && typeof Bun === "undefined") {
    throw new BrowserUseError("BROWSER_WORKER_ERROR", "Browser worker source builds require the Bun development runtime.")
  }
  // Let the bundler resolve transitive modules, package exports and aliases. Publish
  // exactly the bytes from that graph, without a second, racy read of its inputs.
  const build = await Bun.build({
    entrypoints: [path.join(import.meta.dir, "worker-entry.ts")],
    target: "node",
    conditions: ["source"],
    format: "esm",
    metafile: true,
    external: ["playwright", "playwright-core"],
  })
  if (!build.success || !build.metafile || build.outputs.length !== 1) {
    const detail = build.logs.map((entry) => entry.message).join("; ")
    throw new BrowserUseError("BROWSER_WORKER_ERROR", `Failed to build browser runtime worker: ${detail}`)
  }
  const bytes = Buffer.from(await build.outputs[0]!.arrayBuffer())
  const digest = createHash("sha256").update(JSON.stringify(build.metafile.inputs)).update(bytes).digest("hex")
  const bundlePath = path.join(Global.Path.cache, "browser-runtime-worker", `worker-${digest}.mjs`)
  const cached = await readFile(bundlePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (!cached?.equals(bytes)) await Filesystem.writeAtomic(bundlePath, bytes)
  return { node: runtime.nodeExecutable, bundle: bundlePath, packaged: false }
}

export class BrowserRuntimeHost {
  private child: ProcessSupervisor.Handle | null = null
  private starting: Promise<ProcessSupervisor.Handle> | null = null
  private stdoutBuffer = ""
  private readonly late = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; settle: (result: Record<string, unknown>) => Promise<void> }
  >()
  private clearLate() {
    for (const pending of this.late.values()) clearTimeout(pending.timer)
    this.late.clear()
  }

  private readonly pending = new Map<string, PendingCall>()
  private readonly screencasts = new Map<string, SessionScreencast>()
  private readonly ownership = new Map<
    string,
    {
      state: BrowserOwnershipState
      updatePolicy?: (policy: OriginPolicy) => void
      trustedLoopbackOrigins: Set<string>
      revision?: number
      ownerKey: string
      control: AbortController
      returning?: Promise<BrowserOwnershipState>
    }
  >()
  private disposed = false
  private disposal?: Promise<void>

  private assertActive(): void {
    if (this.disposed) throw new BrowserUseError("BROWSER_WORKER_ERROR", "BrowserRuntimeHost has been disposed.")
  }

  private async ensureWorker(): Promise<ProcessSupervisor.Handle> {
    this.assertActive()
    if (this.child) return this.child
    if (this.starting) return this.starting

    this.starting = (async () => {
      const { node, bundle, packaged } = await resolveWorkerBundle()
      this.assertActive()
      const packageRoot = path.resolve(import.meta.dir, "../..")
      const env: Record<string, string> = {
        ...Object.fromEntries(
          Object.entries(browserWorkerEnvironment()).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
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

      const onExit = () => {
        if (this.child && this.child !== handle) return
        this.child = null
        for (const id of this.ownership.keys()) this.unregisterSessionOwnership(id)
        this.clearLate()
        this.stdoutBuffer = ""
        for (const entry of this.pending.values()) {
          entry.finish()
          entry.reject(new BrowserUseError("BROWSER_WORKER_ERROR", "Browser runtime worker exited unexpectedly."))
        }
      }

      this.child = handle
      void handle.exited.then(onExit, onExit)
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
      if (!entry) {
        const late = this.late.get(parsed.id)
        if (!late) return
        this.late.delete(parsed.id)
        clearTimeout(late.timer)
        if (parsed.ok)
          void late.settle(parsed.result ?? {}).catch((error) => {
            console.error("Browser lifecycle reconciliation failed", error)
          })
        return
      }
      entry.finish()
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
        if (stream && stream.occurrence === parsed.occurrence) {
          stream.latest = parsed.payload
          for (const consumer of stream.consumers) {
            try {
              consumer.frame(parsed.payload)
            } catch {}
          }
        }
      } else if (parsed.event === "screencast.closed") {
        if (this.screencasts.get(parsed.payload.sessionId)?.occurrence === parsed.occurrence) this.finishScreencast(parsed.payload.sessionId)
      } else if (parsed.event === "session.active_tab") {
        const { sessionId, ownerKey, url, title, revision } = parsed.payload
        if (this.ownership.get(sessionId)?.ownerKey === ownerKey) this.updateSessionMetadata(sessionId, { url, title }, revision)
      } else if (parsed.event === "session.closed") {
        this.unregisterSessionOwnership(parsed.payload.sessionId)
      }
    }
  }

  async request(
    ownerKey: string,
    method: BrowserWorkerRequest["method"],
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
    timeoutMs = BROWSER_RPC_TIMEOUT_MS,
    settleLate?: (result: Record<string, unknown>) => Promise<void>,
  ): Promise<Record<string, unknown>> {
    const cancellation = () => {
      const reason = signal?.reason
      if (
        reason instanceof BrowserUseError &&
        (reason.code === "BROWSER_HUMAN_TAKEOVER" || reason.code === "BROWSER_SESSION_NOT_FOUND")
      )
        return reason.code
      return "BROWSER_REQUEST_CANCELLED"
    }
    if (signal?.aborted) throw browserCancellation(cancellation())
    const worker = await awaitWithAbort(this.ensureWorker(), signal).catch(error => {
      if (signal?.aborted) throw browserCancellation(cancellation())
      throw error
    })
    this.assertActive()
    if (signal?.aborted) throw browserCancellation(cancellation())
    const id = randomUUID()
    if (typeof params.session_id === "string" && params._networkPolicy) {
      const entry = this.ownership.get(params.session_id)
      if (entry?.ownerKey === ownerKey) entry.updatePolicy?.(params._networkPolicy as OriginPolicy)
    }
    const message: BrowserWorkerRequest = {
      type: "request",
      id,
      method,
      ownerKey,
      params,
      deadlineMs: Date.now() + timeoutMs,
    }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      // Keep the waiter until the worker reports the actual completed prefix.
      const cancel = () => {
        const message: BrowserWorkerCancel = { type: "cancel", id, ownerKey, code: signal?.aborted ? cancellation() : "BROWSER_OPERATION_TIMEOUT" }
        try {
          worker.stdin!.write(`${JSON.stringify(message)}\n`)
        } catch (error) {
          finish()
          reject(new BrowserUseError("BROWSER_WORKER_ERROR", `Failed to cancel browser request: ${String(error)}`))
        }
      }
      const finish = () => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", cancel)
        this.pending.delete(id)
      }
      const timer = setTimeout(() => {
        if (settleLate) {
          if (this.late.size >= MAX_LATE_LIFECYCLE_RECEIPTS) {
            const [oldest, record] = this.late.entries().next().value!
            clearTimeout(record.timer)
            this.late.delete(oldest)
          }
          const expiry = setTimeout(() => this.late.delete(id), LATE_LIFECYCLE_TTL_MS)
          expiry.unref()
          this.late.set(id, { timer: expiry, settle: settleLate })
        }
        if (!signal?.aborted) cancel()
        finish()
        reject(
          new BrowserUseError(
            "BROWSER_OPERATION_TIMEOUT",
            `Browser worker request ${method} timed out after ${timeoutMs}ms. Check the page before retrying.`,
          ),
        )
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, finish })
      signal?.addEventListener("abort", cancel, { once: true })
      try {
        worker.stdin!.write(`${JSON.stringify(message)}\n`)
      } catch (error) {
        finish()
        reject(new BrowserUseError("BROWSER_WORKER_ERROR", `Failed to write to browser worker: ${String(error)}`))
      }
    })
  }

  registerSessionOwnership(
    browserSessionId: string,
    ownerSessionID: string,
    ownerKey: string,
    meta?: { mode?: string; url?: string; title?: string },
    initialOwnership: BrowserOwnershipState["ownership"] = "agent",
    updatePolicy?: (policy: OriginPolicy) => void,
    trustedLoopbackOrigins?: Iterable<string>,
  ): void {
    const trusted = new Set<string>()
    if (trustedLoopbackOrigins) {
      for (const origin of trustedLoopbackOrigins) {
        const normalized = origin.trim().toLowerCase()
        if (normalized) trusted.add(normalized)
      }
    }
    this.ownership.set(browserSessionId, {
      ownerKey,
      updatePolicy,
      trustedLoopbackOrigins: trusted,
      control: new AbortController(),
      state: { sessionId: browserSessionId, ownerSessionID, ownership: initialOwnership, ...meta },
    })
  }

  getTrustedLoopbackOrigins(browserSessionId: string): ReadonlySet<string> {
    const entry = this.ownership.get(browserSessionId)
    return entry ? new Set(entry.trustedLoopbackOrigins) : new Set()
  }

  recordTrustedLoopbackOrigins(browserSessionId: string, origins?: Iterable<string>): void {
    if (!origins) return
    const entry = this.ownership.get(browserSessionId)
    if (!entry) return
    for (const origin of origins) {
      const normalized = origin.trim().toLowerCase()
      if (normalized) entry.trustedLoopbackOrigins.add(normalized)
    }
  }

  updateSessionMetadata(
    browserSessionId: string,
    meta: { url?: string; title?: string; freshObservationRequired?: false },
    revision?: number,
  ): void {
    const entry = this.ownership.get(browserSessionId)
    if (!entry) return
    if (revision !== undefined) {
      if (entry.revision !== undefined && entry.revision > revision) return
      entry.revision = revision
    }
    entry.state = {
      ...entry.state,
      ...(meta.url !== undefined ? { url: meta.url } : {}),
      ...(meta.title !== undefined ? { title: meta.title } : {}),
      ...(meta.freshObservationRequired === false ? { freshObservationRequired: false } : {}),
    }
  }

  unregisterSessionOwnership(browserSessionId: string): void {
    const entry = this.ownership.get(browserSessionId)
    this.ownership.delete(browserSessionId)
    entry?.control.abort(browserCancellation("BROWSER_SESSION_NOT_FOUND"))
    this.finishScreencast(browserSessionId)
  }

  listAllSessions(): BrowserOwnershipState[] {
    return [...this.ownership.values()].map((entry) => entry.state)
  }

  getOwnership(browserSessionId: string): BrowserOwnershipState | undefined {
    return this.ownership.get(browserSessionId)?.state
  }

  listSessionsForConversation(ownerSessionID: string): BrowserOwnershipState[] {
    return this.listAllSessions().filter((state) => state.ownerSessionID === ownerSessionID)
  }

  private ownedSession(browserSessionId: string, ownerSessionID: string) {
    const entry = this.ownership.get(browserSessionId)
    if (!entry || entry.state.ownerSessionID !== ownerSessionID) {
      throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", "Browser session not found in this conversation.")
    }
    return entry
  }

  operatorSession(browserSessionId: string, ownerSessionID: string) {
    const { ownerKey, state } = this.ownedSession(browserSessionId, ownerSessionID)
    return { ownerKey, state }
  }

  bindSession(browserSessionId: string, ownerSessionID: string, write: boolean, signal?: AbortSignal): AbortSignal {
    const entry = this.ownedSession(browserSessionId, ownerSessionID)
    if (entry.returning || (write && entry.state.ownership === "human"))
      throw browserCancellation("BROWSER_HUMAN_TAKEOVER")
    return signal ? AbortSignal.any([entry.control.signal, signal]) : entry.control.signal
  }

  async takeover(browserSessionId: string, ownerSessionID: string): Promise<BrowserOwnershipState> {
    const entry = this.ownedSession(browserSessionId, ownerSessionID)
    if (entry.state.ownership === "human" && !entry.returning) return entry.state
    const previous = entry.control
    entry.control = new AbortController()
    entry.returning = undefined
    entry.state = { ...entry.state, ownership: "human", freshObservationRequired: false }
    previous.abort(browserCancellation("BROWSER_HUMAN_TAKEOVER"))
    this.recordOwnershipEvent(entry.state)
    this.followHumanSelection(browserSessionId)
    return entry.state
  }

  // Chromium does not emit targetInfoChanged for ordinary tab-strip switches.
  // One reader per live stream, only while the user is in control.
  private followHumanSelection(browserSessionId: string): void {
    const stream = this.screencasts.get(browserSessionId)
    const entry = this.ownership.get(browserSessionId)
    if (
      !stream ||
      entry?.state.ownership !== "human" ||
      (entry.state.mode !== "isolated" && entry.state.mode !== "extension")
    )
      return
    if (entry.returning || stream.following === entry.control.signal) return
    stream.following = entry.control.signal
    const signal = AbortSignal.any([entry.control.signal, stream.closed.signal])
    const active = () => !signal.aborted && this.screencasts.get(browserSessionId) === stream
    const refresh = async () => {
      if (!active()) return
      try {
        await this.request(entry.ownerKey, "sync_selection", { session_id: browserSessionId }, signal)
      } catch {
        // Stream teardown and return abort the read. Return performs its own
        // checked synchronization and reports any error to the caller.
      }
      if (active()) setTimeout(refresh, 500).unref()
    }
    void refresh()
  }

  async returnControl(browserSessionId: string, ownerSessionID: string, signal?: AbortSignal): Promise<BrowserOwnershipState> {
    const entry = this.ownedSession(browserSessionId, ownerSessionID)
    if (entry.state.ownership === "agent") return entry.state
    signal?.throwIfAborted()
    if (entry.returning) return awaitWithAbort(entry.returning, signal)
    // Concurrent clients share this handoff. A new takeover or disposal
    // supersedes the worker read as well as the result delivered here.
    const previous = entry.control
    const control = new AbortController()
    entry.control = control
    const returning = this.request(
      entry.ownerKey,
      "sync_selection",
      {
        session_id: browserSessionId,
        returning: true,
      },
      signal ? AbortSignal.any([control.signal, signal]) : control.signal,
    )
      .then(({ selection }) => {
        if (this.ownership.get(browserSessionId) !== entry) throw browserCancellation("BROWSER_SESSION_NOT_FOUND")
        control.signal.throwIfAborted()
        signal?.throwIfAborted()
        if (
          selection &&
          typeof selection === "object" &&
          "url" in selection &&
          typeof selection.url === "string" &&
          "title" in selection &&
          typeof selection.title === "string"
        ) {
          this.updateSessionMetadata(browserSessionId, { url: selection.url, title: selection.title })
        }
        entry.state = { ...entry.state, ownership: "agent", freshObservationRequired: true }
        this.recordOwnershipEvent(entry.state)
        return entry.state
      })
      .finally(() => {
        if (entry.control !== control) return
        entry.returning = undefined
        if (entry.state.ownership === "human") this.followHumanSelection(browserSessionId)
      })
    // Abort listeners may synchronously try to bind, return or reclaim this session.
    entry.returning = returning
    previous.abort(browserCancellation("BROWSER_REQUEST_CANCELLED"))
    return returning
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
    stream.closed.abort(browserCancellation("BROWSER_REQUEST_CANCELLED"))
    for (const consumer of stream.consumers) consumer.close?.()
    stream.consumers.clear()
  }

  async subscribeScreencast(
    browserSessionId: string,
    ownerSessionID: string,
    listener: BrowserScreencastListener,
    onClose?: () => void,
    signal?: AbortSignal,
  ): Promise<() => Promise<void>> {
    signal?.throwIfAborted()
    const { ownerKey } = this.ownedSession(browserSessionId, ownerSessionID)
    let stream = this.screencasts.get(browserSessionId)
    if (!stream) {
      const closed = new AbortController()
      const params = { session_id: browserSessionId, occurrence: randomUUID() }
      const stop = async () => {
        if (this.child && !this.disposed) await this.request(ownerKey, "stop_screencast", params)
      }
      stream = {
        occurrence: params.occurrence,
        consumers: new Set(),
        closed,
        stop,
        started: this.request(ownerKey, "start_screencast", params, closed.signal, BROWSER_RPC_TIMEOUT_MS, stop),
      }
      this.screencasts.set(browserSessionId, stream)
    }
    const consumer = { frame: listener, close: onClose }
    stream.consumers.add(consumer)
    try {
      if (stream.latest) listener(stream.latest)
      await awaitWithAbort(stream.started, signal)
      signal?.throwIfAborted()
      this.followHumanSelection(browserSessionId)
    } catch (error) {
      stream.consumers.delete(consumer)
      if (this.screencasts.get(browserSessionId) === stream && stream.consumers.size === 0) {
        this.finishScreencast(browserSessionId)
        try {
          await stream.stop()
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], "Screencast startup and cleanup failed")
        }
      }
      throw error
    }
    return async () => {
      if (this.screencasts.get(browserSessionId) !== stream || !stream.consumers.delete(consumer)) return
      if (stream.consumers.size > 0) return
      this.finishScreencast(browserSessionId)
      await stream.stop()
    }
  }

  async disposeOwner(ownerKey: string): Promise<void> {
    for (const [sessionId, entry] of this.ownership) {
      if (entry.ownerKey === ownerKey) {
        this.unregisterSessionOwnership(sessionId)
      }
    }
    if (!this.child) return
    await this.request(ownerKey, "dispose_owner", {})
  }

  dispose(): Promise<void> {
    this.disposed = true
    this.disposal ??= this.disposeOnce().catch(error => {
      this.disposal = undefined
      throw error
    })
    return this.disposal
  }

  private async disposeOnce() {
    this.clearLate()
    for (const id of this.ownership.keys()) this.unregisterSessionOwnership(id)
    await this.starting?.catch(() => undefined)
    const current = this.child
    if (!current) return
    const cooperativeTimeoutMs = 1_500
    let cooperativeTimedOut = false
    const failures: unknown[] = []
    try {
      // Closing input lets the worker close its browsers. Disposing a live Windows job
      // immediately would terminate Chromium before it can release its profiles.
      if (current.stdin?.writable) current.stdin.end()
      await ProcessSupervisor.awaitWithTimeout(
        current.exited,
        cooperativeTimeoutMs,
        "Browser worker did not exit cooperatively before the cleanup deadline",
      )
    } catch {
      cooperativeTimedOut = true
    }
    try {
      // Give ProcessSupervisor a full settlement budget strictly exceeding
      // gracefulTerminationMs (3_000ms) so forced cleanup converges reliably on Windows.
      const supervisorDeadlineAt = processSettlementDeadline(6_000)
      const code = await ProcessSupervisor.disposeAndWaitForExit(current, "browser runtime host worker", {
        deadlineAt: supervisorDeadlineAt,
      })
      if (this.child === current) this.child = null
      if (code !== 0 && !cooperativeTimedOut) {
        failures.push(new Error(`Browser worker exited with code ${code} during cleanup`))
      }
    } catch (error) {
      failures.push(error)
    }
    if (failures.length) throw ProcessSupervisor.combineFailures("Browser worker cleanup failed", failures)
  }
}
