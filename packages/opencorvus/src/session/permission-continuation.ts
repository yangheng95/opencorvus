import { missionExecution } from "@/application/execution"
import type { Tool as AITool } from "ai"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import type { HarnessGrantSet } from "@/capability/harness-projection"
import type { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { PermissionAuthority } from "@/permission/authority"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { Instance } from "@/project/instance"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Provider } from "@/provider/provider"
import { Filesystem } from "@/util/filesystem"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { Database } from "@/storage/db"
import { partitionPendingDelivery } from "@/runtime/agent-loop"
import { executeCollectedToolCalls, localComputer, localExecutor } from "@/runtime/tool-pipeline"
import { computerBinding } from "@/provider/computer-tool"
import { Message } from "@/session/message"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { publishSettledSessionTerminalStatusInCurrentProject } from "@/session/status-publication"
import { readSessionTerminalReceipt } from "@/session/terminal-receipt"
import { ProtocolStore } from "@/protocol/store"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { SessionRuntimeContractStore, type SessionRuntimeContract } from "@/session/runtime-contract"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { recoverCompletedToolResult, recoverDeniedToolPermission } from "@/session/tool-result-recovery"
import type { ProviderToolNameOwner } from "@/tool/provider-name-authority"
import { Log } from "@/util/log"

export type PermissionContinuationOutcome = "resumed" | "unresumable" | "live"
export type PermissionContinuationOptions = {
  /** When true (HTTP permission reply), settle durable tool/message state
   * synchronously and hand the subsequent model loop off in the background so
   * the HTTP reply returns immediately without awaiting the full LLM turn. */
  backgroundLoop?: boolean
}

export type PermissionRuntime = {
  contract?: SessionRuntimeContract
  reconstruct?: (config: Config.Info) => Promise<AsyncDisposable & { contract: SessionRuntimeContract }>
}

export type PermissionLoopHandoff = { owner: AbortSignal; started(): void }

export type PermissionContinuationDependencies = {
  resolveOccurrenceHarnessGrants: (input: {
    runtimeContract?: SessionRuntimeContract
    agentID: string
    session: Session.Info
    agent: SessionAgentRuntime
    config: Config.Info
    includeMcpTools?: boolean
  }) => Promise<HarnessGrantSet>
  resolveTools: (input: {
    agent: SessionAgentRuntime
    agentID: string
    model: Provider.Model
    session: Session.Info
    tools?: Record<string, boolean>
    includeMcpTools?: boolean
    processor: SessionProcessor.Info
    extra?: Record<string, unknown>
    messages: Message.WithParts[]
    config: Config.Info
    harnessGrants: HarnessGrantSet
    occurrenceID: string
    reservedProviderTools?: readonly { name: string; owner: ProviderToolNameOwner; tool: AITool }[]
  }) => Promise<Record<string, AITool>>
  structuredOutputReservation: (input: {
    format: Message.User["format"]
    model: Provider.Model
    assistantMessageID: string
    onSuccess: (output: unknown) => void
  }) => { name: string; owner: ProviderToolNameOwner; tool: AITool } | undefined
  prepareProjectedPermissionRuntime: (input: {
    signal: AbortSignal
    session: Session.Info
    request: PermissionAuthority.Request
    assistant: Message.Assistant
  }) => Promise<PermissionRuntime>
  resumeLoop: (
    input: { sessionID: string; resume_existing: true },
    handoff: PermissionLoopHandoff,
  ) => Promise<unknown>
}

const log = Log.create({ service: "session.permission-continuation" })

function permissionInvocation(request: PermissionAuthority.Request) {
  const ownerCallID = request.parentToolCallID ?? request.toolCallID
  const ownerToolName = request.parentToolName ?? request.toolName
  const { info: assistant, position, toolPart } = MessageStore.toolInvocation({
    sessionID: request.sessionID,
    messageID: request.messageID,
    callID: ownerCallID,
  })
  if (assistant.role !== "assistant") {
    throw new Error(`Permission continuation ${request.id} message ${request.messageID} is not an assistant message`)
  }
  if (!toolPart) {
    throw new Error(`Permission continuation ${request.id} has no persisted ToolPart ${ownerCallID}`)
  }
  if (toolPart.tool !== ownerToolName) {
    throw new Error(`Permission continuation ${request.id} Tool changed from ${ownerToolName} to ${toolPart.tool}`)
  }
  return { assistant, position, toolPart }
}

/**
 * Domain-agnostic cross-process permission continuation runner. Rebuilds the
 * ordinary Tool surface (delegating domain-projected worker/scheduler contract
 * recovery to the injected reconstructor) and settles approved invocations
 * without coupling `session/loop.ts` to worker or scheduler projection modules.
 */
export function createPermissionContinuationRunner(deps: PermissionContinuationDependencies) {
  async function resumeOwnedPermissionInvocation(
    request: PermissionAuthority.Request,
    session: Session.Info,
    abort: AbortSignal,
  ): Promise<PermissionContinuationOutcome> {
    const { assistant, position, toolPart } = permissionInvocation(request)
    if (!assistant.parentID) {
      throw new Error(`Permission continuation ${request.id} assistant has no parent user message`)
    }
    if (request.parentToolCallID) {
      if (toolPart.state.status === "completed") return "resumed"
      if (toolPart.state.status === "error") return "unresumable"
      throw new PermissionAuthority.StaleContinuationError(
        request.id,
        "Nested run_script permission cannot resume safely after sandbox interruption",
      )
    }
    const terminated = Database.use((db) => {
      const authority = readPermissionRequestFacts(db, request.id)?.authority
      return authority?.event_type === "denied" || authority?.event_type === "cancelled"
    })
    if (terminated) {
      if (toolPart.state.status === "error") return "resumed"
      if (toolPart.state.status === "completed") return "unresumable"
      const settled = await recoverDeniedToolPermission(toolPart)
      if (!settled) {
        throw new PermissionAuthority.StaleContinuationError(
          request.id,
          `Terminated Permission continuation ${request.id} could not settle its ToolPart`,
        )
      }
      return "resumed"
    }
    if (toolPart.state.status === "error") return "unresumable"
    if (toolPart.state.status === "completed") return "resumed"
    if (await recoverCompletedToolResult(toolPart)) return "resumed"
    const persistedUser = MessageStore.info({ sessionID: request.sessionID, messageID: assistant.parentID })
    if (persistedUser.role !== "user") {
      throw new Error(`Permission continuation ${request.id} parent ${assistant.parentID} is not a user message`)
    }
    const config = await EffectiveConfig.effective({ sessionID: request.sessionID })
    const runtime = await deps.prepareProjectedPermissionRuntime({ session, request, signal: abort, assistant })
    await using recovered = await runtime.reconstruct?.(config)
    const continuationRuntimeContract = recovered?.contract ?? runtime.contract
    using _runtimeUse = SessionRuntimeContractStore.claimOperation(
      request.sessionID, continuationRuntimeContract, "permission continuation",
    )
    const model = await Provider.getModel(assistant.providerID, assistant.modelID, { config })
    const messageIdentity = await resolveSessionMessageIdentity({
      session,
      requestedAgentID: assistant.agent,
      config,
    })
    const processor = SessionProcessor.create({
      assistantMessage: assistant,
      sessionID: request.sessionID,
      model,
      abort,
    })
    // Resume the accepted step, including its earlier tool decisions. Later
    // messages and undelivered inputs belong to the loop that follows it.
    const { visible: messages } = partitionPendingDelivery(
      await Message.filterCompacted(MessageStore.stream(request.sessionID, position)),
      new Set(),
      Message.acceptedInputMessageIDs(assistant),
    )
    const recoveredStructuredOutput = deps.structuredOutputReservation({
      format: persistedUser.format,
      model,
      assistantMessageID: assistant.id,
      onSuccess(output) {
        assistant.structured = output
      },
    })
    const staleRecoveredSurface = async (error: Error): Promise<never> => {
      const stale =
        error instanceof PermissionAuthority.StaleContinuationError
          ? error
          : new PermissionAuthority.StaleContinuationError(request.id, error.message)
      await processor.failRecoveredToolPart(
        request.toolCallID,
        toolFailureCauseFromUnknown({
          error: stale,
          originSite: "SessionLoop.resumePermissionContinuation",
          classification: "tool-execution",
          kind: "stale-permission-tool-surface",
          data: { requestID: request.id, toolCallID: request.toolCallID },
        }),
      )
      throw stale
    }
    const continuationGrants = await deps.resolveOccurrenceHarnessGrants({
      runtimeContract: continuationRuntimeContract,
      agentID: messageIdentity.agentID,
      session,
      agent: messageIdentity.runtime,
      config,
      includeMcpTools: persistedUser.includeMcpTools,
    })
    const tools = await deps.resolveTools({
      agent: messageIdentity.runtime,
      agentID: messageIdentity.agentID,
      model,
      session,
      tools: persistedUser.tools,
      includeMcpTools: persistedUser.includeMcpTools,
      processor,
      extra: persistedUser.extra,
      messages,
      config,
      harnessGrants: continuationGrants,
      occurrenceID: persistedUser.id,
      reservedProviderTools: recoveredStructuredOutput ? [recoveredStructuredOutput] : undefined,
    })
    const recoveredTool = tools[request.toolName]
    const execute = localExecutor(recoveredTool)
    const native = computerBinding(toolPart.tool, toolPart.callID, toolPart.metadata)
    if (!execute || Boolean(native) !== Boolean(localComputer(recoveredTool))) {
      return await staleRecoveredSurface(
        new PermissionAuthority.StaleContinuationError(
          request.id,
          `Permission continuation Tool ${request.toolName} is no longer projected`,
        ),
      )
    }
    await using call = await processor.beginRecoveredToolCall(request.toolCallID, Boolean(native))
    let raw: unknown
    try {
      call.signal.throwIfAborted()
      if (native) {
        const result = await executeCollectedToolCalls({
          calls: [{ toolCallId: request.toolCallID, toolName: request.toolName, input: toolPart.state.input,
            providerMetadata: toolPart.metadata }],
          tools, messages: [], monitor: call.monitor,
          onCompleted: (_, output) => { raw = output },
          onError: () => ({ fatal: true }),
        })
        if (result.fatalError !== undefined) throw result.fatalError
      } else raw = await execute(toolPart.state.input, {
        toolCallId: request.toolCallID,
        messages: [],
        context: {},
        abortSignal: call.signal,
      })
    } catch (error) {
      const recoveredFailure =
        error instanceof PermissionAuthority.ExecutionAlreadySucceededError
          ? toolFailureCauseFromUnknown({
              error,
              originSite: "SessionLoop.resumePermissionContinuation",
              classification: "tool-execution",
              kind: "recovered-permission-result-unavailable",
              data: {
                requestID: request.id,
                toolCallID: request.toolCallID,
                attemptID: error.attemptID,
                effectOutcome: "execution_succeeded",
              },
            })
          : toolFailureCauseFromUnknown({
              error,
              originSite: "SessionLoop.resumePermissionContinuation",
              classification: "tool-execution",
              kind: "recovered-permission-tool-execution",
              data: { requestID: request.id, toolCallID: request.toolCallID },
            })
      await processor.failRecoveredToolPart(request.toolCallID, recoveredFailure)
      throw error
    }
    await processor.completeRecoveredToolPart({
      toolCallID: request.toolCallID,
      toolInput: toolPart.state.input,
      output: normalizeToolResult(raw),
      signal: call.signal,
    })
    if (assistant.structured !== undefined && assistant.time.completed === undefined) {
      await Session.updateMessage(assistant)
    }
    return "resumed"
  }

  return async function resumePermissionContinuation(
    request: PermissionAuthority.Request,
    options?: PermissionContinuationOptions,
  ): Promise<PermissionContinuationOutcome> {
    const session = await Session.get(request.sessionID)
    if (request.projectID !== Instance.project.id || session.projectID !== request.projectID) {
      throw new Error(`Permission continuation ${request.id} belongs to a different Project`)
    }
    if (Filesystem.resolve(Instance.directory) !== Filesystem.resolve(session.directory)) {
      return runWithInitializedIndependentProject({
        directory: session.directory,
        fn: () => resumePermissionContinuation(request, options),
      })
    }
    const initial = permissionInvocation(request)
    if (
      initial.assistant.time.completed !== undefined &&
      (initial.toolPart.state.status === "completed" || initial.toolPart.state.status === "error")
    ) {
      return PermissionAuthority.resumeExactContinuation(request, async () =>
        initial.toolPart.state.status === "completed" ? "resumed" : "unresumable",
      )
    }
    if (session.kind === "mission") {
      // Mission owns its interrupted frontier and recovery wake. Claiming a
      // generic Prompt here would consume its sole dead-owner evidence.
      const recovery = await missionExecution.get().recover(session.id)
      if (recovery.status === "live" || recovery.status === "owned") return "live"
      const recovered = permissionInvocation(request)
      return PermissionAuthority.resumeExactContinuation(request, async () => {
        if (recovered.toolPart.state.status === "completed") return "resumed"
        if (recovered.toolPart.state.status === "error") return "unresumable"
        throw new PermissionAuthority.StaleContinuationError(
          request.id,
          "Mission no longer owns a recoverable permission invocation",
        )
      })
    }
    const visited = new Set<string>()
    function* readyPeers(): Generator<PermissionAuthority.Request, undefined> {
      // An earlier pending request may have been approved while a later one ran.
      let before: number
      do {
        before = visited.size
        yield* PermissionAuthority.approvedMessageContinuations(request, visited)
      } while (visited.size !== before)
    }
    let next: PermissionAuthority.Request | undefined = request
    let primary: PermissionContinuationOutcome | undefined
    let primaryFailure: { error: unknown } | undefined
    let recoveredAny = false
    while (next) {
      if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) {
        // An idle standby owner holds no live tool waiter; retire it atomically
        // so accepted permission decisions settle immediately instead of waiting
        // until the next process restart.
        await SessionPromptState.retireIdleStandbyPrompts([session.id])
      }
      if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) {
        if (primaryFailure) throw primaryFailure.error
        return primary ?? "live"
      }
      const abort = SessionPromptState.start(session.id, session.directory)
      if (!abort) {
        if (primaryFailure) throw primaryFailure.error
        return primary ?? "live"
      }
      let resuming = false
      try {
        const owner = SessionPromptOwner.current(session.id)
        if (!owner) throw new Error(`Session ${session.id} recovered Prompt has no durable owner`)
        SessionPromptState.bindMessageOwner(session.id, request.messageID, abort)
        let cancelledAuthority: { completedAt: number; reason: string } | undefined
        const recordCancelledAuthority = (candidate: PermissionAuthority.Request) => {
          const authority = Database.use((db) => readPermissionRequestFacts(db, candidate.id)?.authority)
          if (authority?.event_type === "cancelled") {
            cancelledAuthority = {
              completedAt: authority.time_created,
              reason: authority.reason ?? "Permission cancelled",
            }
          }
        }
        const peers = readyPeers()
        while (next) {
          abort.throwIfAborted()
          const current = next
          visited.add(current.id)
          recordCancelledAuthority(current)
          try {
            const outcome = await PermissionAuthority.resumeExactContinuation(current, () =>
              resumeOwnedPermissionInvocation(current, session, abort),
            )
            if (current.id === request.id) primary = outcome
            if (outcome === "resumed") recoveredAny = true
          } catch (error) {
            if (current.id === request.id) primaryFailure = { error }
            else
              log.error("peer permission continuation recovery failed", {
                requestID: current.id,
                sessionID: session.id,
                messageID: current.messageID,
                error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
              })
          }
          next = peers.next().value
        }
        abort.throwIfAborted()
        const settled = Session.completeRecoveredToolMessage({
          sessionID: session.id,
          messageID: request.messageID,
          owner,
          ...(cancelledAuthority ? { cancelled: cancelledAuthority } : {}),
        })
        if (settled.status !== "waiting") PermissionAuthority.retireMessageContinuations(request)
        if (cancelledAuthority && settled.status === "completed" && settled.info.parentID) {
          const taskID = taskIDForSession(session.id)
          const existingLifecycle = ProtocolStore.latestSessionOccurrenceEvent(
            session.id,
            SessionStatus.Event.Status.type,
            settled.info.parentID,
          )
          if (existingLifecycle && !readSessionTerminalReceipt(session.id, settled.info.parentID, taskID)) {
            await publishSettledSessionTerminalStatusInCurrentProject({
              session,
              ...(taskID ? { taskID } : {}),
              inputMessageID: settled.info.parentID,
              status: {
                type: "terminal",
                reason: "aborted",
                error: cancelledAuthority.reason,
                final_message_id: settled.info.id,
              },
              signal: abort,
            })
          }
        }
        if (recoveredAny && !primaryFailure && settled.status === "completed" && settled.disposition === "continue") {
          // A detached projected turn belongs to its Task owner. No Tool remains to reconstruct.
          const runtime = await deps.prepareProjectedPermissionRuntime({ session, request, signal: abort, assistant: settled.info })
          if (!runtime.reconstruct) {
            // Admission is asynchronous. Until the detached loop starts, the
            // continuation still owns cleanup, even if its caller has returned.
            let handedOff = false
            const resume = async () => {
              try {
                await deps.resumeLoop(
                  { sessionID: session.id, resume_existing: true },
                  { owner: abort, started: () => { handedOff = true } },
                )
              } finally {
                if (!handedOff) await SessionPromptState.finish(session.id, abort, session.directory)
              }
              if (session.parentID) {
                await BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: session.id })
              }
            }
            resuming = true
            if (options?.backgroundLoop) {
              void runWithInitializedIndependentProject({
                directory: session.directory,
                signal: abort,
                fn: () => resume(),
              }).catch(async (error: unknown) => {
                if (!handedOff) {
                  await SessionPromptState.finish(session.id, abort, session.directory).catch(() => undefined)
                }
                log.error("background session loop failed after permission continuation", {
                  requestID: request.id,
                  sessionID: session.id,
                  error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
                })
              })
            } else {
              await resume()
            }
          }
        }
        if (!resuming && settled.status === "completed" && session.parentID) {
          await BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: session.id })
        }
      } catch (error) {
        primaryFailure ??= { error }
      } finally {
        if (!resuming) await SessionPromptState.finish(session.id, abort, session.directory)
      }
      next = readyPeers().next().value
    }
    if (primaryFailure) throw primaryFailure.error
    return primary ?? "live"
  }
}
