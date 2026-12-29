import "@/application/composition"
import { heapStats } from "bun:jsc"
import * as http from "./http-app"
import { Log } from "../util/log"
import { initializeContinuousGoals } from "@/continuous-goal/controller"
import { Hono } from "hono"
import { STREAM_SOCKET_PATH } from "@opencorvus-ai/transport-protocol"
import { clearServerUrl, requireServerUrl, setServerUrl } from "./runtime-url"
import { retainNativeControlPeer } from "./native-control-peer"
import { drainActiveSSEStreams } from "./sse"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Instance } from "../project/instance"
import { createStreamSocketTransport, streamSocketWebSocketHandler, type StreamSocketOwner } from "./stream-socket"
import { BrowserExtensionRelay, CDP_SOCKET, EXTENSION_SOCKET, localRelayRequest, type RelaySocketOwner } from "@/browser-use/extension-relay"
import { MDNS } from "./mdns"
import { muteAISdkWarnings } from "@/runtime/shims"
import { freezeDefaultOverlayUiSource, type FrozenOverlayUiSource } from "./overlay-ui"
import { DEFAULT_SERVER_PORT } from "./defaults"
import { configureCorsOrigins } from "./cors"
import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import { ListenerSettlementError, settleRuntimeAndQuiesceListener } from "./stop"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { installInProcessServerApp } from "./in-process-client"
import { initializeEventProjectRecovery } from "@/engine/host-recovery"
import { AutomationService } from "@/scheduler/automation-service"
import { SchedulerMessageDeliveryService } from "@/protocol/scheduler-message"
import { GlobalConversationService } from "@/chat/global-chat-service"
import * as handoff from "./runtime-handoff"

muteAISdkWarnings()

export namespace Server {
  export function sampleHeap() {
    const { heapSize, heapCapacity } = heapStats()
    return { heapUsed: heapSize, heapTotal: heapCapacity }
  }

  const log = Log.create({ service: "server" })
  export const managedShutdownBudgetMilliseconds = handoff.managedShutdownBudgetMilliseconds
  export import RuntimeRollbackRecoveryInactivityError = handoff.RuntimeRollbackRecoveryInactivityError
  export const settleCurrentProcessExecution = handoff.settleCurrentProcessExecution
  export const releaseRuntimeHandoff = handoff.releaseRuntimeHandoff
  let listenerStopFailuresForTest = 0
  let beforeRequestForTest: ((request: Request) => void | Promise<void>) | undefined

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
    ...handoff.runtimeTestHooks,
    failNextListenerStop(attempts: number): Disposable {
      const previous = listenerStopFailuresForTest
      listenerStopFailuresForTest = attempts
      return {
        [Symbol.dispose]() {
          listenerStopFailuresForTest = previous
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
      const runtimeMemoryMetrics = ServeRuntimeMemoryMetrics.start({ sampleHeap })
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
            // Graceful stop awaits upgraded connections and live SSE streams.
            // Signal SSE producers to finish cleanly so chunked 0-length
            // terminators and gzip trailers flush before stopping the listener,
            // reserving forced socket termination for deadline escalation.
            for (const socket of connections) cleanup(() => socket.close(1001, "Listener stopping"))
            await drainActiveSSEStreams(1_500)
            if (closeActiveConnections) {
              let escalated = false
              let escalationTimer: ReturnType<typeof setTimeout> | undefined
              const gracefulStop = originalStop(false)
              const deadline = new Promise<void>((resolve) => {
                escalationTimer = setTimeout(() => {
                  escalated = true
                  resolve()
                }, 1_500)
                escalationTimer.unref?.()
              })
              await Promise.race([gracefulStop, deadline])
              if (escalationTimer) clearTimeout(escalationTimer)
              if (escalated) {
                await originalStop(true)
              } else {
                await gracefulStop
              }
            } else {
              await originalStop(false)
            }
            listenerStopped = true
            clearServerUrl(server.url)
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
          clearServerUrl(boundServer.url)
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
