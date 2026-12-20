import { Log } from "../util/log"
import { initializeContinuousGoals } from "@/continuous-goal/controller"
import { describeRoute, generateSpecs, uniqueSymbol, type HandlerUniqueProperty } from "hono-openapi"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { basicAuth } from "hono/basic-auth"
import { HTTPException } from "hono/http-exception"
import { NamedError } from "@opencorvus-ai/util/error"
import { routeRequiresProjectDirectory, STREAM_SOCKET_PATH } from "@opencorvus-ai/transport-protocol"
import { requireServerUrl, setServerUrl } from "./runtime-url"
import { retainNativeControlPeer } from "./native-control-peer"
import { Flag } from "../flag/flag"
import { lazy } from "@opencorvus-ai/util/lazy"
import { InstanceBootstrap } from "../project/bootstrap"
import { Instance, InstanceProcessAdmissionClosedError, runOutsideInstanceContext } from "../project/instance"
import { Project } from "../project/project"
import { createStreamSocketTransport, streamSocketWebSocketHandler, type StreamSocketOwner } from "./stream-socket"
import { BrowserExtensionRelay, CDP_SOCKET, EXTENSION_SOCKET, localRelayRequest, type RelaySocketOwner } from "@/browser-use/extension-relay"
import { StreamTransportRoutes } from "./routes/transport"
import z from "zod"
import { mkdir } from "node:fs/promises"
import { AuthRoutes } from "./routes/auth"
import { AppDocumentation } from "./routes/documentation"
import { GlobalRoutes } from "./routes/global"
import { MDNS } from "./mdns"
import { muteAISdkWarnings } from "@/runtime/shims"
import { OverlayUI, freezeDefaultOverlayUiSource, type FrozenOverlayUiSource } from "./overlay-ui"
import { DEFAULT_SERVER_PORT } from "./defaults"
import { requestID, serverErrorResponse } from "./error-handler"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { Database } from "@/storage/db"
import { configureCorsOrigins, isAllowedCorsOrigin, isAllowedRequestOrigin } from "./cors"
import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import { settleRuntimeAndQuiesceListener } from "./stop"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { selectProjectDirectory } from "./directory"
import { Filesystem } from "@/util/filesystem"
import { Worktree } from "@/worktree"
import { CreateTaskInput } from "@/engine/model"
import { installInProcessServerApp } from "./in-process-client"
import { projectRouteContextKind } from "./project-route-context"
import { PersistedProjectContext } from "@/server/persisted-project-context"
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
    port: number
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
  async function enterBoundedProjectRuntime<R>(run: () => Promise<R>): Promise<R> {
    try {
      return await run()
    } finally {
      try {
        runOutsideInstanceContext(() =>
          Instance.scheduleConvergence({ maximumRetained: Flag.OPENCORVUS_PROJECT_RUNTIME_CACHE_LIMIT }),
        )
      } catch (error) {
        if (!(error instanceof InstanceProcessAdmissionClosedError)) throw error
      }
    }
  }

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
    let detachedDispatchGate: (Disposable & { waitForIdle(): Promise<void> }) | undefined
    let gitSettlementGate:
      | (Disposable & { waitForIdle(inactivityTimeoutMilliseconds?: number): Promise<void> })
      | undefined
    let instanceSettlementGate:
      | (Disposable & { waitForIdle(inactivityTimeoutMilliseconds: number): Promise<void> })
      | undefined
    let globalSchedulerSettlementGate: (Disposable & { commit(): void }) | undefined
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
      await detachedDispatchGate!.waitForIdle()
      const taskRootIngressDelivery = await import("../engine/task-root-ingress-delivery")
      const taskControlDirectories = taskRootIngressDelivery.snapshotTaskControlReconciliationDirectories()
      reconcileTaskControl =
        taskControlDirectories.length === 0
          ? undefined
          : () => taskRootIngressDelivery.reconcileTaskControlAfterRuntimeRollback(taskControlDirectories)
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
                [resumeEventFires, resumeBusPublications, reconcileTaskControl],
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
          [resumeEventFires, resumeBusPublications, reconcileTaskControl],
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
  export const DirectoryRequiredError = NamedError.create(
    "DirectoryRequiredError",
    z.object({
      message: z.string(),
    }),
  )
  export const RequestOriginForbiddenError = NamedError.create(
    "RequestOriginForbiddenError",
    z.object({
      message: z.string(),
      origin: z.string(),
      host: z.string().optional(),
    }),
  )
  export const InvalidInitGitParameterError = NamedError.create(
    "InvalidInitGitParameterError",
    z.object({
      value: z.string(),
      message: z.string(),
    }),
  )

  let projectRoutesApp: Hono | undefined
  let projectRoutesAppPromise: Promise<Hono> | undefined

  export function url(): URL {
    return requireServerUrl()
  }

  async function projectRoutes(factory: typeof import("./routes/app").AppRoutes) {
    const { LspRoutes } = await import("./routes/lsp")
    return factory().route("/lsp", LspRoutes())
  }

  async function loadProjectRoutesApp() {
    if (projectRoutesApp) return projectRoutesApp
    if (!projectRoutesAppPromise) {
      projectRoutesAppPromise = import("./routes/app")
        .then(async ({ AppRoutes }) => {
          projectRoutesApp = await projectRoutes(AppRoutes)
          return projectRoutesApp
        })
        .catch((error) => {
          projectRoutesAppPromise = undefined
          throw error
        })
    }
    return projectRoutesAppPromise
  }

  export function resetProjectRoutesAppForTest() {
    projectRoutesApp = undefined
    projectRoutesAppPromise = undefined
  }

  export async function routeInventoryApp(): Promise<Hono> {
    const { AppRoutes, resetAppRouteFactoriesForOpenApi } = await import("./routes/app")
    resetAppRouteFactoriesForOpenApi()
    GlobalRoutes.reset()
    AuthRoutes.reset()
    const documented = (await projectRoutes(AppRoutes))
      .route("/global/transport", StreamTransportRoutes())
      .route("/global", GlobalRoutes())
      .route("/auth", AuthRoutes())
      .route("/ui", OverlayUI.routes(Object.freeze({ kind: "missing", identity: "missing" })))
    const routed = documented as unknown as Hono & {
      routes: Array<{ method: string }>
    }
    routed.routes = routed.routes
      .filter((route) => route.method !== "ALL")
      .map((route) => {
        const metadata = (route.handler as typeof route.handler & { [uniqueSymbol]?: HandlerUniqueProperty })[
          uniqueSymbol
        ]
        if (!metadata || !("spec" in metadata)) return route
        const responses = metadata.spec.responses
        // hono-openapi replaces each media.schema with its resolved JSON schema.
        // Give this inventory its own containers so shared responses keep their
        // resolvers and register components on every independent generation.
        return {
          ...route,
          handler: describeRoute({
            ...metadata.spec,
            ...(responses
              ? {
                  responses: Object.fromEntries(
                    Object.entries(responses).map(([status, response]) => [
                      status,
                      response && "content" in response && response.content
                        ? {
                            ...response,
                            content: Object.fromEntries(
                              Object.entries(response.content).map(([media, value]) => [
                                media,
                                value ? { ...value } : value,
                              ]),
                            ),
                          }
                        : response,
                    ]),
                  ),
                }
              : {}),
          }),
        }
      })
    return routed
  }

  type OpenAPIParameter = {
    name?: string
    in?: string
    [key: string]: unknown
  }

  type OpenAPIOperation = {
    parameters?: OpenAPIParameter[]
    requestBody?: {
      required?: boolean
      content?: Record<string, { schema?: unknown }>
      [key: string]: unknown
    }
    [key: string]: unknown
  }

  type OpenAPISpecWithPaths = {
    components?: {
      schemas?: Record<string, unknown>
      [key: string]: unknown
    }
    paths?: Record<string, unknown>
    [key: string]: unknown
  }

  const DIRECTORY_QUERY_PARAMETER = {
    name: "directory",
    in: "query",
    required: false,
    description:
      "Project directory for project-scoped routes. Equivalent to the x-opencorvus-directory request header.",
    schema: {
      type: "string",
    },
  } as const
  const TASK_CREATE_INIT_GIT_QUERY_PARAMETER = {
    name: "init-git",
    in: "query",
    required: false,
    description:
      "POST /task only. Defaults to true. When true, the selected directory is created when missing and initialized as Git when needed before task creation.",
    schema: {
      type: "boolean",
      default: true,
    },
  } as const

  const OPENAPI_OPERATION_METHODS = ["get", "post", "put", "patch", "delete"] as const

  function hasQueryParameter(operation: OpenAPIOperation, name: string) {
    return (operation.parameters ?? []).some((parameter) => parameter.in === "query" && parameter.name === name)
  }

  function addDirectoryQueryParameter<T extends OpenAPISpecWithPaths>(spec: T) {
    for (const [routePath, pathItem] of Object.entries(spec.paths ?? {})) {
      if (!pathItem || typeof pathItem !== "object") continue
      const operations = pathItem as Record<string, unknown>
      for (const method of OPENAPI_OPERATION_METHODS) {
        if (!routeRequiresProjectDirectory(routePath, method.toUpperCase())) continue
        const rawOperation = operations[method]
        if (!rawOperation || typeof rawOperation !== "object") continue
        const operation = rawOperation as OpenAPIOperation
        if (hasQueryParameter(operation, "directory")) continue
        operation.parameters = [DIRECTORY_QUERY_PARAMETER satisfies OpenAPIParameter, ...(operation.parameters ?? [])]
      }
    }
    return spec
  }

  function addTaskCreateInitGitQueryParameter<T extends OpenAPISpecWithPaths>(spec: T) {
    const pathItem = spec.paths?.["/task"]
    if (!pathItem || typeof pathItem !== "object") return spec
    const operations = pathItem as Record<string, unknown>
    const rawOperation = operations.post
    if (!rawOperation || typeof rawOperation !== "object") return spec
    const operation = rawOperation as OpenAPIOperation
    if (hasQueryParameter(operation, "init-git")) return spec
    operation.parameters = [...(operation.parameters ?? []), TASK_CREATE_INIT_GIT_QUERY_PARAMETER]
    return spec
  }

  function hasRequiredSchemaFields(schema: unknown, spec: OpenAPISpecWithPaths, seen = new Set<string>()): boolean {
    if (!schema || typeof schema !== "object") return false
    const value = schema as {
      $ref?: unknown
      required?: unknown
      oneOf?: unknown
      anyOf?: unknown
      allOf?: unknown
    }
    if (typeof value.$ref === "string" && value.$ref.startsWith("#/components/schemas/")) {
      if (seen.has(value.$ref)) return false
      seen.add(value.$ref)
      const name = value.$ref.slice("#/components/schemas/".length)
      return hasRequiredSchemaFields(spec.components?.schemas?.[name], spec, seen)
    }
    if (Array.isArray(value.required) && value.required.length > 0) return true
    for (const union of [value.oneOf, value.anyOf, value.allOf]) {
      if (Array.isArray(union) && union.some((branch) => hasRequiredSchemaFields(branch, spec, new Set(seen)))) {
        return true
      }
    }
    return false
  }

  function markRequiredJsonRequestBodies<T extends OpenAPISpecWithPaths>(spec: T) {
    for (const pathItem of Object.values(spec.paths ?? {})) {
      if (!pathItem || typeof pathItem !== "object") continue
      const operations = pathItem as Record<string, unknown>
      for (const method of OPENAPI_OPERATION_METHODS) {
        const rawOperation = operations[method]
        if (!rawOperation || typeof rawOperation !== "object") continue
        const operation = rawOperation as OpenAPIOperation
        const requestBody = operation.requestBody
        const jsonSchema = requestBody?.content?.["application/json"]?.schema
        if (!requestBody || !hasRequiredSchemaFields(jsonSchema, spec)) continue
        requestBody.required = true
      }
    }
    return spec
  }

  function isTaskCreateRequest(routePath: string, method: string) {
    return method.toUpperCase() === "POST" && routePath === "/task"
  }

  function parseTaskCreateInitGit(value: string | undefined) {
    if (value === undefined) return true
    if (value === "true") return true
    if (value === "false") return false
    throw new InvalidInitGitParameterError({
      value,
      message: `Invalid init-git query parameter "${value}". Use "true" or "false".`,
    })
  }

  async function prepareTaskCreateDirectory(input: { directory: string; initGit: boolean }) {
    if (Project.isGitRepo(input.directory)) return
    if (!input.initGit) {
      throw new Worktree.NotGitError({
        message: `Cannot create a task in ${input.directory}: the directory is not a git repository and init-git=false.`,
      })
    }
    await mkdir(input.directory, { recursive: true })
    await Project.initGit(input.directory)
  }

  async function validateTaskCreateBodyBeforeDirectoryPrepare(request: Request) {
    let body: unknown
    try {
      body = await request.clone().json()
    } catch (error) {
      throw new HTTPException(400, {
        message: error instanceof Error ? error.message : String(error),
      })
    }
    const parsed = CreateTaskInput.safeParse(body)
    if (!parsed.success) {
      throw new HTTPException(400, { message: parsed.error.message })
    }
  }

  export const App: () => Hono = lazy(() => {
    installInProcessClient()
    const source = bindOverlayUiSource()
    return (
      new Hono()
        .onError(serverErrorResponse)
        .use((c, next) => {
          if (c.req.method === "OPTIONS") return next()
          const password = Flag.OPENCORVUS_SERVER_PASSWORD
          if (!password) return next()
          const username = Flag.OPENCORVUS_SERVER_USERNAME ?? "opencorvus"
          return basicAuth({ username, password })(c, next)
        })
        .use(async (c, next) => {
          await beforeRequestForTest?.(c.req.raw)
          const skipLogging = c.req.path === "/log" || c.req.path.startsWith("/log/")
          const id = requestID(c)
          c.header("x-opencorvus-request-id", id)
          const started = Date.now()
          if (!skipLogging) {
            log.info("request", {
              requestID: id,
              method: c.req.method,
              path: c.req.path,
              status: "started",
            })
          }
          try {
            if (skipLogging) await next()
            else await SkillReadDiagnostics.request(id, next)
            if (!skipLogging) {
              log.info("request", {
                requestID: id,
                method: c.req.method,
                path: c.req.path,
                status: "completed",
                statusCode: c.res.status,
                duration: Date.now() - started,
              })
            }
          } catch (error) {
            if (!skipLogging) {
              log.error("request", {
                requestID: id,
                method: c.req.method,
                path: c.req.path,
                status: "failed",
                duration: Date.now() - started,
                error,
              })
            }
            throw error
          }
        })
        .use(async (c, next) => {
          const origin = c.req.header("origin")
          const host = c.req.header("host")
          if (isAllowedRequestOrigin(origin, host)) return next()
          throw new RequestOriginForbiddenError({
            message: `Request Origin is not allowed: ${origin}`,
            origin: origin!,
            host,
          })
        })
        .use(
          cors({
            origin(input) {
              return isAllowedCorsOrigin(input) ? input : undefined
            },
            // ETag means Entity Tag, the immutable digest validator for the returned Artifact bytes.
            exposeHeaders: [
              "Content-Disposition",
              "Content-Range",
              "ETag",
              "x-opencorvus-request-id",
              "x-next-cursor-updated",
              "x-next-cursor-session-id",
            ],
          }),
        )
        .route("/global/transport", StreamTransportRoutes())
        .route("/global", GlobalRoutes())
        .route("/auth", AuthRoutes())
        .get("/", OverlayUI.redirectRoot)
        .route("/ui", OverlayUI.routes(source))
        .use(async (c, next) => {
          // Control-plane routes must stay available even if project bootstrap is broken.
          // /favicon.ico is browser-issued before the overlay UI sets the
          // x-opencorvus-directory header (browsers fetch favicons before
          // any app JS runs). Without this bypass it throws
          // DirectoryRequiredError on every page load — noisy in logs and
          // a real failure for non-Tauri preview windows that have no UI
          // chance to attach the directory header. Falls through to the
          // root router; if no handler matches, the request 404s cleanly.
          const selectedDirectory = selectProjectDirectory({
            queryDirectory: c.req.query("directory"),
            headerDirectory: c.req.header("x-opencorvus-directory"),
          })
          if (!routeRequiresProjectDirectory(c.req.path, c.req.method)) {
            return next()
          }
          if (!selectedDirectory) {
            throw new DirectoryRequiredError({
              message: `Project-scoped route ${c.req.path} requires ?directory= query parameter or x-opencorvus-directory header`,
            })
          }
          const directory = Filesystem.resolve(selectedDirectory)
          if (isTaskCreateRequest(c.req.path, c.req.method)) {
            await validateTaskCreateBodyBeforeDirectoryPrepare(c.req.raw)
            await prepareTaskCreateDirectory({
              directory,
              initGit: parseTaskCreateInitGit(c.req.query("init-git")),
            })
          }
          const projectContext = projectRouteContextKind(c.req.path, c.req.method)
          if (projectContext === "persisted") {
            return enterBoundedProjectRuntime(() => PersistedProjectContext.provide({ directory, fn: () => next() }))
          }
          if (projectContext === "identity") {
            return enterBoundedProjectRuntime(() => Instance.provideProjectIdentity({ directory, fn: () => next() }))
          }
          return enterBoundedProjectRuntime(() =>
            Instance.provide({ directory, init: InstanceBootstrap, fn: () => next() }),
          )
        })
        .all("*", async (c) => {
          const projectApp = await loadProjectRoutesApp()
          const response = await projectApp.fetch(c.req.raw, c.env)
          response.headers.set("x-opencorvus-request-id", requestID(c))
          return response
        }) as unknown as Hono
    )
  })

  export async function openapi() {
    const { resetAppRouteFactoriesForOpenApi } = await import("./routes/app")
    try {
      const result = await generateSpecs(await routeInventoryApp(), {
        documentation: AppDocumentation,
      })
      return markRequiredJsonRequestBodies(addTaskCreateInitGitQueryParameter(addDirectoryQueryParameter(result)))
    } finally {
      resetAppRouteFactoriesForOpenApi()
      GlobalRoutes.reset()
      AuthRoutes.reset()
    }
  }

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
        SchedulerMessageDeliveryService.initGlobal()
      }

      const streamSockets = createStreamSocketTransport((request) => App().fetch(request))
      type SocketOwner = StreamSocketOwner | RelaySocketOwner
      const websocket: Bun.WebSocketHandler<SocketOwner> = {
        ...streamSocketWebSocketHandler,
        message(socket, data) {
          if ("message" in socket.data) return socket.data.message(data)
          streamSocketWebSocketHandler.message(socket)
        },
      }
      const args = {
        hostname: opts.hostname,
        idleTimeout: 0,
        fetch(request: Request, server: Bun.Server<SocketOwner>) {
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
      let failure: unknown
      const tryServe = (port: number) => {
        try {
          return Bun.serve({ ...args, port })
        } catch (error) {
          failure = error
          return undefined
        }
      }
      let server: ReturnType<typeof Bun.serve> | undefined
      if (opts.randomPort) {
        if (opts.port !== 0) {
          throw new Error(`randomPort=true requires port=0, got ${opts.port}`)
        }
        server = tryServe(0)
      } else if (opts.port === 0) {
        server = tryServe(DEFAULT_SERVER_PORT) ?? tryServe(0)
      } else {
        server = tryServe(opts.port)
      }
      if (!server) {
        const detail = failure instanceof Error ? failure.message : failure ? String(failure) : "unknown"
        throw new Error(`Failed to start server on port ${opts.port}: ${detail}`, { cause: failure })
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
      let cleanupFailures: unknown[] = []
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
              MDNS.unpublish()
            } catch (error) {
              failures.push(error)
            }
          }
          try {
            if (listenerStopFailuresForTest > 0) {
              listenerStopFailuresForTest -= 1
              throw new Error("injected server listener stop failure")
            }
            streamSockets.dispose()
            extensionRelay.dispose()
            await originalStop(closeActiveConnections)
            listenerStopped = true
            rsiGate?.commit()
            releaseNativeControl?.()
          } catch (error) {
            failures.push(error)
          }
          if (!listenerStopped) {
            try {
              rsiGate?.rollback()
            } catch (error) {
              failures.push(error)
            }
            if (failures.length === 1) throw failures[0]
            throw new AggregateError(failures, "Server listener and cleanup stop failed")
          }
          cleanupFailures = failures
          if (failures.length > 0) {
            log.error("server cleanup failed after listener quiesced", {
              error:
                failures.length === 1
                  ? failures[0]
                  : new AggregateError(failures, "Server cleanup failed after listener quiesced"),
            })
          }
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
          })
          await releaseRuntimeHandoff(terminated.releaseHandoff)
          if (cleanupFailures.length === 1) throw cleanupFailures[0]
          if (cleanupFailures.length > 1) {
            throw new AggregateError(cleanupFailures, "Server cleanup failed after listener stopped")
          }
        })()
        stopOperation = operation
        void operation.catch(() => {
          if (stopOperation === operation) stopOperation = undefined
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
