import "@/application/composition"
import * as http from "./http-app"
import { Log } from "../util/log"
import { initializeContinuousGoals } from "@/continuous-goal/controller"
import { Hono } from "hono"
import { STREAM_SOCKET_PATH } from "@opencorvus-ai/transport-protocol"
import { requireServerUrl, setServerUrl } from "./runtime-url"
import { retainNativeControlPeer } from "./native-control-peer"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Instance } from "../project/instance"
import { createStreamSocketTransport, streamSocketWebSocketHandler, type StreamSocketOwner } from "./stream-socket"
import { BrowserExtensionRelay, CDP_SOCKET, EXTENSION_SOCKET, localRelayRequest, type RelaySocketOwner } from "@/browser-use/extension-relay"
import { MDNS } from "./mdns"
import { muteAISdkWarnings } from "@/runtime/shims"
import { freezeDefaultOverlayUiSource, type FrozenOverlayUiSource } from "./overlay-ui"
import { DEFAULT_SERVER_PORT } from "./defaults"
import { Database } from "@/storage/db"
import { configureCorsOrigins } from "./cors"
import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import { ListenerSettlementError, settleRuntimeAndQuiesceListener } from "./stop"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { installInProcessServerApp } from "./in-process-client"
import { initializeEventProjectRecovery } from "@/engine/host-recovery"
import { AutomationService } from "@/scheduler/automation-service"
import { SchedulerMessageDeliveryService } from "@/protocol/scheduler-message"
import { Scheduler } from "@/scheduler"
import { GlobalConversationService } from "@/chat/global-chat-service"

muteAISdkWarnings()

export namespace Server {
  const log = Log.create({ service: "server" })
  const DEFAULT_RUNTIME_SETTLEMENT_INACTIVITY_TIMEOUT_MILLISECONDS = 60_000
  /** Reserve time within the parent's stop budget for recording the outcome and reaping. */
  export function managedShutdownBudgetMilliseconds(): number | undefined {
    const raw = process.env.OPENCORVUS_MANAGED_SHUTDOWN_TIMEOUT_MS
    if (raw === undefined) return
    const milliseconds = Number(raw)
    if (!Number.isSafeInteger(milliseconds) || milliseconds <= 1000 || milliseconds > 0x7fffffff)
      throw new Error("Invalid managed shutdown timeout")
    return milliseconds - 1000
  }
  let runtimeSettlementInactivityTimeoutMilliseconds = DEFAULT_RUNTIME_SETTLEMENT_INACTIVITY_TIMEOUT_MILLISECONDS
  let runtimeHandoffCommitFailuresForTest = 0
  let runtimeHandoffPostCommitFailuresForTest = 0
  let listenerStopFailuresForTest = 0
  type PendingRuntimeRollbackReceipt = {
    label: string
    receipt: () => Promise<void>
    settled?: Promise<void>
    failure?: unknown
  }
  const pendingRuntimeRollbackReceipts = new Set<PendingRuntimeRollbackReceipt>()
  let runtimeRollbackReceiptForTest: (() => Promise<void>) | undefined
  let beforeRequestForTest: ((request: Request) => void | Promise<void>) | undefined

  export class RuntimeRollbackRecoveryInactivityError extends Error {
    override readonly name = "RuntimeRollbackRecoveryInactivityError"

    constructor(
      public readonly labels: readonly string[],
      public readonly inactivityTimeoutMilliseconds: number,
    ) {
      super(
        `Runtime rollback recovery made no progress for ${inactivityTimeoutMilliseconds}ms; ` +
          `${labels.length} receipt(s) remain: ${labels.join(", ")}`,
      )
    }
  }
  export type ListenOptions = {
    port?: number
    hostname: string
    mdns?: boolean
    mdnsDomain?: string
    cors?: string[]
    randomPort?: boolean
    overlayUiSource?: FrozenOverlayUiSource
  }

  export class ListenerStartupError extends Error {
    override readonly name = "ListenerStartupError"

    constructor(
      cause: unknown,
      public readonly settled: Promise<void>,
    ) {
      super(cause instanceof Error ? cause.message : String(cause), { cause })
    }
  }

  export class OverlayUiSourceConflictError extends Error {
    override readonly name = "OverlayUiSourceConflictError"

    constructor(
      public readonly configuredIdentity: string,
      public readonly requestedIdentity: string,
    ) {
      super(
        `The process already bound Overlay UI source ${configuredIdentity}; ` +
          `it cannot be rebound to ${requestedIdentity}`,
      )
    }
  }

  let configuredOverlayUiSource: FrozenOverlayUiSource | undefined

  export function overlayUiSource(): FrozenOverlayUiSource | undefined {
    return configuredOverlayUiSource
  }

  function bindOverlayUiSource(requested?: FrozenOverlayUiSource): FrozenOverlayUiSource {
    if (!configuredOverlayUiSource) {
      configuredOverlayUiSource = requested ?? freezeDefaultOverlayUiSource()
      return configuredOverlayUiSource
    }
    if (requested && requested.identity !== configuredOverlayUiSource.identity) {
      throw new OverlayUiSourceConflictError(configuredOverlayUiSource.identity, requested.identity)
    }
    return configuredOverlayUiSource
  }

  const runtimeTransfers = new WeakMap<
    object,
    {
      quiesce(): Promise<void>
    }
  >()
  export const installInProcessClient: () => void = lazy(() =>
    installInProcessServerApp({ fetch: (request) => App().fetch(request) }),
  )

  export interface RuntimeTransferHandle {
    quiesced: Promise<void>
  }

  export async function settleCurrentProcessExecution(
    reason: string,
    options: {
      disposeInstances: () => Promise<void>
      runtimeInactivityTimeoutMilliseconds?: number
      onRuntimeCancellationRequested?: () => void
    },
  ) {
    const settlementInactivityTimeoutMilliseconds =
      options.runtimeInactivityTimeoutMilliseconds ?? runtimeSettlementInactivityTimeoutMilliseconds
    const { RuntimeExecutionSettlement, waitForRuntimeSettlementIdle } = await import("../runtime/execution-settlement")
    const startRollbackReceipt = (pending: PendingRuntimeRollbackReceipt): void => {
      if (pending.settled) return
      delete pending.failure
      pending.settled = Promise.resolve()
        .then(pending.receipt)
        .then(
          () => {
            pendingRuntimeRollbackReceipts.delete(pending)
          },
          (error) => {
            // A rejection can have any value, including undefined.
            pending.settled = undefined
            pending.failure = error
          },
        )
    }
    const awaitPendingRollbackReceipts = async (message: string, retryFailures: boolean): Promise<void> => {
      if (retryFailures) for (const receipt of pendingRuntimeRollbackReceipts) startRollbackReceipt(receipt)
      await waitForRuntimeSettlementIdle({
        snapshot: () =>
          [...pendingRuntimeRollbackReceipts].flatMap(({ label, settled }) => settled ? [{ label, settled }] : []),
        inactivityTimeoutMilliseconds: settlementInactivityTimeoutMilliseconds,
        inactivityError: (labels) =>
          new RuntimeRollbackRecoveryInactivityError(labels, settlementInactivityTimeoutMilliseconds),
      })
      const failures = [...pendingRuntimeRollbackReceipts].flatMap(({ settled, failure }) => settled ? [] : [failure])
      if (failures.length > 0) throw new AggregateError(failures, message)
    }
    await awaitPendingRollbackReceipts("Previous runtime rollback recovery failed", true)
    const runtimeExecutionGate = RuntimeExecutionSettlement.acquireSettlementGate()
    const settlementGates: Disposable[] = [runtimeExecutionGate]
    let gatesReleased = false
    const releaseSettlementGates = () => {
      if (gatesReleased) return
      gatesReleased = true
      const failures: unknown[] = []
      for (const gate of [...settlementGates].reverse()) {
        try {
          gate[Symbol.dispose]()
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, "Runtime settlement gate release failed")
      }
    }
    const awaitRollbackReceipts = async (
      receipts: Array<(() => Promise<void>) | undefined>,
      message: string,
    ): Promise<void> => {
      const selectedReceipts = runtimeRollbackReceiptForTest ? [...receipts, runtimeRollbackReceiptForTest] : receipts
      for (const [index, receipt] of selectedReceipts.entries()) {
        if (!receipt) continue
        const pending: PendingRuntimeRollbackReceipt = {
          label: `runtime-rollback-receipt:${index}`,
          receipt,
        }
        pendingRuntimeRollbackReceipts.add(pending)
        startRollbackReceipt(pending)
      }
      await awaitPendingRollbackReceipts(message, false)
    }
    let detachedDispatchGate: import("../orchestrator/detached-dispatch").DetachedDispatchSettlementGate | undefined
    let gitSettlementGate:
      | (Disposable & { waitForIdle(inactivityTimeoutMilliseconds?: number): Promise<void> })
      | undefined
    let instanceSettlementGate:
      | (Disposable & { waitForIdle(inactivityTimeoutMilliseconds: number): Promise<void> })
      | undefined
    let globalSchedulerSettlementGate: ReturnType<typeof Scheduler.acquireGlobalSettlementGate> | undefined
    let eventFireSettlementGate:
      | (Disposable & {
          commit(): void
          rollback(): () => Promise<void>
        })
      | undefined
    let busSettlementGate:
      | (Disposable & {
          commit(): void
          rollback(): () => Promise<void>
        })
      | undefined
    let reconcileTaskControl: (() => Promise<void>) | undefined
    try {
      runtimeExecutionGate.closeAdmission([
        "task_control_activation",
        "scheduler_event_fire",
        "scheduler_automation_fire",
        "session_wake_loop",
        "task_cancellation",
        "detached_dispatch_pipeline",
        "declarative_hook_async",
        "database_checkpoint",
      ])
      runtimeExecutionGate.requestCancellation(
        [
          "task_control_activation",
          "scheduler_event_fire",
          "scheduler_automation_fire",
          "session_wake_loop",
          "detached_dispatch_pipeline",
          "declarative_hook_async",
          "protocol_publication",
          "database_checkpoint",
        ],
        new Error(reason),
      )
      options.onRuntimeCancellationRequested?.()
      const { Bus } = await import("../bus")
      busSettlementGate = Bus.acquireProcessSettlementGate()
      settlementGates.push(busSettlementGate)
      const { acquireDetachedDispatchSettlementGate } = await import("../orchestrator/dispatch-agent-tool")
      detachedDispatchGate = acquireDetachedDispatchSettlementGate()
      settlementGates.push(detachedDispatchGate)
      const { SessionPromptState } = await import("../session/prompt/state")
      settlementGates.push(SessionPromptState.acquireProcessSettlementGate())
      globalSchedulerSettlementGate = Scheduler.acquireGlobalSettlementGate()
      settlementGates.push(globalSchedulerSettlementGate)
      const { EventService } = await import("../scheduler/event-service")
      eventFireSettlementGate = EventService.acquireProcessSettlementGate()
      settlementGates.push(eventFireSettlementGate)
    } catch (error) {
      const resumeEventFires = eventFireSettlementGate?.rollback()
      const resumeBusPublications = busSettlementGate?.rollback()
      const rollbackFailures: unknown[] = []
      try {
        releaseSettlementGates()
      } catch (rollbackError) {
        rollbackFailures.push(rollbackError)
      }
      try {
        await awaitRollbackReceipts(
          [resumeEventFires, resumeBusPublications],
          "Runtime settlement admission rollback failed",
        )
      } catch (rollbackError) {
        rollbackFailures.push(rollbackError)
      }
      if (rollbackFailures.length > 0) {
        throw new AggregateError(
          [error, ...rollbackFailures],
          "Runtime settlement gate acquisition and rollback failed",
        )
      }
      throw error
    }
    let terminated:
      | Awaited<ReturnType<(typeof import("../engine/writer"))["terminateCurrentProcessOwnedExecution"]>>
      | undefined
    try {
      const schedulerSettlement = Scheduler.disposeGlobal({
        inactivityTimeoutMilliseconds: settlementInactivityTimeoutMilliseconds,
      })
      void schedulerSettlement.catch((error) => {
        log.error("global scheduler settlement failed", { error })
      })
      const { terminateCurrentProcessOwnedExecution } = await import("../engine/writer")
      terminated = await terminateCurrentProcessOwnedExecution({ reason })
      const settledExecution = terminated
      // Session termination publishes its terminal lifecycle occurrence. Instance
      // disposal can also publish terminal Question and Bus facts, so keep
      // protocol admission open through that disposal before the final fence.
      await schedulerSettlement
      await runtimeExecutionGate.waitForIdle(
        [
          "scheduler_event_fire",
          "scheduler_automation_fire",
          "session_wake_loop",
          "task_cancellation",
          "detached_dispatch_pipeline",
          "declarative_hook_async",
          "database_checkpoint",
        ],
        settlementInactivityTimeoutMilliseconds,
      )
      const taskRootIngressDelivery = await import("../engine/task-root-ingress-delivery")
      const taskControlDirectories = taskRootIngressDelivery.snapshotTaskControlReconciliationDirectories()
      reconcileTaskControl =
        taskControlDirectories.length === 0
          ? undefined
          : () => taskRootIngressDelivery.reconcileTaskControlAfterRuntimeRollback(taskControlDirectories)
      const { detachedDispatchRecovered } = await import("../engine/abandoned-dispatch")
      await detachedDispatchGate!.waitForIdle(detachedDispatchRecovered)
      await runtimeExecutionGate.waitForIdle(["task_control_activation"], settlementInactivityTimeoutMilliseconds)
      const { awaitTaskMessageProtocolBridgeIdle } = await import("../orchestrator/protocol/message-bridge")
      await Database.awaitEffectIdle(settlementInactivityTimeoutMilliseconds)
      await awaitTaskMessageProtocolBridgeIdle()
      instanceSettlementGate = Instance.acquireProcessSettlementGate()
      await instanceSettlementGate.waitForIdle(settlementInactivityTimeoutMilliseconds)
      await options.disposeInstances()
      runtimeExecutionGate.closeAdmission(["protocol_publication"])
      runtimeExecutionGate.requestCancellation(["protocol_publication"], new Error(reason))
      await runtimeExecutionGate.waitForIdle(["protocol_publication"], settlementInactivityTimeoutMilliseconds)
      const databaseEffectGate = await Database.acquireEffectSettlementGate(settlementInactivityTimeoutMilliseconds)
      settlementGates.push(databaseEffectGate)
      await awaitTaskMessageProtocolBridgeIdle()
      const { ProjectGitLock } = await import("../worktree/git-lock")
      gitSettlementGate = ProjectGitLock.acquireSettlementGate()
      settlementGates.push(gitSettlementGate)
      await gitSettlementGate.waitForIdle(settlementInactivityTimeoutMilliseconds)
      const mandatorySpawnGate = await ProcessSupervisor.acquireRuntimeMandatorySettlementGate()
      let commitDecisionApplied = false
      let mandatorySpawnGateReleased = false
      let settlementGatesReleased = false
      let instanceGateReleased = false
      let executionHandoffReleased = false
      return {
        ...settledExecution,
        releaseHandoff(commit = true): void | Promise<void> {
          if (!commit && commitDecisionApplied) {
            throw new Error("Committed runtime handoff cleanup must resume through its exact commit receipt")
          }
          const resumeEventFires = commit ? undefined : eventFireSettlementGate!.rollback()
          const resumeBusPublications = commit ? undefined : busSettlementGate!.rollback()
          if (commit) {
            if (!commitDecisionApplied) {
              if (runtimeHandoffCommitFailuresForTest > 0) {
                runtimeHandoffCommitFailuresForTest -= 1
                throw new Error("injected runtime handoff commit cleanup failure")
              }
              eventFireSettlementGate!.commit()
              busSettlementGate!.commit()
              globalSchedulerSettlementGate!.commit()
              runtimeExecutionGate.commit()
              commitDecisionApplied = true
            }
            if (!mandatorySpawnGateReleased) {
              mandatorySpawnGate[Symbol.dispose]()
              mandatorySpawnGateReleased = true
            }
            if (runtimeHandoffPostCommitFailuresForTest > 0) {
              runtimeHandoffPostCommitFailuresForTest -= 1
              throw new Error("injected runtime handoff post-commit cleanup failure")
            }
            if (!settlementGatesReleased) {
              try {
                releaseSettlementGates()
              } finally {
                if (gatesReleased) settlementGatesReleased = true
              }
            }
            if (!instanceGateReleased) {
              instanceSettlementGate?.[Symbol.dispose]()
              instanceSettlementGate = undefined
              instanceGateReleased = true
            }
            if (!executionHandoffReleased) {
              settledExecution.releaseHandoff()
              executionHandoffReleased = true
            }
            return
          }
          return (async () => {
            const failures: unknown[] = []
            const attempt = (operation: () => void) => {
              try {
                operation()
              } catch (error) {
                failures.push(error)
              }
            }
            attempt(() => {
              mandatorySpawnGate[Symbol.dispose]()
            })
            attempt(releaseSettlementGates)
            attempt(() => {
              instanceSettlementGate?.[Symbol.dispose]()
              instanceSettlementGate = undefined
            })
            attempt(() => settledExecution.releaseHandoff())
            try {
              await awaitRollbackReceipts(
                [resumeEventFires, resumeBusPublications, reconcileTaskControl, globalSchedulerSettlementGate?.restored],
                "Runtime handoff rollback recovery failed",
              )
            } catch (error) {
              failures.push(error)
            }
            if (failures.length > 0) throw new AggregateError(failures, "Runtime handoff rollback failed")
          })()
        },
      }
    } catch (error) {
      const resumeEventFires = eventFireSettlementGate?.rollback()
      const resumeBusPublications = busSettlementGate?.rollback()
      const rollbackFailures: unknown[] = []
      const attempt = (operation: () => void) => {
        try {
          operation()
        } catch (rollbackError) {
          rollbackFailures.push(rollbackError)
        }
      }
      attempt(() => {
        instanceSettlementGate?.[Symbol.dispose]()
        instanceSettlementGate = undefined
      })
      attempt(releaseSettlementGates)
      attempt(() => terminated?.releaseHandoff())
      try {
        await awaitRollbackReceipts(
          [resumeEventFires, resumeBusPublications, reconcileTaskControl, globalSchedulerSettlementGate?.restored],
          "Runtime settlement admission rollback failed",
        )
      } catch (rollbackError) {
        rollbackFailures.push(rollbackError)
      }
      if (rollbackFailures.length > 0) {
        throw new AggregateError([error, ...rollbackFailures], "Runtime settlement and rollback failed")
      }
      throw error
    }
  }

  /** Complete the exact settlement receipt through cleanup failures.
   * Production callers retain and retry the same receipt until it converges;
   * no successor settlement or database owner can replace a partial commit. */
  export async function releaseRuntimeHandoff(
    release: (commit?: boolean) => void | Promise<void>,
    commit = true,
    options: { attempts?: number; delayMilliseconds?: number } = {},
  ): Promise<void> {
    const attempts = options.attempts
    const delayMilliseconds = options.delayMilliseconds ?? 25
    let failure: unknown
    for (let attempt = 1; attempts === undefined || attempt <= attempts; attempt += 1) {
      try {
        await release(commit)
        return
      } catch (error) {
        failure = error
        if (attempts === undefined || attempt < attempts) await Bun.sleep(delayMilliseconds)
      }
    }
    throw failure
  }

  export const TestHooks = {
    installBeforeRequest(hook: (request: Request) => void | Promise<void>): Disposable {
      if (beforeRequestForTest) throw new Error("Server request test hook is already installed")
      beforeRequestForTest = hook
      return {
        [Symbol.dispose]() {
          if (beforeRequestForTest === hook) beforeRequestForTest = undefined
        },
      }
    },
    installRuntimeRollbackReceipt(receipt: () => Promise<void>): Disposable {
      if (runtimeRollbackReceiptForTest) throw new Error("Runtime rollback receipt test hook is already installed")
      runtimeRollbackReceiptForTest = receipt
      return {
        [Symbol.dispose]() {
          if (runtimeRollbackReceiptForTest === receipt) runtimeRollbackReceiptForTest = undefined
        },
      }
    },
    failNextRuntimeHandoffCommit(attempts: number): Disposable {
      const previous = runtimeHandoffCommitFailuresForTest
      runtimeHandoffCommitFailuresForTest = attempts
      return {
        [Symbol.dispose]() {
          runtimeHandoffCommitFailuresForTest = previous
        },
      }
    },
    failNextRuntimeHandoffPostCommit(attempts: number): Disposable {
      const previous = runtimeHandoffPostCommitFailuresForTest
      runtimeHandoffPostCommitFailuresForTest = attempts
      return {
        [Symbol.dispose]() {
          runtimeHandoffPostCommitFailuresForTest = previous
        },
      }
    },
    failNextListenerStop(attempts: number): Disposable {
      const previous = listenerStopFailuresForTest
      listenerStopFailuresForTest = attempts
      return {
        [Symbol.dispose]() {
          listenerStopFailuresForTest = previous
        },
      }
    },
    installRuntimeSettlementInactivityTimeout(inactivityTimeoutMilliseconds: number): Disposable {
      if (!Number.isInteger(inactivityTimeoutMilliseconds) || inactivityTimeoutMilliseconds <= 0) {
        throw new Error(`Invalid runtime settlement inactivity timeout ${inactivityTimeoutMilliseconds}`)
      }
      const previous = runtimeSettlementInactivityTimeoutMilliseconds
      runtimeSettlementInactivityTimeoutMilliseconds = inactivityTimeoutMilliseconds
      return {
        [Symbol.dispose]() {
          runtimeSettlementInactivityTimeoutMilliseconds = previous
        },
      }
    },
  }

  /** Stop request admission while process-owned execution settles. */
  export function beginRuntimeTransfer(server: ReturnType<typeof Bun.serve>): RuntimeTransferHandle {
    const transfer = runtimeTransfers.get(server)
    if (!transfer) throw new Error("Server runtime transfer state is unavailable")
    return {
      quiesced: transfer.quiesce(),
    }
  }

  /**
   * Project-scoped routes require an explicit `directory` (via `?directory=`
   * or `x-opencorvus-directory` header). Falling back to `process.cwd()`
   * silently bound the entire orchestrator to whatever directory the
   * sidecar was launched in — on darwin .app this is `/`, which made
   * every subsequent project request 500 (rule 7: no fallback).
   */
  export const DirectoryRequiredError = http.DirectoryRequiredError
  export const RequestOriginForbiddenError = http.RequestOriginForbiddenError
  export const InvalidInitGitParameterError = http.InvalidInitGitParameterError
  export const resetProjectRoutesAppForTest = http.resetProjectRoutesAppForTest
  export const routeInventoryApp = http.routeInventoryApp
  export const openapi = http.openapi

  export function url(): URL {
    return requireServerUrl()
  }

  export const App: () => Hono = lazy(() => {
    installInProcessClient()
    return http.createHttpApp(bindOverlayUiSource(), log, request => beforeRequestForTest?.(request))
  })


  export function initializeGlobalAutomation() {
    AutomationService.initGlobal({ createGlobalConversation: GlobalConversationService.create })
    initializeContinuousGoals()
  }

  function bind(
    opts: ListenOptions,
    initializeGlobalServices: boolean,
    disposeInstances: () => Promise<void> = () => Instance.disposeAll(),
  ) {
    /**
     * When true, port=0 maps directly to OS-assigned random port without
     * first attempting DEFAULT_SERVER_PORT. Required by independently
     * managed server instances so they never collide on the default port.
     */
    let boundServer: ReturnType<typeof Bun.serve> | undefined
    let releaseNativeControl: (() => void) | undefined
    let extensionRelay: BrowserExtensionRelay
    let runtimeStopInstalled = false
    try {
      bindOverlayUiSource(opts.overlayUiSource)
      configureCorsOrigins(opts.cors)
      if (initializeGlobalServices) {
        initializeGlobalAutomation()
        initializeEventProjectRecovery()
        SchedulerMessageDeliveryService.initGlobal()
      }

      const streamSockets = createStreamSocketTransport((request) => App().fetch(request))
      type SocketOwner = StreamSocketOwner | RelaySocketOwner
      let draining = false
      const connections = new Set<Bun.ServerWebSocket<SocketOwner>>()
      const websocket: Bun.WebSocketHandler<SocketOwner> = {
        ...streamSocketWebSocketHandler,
        open(socket) {
          if (draining) return socket.close(1001, "Listener stopping")
          connections.add(socket)
          socket.data.open(socket)
        },
        close(socket) {
          connections.delete(socket)
          socket.data.close()
        },
        message(socket, data) {
          if ("message" in socket.data) return socket.data.message(data)
          streamSocketWebSocketHandler.message(socket)
        },
      }
      const args = {
        hostname: opts.hostname,
        idleTimeout: 0,
        fetch(request: Request, server: Bun.Server<SocketOwner>) {
          if (draining) return new Response("Listener stopping", { status: 503 })
          const path = new URL(request.url).pathname
          if (request.method === "GET") {
            if (path === STREAM_SOCKET_PATH) return streamSockets.upgrade(request, server)
            if (path === EXTENSION_SOCKET || path === CDP_SOCKET) return extensionRelay.upgrade(request, server)
          }
          const local = path.startsWith("/global/browser-extension/") && localRelayRequest(request, server)
          return App().fetch(request, { streamSockets, extensionRelay: local ? extensionRelay : undefined })
        },
        websocket,
      } as const
      const port = opts.port ?? DEFAULT_SERVER_PORT
      if (opts.randomPort && port !== 0) throw new Error("randomPort=true requires port=0, got " + port)
      let server: ReturnType<typeof Bun.serve>
      try {
        server = Bun.serve({ ...args, port })
      } catch (failure) {
        const detail = failure instanceof Error ? failure.message : String(failure)
        throw new Error("Failed to start server on port " + port + ": " + detail, { cause: failure })
      }
      boundServer = server
      extensionRelay = new BrowserExtensionRelay(server.port!)

      setServerUrl(server.url)
      releaseNativeControl = retainNativeControlPeer((request) => App().fetch(request))

      const shouldPublishMDNS =
        opts.mdns &&
        server.port &&
        opts.hostname !== "127.0.0.1" &&
        opts.hostname !== "localhost" &&
        opts.hostname !== "::1"
      if (shouldPublishMDNS) {
        MDNS.publish(server.port!, opts.mdnsDomain)
      } else if (opts.mdns) {
        log.warn("mDNS enabled but hostname is loopback; skipping mDNS publish")
      }

      const unregisterProcessMetrics = ServeRuntimeMemoryMetrics.register({
        id: "supervised-processes",
        snapshot: () => ProcessSupervisor.metricsSnapshot(),
      })
      const runtimeMemoryMetrics = ServeRuntimeMemoryMetrics.start()
      // Recover queued work even when no project or settings page has been opened.
      const gatewayDaemon = import("@/rsi/gateway-daemon").then(({ GatewayRsiDaemon }) => {
        GatewayRsiDaemon.ensureStarted()
        return GatewayRsiDaemon
      })
      void gatewayDaemon.catch((error) => log.error("RSI daemon initialization failed", { error }))
      const originalStop = server.stop.bind(server)
      let listenerStopped = false
      let quiesceOperation: Promise<void> | undefined
      let stopOperation: Promise<void> | undefined
      const quiesce = (closeActiveConnections = true) => {
        if (quiesceOperation) return quiesceOperation
        const operation = (async () => {
          const failures: unknown[] = []
          let rsiGate: ReturnType<Awaited<typeof gatewayDaemon>["acquireProcessSettlementGate"]> | undefined
          try {
            const daemon = await gatewayDaemon
            rsiGate = daemon.acquireProcessSettlementGate()
            await daemon.stop()
          } catch (error) {
            failures.push(error)
          }
          const cleanup = (run: () => void) => {
            try {
              run()
            } catch (error) {
              failures.push(error)
            }
          }
          draining = true
          try {
            if (listenerStopFailuresForTest > 0) {
              listenerStopFailuresForTest -= 1
              throw new Error("injected server listener stop failure")
            }
            // Graceful stop awaits upgraded connections. Drain their owners
            // without invalidating this listener's ticket or relay services.
            for (const socket of connections) cleanup(() => socket.close(1001, "Listener stopping"))
            await originalStop(closeActiveConnections)
            listenerStopped = true
          } catch (error) {
            draining = false
            failures.push(error)
            cleanup(() => rsiGate?.rollback())
            throw new ListenerSettlementError(false, failures)
          }
          cleanup(() => streamSockets.dispose())
          cleanup(() => extensionRelay.dispose())
          try {
            await runtimeMemoryMetrics.stop()
          } catch (error) {
            failures.push(error)
          }
          try {
            unregisterProcessMetrics()
          } catch (error) {
            failures.push(error)
          }
          if (shouldPublishMDNS) {
            try {
              if (!MDNS.unpublish()) throw new Error("mDNS unpublish failed")
            } catch (error) {
              failures.push(error)
            }
          }
          cleanup(() => rsiGate?.commit())
          cleanup(() => releaseNativeControl?.())
          if (failures.length) throw new ListenerSettlementError(listenerStopped, failures)
        })()
        quiesceOperation = operation
        void operation.catch(() => {
          if (!listenerStopped && quiesceOperation === operation) quiesceOperation = undefined
        })
        return operation
      }
      runtimeTransfers.set(server, {
        quiesce,
      })
      server.stop = (closeActiveConnections?: boolean) => {
        if (stopOperation) return stopOperation
        const operation = (async () => {
          const terminated = await settleRuntimeAndQuiesceListener({
            settle: (onRuntimeCancellationRequested) =>
              settleCurrentProcessExecution("Server.stop graceful runtime shutdown", {
                disposeInstances: () => Instance.disposeAll(),
                onRuntimeCancellationRequested,
              }),
            quiesce: () => quiesce(closeActiveConnections),
            commitStopped: releaseRuntimeHandoff,
          })
          await releaseRuntimeHandoff(terminated.releaseHandoff)
        })()
        stopOperation = operation
        void operation.catch(() => {
          if (!listenerStopped && stopOperation === operation) stopOperation = undefined
        })
        return operation
      }
      runtimeStopInstalled = true

      return server
    } catch (error) {
      let listenerCleanupComplete = boundServer === undefined
      let terminated: Awaited<ReturnType<typeof settleCurrentProcessExecution>> | undefined
      const cleanup = async () => {
        if (runtimeStopInstalled) {
          await boundServer!.stop(true)
          return
        }
        if (!listenerCleanupComplete && boundServer) {
          extensionRelay?.dispose()
          await boundServer.stop(true)
          listenerCleanupComplete = true
          releaseNativeControl?.()
        }
        terminated ??= await settleCurrentProcessExecution("Server.listen initialization failure", {
          disposeInstances,
        })
        await releaseRuntimeHandoff(terminated.releaseHandoff)
      }
      const settled = cleanup()
      void settled.catch((cleanupError) => {
        log.error("server startup cleanup failed", { error: cleanupError })
      })
      throw new ListenerStartupError(error, settled)
    }
  }

  export function listen(opts: ListenOptions) {
    return bind(opts, true)
  }

  export function listenPrepared(opts: ListenOptions, disposeInstances?: () => Promise<void>) {
    return bind(opts, false, disposeInstances)
  }
}
