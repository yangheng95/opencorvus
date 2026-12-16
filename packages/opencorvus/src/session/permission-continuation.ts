import type { Tool as AITool } from "ai"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import type { HarnessGrantSet } from "@/capability/harness-projection"
import type { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import type { Message } from "@/session/message"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionRuntimeContractStore, type SessionRuntimeContract } from "@/session/runtime-contract"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { recoverCompletedToolResult } from "@/session/tool-result-recovery"
import type { ProviderToolNameOwner } from "@/tool/provider-name-authority"
import { Log } from "@/util/log"

export type PermissionContinuationOutcome = "resumed" | "unresumable" | "live"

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
  reconstructProjectedRuntime: (input: {
    session: Session.Info
    request: PermissionAuthority.Request
    assistant: Message.Assistant
    config: Config.Info
  }) => Promise<(AsyncDisposable & { contract: SessionRuntimeContract }) | undefined>
  resumeLoop: (input: { sessionID: string; resume_existing: true }) => Promise<unknown>
}

const log = Log.create({ service: "session.permission-continuation" })

function permissionInvocation(request: PermissionAuthority.Request) {
  const { info: assistant, toolPart } = MessageStore.toolInvocation({
    sessionID: request.sessionID,
    messageID: request.messageID,
    callID: request.toolCallID,
  })
  if (assistant.role !== "assistant") {
    throw new Error(`Permission continuation ${request.id} message ${request.messageID} is not an assistant message`)
  }
  if (!toolPart) {
    throw new Error(`Permission continuation ${request.id} has no persisted ToolPart ${request.toolCallID}`)
  }
  if (toolPart.tool !== request.toolName) {
    throw new Error(`Permission continuation ${request.id} Tool changed from ${request.toolName} to ${toolPart.tool}`)
  }
  return { assistant, toolPart }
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
    const { assistant, toolPart } = permissionInvocation(request)
    if (toolPart.state.status === "error") return "unresumable"
    if (!assistant.parentID) {
      throw new Error(`Permission continuation ${request.id} assistant has no parent user message`)
    }
    if (toolPart.state.status === "completed") return "resumed"
    if (await recoverCompletedToolResult(toolPart)) return "resumed"
    const persistedUser = MessageStore.info({ sessionID: request.sessionID, messageID: assistant.parentID })
    if (persistedUser.role !== "user") {
      throw new Error(`Permission continuation ${request.id} parent ${assistant.parentID} is not a user message`)
    }
    const config = await EffectiveConfig.effective({ sessionID: request.sessionID })
    const installedRuntimeContract = await SessionRuntimeContractStore.prepareForUse(request.sessionID)
    const recoveredRuntimeContract = installedRuntimeContract
      ? undefined
      : await deps.reconstructProjectedRuntime({ session, request, assistant, config })
    await using _recoveredRuntime = recoveredRuntimeContract
    const continuationRuntimeContract = installedRuntimeContract ?? recoveredRuntimeContract?.contract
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
    const messages = await Session.messages({ sessionID: request.sessionID })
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
    if (!recoveredTool?.execute) {
      return await staleRecoveredSurface(
        new PermissionAuthority.StaleContinuationError(
          request.id,
          `Permission continuation Tool ${request.toolName} is no longer projected`,
        ),
      )
    }
    await using call = await processor.beginRecoveredToolCall(request.toolCallID)
    let raw: unknown
    try {
      call.signal.throwIfAborted()
      raw = await recoveredTool.execute(toolPart.state.input, {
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
    const output = normalizeToolResult(raw)
    await processor.completeRecoveredToolPart({
      toolCallID: request.toolCallID,
      toolInput: toolPart.state.input,
      output: {
        output: output.output,
        title: output.title,
        metadata: output.metadata as Record<string, unknown>,
        ...(Array.isArray(output.attachments) ? { attachments: output.attachments as Message.FilePart[] } : {}),
        ...(output.display !== undefined ? { display: output.display } : {}),
        ...((raw as { sources?: unknown } | undefined)?.sources !== undefined
          ? { sources: (raw as { sources: unknown }).sources }
          : {}),
      },
    })
    if (assistant.structured !== undefined && assistant.time.completed === undefined) {
      await Session.updateMessage(assistant)
    }
    return "resumed"
  }

  return async function resumePermissionContinuation(
    request: PermissionAuthority.Request,
  ): Promise<PermissionContinuationOutcome> {
    const session = await Session.get(request.sessionID)
    if (request.projectID !== Instance.project.id || session.projectID !== request.projectID) {
      throw new Error(`Permission continuation ${request.id} belongs to a different Project`)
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
      const { recoverMissionProcessSession } = await import("@/mission/process-recovery")
      const recovery = await recoverMissionProcessSession(session.id)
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
        if (primaryFailure) throw primaryFailure.error
        return primary ?? "live"
      }
      const abort = SessionPromptState.start(session.id, session.directory)
      if (!abort) {
        if (primaryFailure) throw primaryFailure.error
        return primary ?? "live"
      }
      let handedOff = false
      try {
        const owner = SessionPromptOwner.current(session.id)
        if (!owner) throw new Error(`Session ${session.id} recovered Prompt has no durable owner`)
        SessionPromptState.bindMessageOwner(session.id, request.messageID, abort)
        const peers = readyPeers()
        while (next) {
          abort.throwIfAborted()
          const current = next
          visited.add(current.id)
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
        })
        if (settled.status !== "waiting") PermissionAuthority.retireMessageContinuations(request)
        if (recoveredAny && !primaryFailure && settled.status === "completed" && settled.disposition === "continue") {
          const config = await EffectiveConfig.effective({ sessionID: session.id })
          const installed = await SessionRuntimeContractStore.prepareForUse(session.id)
          const recoveredRuntime = installed
            ? undefined
            : await deps.reconstructProjectedRuntime({ session, request, assistant: settled.info, config })
          await using _recoveredRuntime = recoveredRuntime
          if (!recoveredRuntime) {
            // The first reply can resolve while the loop is delivering a
            // queued turn. Its own finalizer now owns the prompt generation.
            await deps.resumeLoop({ sessionID: session.id, resume_existing: true })
            handedOff = true
          }
        }
      } catch (error) {
        primaryFailure ??= { error }
      } finally {
        if (!handedOff) await SessionPromptState.finish(session.id, abort, session.directory)
      }
      next = readyPeers().next().value
    }
    if (primaryFailure) throw primaryFailure.error
    return primary ?? "live"
  }
}
