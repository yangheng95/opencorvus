import { Hono, type Context } from "hono"
import { HTTPException } from "hono/http-exception"
import { listSideChats } from "@/chat/side-chat"
import { SideChatSourceError } from "@/chat/side-chat-identity"
import { createSerializedSSEWriter, streamAbortSignal, streamGlobalSSE, streamProjectSSE } from "../sse"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { Session } from "../../session"
import { SessionStatus } from "@/session"
import { PredictionRequest, PredictionResponse, predictNextMessage } from "@/session/composer-prediction"
import { SessionInitializer } from "@/session/initialize"
import {
  executionProjectionLifecycleEvents,
  projectConversationAgentView,
  projectHistoryAgentView,
  projectConversationView,
} from "@/conversation/view"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { ConversationCapability } from "@/conversation/capability"
import { withConversationCapabilityReferenceRead } from "@/conversation/capability-transaction"
import { projectMissionTurnArtifacts } from "@/conversation/turn-artifacts"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { NativeAgentRegistryLifecycle } from "@/agent/native-agent-registry-lifecycle"
import { PromptProfile } from "@/agent/prompt-profile"
import { Provider } from "@/provider/provider"
import { SessionPrompt } from "../../session/prompt"
import { SessionLoop } from "../../session/loop"
import { Plugin } from "@/plugin"
import { HarnessLiveEventSchema, HarnessStreamQueryBoundSchema } from "@/runtime/harness-protocol"
import { SessionInbox } from "../../session/inbox"
import { SessionWakeHub } from "../../session/wake-hub"
import { SessionEventLog } from "../../session/event-log"
import { SessionInboxRunner } from "../../session/inbox-runner"
import { currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure"
import { SessionShell } from "../../session/shell-exec"
import { SessionPromptState } from "../../session/prompt/state"
import { SessionPromptOwner } from "../../session/prompt/owner"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { SessionSummary } from "@/session/summary"
import { Message } from "../../session/message"
import { MessageStore } from "../../session/message-store"
import { Todo } from "../../session/todo"
import { TodoStore } from "../../session/todo-store"
import { EngineService, SessionDeleteResult } from "@/task-api"
import { Snapshot } from "@/snapshot"
import { Command } from "@/command"
import { Log } from "../../util/log"
import {
  AuthReadUnavailableResponse, BAD_REQUEST_SCHEMA, badRequestBody, errors, ExecutionUnavailableResponse,
  namedErrorResponse, PromptUnavailableResponse, SessionForkConflict,
} from "../error"
import { requestID as resolveRequestID } from "../error-handler"
import { sessionAbortPeer } from "../native-control-peer"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { completedReplyToUserMessage, isCompletedReplyToUserMessage, operatorInputStop, operatorStopForReply } from "@/session/completed-reply"
import { ProjectMemory } from "@/memory/project-memory"
import { NotFoundError } from "../../storage/db"
import { lazy } from "@opencorvus-ai/util/lazy"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { appendConversationLiveEvent } from "@/protocol/conversation-live-buffer"
import {
  enrichStandaloneSessionTranscript,
  mirrorSessionBusEvent,
  standalonePendingPermission,
  standaloneQuestionSnapshot,
} from "@/protocol/session-mirror"
import { PermissionAuthority } from "@/permission/authority"
import { listConversationAgentSessionsForSessionTree, taskExecutionProjectionForTask } from "@/orchestrator/task-event"
import { BusEvent } from "@/bus/bus-event"
import {
  ConversationTurnArtifactSummary,
  SessionConversationHistoryPage,
  SessionConversationHydration,
  SessionResolvedQuestion,
  SessionConnectedEvent,
  SessionEvent,
  SessionProtocolEvent,
  SessionProtocolEventType,
  SessionStreamEvent,
} from "@/engine/model"
import {
  applyRightSidebarConversationPromptOverlay,
  isRightSidebarConversationSession,
  rightSidebarConversationExperience,
  rightSidebarConversationSelectedTaskID,
} from "@/chat/session"
import { requireTimelineOrderKeyDomain, timelineOrderKey } from "@/timeline/order"
import { currentRuntimeProcessOccurrence, observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { currentControlLease } from "@/engine/control-lease"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { resolveSessionActivityStatus, resolveSessionLifecycleSnapshot } from "@/session/lifecycle"
import { assertActiveProjectSession, getActiveProjectSession } from "../active-project-session"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import {
  assertPublicSessionCreateAuthority,
  assertPublicSessionOperationAuthority,
  type MissionPublicSessionOperation,
} from "@/mission/public-session-authority"
import { Question } from "@/question"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { HttpQueryBoolean, HttpQueryLimit, HttpSessionListQuery } from "../query-schema"
import { visibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { NamedError } from "@opencorvus-ai/util/error"
import { createHash } from "node:crypto"
import { Identifier } from "@/id/id"
import { SessionContext } from "@/session/context"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { UsageStats } from "@/usage"
import { SessionRewind } from "@/session/rewind"
import { SessionRewindApplyError } from "@/session/fork-errors"
import { withSkillCatalogReferenceRead } from "@/skill/reference-lock"
import { bridgePeerMessage, bridgePeerPart, projectPersistedSessionMessage } from "@/orchestrator/protocol/message-bridge"
import {
  CONVERSATION_TAIL_MESSAGE_LIMIT,
  ConversationHydrationQuery,
  ConversationHistoryFields,
  conversationHistoryCursor,
  conversationExecutionWindow,
  conversationHistoryBoundary,
} from "@/conversation/history-window"
import { sessionLineageIdentity } from "@/engine/task-session-lineage"
import {
  conversationTransportEventDisposition,
  projectConversationTransportEventPayload,
  projectConversationTransportTranscript,
} from "@/conversation/transport"

const log = Log.create({ service: "server" })

async function mutateContent<T>(sessionID: string, mutate: () => Promise<T>) {
  Session.assertExternalMutationAllowed(sessionID)
  return mutate()
}

function mutationError(c: Context, error: unknown) {
  if (error instanceof Session.BusyError) {
    return c.json(badRequestBody(error.message, [{ code: "session_busy", path: ["sessionID"], message: error.message }]), 400)
  }
  if (!(error instanceof Session.ImmutableContentError)) throw error
  const message = {
    immutable_message: "This message is part of the execution history and cannot be changed.",
    immutable_part: "This message part cannot be changed.",
    immutable_tool_request: "A recorded tool request cannot be changed or deleted separately.",
    immutable_tool_outcome: "A recorded tool result cannot be changed.",
  }[error.code]
  const path = [error.code === "immutable_message" ? "messageID" : "partID"]
  return c.json(badRequestBody(message, [{ code: error.code, path, message }]), 400)
}

const MissionSessionAuthorityConflict = namedErrorResponse(
  "Mission execution and lifecycle are owned by the canonical Mission API",
  "MissionSessionAuthorityError",
)
const SessionCopyBadRequest = {
  description: "Invalid copy request or archived/nested side conversation source",
  content: {
    "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, SideChatSourceError.Schema])) },
  },
}

const SessionConfigBadRequest = {
  description: "Invalid session configuration or configuration owner",
  content: {
    "application/json": {
      schema: resolver(z.union([
        BAD_REQUEST_SCHEMA,
        Session.ChildSessionConfigError.Schema,
        Provider.ModelNotFoundError.Schema,
        ConfigCandidateValidationError.Schema,
        ConversationCapability.InvalidAssignmentError.Schema,
      ])),
    },
  },
}

type ActiveProjectSession = Awaited<ReturnType<typeof getActiveProjectSession>>

function includeSessionTreeEvent(
  input: {
    sessionTreeIDs: Set<string>
    selectedSessionID: string
    projectID: string
  },
  event: { sessionID?: string },
): boolean {
  const eventSessionID = event.sessionID
  if (!eventSessionID) return false
  const lineage = sessionLineageIdentity(eventSessionID)
  if (!lineage || lineage.projectID !== input.projectID) return false
  const selectedIndex = lineage.sessionIDs.indexOf(input.selectedSessionID)
  if (selectedIndex < 0) return false
  for (const sessionID of lineage.sessionIDs.slice(0, selectedIndex + 1)) input.sessionTreeIDs.add(sessionID)
  return true
}

export const SessionEventStreamTestHooks: {
  afterConversationSnapshotRead?: (input: { sessionID: string }) => void | Promise<void>
} = {}

function sessionConversationExecutionEvents(view: ReturnType<typeof projectConversationView>) {
  const sessions = Map.groupBy(view.messages, (message) => message.sessionID)
  return [...sessions]
    .flatMap(([sessionID, messages]) =>
      ProtocolStore.latestSessionOccurrenceEvents(
        sessionID,
        SessionStatus.Event.Status.type,
        messages.map((message) => message.inputMessageID),
      ).filter((event) => {
        const status = SessionStatus.Info.parse(event.payload?.status)
        // Only a live prompt can own historical standalone transport activity.
        if (event.aggregate !== "session" || !SessionStatus.isExecuting(status)) return true
        return SessionStatus.executionOccurrence(sessionID)?.inputMessageID === event.payload?.inputMessageID &&
          SessionStatus.isExecuting(resolveSessionLifecycleSnapshot(sessionID).status)
      }),
    )
    .sort(
      (left, right) =>
        left.time.emitted - right.time.emitted || left.sequence - right.sequence || left.id.localeCompare(right.id),
    )
}

async function sessionConversationPage(sessionIDs: string[], limit: number, before?: { timeCreated: number; id: string }) {
  const { messages, hasMore } = await MessageStore.pageAcrossSessions({ sessionIDs, limit, before })
  const transcript = enrichStandaloneSessionTranscript(messages)
  return { transcript, history: conversationHistoryBoundary(transcript[0], hasMore, limit) }
}

async function sessionConversationTailProjection(session: ActiveProjectSession, tailLimit: number) {
  const sessionID = session.id
  const sessionIDs = await Session.treeInProject({ sessionID, projectID: session.projectID })
  const { transcript, history } = await sessionConversationPage(sessionIDs, tailLimit)
  const agentSessions = listConversationAgentSessionsForSessionTree({
    sessionID,
    projectID: session.projectID,
  })
  // Physical ownership is process-local for every Session in the tree, not
  // only the selected root. Historical streaming/retry cannot prove an owner
  // survived restart; a durable terminal can still restore the last exact
  // input occurrence after the process-local latch is gone.
  const hydratedAgentSessions = agentSessions.map((entry) => {
    const physical = resolveSessionLifecycleSnapshot(entry.sessionID)
    const durableTerminal =
      entry.latestStatus?.type === "terminal" ? SessionStatus.Info.parse(entry.latestStatus) : undefined
    const lifecycle =
      physical.status.type === "idle" && durableTerminal
        ? {
            status: durableTerminal,
            observedAt: entry.latestStatusEmittedAt!,
          }
        : physical
    return {
      ...entry,
      latestStatus: lifecycle.status,
      latestStatusEmittedAt: lifecycle.observedAt,
    }
  })
  const view = projectConversationView({
    transcript,
    ledgerSessions: hydratedAgentSessions,
  })
  const executionEvents = sessionConversationExecutionEvents(view)
  const selectedTaskID = isRightSidebarConversationSession(session)
    ? await validatedRightSidebarConversationTaskID(session)
    : undefined
  const executionProjection = selectedTaskID ? taskExecutionProjectionForTask(selectedTaskID) : undefined
  const occurrences = conversationExecutionWindow(executionProjection?.occurrences ?? [], transcript)
  const occurrenceEventIDs = new Set(executionEvents.map((event) => event.id))
  const agentView = projectConversationAgentView(
    transcript,
    [
      ...(executionProjection
        ? executionProjectionLifecycleEvents({ occurrences }).filter(
            (event) => !occurrenceEventIDs.has(String(event.payload?.eventID)),
          )
        : []),
      ...executionEvents.map(protocolSessionEvent),
    ],
    hydratedAgentSessions,
    new Map(),
    TodoStore.getBySessionIDs(hydratedAgentSessions.map((entry) => entry.sessionID)),
    occurrences,
  )
  return {
    sessionIDs,
    transcript,
    history,
    view,
    selectedTaskID,
    agentView,
    executionEvents,
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

// Every public Session execution mutation requires the caller-visible stable
// request occurrence — the input Message identity. A retry that lost its
// response replays the same identity and converges on the first attempt's
// occurrence instead of starting a second Turn with repeated Tool effects.
const PublicSessionPromptInput = SessionPrompt.PromptInput.omit({
  sessionID: true,
  author: true,
  noReply: true,
  tools: true,
  includeMcpTools: true,
  extra: true,
  byteMaterializationProjectID: true,
}).extend({
  messageID: Identifier.schema("message").meta({
    description:
      "Caller-minted stable identity of the input Message; retries with the same identity converge on the first attempt",
  }),
})
type SessionPromptRouteBody = z.infer<typeof PublicSessionPromptInput>

const PublicSessionCommandInput = SessionPrompt.CommandInput.omit({ sessionID: true, extra: true }).extend({
  messageID: Identifier.schema("message").meta({
    description:
      "Caller-minted stable identity of the input Message; retries with the same identity converge on the first attempt",
  }),
})

const PublicSessionShellInput = SessionPrompt.ShellInput.omit({ sessionID: true, extra: true }).extend({
  messageID: Identifier.schema("message").meta({
    description:
      "Caller-minted stable identity of the input Message; a retry with the same identity returns the durable occurrence instead of running the command again",
  }),
})

const PublicSessionPromptIdentity = z
  .object({
    version: z.literal(1),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()

const PublicSessionPromptIdentityConflictError = NamedError.create(
  "PublicSessionPromptIdentityConflictError",
  z.object({
    sessionID: z.string(),
    messageID: z.string(),
    message: z.string(),
  }),
)

const PublicSessionExecutionBusyError = NamedError.create(
  "PublicSessionExecutionBusyError",
  z.object({
    sessionID: z.string(),
    messageID: z.string(),
    message: z.string(),
  }),
)

function assertReplayableInput(sessionID: string, messageID: string) {
  if (!operatorInputStop(sessionID, messageID)) return
  throw new PublicSessionPromptIdentityConflictError({
    sessionID,
    messageID,
    message: `Message ${messageID} was stopped before a final reply. Submit a new message identity to continue.`,
  })
}

const publicSessionExecutionOperations = new Map<
  string,
  { fingerprint: string; operation: Promise<Message.WithParts> }
>()

const PUBLIC_SESSION_CLAIM_CONVERGENCE_MILLISECONDS = 5_000

export const PublicSessionExecutionTestHooks: {
  afterInitialOwnerRead?: (input: { sessionID: string; messageID: string }) => void | Promise<void>
  afterBusyBeforeConvergence?: (input: { sessionID: string; messageID: string }) => void | Promise<void>
} = {}

function publicSessionExecutionFingerprint(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex")
}

/**
 * The one replay-identity implementation for every public Session execution
 * mutation (prompt, command, shell). The caller-minted input Message identity
 * is the request occurrence: a request whose Message is already durable and
 * carries the same body fingerprint converges through the operation's own
 * `converge` policy; a different body presenting the same identity is refused;
 * only an unseen identity executes.
 */
async function executePublicSessionExecution(input: {
  sessionID: string
  messageID: string
  fingerprint: string
  execute: () => Promise<Message.WithParts>
  converge: (existing: Message.WithParts) => Promise<Message.WithParts>
}): Promise<Message.WithParts> {
  const { sessionID, messageID, fingerprint } = input
  const readClaimedMessage = () =>
    MessageStore.get({ sessionID, messageID }).catch((error) => {
      if (NotFoundError.isInstance(error as Error)) return undefined
      throw error
    })
  const convergeExisting = async (existing: Message.WithParts) => {
    if (existing.info.role !== "user") {
      throw new PublicSessionPromptIdentityConflictError({
        sessionID,
        messageID,
        message: `Message ${messageID} is already bound to a non-user Session message`,
      })
    }
    const persistedIdentity = PublicSessionPromptIdentity.safeParse(existing.info.extra?.publicSessionPromptIdentity)
    if (!persistedIdentity.success || persistedIdentity.data.fingerprint !== fingerprint) {
      throw new PublicSessionPromptIdentityConflictError({
        sessionID,
        messageID,
        message: `Message ${messageID} is already bound to a different public Session execution`,
      })
    }
    return input.converge(existing)
  }
  const operationKey = `${sessionID}\0${messageID}`
  const active = publicSessionExecutionOperations.get(operationKey)
  if (active) {
    if (active.fingerprint !== fingerprint) {
      throw new PublicSessionPromptIdentityConflictError({
        sessionID,
        messageID,
        message: `Message ${messageID} is already bound to a different public Session execution`,
      })
    }
    return active.operation
  }
  const operation = (async () => {
    await PublicSessionExecutionTestHooks.afterInitialOwnerRead?.({ sessionID, messageID })
    const existing = await readClaimedMessage()
    if (existing) return convergeExisting(existing)
    let promptGenerationOwner: AbortSignal | undefined
    const directory = Instance.directory
    try {
      return await SessionPrompt.withPromptOwnerCapture(
        sessionID,
        (owner) => {
          promptGenerationOwner = owner
        },
        input.execute,
      )
    } catch (error) {
      if (isExecutionCancellationError(error) && error.sessionID === sessionID) {
        if (promptGenerationOwner?.aborted && promptGenerationOwner.reason === error) {
          await SessionPrompt.waitForOwnedFinish(sessionID, directory, promptGenerationOwner)
        }
        const reply = await completedReplyToUserMessage(sessionID, messageID, true)
        if (reply && (operatorStopForReply(reply)?.requestID === error.origin.requestID ||
          isCompletedReplyToUserMessage(reply, messageID))) return reply
        assertReplayableInput(sessionID, messageID)
        if (reply && promptGenerationOwner?.reason === error) return reply
        throw error
      }
      if (error instanceof Session.BusyError) {
        await PublicSessionExecutionTestHooks.afterBusyBeforeConvergence?.({ sessionID, messageID })
        const claimedBeforeWait = await readClaimedMessage()
        if (claimedBeforeWait) return convergeExisting(claimedBeforeWait)
        const peerOwner = SessionPromptOwner.current(sessionID)
        if (peerOwner) {
          const deadline = Date.now() + PUBLIC_SESSION_CLAIM_CONVERGENCE_MILLISECONDS
          while (true) {
            const claimed = await readClaimedMessage()
            if (claimed) return convergeExisting(claimed)
            const current = SessionPromptOwner.current(sessionID)
            const ownerChanged =
              !current ||
              current.generation !== peerOwner.generation ||
              SessionPromptOwner.observation(current) === "dead_or_reused"
            const active = ownerChanged ? undefined : SessionPromptOwner.activeExecution(sessionID)
            const remaining = deadline - Date.now()
            if (ownerChanged || active || remaining <= 0) break
            await Bun.sleep(Math.min(25, remaining))
          }
        }
        const claimedAfterWait = await readClaimedMessage()
        if (claimedAfterWait) return convergeExisting(claimedAfterWait)
        throw new PublicSessionExecutionBusyError({
          sessionID,
          messageID,
          message: `Session ${sessionID} is busy with another execution`,
        })
      }
      if (!(error instanceof Session.MessageOccurrenceClaimConflictError)) throw error
      if (error.existingSessionID !== sessionID) {
        throw new PublicSessionPromptIdentityConflictError({
          sessionID,
          messageID,
          message: `Message ${messageID} is already bound to another Session`,
        })
      }
      const claimed = await MessageStore.get({ sessionID, messageID })
      return convergeExisting(claimed)
    }
  })()
  publicSessionExecutionOperations.set(operationKey, { fingerprint, operation })
  try {
    return await operation
  } finally {
    if (publicSessionExecutionOperations.get(operationKey)?.operation === operation) {
      publicSessionExecutionOperations.delete(operationKey)
    }
  }
}

/**
 * Replay convergence for occurrences that end in a model Turn (prompt and
 * command): return the completed assistant reply if one is durable, otherwise
 * re-drive the Session loop against the durable input Message — the same
 * recovery any process can perform.
 */
async function convergePromptTurn(sessionID: string, messageID: string): Promise<Message.WithParts> {
  const prior = await completedReplyToUserMessage(sessionID, messageID, true)
  if (prior && (isCompletedReplyToUserMessage(prior, messageID) || operatorStopForReply(prior))) return prior
  const session = await Session.get(sessionID)
  try {
    return await SessionContext.provide(session, () =>
      provideInitializedProjectExecution({
        directory: session.directory,
        fn: () =>
          SessionPrompt.loop({
            sessionID,
            reply_to_message_id: messageID,
            retry_failed_reply: true,
          }),
      }),
    )
  } catch (error) {
    if (isExecutionCancellationError(error) && error.sessionID === sessionID) {
      const reply = await completedReplyToUserMessage(sessionID, messageID, true)
      if (reply && operatorStopForReply(reply)?.requestID === error.origin.requestID) return reply
      assertReplayableInput(sessionID, messageID)
    }
    if (!SessionLoop.FailedReplyReplayAdvancedError.isInstance(error as Error)) throw error
    const advanced = error as { data: { failedAssistantMessageID: string } }
    throw new PublicSessionPromptIdentityConflictError({
      sessionID,
      messageID,
      message:
        `Message ${messageID} belongs to failed assistant ${advanced.data.failedAssistantMessageID}, but Session ` +
        `${sessionID} has accepted a newer user Turn; mint a new message identity to retry`,
    })
  }
}

/**
 * Replay convergence for shell occurrences: a shell command must never run
 * twice for one identity. A live exact child or exact shell lease keeps the
 * same in-flight assistant; an abandoned occurrence terminalizes that exact
 * Tool Part and assistant without re-execution.
 */
async function convergeShellExecution(sessionID: string, messageID: string): Promise<Message.WithParts> {
  const session = await Session.get(sessionID)
  for await (const candidate of MessageStore.stream(sessionID)) {
    if (candidate.info.role !== "assistant" || !Message.acceptsInputMessage(candidate.info, messageID)) continue
    const openShellParts = candidate.parts.filter(
      (part): part is Message.ToolPart =>
        part.type === "tool" &&
        part.tool === "bash" &&
        (part.state.status === "pending" || part.state.status === "running"),
    )
    if (candidate.info.time.completed !== undefined && openShellParts.length === 0) return candidate

    const currentOwner = currentRuntimeProcessOccurrence()
    const now = Date.now()
    const remainsLive = openShellParts.some((part) => {
      const ownership = SessionShell.processOwnership(part)
      if (!ownership) return false
      const isCurrentOwner =
        ownership.owner.occurrenceID === currentOwner.occurrenceID &&
        ownership.owner.pid === currentOwner.pid &&
        ownership.owner.processInstanceID === currentOwner.processInstanceID
      if (ownership.child && observeRuntimeProcessOccurrence(ownership.child) !== "dead_or_reused") return true
      const lease = currentControlLease("session_shell", part.id)
      const exactLeaseLive =
        lease?.id === ownership.leaseID &&
        lease.owner_occurrence_id === ownership.leaseOwnerOccurrenceID &&
        lease.expires_at > now
      if (!exactLeaseLive) return false
      return isCurrentOwner ? SessionPromptState.hasOwnedPrompt(sessionID, session.directory) : true
    })
    if (remainsLive) return candidate
    return SessionShell.terminalizeInterruptedOccurrence({
      sessionID,
      assistantMessageID: candidate.info.id,
    })
  }
  throw new PublicSessionPromptIdentityConflictError({
    sessionID,
    messageID,
    message: `Message ${messageID} is bound to a shell execution that never started; mint a new message identity to run it`,
  })
}

async function executePublicSessionPrompt(
  sessionID: string,
  prompt: SessionPrompt.PromptInput,
): Promise<Message.WithParts> {
  if (!prompt.messageID) {
    throw new Error(`Public Session prompt for ${sessionID} is missing its caller-minted input Message identity`)
  }
  const messageID = prompt.messageID
  const expectedIdentity = PublicSessionPromptIdentity.parse(prompt.extra?.publicSessionPromptIdentity)
  return executePublicSessionExecution({
    sessionID,
    messageID,
    fingerprint: expectedIdentity.fingerprint,
    execute: async () => {
      const port = await Plugin.openHarnessPort(sessionID)
      const receipt = await port.submit({
        type: "user_turn",
        submissionID: messageID,
        messageID,
        author: prompt.author,
        ...(prompt.agent ? { agent: prompt.agent } : {}),
        ...(prompt.model ? { model: prompt.model } : {}),
        ...(prompt.variant ? { variant: prompt.variant } : {}),
        ...(prompt.tools ? { tools: prompt.tools } : {}),
        ...(prompt.includeMcpTools !== undefined ? { includeMcpTools: prompt.includeMcpTools } : {}),
        ...(prompt.format ? { format: prompt.format as Record<string, unknown> } : {}),
        ...(prompt.extra ? { extra: prompt.extra } : {}),
        ...(prompt.byteMaterializationProjectID
          ? { byteMaterializationProjectID: prompt.byteMaterializationProjectID }
          : {}),
        ...(prompt.noReply !== undefined ? { noReply: prompt.noReply } : {}),
        parts: prompt.parts as unknown as Record<string, unknown>[],
      })
      return receipt.detail?.reply as Message.WithParts
    },
    converge: () => convergePromptTurn(sessionID, messageID),
  })
}

function projectedWorkerPublicPromptRejection(sessionID: string): string | undefined {
  const workerTurn = WorkerTurnDescriptor.latestForSession(sessionID)
  if (!workerTurn) return
  return (
    `Session ${sessionID} is a projected worker for task ${workerTurn.payload.lifecycle.taskID}. ` +
    "Use the task-scoped operator-steer route so guidance remains durable across process restart."
  )
}

async function validatedRightSidebarConversationTaskID(session: Session.Info): Promise<string | undefined> {
  const taskID = rightSidebarConversationSelectedTaskID(session)
  if (!taskID) return undefined
  const task = await EngineService.getTask(taskID)
  if (task.projectID !== session.projectID || task.directory !== session.directory) {
    throw new NotFoundError({ message: `Task not found: ${taskID}` })
  }
  return taskID
}

async function preparePublicSessionPrompt(
  sessionID: string,
  prompt: SessionPromptRouteBody,
  operation: Extract<MissionPublicSessionOperation, "session.prompt" | "session.prompt_async">,
) {
  const session = await getActiveProjectSession(sessionID)
  assertPublicSessionOperationAuthority(session, operation)
  const rejection = projectedWorkerPublicPromptRejection(sessionID)
  if (rejection) {
    return {
      ok: false as const,
      message: rejection,
    }
  }
  if (prompt.agent === "control") {
    return {
      ok: false as const,
      message: "Control Agent messages are accepted only through the typed Control ingress.",
    }
  }
  const runtimeContract = SessionPrompt.getSessionRuntimeContract(sessionID)
  const identifiedPrompt = prompt
  const publicSessionPromptIdentity = {
    version: 1 as const,
    fingerprint: publicSessionExecutionFingerprint(identifiedPrompt),
  }
  const authoredPrompt: Omit<SessionPrompt.PromptInput, "sessionID"> = {
    ...identifiedPrompt,
    author: "user",
    byteMaterializationProjectID: session.projectID,
    extra: {
      ...ProjectMemory.userInputExtra({
        surface: "session.prompt",
        literalText: prompt.parts
          .filter((part): part is Extract<(typeof prompt.parts)[number], { type: "text" }> => part.type === "text")
          .map((part) => part.text)
          .join("\n\n"),
      }),
      publicSessionPromptIdentity,
    },
  }
  const overlaidPrompt = isRightSidebarConversationSession(session)
    ? applyRightSidebarConversationPromptOverlay(authoredPrompt, {
        experience: rightSidebarConversationExperience(session)!,
        taskID: await validatedRightSidebarConversationTaskID(session),
      })
    : authoredPrompt
  const identity = await resolveSessionMessageIdentity({
    session,
    requestedAgentID:
      runtimeContract?.identity.agentID ?? (session.kind === "assistant" ? overlaidPrompt.agent : undefined),
    config: await EffectiveConfig.effective({ sessionID }),
  })
  return {
    ok: true as const,
    prompt: { ...overlaidPrompt, agent: identity.agentID },
  }
}

export function protocolSessionEvent(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) {
  const timestamp = event.time.emitted
  if (!(typeof timestamp === "number" && timestamp > 0)) {
    throw new Error(`protocolSessionEvent: event ${event.id} missing time.emitted (schema-invariant violated)`)
  }
  const notify = BusEvent.resolveNotify(event.type, event.payload ?? {})
  const payload = projectConversationTransportEventPayload(event.type, event.payload || {})
  const orderKey = typeof event.orderKey === "string" && event.orderKey.length > 0 ? event.orderKey : undefined
  if (!orderKey) {
    throw new Error(`protocolSessionEvent: event ${event.id} (${event.type}) missing orderKey`)
  }
  if (event.type === "agent.execution.lifecycle" || event.type === "session.error") {
    requireTimelineOrderKeyDomain(
      orderKey,
      `protocolSessionEvent: event ${event.id} (${event.type}) envelope`,
      "session",
    )
  }
  return SessionProtocolEvent.parse({
    event_id: event.id,
    session_id: event.sessionID,
    orderKey,
    type: event.type.replace("engine.", ""),
    emittedAt: timestamp,
    timestamp,
    sequence: event.sequence,
    summary: event.summary,
    payload,
    ...(notify ? { notify } : {}),
  })
}

async function pendingPermissionsForConversation(projectID: string, sessionIDs: ReadonlySet<string>) {
  // The event stream outlives the admission context. Use the admitted Session's
  // Project for both hydration and every subsequent snapshot.
  return (await PermissionAuthority.list(projectID)).flatMap((request) => {
    if (!sessionIDs.has(request.sessionID)) return []
    const projected = standalonePendingPermission(request, projectID)
    return projected ? [projected] : []
  })
}

const SessionConfigResponse = z
  .object({
    config: Config.Info,
    origin: z.record(z.string(), z.unknown()).meta({
      description: "Per-key origin tree. Leaf values are 'project' or 'session'.",
    }),
  })
  .meta({ ref: "SessionConfig" })

type Origin = "project" | "session"

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function originTree(effective: unknown, overlay: unknown): unknown {
  if (!isRecord(effective)) return overlay === undefined ? ("project" as Origin) : ("session" as Origin)
  const out: Record<string, unknown> = {}
  const overlayRecord = isRecord(overlay) ? overlay : undefined
  for (const [key, value] of Object.entries(effective)) {
    if (overlayRecord && Object.hasOwn(overlayRecord, key)) {
      const override = overlayRecord[key]
      if (override === null) continue
      out[key] = isRecord(value) && isRecord(override) ? originTree(value, override) : "session"
      continue
    }
    out[key] = isRecord(value) ? originTree(value, undefined) : "project"
  }
  return out
}

function withSessionConfigReferences<T>(read: () => Promise<T>) {
  return withSkillCatalogReferenceRead(() => withConversationCapabilityReferenceRead(read))
}

async function validateSessionConfigBase(config: Config.Info) {
  const { validateConfigCandidate } = await import("@/config/candidate-validation")
  await validateConfigCandidate({
    config,
    root: "config",
    projectDirectory: Instance.project.worktree,
    projectOwnedCapabilities: true,
  })
}

function sessionConfig(config: Config.Info, overlay: Config.Overlay): z.output<typeof SessionConfigResponse> {
  return {
    config,
    origin: originTree(config, overlay.security_preset ? { ...overlay, permission_mode: config.permission_mode } : overlay) as Record<string, unknown>,
  }
}

const AbortBody = z.object({ clearInbox: z.boolean().optional() }).strict()

export const SessionRoutes = lazy(() =>
  new Hono()
    // === query: list ===
    .get(
      "/",
      describeRoute({
        summary: "List sessions",
        description: "Get a list of all OpenCorvus sessions, sorted by most recently updated.",
        operationId: "session.list",
        responses: {
          200: {
            description: "List of sessions",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
        },
      }),
      validator(
        "query",
        z.object({
          directory: z.string().optional().meta({ description: "Filter sessions by project directory" }),
          roots: HttpQueryBoolean.optional().meta({ description: "Only return root sessions (no parentID)" }),
          start: z.coerce
            .number()
            .optional()
            .meta({ description: "Filter sessions updated on or after this timestamp (milliseconds since epoch)" }),
          search: z.string().optional().meta({ description: "Filter sessions by title (case-insensitive)" }),
          limit: HttpQueryLimit.optional().meta({ description: "Maximum number of sessions to return" }),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const sessions: Session.Info[] = []
        for await (const session of Session.list({
          directory: query.directory,
          roots: query.roots,
          start: query.start,
          search: query.search,
          limit: query.limit,
        })) {
          sessions.push(session)
        }
        return c.json(sessions)
      },
    )
    .get(
      "/global",
      describeRoute({
        summary: "List sessions across projects",
        description:
          "List sessions across all projects with compound cursor-based pagination and optional archived inclusion. Sets x-next-cursor-updated and x-next-cursor-session-id response headers when more results are available.",
        operationId: "session.listGlobal",
        responses: {
          200: {
            description: "List of sessions across projects",
            headers: {
              "x-next-cursor-updated": {
                description: "Next page compound cursor updated timestamp when more sessions are available",
                schema: { type: "string" },
              },
              "x-next-cursor-session-id": {
                description: "Next page compound cursor session ID when more sessions are available",
                schema: { type: "string" },
              },
            },
            content: { "application/json": { schema: resolver(Session.GlobalInfo.array()) } },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        HttpSessionListQuery.safeExtend({
          roots: HttpQueryBoolean.optional().meta({ description: "Only return root sessions (no parentID)" }),
          start: z.coerce.number().optional().meta({
            description: "Filter sessions updated on or after this timestamp (milliseconds since epoch)",
          }),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const limit = query.limit ?? 100
        const sessions: Session.GlobalInfo[] = []
        for await (const session of Session.listGlobal({
          directory: query.directory,
          roots: query.roots,
          start: query.start,
          cursorUpdated: query.cursorUpdated,
          cursorSessionID: query.cursorSessionID,
          search: query.search,
          limit: limit + 1,
          archived: query.archived,
        })) {
          sessions.push(session)
        }
        const hasMore = sessions.length > limit
        const list = hasMore ? sessions.slice(0, limit) : sessions
        if (hasMore && list.length > 0) {
          c.header("x-next-cursor-updated", String(list[list.length - 1].time.updated))
          c.header("x-next-cursor-session-id", list[list.length - 1].id)
        }
        return c.json(list)
      },
    )
    .get(
      "/status",
      describeRoute({
        summary: "Get session status",
        description:
          "Retrieve the current status of sessions in the selected Project, including active, idle, and completed states.",
        operationId: "session.status",
        responses: {
          200: {
            description: "Get session status",
            content: { "application/json": { schema: resolver(z.record(z.string(), SessionStatus.Info)) } },
          },
          ...errors(400),
        },
      }),
      async (c) => {
        return c.json(Session.statusInProject(Instance.project.id))
      },
    )
    .get(
      "/:sessionID/config",
      describeRoute({
        summary: "Get session effective configuration",
        description:
          "Return project configuration with the session overlay applied, plus a per-key origin tree for project vs session values.",
        operationId: "session.config.get",
        responses: {
          200: {
            description: "Effective session configuration",
            content: { "application/json": { schema: resolver(SessionConfigResponse) } },
          },
          ...errors(404),
          400: SessionConfigBadRequest,
          503: AuthReadUnavailableResponse,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await Session.assertLineageInProject({ sessionID, projectID: Instance.project.id })
        Session.assertConfigurableRoot(session)
        const overlay = Config.parseStoredOverlay(session.metadata?.configOverlay)
        const base = await withSessionConfigReferences(async () => {
          const config = await EffectiveConfig.base({ sessionID })
          await validateSessionConfigBase(config)
          return config
        })
        return c.json(sessionConfig(Config.mergeOverlay(base, overlay), overlay))
      },
    )
    .patch(
      "/:sessionID/config",
      describeRoute({
        summary: "Update session configuration overlay",
        description:
          "Merge a sparse session-scoped config overlay into session metadata. Project configuration is unchanged.",
        operationId: "session.config.update",
        responses: {
          200: {
            description: "Effective session configuration after update",
            content: { "application/json": { schema: resolver(SessionConfigResponse) } },
          },
          ...errors(404),
          400: SessionConfigBadRequest,
          503: AuthReadUnavailableResponse,
          409: namedErrorResponse(
            "Task creation binding owns the root expert-squad profile",
            "TaskPromptProfileImmutableError",
            "TaskPackageRevisionBindingError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", Config.Overlay),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const patch = c.req.valid("json")
        const projectID = Instance.project.id
        const owner = await Session.assertLineageInProject({ sessionID, projectID })
        if (Config.hasSecurityOverlay(patch) && (owner.kind !== "assistant" || owner.time.archived !== undefined || owner.parentID)) {
          return c.json(badRequestBody("Session security requires an active standalone assistant root"), 400)
        }
        const { session, effective } = await withSessionConfigReferences(() =>
          Session.mergeConfigOverlayInProject({ sessionID, projectID, patch }, async (base, config) => {
            await validateSessionConfigBase(base)
            await validateConfigModelReferences(config, "configOverlay")
            try {
              await PromptProfileResolver.assertKnownProfileID({
                projectDirectory: Instance.project.worktree,
                profileID: PromptProfile.activeID(config),
                config,
              })
            } catch (error) {
              const body = badRequestBody(error instanceof Error ? error.message : String(error))
              throw new HTTPException(400, { res: c.json(body, 400), cause: error })
            }
          }),
        ).catch(error => {
          if (error instanceof Config.SecurityConflict) {
            throw new HTTPException(400, { res: c.json(badRequestBody(error.message), 400), cause: error })
          }
          throw error
        })
        await Promise.all([Provider.reset(), NativeAgentRegistryLifecycle.reset()])
        return c.json(sessionConfig(effective, Config.parseStoredOverlay(session.metadata?.configOverlay)))
      },
    )
    .get(
      "/:sessionID/turn-artifacts",
      describeRoute({
        summary: "Project Mission child Task artifacts onto their owning turns",
        operationId: "session.turnArtifacts",
        responses: {
          200: {
            description: "Mission artifact summaries keyed by assistant message",
            content: {
              "application/json": {
                schema: resolver(ConversationTurnArtifactSummary.array()),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await getActiveProjectSession(sessionID)
        if (session.kind !== "mission") return c.json([])
        const sessionIDs = await Session.treeInProject({ sessionID, projectID: Instance.project.id })
        return c.json(projectMissionTurnArtifacts({ sessionIDs }))
      },
    )
    .get(
      "/:sessionID/conversation",
      describeRoute({
        summary: "Hydrate session conversation state",
        description:
          "Load the persisted conversation inputs needed to rebuild the overlay conversation tree for a supervisor session before SSE resumes.",
        operationId: "session.conversation",
        responses: {
          200: {
            description: "Session conversation hydrate payload",
            content: {
              "application/json": {
                schema: resolver(SessionConversationHydration),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("query", ConversationHydrationQuery),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query")
        const session = await getActiveProjectSession(sessionID)
        const tailLimit = query.tail_limit ?? CONVERSATION_TAIL_MESSAGE_LIMIT
        const conversation = await sessionConversationTailProjection(session, tailLimit)
        const { sessionIDs, transcript, history, view, agentView, selectedTaskID, executionEvents } = conversation
        const sessionIDSet = new Set(sessionIDs)
        const readPendingQuestions = await Question.pendingSnapshotReader()
        const board = {
          kind: "session" as const,
          sessionID,
          status: session.time.archived !== undefined ? "archived" : resolveSessionActivityStatus(sessionID),
          composerReferences: visibleComposerReferences(MessageStore.openingInputText(sessionID)),
          title: session.title ?? null,
          directory: session.directory ?? null,
          changes: await SessionSummary.diff({ sessionID }),
          ...(isRightSidebarConversationSession(session)
            ? {
                selectedTaskID: selectedTaskID ?? null,
                experience: rightSidebarConversationExperience(session),
              }
            : {}),
        }
        const turnArtifacts =
          session.kind === "mission"
            ? projectMissionTurnArtifacts({
                transcript,
                view,
              })
            : []
        const pendingPermissions = await pendingPermissionsForConversation(session.projectID, sessionIDSet)
        const questionSnapshot = standaloneQuestionSnapshot(session.projectID, sessionIDSet, readPendingQuestions())
        const { pendingQuestions } = questionSnapshot
        const resolvedQuestions = questionSnapshot.resolvedQuestions.map((question) =>
          SessionResolvedQuestion.parse(question),
        )
        return c.json({
          board,
          pendingQuestions,
          resolvedQuestions,
          pendingPermissions,
          transcript: projectConversationTransportTranscript(transcript),
          events: executionEvents.map(protocolSessionEvent),
          view,
          turnArtifacts,
          agentView,
          history,
        })
      },
    )
    .get(
      "/:sessionID/conversation/history",
      describeRoute({
        summary: "Page older session conversation transcript",
        description: "Read a bounded page of the session tree or just the named session. Omit the cursor for the newest page.",
        operationId: "session.conversation.history",
        responses: {
          200: {
            description: "Session conversation history page",
            content: { "application/json": { schema: resolver(SessionConversationHistoryPage) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string().min(1) })),
      validator("query", ConversationHistoryFields.extend({
        scope: z.enum(["session", "tree"]).default("tree"),
      }).transform((query, ctx) => ({ ...query, before: conversationHistoryCursor(query, ctx) }))),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query")
        const session = await getActiveProjectSession(sessionID)
        const sessionIDs = query.scope === "session"
          ? [sessionID]
          : await Session.treeInProject({ sessionID, projectID: Instance.project.id })
        const { transcript, history } = await sessionConversationPage(sessionIDs, query.limit, query.before)
        const agentSessions = listConversationAgentSessionsForSessionTree({
          sessionID,
          projectID: Instance.project.id,
        })
        const view = projectConversationView({ transcript, ledgerSessions: agentSessions })
        const events = sessionConversationExecutionEvents(view).map(protocolSessionEvent)
        return c.json({
          turnArtifacts: session.kind === "mission"
            ? projectMissionTurnArtifacts({ sessionIDs, messageIDs: transcript.map(row => row.info.id) })
            : [],
          transcript: projectConversationTransportTranscript(transcript),
          events,
          agentView: projectHistoryAgentView(transcript, events, agentSessions),
          view,
          history,
        })
      },
    )
    .get(
      "/:sessionID/native-control-events",
      describeRoute({
        summary: "Subscribe to browser and desktop control changes for a session",
        operationId: "session.nativeControlEvents",
        responses: {
          200: {
            description: "Refresh the indicated ownership records, including on connection",
            content: { "text/event-stream": { schema: resolver(z.object({ browser: z.boolean(), computer: z.boolean() })) } },
          },
        },
      }),
      validator("param", z.object({ sessionID: z.string().min(1) })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        await assertActiveProjectSession(sessionID)
        return streamGlobalSSE(c, async (stream, bind) => {
          const done = Promise.withResolvers<void>()
          let closed = false
          let writing = false
          // A new subscriber can have a status read in flight. Refresh once
          // after subscribing, then only for committed ownership changes.
          let browser = true
          let computer = true
          let cursor = SessionEventLog.latestSeq(sessionID)
          const finish = (error?: unknown) => {
            closed = true
            if (error) done.reject(error)
            else done.resolve()
          }
          async function flush() {
            if (writing) return
            writing = true
            while (!closed && (browser || computer)) {
              const data = JSON.stringify({ browser, computer })
              browser = computer = false
              await stream.writeSSE({ data })
            }
            writing = false
          }
          const check = bind(() => {
            if (closed) return
            try {
              const latest = SessionEventLog.latestSeq(sessionID)
              if (latest <= cursor) return
              for (const row of SessionEventLog.list(sessionID, { afterSeq: cursor, kinds: ["session_control"] })) {
                if (row.payload.control === "browser_ownership_changed") browser = true
                if (row.payload.control === "computer_ownership_changed") computer = true
                cursor = Math.max(cursor, row.seq)
              }
              cursor = Math.max(cursor, latest)
              if (browser || computer) void flush().catch(finish)
            } catch (error) {
              finish(error)
            }
          })
          const unsubscribe = SessionWakeHub.subscribe({ sessionID, sources: ["event_log", "external_db"], onWake: check })
          try {
            stream.onAbort(() => finish())
            check()
            void flush().catch(finish)
            await done.promise
          } finally {
            unsubscribe()
          }
        })
      },
    )
    .get(
      "/:sessionID/events",
      describeRoute({
        summary: "Subscribe to session events",
        operationId: "session.events",
        responses: {
          200: {
            description: "Session event stream",
            content: {
              "text/event-stream": {
                schema: resolver(SessionStreamEvent),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await assertActiveProjectSession(sessionID)
        const directory = Instance.directory
        const projectGeneration = Instance.projectGeneration
        const readPendingQuestions = await Question.pendingSnapshotReader()
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let stopProtocol = () => {}
          let stopPeer = () => {}
          let finishStream = () => {}
          let closed = false
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            stopPeer()
            stopProtocol()
            if (input?.error) {
              log.warn("session event stream write failed", {
                sessionID,
                error: errorMessage(input.error),
              })
            }
            if (input?.closeStream) stream.close()
            finishStream()
          }
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          let bufferingProtocolEvents = true
          let bufferedProtocolEvents: ProtocolEventView[] = []
          const seenProtocolEventIDs = new Set<string>()
          const writer = createSerializedSSEWriter(stream, (error) => cleanup({ error }))
          const writeData = (data: string) => closed ? writer.idle() : writer.write(data)
          let bufferedBytes = 0
          const sessionTreeIDs = new Set([sessionID])
          const ownsSession = (candidate: string) => includeSessionTreeEvent(
            { sessionTreeIDs, selectedSessionID: sessionID, projectID: session.projectID },
            { sessionID: candidate },
          )
          let inboxRevision: number | undefined
          const receiveProtocolEvent = bind((event: Parameters<typeof protocolSessionEvent>[0]) => {
            if (closed || !event.sessionID || !ownsSession(event.sessionID)) return
            if (conversationTransportEventDisposition(event.type, event.payload) === "omit") return
            if (event.sessionID === sessionID && event.type === SessionInbox.Event.Updated.type) {
              const view = event.payload?.view
              if (view && typeof view === "object" && "revision" in view && typeof view.revision === "number") {
                inboxRevision = Math.max(inboxRevision ?? 0, view.revision)
              }
            }
            if (bufferingProtocolEvents) {
              if (seenProtocolEventIDs.has(event.id)) return
              seenProtocolEventIDs.add(event.id)
              bufferedBytes += Buffer.byteLength(JSON.stringify(event))
              appendConversationLiveEvent(bufferedProtocolEvents, event, (previous) => {
                bufferedBytes -= Buffer.byteLength(JSON.stringify(previous))
              })
              writer.withinCapacity(seenProtocolEventIDs.size, bufferedBytes)
              return
            }
            void writeData(JSON.stringify(protocolSessionEvent(event)))
          })
          try {
            // Local notifications may overtake a peer commit. Advance a single
            // cursor for both, preserving the original ID and sequence.
            const readExecution = ProtocolStore.createSessionExecutionReader(ownsSession)
            const fail = (error: unknown) => cleanup({ closeStream: true, error })
            const deliverExecution = () => {
              for (const event of readExecution()) receiveProtocolEvent(event)
            }
            const receiveLive = bind((event: ProtocolEventView) => {
              if (closed) return
              if (event.sequence === 0 || !ProtocolStore.sessionExecutionEventTypes.has(event.type)) {
                return receiveProtocolEvent(event)
              }
              try {
                if (event.sessionID && ownsSession(event.sessionID)) deliverExecution()
              } catch (error) {
                fail(error)
              }
            })
            const stopSessionProtocol = ProtocolStore.subscribeEvents(receiveLive, {
              aggregate: "session",
              types: SessionProtocolEventType.options,
            })
            const stopTaskLifecycleProtocol = ProtocolStore.subscribeEvents(receiveLive, {
              aggregate: "task",
              types: [...ProtocolStore.sessionExecutionEventTypes],
            })
            stopProtocol = () => {
              stopSessionProtocol()
              stopTaskLifecycleProtocol()
            }
            const publishSnapshot = async (initial: boolean) => {
              bufferingProtocolEvents = true
              // The message and part tables are the canonical Session transcript.
              // Subscribe first, then read their bounded tail: a message committed
              // before this subscription is in the snapshot. Later local changes
              // and peer updates use the same live bridge. Structural changes
              // invalidate the snapshot.
              // Stable message/part IDs
              // are buffered until the snapshot is sent. Complete values supersede
              // older snapshots and their deltas in that buffer, so replay cannot
              // take a persisted Part back through its historical empty prefix.
              const connectionConversation = await sessionConversationTailProjection(
                session,
                CONVERSATION_TAIL_MESSAGE_LIMIT,
              )
              const changes = await Instance.provideProjectIdentity({
                directory,
                fn: () => SessionSummary.diff({ sessionID }),
              })
              if (initial) await SessionEventStreamTestHooks.afterConversationSnapshotRead?.({ sessionID })
              for (const treeSessionID of connectionConversation.sessionIDs) sessionTreeIDs.add(treeSessionID)
              const pendingPermissions = await pendingPermissionsForConversation(session.projectID, sessionTreeIDs)
              const questionSnapshot = standaloneQuestionSnapshot(session.projectID, sessionTreeIDs, readPendingQuestions())
              const { pendingQuestions } = questionSnapshot
              const resolvedQuestions = questionSnapshot.resolvedQuestions.map((question) =>
                SessionResolvedQuestion.parse(question),
              )
              if (initial) SessionInbox.recoverDeadOwnerClaim(sessionID)
              const inbox = SessionInbox.view(sessionID)
              inboxRevision = inbox.revision
              const conversationSnapshot = {
                changes,
                transcript: projectConversationTransportTranscript(connectionConversation.transcript),
                view: connectionConversation.view,
                agentView: connectionConversation.agentView,
                history: connectionConversation.history,
                pendingPermissions,
                pendingQuestions,
                resolvedQuestions,
                inbox,
              }
              await Promise.all([stopSessionProtocol.drain(), stopTaskLifecycleProtocol.drain()])
              const connectedAt = Date.now()
              await writeData(
                JSON.stringify(
                  SessionConnectedEvent.parse({
                    event_id: `session-connected-${connectedAt}`,
                    session_id: sessionID,
                    orderKey: timelineOrderKey({
                      domain: "session",
                      time: session.time.created,
                      id: sessionID,
                    }),
                    type: "session.connected",
                    emittedAt: connectedAt,
                    timestamp: connectedAt,
                    sequence: 0,
                    summary: "Session event stream connected",
                    payload: { sessionID, conversationSnapshot },
                  }),
                ),
              )
              if (initial) {
                const reconnectEvents = [
                  ...connectionConversation.executionEvents,
                  ...[...sessionTreeIDs].flatMap((treeSessionID) => {
                    const error = ProtocolStore.latestSessionEvent(treeSessionID, "session.error")
                    return error ? [error] : []
                  }),
                ].sort((left, right) => left.time.emitted - right.time.emitted || left.id.localeCompare(right.id))
                deliverExecution()
                // Only historical events outside the live prefix belong ahead
                // of it. A newer live idle must win over a snapshot's retry.
                const liveEvents = bufferedProtocolEvents
                bufferedProtocolEvents = []
                for (const event of reconnectEvents) receiveProtocolEvent(event)
                bufferedProtocolEvents = bufferedProtocolEvents.concat(liveEvents)
              }
              bufferingProtocolEvents = false
              const releaseWrites = bufferedProtocolEvents
                .splice(0)
                .map((event) => writeData(JSON.stringify(protocolSessionEvent(event))))
              bufferedBytes = 0
              seenProtocolEventIDs.clear()
              if (releaseWrites.length > 0) await releaseWrites[releaseWrites.length - 1]
            }
            // One writer per connection. A peer commit during a read or
            // backpressured write requires one more read after it settles.
            let refreshing = true
            let dirty = false
            const refresh = async (initial: boolean) => {
              refreshing = true
              try {
                do {
                  dirty = false
                  await publishSnapshot(initial)
                  initial = false
                } while (dirty && !closed)
              } finally {
                refreshing = false
              }
            }
            stopPeer = SessionWakeHub.subscribePeerConversation({
              onMessage: bridgePeerMessage,
              onPart: bridgePeerPart,
              projectID: session.projectID,
              projectGeneration,
              ownsSession,
              onExternalCommit: bind(() => {
                if (closed) return
                deliverExecution()
                // Pending inputs have no Message/Part receipt. Mirror just the
                // committed inbox projection through the normal live buffer.
                if (inboxRevision === undefined) return
                const properties = SessionInbox.updateAfter(sessionID, inboxRevision)
                if (!properties) return
                inboxRevision = properties.view.revision
                void mirrorSessionBusEvent({ type: SessionInbox.Event.Updated.type, properties }, sessionID).catch(fail)
              }),
              onWake: bind(() => {
                if (closed) return
                if (refreshing) dirty = true
                else void refresh(false).catch(fail)
              }),
              onError: fail,
            })
            // A subscription check can fail synchronously, before stopPeer
            // is assigned. Also observe aborts during the initial snapshot.
            if (closed) stopPeer()
            stream.onAbort(() => cleanup())
            if (!closed) await refresh(true)
            if (closed) {
              await writer.idle()
              return
            }
            heartbeat = setInterval(
              bind(() => {
                const now = Date.now()
                const eventID = `session-heartbeat-${now}`
                void writeData(
                  JSON.stringify(
                    SessionProtocolEvent.parse({
                      event_id: eventID,
                      session_id: sessionID,
                      orderKey: timelineOrderKey({
                        domain: "session",
                        time: session.time.created,
                        id: sessionID,
                      }),
                      type: "session.heartbeat",
                      emittedAt: now,
                      timestamp: now,
                      sequence: 0,
                      summary: "Session event stream heartbeat",
                      payload: { sessionID },
                    }),
                  ),
                )
              }),
              10_000,
            )
            heartbeat.unref?.()
            await finished
            await writer.idle()
          } finally {
            cleanup()
          }
        })
      },
    )
    .get(
      "/:sessionID/harness/stream",
      describeRoute({
        summary: "Stream live HarnessPort events",
        description:
          "Cursor-resumable SSE stream of unified HarnessPort live frames (durable SessionEventLog events plus transient text_delta, reasoning_delta, tool_progress, permission_asked, status, and error frames).",
        tags: ["Session"],
        operationId: "session.harnessStream",
        responses: {
          200: {
            description: "Unified HarnessPort live event stream",
            content: {
              "text/event-stream": {
                schema: resolver(HarnessLiveEventSchema),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "query",
        z.object({
          afterSeq: HarnessStreamQueryBoundSchema.optional(),
          follow: z.enum(["true", "false"]).optional(),
          stopWhenIdle: z.enum(["true", "false"]).optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query")
        await assertActiveProjectSession(sessionID)
        const directory = Instance.directory
        const port = await Plugin.openHarnessPort(sessionID)
        const follow = query.follow !== "false"
        const stopWhenIdle = query.stopWhenIdle === "true"
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamProjectSSE(c, directory, async (stream) => {
          const signal = streamAbortSignal(stream)
          try {
            for await (const frame of port.stream({
              afterSeq: query.afterSeq ?? 0,
              follow,
              stopWhenIdle,
              signal,
            })) {
              if (signal.aborted) break
              await stream.writeSSE({
                event: frame.type,
                data: JSON.stringify(frame),
              })
            }
          } catch (error) {
            if (!signal.aborted) {
              log.warn("harness live event stream failed", {
                sessionID,
                error: errorMessage(error),
              })
            }
          }
        })
      },
    )
    .get(
      "/:sessionID",
      describeRoute({
        summary: "Get session",
        description: "Retrieve detailed information about a specific OpenCorvus session.",
        tags: ["Session"],
        operationId: "session.get",
        responses: {
          200: {
            description: "Get session",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.get.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await getActiveProjectSession(sessionID)
        log.info("session.get", { sessionID, session })
        return c.json(session)
      },
    )
    .get(
      "/:sessionID/children",
      describeRoute({
        summary: "Get session children",
        tags: ["Session"],
        description: "Retrieve all child execution sessions owned by the specified parent session.",
        operationId: "session.children",
        responses: {
          200: {
            description: "List of children",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.children.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        return c.json(await Session.children(sessionID))
      },
    )
    .get(
      "/:sessionID/forks",
      describeRoute({
        summary: "List session forks",
        tags: ["Session"],
        description:
          "Retrieve all live standalone sessions directly forked from the specified source session in the current project.",
        operationId: "session.forks",
        responses: {
          200: {
            description: "List of direct session forks",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.forks.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        return c.json(await Session.forks(sessionID))
      },
    )
    .get(
      "/:sessionID/todo",
      describeRoute({
        summary: "Get session todos",
        description: "Retrieve the todo list associated with a specific session, showing tasks and action items.",
        operationId: "session.todo",
        responses: {
          200: {
            description: "Todo list",
            content: { "application/json": { schema: resolver(Todo.Info.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        return c.json(await TodoStore.get(sessionID))
      },
    )
    // === mutate: CRUD ===
    .post(
      "/",
      describeRoute({
        summary: "Create session",
        description: "Create a new OpenCorvus session for interacting with AI assistants and managing conversations.",
        operationId: "session.create",
        responses: {
          ...errors(400),
          409: MissionSessionAuthorityConflict,
          200: {
            description: "Successfully created session",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
        },
      }),
      validator("json", Session.create.schema),
      async (c) => {
        const input = c.req.valid("json")
        assertPublicSessionCreateAuthority(input.kind)
        const session = await Session.create(input)
        return c.json(session)
      },
    )
    .delete(
      "/:sessionID",
      describeRoute({
        summary: "Delete session",
        description:
          "Retire a Task-, Mission-, Panel- or Global-Chat-owned session as an immutable audit tombstone. " +
          "A standalone session without durable domain ownership is physically deleted with its conversation runtime data.",
        operationId: "session.delete",
        responses: {
          200: {
            description: "Session deletion disposition",
            content: { "application/json": { schema: resolver(SessionDeleteResult) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Session execution has not settled or still owns a Task",
            "MissionSessionAuthorityError",
            "SessionDeletionInProgressError",
            "TaskCancellationIncompleteError",
            "TaskBoundSessionDeletionError",
          ),
          500: namedErrorResponse(
            "Session deletion failed or committed with cleanup diagnostics",
            "TaskArtifactDeletionCommittedError",
            "UnknownError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
        }),
      ),
      validator(
        "query",
        z.object({
          deleteTasks: HttpQueryBoolean.optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const projectID = PersistedProjectContext.currentProject().id
        const replay = await EngineService.replaySessionDeletion(sessionID, {
          projectID,
          authority: { surface: "public_session" },
        })
        if (replay) return c.json(replay)
        const session = await Session.getInProject({ sessionID, projectID })
        assertPublicSessionOperationAuthority(session, "session.delete")
        const result = await EngineService.deleteSession(sessionID, {
          deleteTasks: c.req.valid("query").deleteTasks === true,
          projectID,
          cancellationOrigin: {
            actor: "user",
            source: "session.delete",
            surface: "api",
            requestID: resolveRequestID(c),
            reason: "Session deletion requested",
            sessionID,
          },
        })
        return c.json(result)
      },
    )
    .patch(
      "/:sessionID",
      describeRoute({
        summary: "Update session",
        description: "Update properties of an existing session, such as title or other metadata.",
        operationId: "session.update",
        responses: {
          200: {
            description: "Successfully updated session",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
          ...errors(400, 404),
          409: MissionSessionAuthorityConflict,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      validator(
        "json",
        z.object({
          title: z.string().optional(),
          time: z
            .object({
              archived: z.number().nullable().optional(),
            })
            .optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const updates = c.req.valid("json")

        let session = await getActiveProjectSession(sessionID)
        if (updates.time?.archived !== undefined) {
          assertPublicSessionOperationAuthority(session, "session.archive")
        }
        if (updates.title !== undefined) {
          session = await Session.setTitle({ sessionID, title: updates.title })
        }
        if (updates.time?.archived !== undefined) {
          session = await Session.setArchived({ sessionID, time: updates.time.archived })
        }

        return c.json(session)
      },
    )
    // === mutate: flow (init / fork / abort) ===
    .post(
      "/:sessionID/init",
      describeRoute({
        summary: "Initialize session",
        description:
          "Analyze the current application and create an AGENTS.md file with project-specific agent configurations.",
        operationId: "session.init",
        responses: {
          200: { description: "200", content: { "application/json": { schema: resolver(z.boolean()) } } },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Mission authority conflict, or the message identity is already bound to another public Session execution",
            "MissionSessionAuthorityError",
            "PublicSessionPromptIdentityConflictError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", SessionInitializer.initialize.schema.omit({ sessionID: true, extra: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.init")
        const fingerprint = publicSessionExecutionFingerprint(body)
        const reply = await executePublicSessionExecution({
          sessionID,
          messageID: body.messageID,
          fingerprint,
          execute: () =>
            SessionInitializer.initialize({
              ...body,
              sessionID,
              extra: { publicSessionPromptIdentity: { version: 1, fingerprint } },
            }),
          converge: () => convergePromptTurn(sessionID, body.messageID),
        })
        return c.json(isCompletedReplyToUserMessage(reply, body.messageID))
      },
    )
    .post(
      "/:sessionID/fork",
      describeRoute({
        summary: "Fork session",
        description:
          "Create an independent root session by branching an existing session (in full, strictly before messageID, or inclusively through throughMessageID), optionally in an isolated Git worktree. Copying retained history does not require an available execution model; sending in the copy uses its normal runtime admission.",
        operationId: "session.fork",
        responses: {
          200: { description: "200", content: { "application/json": { schema: resolver(Session.Info) } } },
          400: SessionCopyBadRequest,
          ...errors(404),
          409: SessionForkConflict,
          412: namedErrorResponse("Worktrees require a Git project", "WorktreeNotGitError"),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.fork.schema.shape.sessionID,
        }),
      ),
      validator(
        "json",
        z
          .object({
            messageID: Session.fork.schema.shape.messageID,
            throughMessageID: Session.fork.schema.shape.throughMessageID,
            purpose: z.enum(["fork", "side-chat"]).optional(),
            isolation: Session.fork.schema.shape.isolation,
            settledOnly: Session.fork.schema.shape.settledOnly,
            title: z.string().trim().min(1).max(200).optional(),
          })
          .strict(),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        if (body.messageID && body.throughMessageID) {
          return c.json(
            badRequestBody("session.fork accepts either messageID (exclusive) or throughMessageID (inclusive), not both"),
            400,
          )
        }
        const session = await assertActiveProjectSession(sessionID)
        if (body.purpose !== "side-chat") {
          assertPublicSessionOperationAuthority(session, "session.fork")
        }
        const port = await Plugin.openHarnessPort(sessionID)
        const receipt = await port.submit({
          type: "fork",
          submissionID: resolveRequestID(c),
          ...(body.messageID ? { messageID: body.messageID } : {}),
          ...(body.throughMessageID ? { throughMessageID: body.throughMessageID } : {}),
          ...(body.purpose ? { purpose: body.purpose } : {}),
          ...(body.isolation ? { isolation: body.isolation } : {}),
          ...(body.settledOnly !== undefined ? { settledOnly: body.settledOnly } : {}),
          ...(body.title ? { title: body.title } : {}),
        })
        return c.json(receipt.detail?.session as Session.Info)
      },
    )
    .post(
      "/:sessionID/abort",
      describeRoute({
        summary: "Abort session",
        description: "Abort an active session and stop any ongoing AI processing or command execution.",
        operationId: "session.abort",
        requestBody: {
          required: false,
          content: { "application/json": { schema: z.toJSONSchema(AbortBody, { target: "openapi-3.0" }) as { type: "object" } } },
        },
        responses: {
          200: {
            description: "Aborted session",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Session abort conflicts with Mission or Task lifecycle authority",
            "MissionSessionAuthorityError",
            "TaskCancellationIncompleteError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const rawBody = await c.req.text()
        let payload: unknown = {}
        try {
          if (rawBody.trim()) payload = JSON.parse(rawBody)
        } catch {
          return c.json(badRequestBody("Invalid session abort payload"), 400)
        }
        const parsedAbortBody = AbortBody.safeParse(payload)
        if (!parsedAbortBody.success) {
          return c.json(badRequestBody("Invalid session abort payload"), 400)
        }
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.abort")
        const peer = sessionAbortPeer(c.req.raw, sessionID, "session", parsedAbortBody.data.clearInbox)
        if (peer) return peer
        const port = await Plugin.openHarnessPort(session.id)
        await port.submit({
          type: "interrupt",
          submissionID: resolveRequestID(c),
          surface: "session",
          reason: "session aborted",
          clearInbox: parsedAbortBody.data.clearInbox === true,
        })
        return c.json(true)
      },
    )
    // === share: diff / summarize ===
    .get(
      "/:sessionID/diff",
      describeRoute({
        summary: "Get message diff",
        description: "Read the saved session comparison. With messageID, compare recorded steps for that input or assistant message, excluding inherited execution history.",
        operationId: "session.diff",
        responses: {
          200: {
            description: "Successfully retrieved diff",
            content: { "application/json": { schema: resolver(Snapshot.FileDiff.array()) } },
          },
          404: namedErrorResponse("Session or message not found", "NotFoundError"),
          500: {
            description: "Recorded snapshot comparison failed",
            content: {
              "application/json": { schema: resolver(z.union([Snapshot.SnapshotIntegrityError.Schema, NamedError.Unknown.Schema])) },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionSummary.diff.schema.shape.sessionID,
        }),
      ),
      validator(
        "query",
        z.object({
          messageID: SessionSummary.diff.schema.shape.messageID,
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const params = c.req.valid("param")
        await assertActiveProjectSession(params.sessionID)
        const result = await SessionSummary.diff({
          sessionID: params.sessionID,
          messageID: query.messageID,
        })
        return c.json(result)
      },
    )
    .post(
      "/:sessionID/summarize",
      describeRoute({
        summary: "Summarize session",
        description: "Generate a concise summary of the session using AI compaction to preserve key information.",
        operationId: "session.summarize",
        responses: {
          200: {
            description: "Summarized session",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
          409: MissionSessionAuthorityConflict,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          providerID: z.string(),
          modelID: z.string(),
          auto: z.boolean().optional().default(false),
          focus: z.string().optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await getActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.summarize")
        const receipt = await SessionContext.provide(session, () =>
          provideInitializedProjectExecution({
            directory: session.directory,
            fn: async () =>
              (await Plugin.openHarnessPort(sessionID)).submit({
                type: "compact",
                model: { providerID: body.providerID, modelID: body.modelID },
                auto: body.auto,
                ...(body.focus ? { focus: body.focus } : {}),
                wait: true,
              }),
          }),
        )
        return c.json(receipt.detail?.validSummary === true)
      },
    )
    .get(
      "/:sessionID/side-chat",
      describeRoute({
        summary: "List side conversations",
        operationId: "session.sideChats",
        responses: {
          200: {
            description: "Side conversations for this source",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => c.json(await listSideChats(c.req.valid("param").sessionID)),
    )
    .post(
      "/:sessionID/side-chat",
      describeRoute({
        summary: "Open side conversation",
        operationId: "session.createSideChat",
        description:
          "Create an independent assistant Session with completed source history as visible reference context. The source may continue running. Copying retained history does not require an available execution model; sending in the side conversation uses its normal runtime admission.",
        responses: {
          200: {
            description: "Created side conversation",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
          ...errors(400, 404),
          400: SessionCopyBadRequest,
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        const port = await Plugin.openHarnessPort(sessionID)
        const receipt = await port.submit({
          type: "fork",
          submissionID: resolveRequestID(c),
          purpose: "side-chat",
        })
        return c.json(receipt.detail?.session as Session.Info)
      },
    )
    // === message read / delete / patch ===
    .get(
      "/:sessionID/message",
      describeRoute({
        summary: "Get session messages",
        description: "Retrieve all messages in a session, including user prompts and AI responses.",
        operationId: "session.messages",
        responses: {
          200: {
            description: "List of messages",
            content: { "application/json": { schema: resolver(Message.VisibleWithParts.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "query",
        z.object({
          limit: HttpQueryLimit.optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        const messages = await Session.messages({
          sessionID,
          limit: query.limit,
        })
        return c.json(messages)
      },
    )
    .get(
      "/:sessionID/message/:messageID",
      describeRoute({
        summary: "Get message",
        description: "Retrieve a specific message from a session by its message ID.",
        operationId: "session.message",
        responses: {
          200: {
            description: "Message",
            content: {
              "application/json": {
                schema: resolver(Message.VisibleWithParts),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await assertActiveProjectSession(params.sessionID)
        return c.json(await MessageStore.get({ sessionID: params.sessionID, messageID: params.messageID }))
      },
    )
    .get(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        summary: "Get message part",
        description: "Retrieve one exact persisted part from a specific session message.",
        operationId: "session.messagePart",
        responses: {
          200: {
            description: "Message part",
            content: {
              "application/json": {
                schema: resolver(Message.VisiblePart),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
          partID: z.string().meta({ description: "Part ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await assertActiveProjectSession(params.sessionID)
        return c.json(await MessageStore.part(params))
      },
    )
    .delete(
      "/:sessionID/message/:messageID",
      describeRoute({
        summary: "Delete message",
        description:
          "Permanently delete a specific message (and all of its parts) from a session. This does not revert any file changes that may have been made while processing the message.",
        operationId: "session.deleteMessage",
        responses: {
          200: {
            description: "Successfully deleted message",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await Session.getInProject({
          sessionID: params.sessionID,
          projectID: PersistedProjectContext.currentProject().id,
        })
        return mutateContent(params.sessionID, () => Session.removeMessage(params)).then(() => c.json(true), (error) => mutationError(c, error))
      },
    )
    .delete(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Delete a part from a message",
        operationId: "part.delete",
        responses: {
          200: {
            description: "Successfully deleted part",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
          partID: z.string().meta({ description: "Part ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await Session.getInProject({
          sessionID: params.sessionID,
          projectID: PersistedProjectContext.currentProject().id,
        })
        return mutateContent(params.sessionID, () => Session.removePart(params)).then(() => c.json(true), (error) => mutationError(c, error))
      },
    )
    .patch(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Update a part in a message",
        operationId: "part.update",
        responses: {
          200: {
            description: "Successfully updated part",
            content: { "application/json": { schema: resolver(Message.VisiblePart) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
          partID: z.string().meta({ description: "Part ID" }),
        }),
      ),
      validator("json", Message.Part),
      async (c) => {
        const params = c.req.valid("param")
        const body = c.req.valid("json")
        const identity = { id: params.partID, messageID: params.messageID, sessionID: params.sessionID }
        for (const key of ["id", "messageID", "sessionID"] as const) {
          if (body[key] === identity[key]) continue
          const message = `Message part ${key} must match the request path.`
          return c.json(badRequestBody(message, [{ code: "part_identity_mismatch", path: [key], message }]), 400)
        }
        await assertActiveProjectSession(params.sessionID)
        return mutateContent(params.sessionID, () => Session.editPart(body)).then((part) => c.json(part), (error) => mutationError(c, error))
      },
    )
    // === prompt (sync / async) / command / shell ===
    .post(
      "/:sessionID/message",
      describeRoute({
        summary: "Send message",
        description:
          "Create and send a new message to a standalone or Coding Assistant session, waiting until assistant output is complete. Mission execution uses mission.wake; projected worker guidance uses the task-scoped operator-steer route.",
        operationId: "session.prompt",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: Message.Assistant.safeExtend({
                      orderKey: z.string().min(1),
                      resolvedRole: z.string().min(1),
                      channel: z.string().min(1),
                      agentID: z.string().min(1),
                      sessionAgentID: z.string().min(1),
                      originSource: z.string(),
                      parentSessionID: z.string().optional(),
                    }),
                    parts: Message.VisiblePart.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Mission session requires mission.wake, execution is busy, or the message identity conflicts",
            "MissionSessionAuthorityError",
            "PublicSessionExecutionBusyError",
            "PublicSessionPromptIdentityConflictError",
            "AttachmentMediaTypeConflictError",
          ),
          503: PromptUnavailableResponse,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", PublicSessionPromptInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const prepared = await preparePublicSessionPrompt(sessionID, body, "session.prompt")
        if (!prepared.ok) return c.json(badRequestBody(prepared.message), 400)
        const msg = await executePublicSessionPrompt(sessionID, { sessionID, ...prepared.prompt })
        return c.json(projectPersistedSessionMessage(msg))
      },
    )
    .post(
      "/:sessionID/command",
      describeRoute({
        summary: "Send command",
        description:
          "Send a new command to a standalone or Coding Assistant session for execution by the AI assistant. Mission execution uses mission.wake; projected worker guidance uses the task-scoped operator-steer route.",
        operationId: "session.command",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: Message.Assistant.safeExtend({ orderKey: z.string().min(1) }),
                    parts: Message.VisiblePart.array(),
                  }),
                ),
              },
            },
          },
          ...errors(404),
          400: {
            description: "Invalid command request or arguments",
            content: { "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, Command.ArgumentsError.Schema])) } },
          },
          409: namedErrorResponse(
            "Mission authority conflict, public Session execution conflict, or the command changed during template lookup",
            "MissionSessionAuthorityError",
            "PublicSessionExecutionBusyError",
            "PublicSessionPromptIdentityConflictError",
            "CommandProjectionChangedError",
            "AttachmentMediaTypeConflictError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", PublicSessionCommandInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.command")
        const rejection = projectedWorkerPublicPromptRejection(sessionID)
        if (rejection) return c.json(badRequestBody(rejection), 400)
        const fingerprint = publicSessionExecutionFingerprint(body)
        const msg = await executePublicSessionExecution({
          sessionID,
          messageID: body.messageID,
          fingerprint,
          execute: () =>
            SessionPrompt.command({
              ...body,
              sessionID,
              extra: { publicSessionPromptIdentity: { version: 1, fingerprint } },
            }),
          converge: () => convergePromptTurn(sessionID, body.messageID),
        })
        return c.json(msg)
      },
    )
    .post(
      "/:sessionID/shell",
      describeRoute({
        summary: "Run shell command",
        description:
          "Execute a shell command within a standalone or Coding Assistant session context and return the AI's response. Mission execution uses mission.wake; projected worker guidance uses the task-scoped operator-steer route.",
        operationId: "session.shell",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: Message.Assistant,
                    parts: Message.VisiblePart.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Mission authority conflict, or the message identity is already bound to another public Session execution",
            "MissionSessionAuthorityError",
            "PublicSessionExecutionBusyError",
            "PublicSessionPromptIdentityConflictError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", PublicSessionShellInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.shell")
        const rejection = projectedWorkerPublicPromptRejection(sessionID)
        if (rejection) return c.json(badRequestBody(rejection), 400)
        const fingerprint = publicSessionExecutionFingerprint(body)
        const msg = await executePublicSessionExecution({
          sessionID,
          messageID: body.messageID,
          fingerprint,
          execute: () =>
            SessionPrompt.shell({
              ...body,
              sessionID,
              extra: { publicSessionPromptIdentity: { version: 1, fingerprint } },
            }),
          converge: () => convergeShellExecution(sessionID, body.messageID),
        })
        return c.json(msg)
      },
    )
    .post(
      "/:sessionID/composer-prediction",
      describeRoute({
        operationId: "session.composerPrediction",
        summary: "Predict an optional next message for a settled conversation",
        responses: {
          200: {
            description: "Editable suggestion or intentional abstention",
            content: { "application/json": { schema: resolver(PredictionResponse) } },
          },
          ...errors(400, 404),
          409: {
            description: "The selected reply is no longer eligible",
            content: { "application/json": { schema: resolver(z.object({ code: z.literal("PredictionSourceChanged") })) } },
          },
          503: {
            description: "The prediction could not be completed",
            content: { "application/json": { schema: resolver(z.object({ code: z.literal("PredictionUnavailable") })) } },
          },
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("json", PredictionRequest),
      async (c) => {
        const session = await getActiveProjectSession(c.req.valid("param").sessionID)
        c.header("Cache-Control", "no-store")
        try {
          const result = await predictNextMessage(session, c.req.valid("json"), c.req.raw.signal)
          if (!result) return c.json({ code: "PredictionSourceChanged" } as const, 409)
          return c.json(result)
        } catch {
          return c.json({ code: "PredictionUnavailable" } as const, 503)
        }
      },
    )
    .get(
      "/:sessionID/usage",
      describeRoute({
        summary: "Read session usage",
        description: "Summarize provider requests billed to this session, excluding copied conversation history.",
        operationId: "session.usage",
        responses: {
          200: {
            description: "Session request ledger totals and pricing coverage",
            content: { "application/json": { schema: resolver(UsageStats.Summary) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        await assertActiveProjectSession(sessionID)
        return c.json(UsageStats.forSession(sessionID))
      },
    )
    .get(
      "/:sessionID/context",
      describeRoute({
        summary: "Inspect session context diagnostics",
        description:
          "Return active context window composition (system, user, assistant, compaction, skill, tool, and per-subagent breakdown), token budget totals, KV prefix cache hit rate and cache health diagnostics, and per-tool output volume breakdown for a session.",
        operationId: "session.context",
        responses: {
          200: {
            description: "Session context diagnostics report",
            content: {
              "application/json": {
                schema: resolver(SessionContextDiagnostics.ReportSchema),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        const report = await SessionContextDiagnostics.inspect(sessionID)
        return c.json(report)
      },
    )
    .post(
      "/:sessionID/rewind",
      describeRoute({
        summary: "Preview or apply session file rewind and conversation fork",
        description:
          "Preview or restore workspace files modified after targetMessageID from durable snapshots and file checkpoints, optionally forking the conversation without deleting audit history.",
        operationId: "session.rewind",
        responses: {
          200: {
            description: "Session rewind result",
            content: {
              "application/json": {
                schema: resolver(SessionRewind.ResultSchema),
              },
            },
          },
          ...errors(400, 404),
          409: SessionForkConflict,
          500: {
            description: "File rewind failed",
            content: {
              "application/json": {
                schema: resolver(z.union([
                  SessionRewindApplyError.Schema,
                  Snapshot.SnapshotIntegrityError.Schema,
                  NamedError.Unknown.Schema,
                ])),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z
          .object({
            targetMessageID: z.string().min(1),
            applyFiles: z.boolean().optional(),
            forkConversation: z.boolean().optional(),
          })
          .strict(),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const result = await SessionRewind.rewindAndFork({
          sessionID,
          targetMessageID: body.targetMessageID,
          applyFiles: body.applyFiles === true,
          forkConversation: body.forkConversation === true,
        })
        return c.json(result)
      },
    )
    // === durable dual-lane inbox (queue / steer / resume) ===
    .get(
      "/:sessionID/inbox",
      describeRoute({
        summary: "Get session inbox queue",
        description:
          "Return the durable dual-lane inbox projection (next_turn follow-ups, next_step steers, parked state, and capabilities) for a session.",
        operationId: "session.inbox.get",
        responses: {
          200: {
            description: "Current session inbox projection",
            content: { "application/json": { schema: resolver(SessionInbox.View) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        await getActiveProjectSession(sessionID)
        SessionInbox.recoverDeadOwnerClaim(sessionID)
        return c.json(SessionInbox.view(sessionID))
      },
    )
    .post(
      "/:sessionID/inbox",
      describeRoute({
        summary: "Enqueue session inbox message",
        description:
          "Persist an interactive follow-up (next_turn) or mid-turn steering (next_step) message into the session's durable inbox and wake the driver without blocking on turn completion.",
        operationId: "session.inbox.enqueue",
        responses: {
          200: {
            description: "Accepted inbox entry and updated projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    item: SessionInbox.Entry,
                    view: SessionInbox.View,
                    deduplicated: z.boolean(),
                    position: z.number().int(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          503: ExecutionUnavailableResponse,
          409: namedErrorResponse(
            "Request ID conflicts with a different inbox payload or Mission session is not currently open",
            "SessionInboxRequestConflictError",
            "MissionSessionAuthorityError",
          ),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator(
        "json",
        z
          .object({
            requestID: z.string().trim().min(1).max(200).optional(),
            lane: SessionInbox.Lane.optional().default("next_turn"),
            wakeup: z.boolean().optional().default(true),
            agent: z.string().optional(),
            model: SessionInbox.ModelSelection.optional(),
            variant: SessionInbox.EnqueueInput.shape.variant,
            parts: SessionInbox.EnqueueInput.shape.parts,
          })
          .strict(),
      ),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const body = c.req.valid("json")
        const session = await getActiveProjectSession(sessionID)
        if (session.kind !== "assistant" && session.kind !== "mission") {
          return c.json(badRequestBody(`Session kind ${session.kind} does not accept direct inbox prompts`), 400)
        }
        const literalText = SessionInbox.literalText(body.parts)
        if (session.kind === "mission") {
          const result = SessionInboxRunner.enqueueAndWake({
            sessionID,
            directory: session.directory,
            admitNew: (db, inbox) => {
              const closure = currentMissionExecutionClosureInTransaction(db, sessionID)
              if (closure?.state === "opened") return
              if (closure?.state === "closed" && closure.source === "mission.abort" &&
                (inbox.activeClaim || inbox.nextTurn.length || inbox.nextStep.length)) return
              assertPublicSessionOperationAuthority(session, "session.prompt_async")
            },
            requestID: body.requestID,
            lane: body.lane,
            wakeup: body.wakeup,
            sourceKind: "mission",
            author: "user",
            agent: "mission",
            model: body.model,
            variant: body.variant,
            parts: body.parts,
            metadata: {
              ...ProjectMemory.userInputExtra({ surface: "session.inbox", literalText }),
              surface: "panel",
            },
          })
          return c.json({ accepted: true as const, ...result })
        }
        const rejection = projectedWorkerPublicPromptRejection(sessionID)
        if (rejection) return c.json(badRequestBody(rejection), 400)
        if (body.agent === "control") {
          return c.json(badRequestBody("Control Agent messages are accepted only through the typed Control ingress."), 400)
        }
        const runtimeContract = SessionPrompt.getSessionRuntimeContract(sessionID)
        const baseExtra: Record<string, unknown> = {
          ...ProjectMemory.userInputExtra({ surface: "session.inbox", literalText }),
        }
        const overlaid = isRightSidebarConversationSession(session)
          ? applyRightSidebarConversationPromptOverlay(
              {
                author: "user",
                agent: body.agent,
                model: body.model,
                parts: body.parts,
                extra: baseExtra,
              },
              {
                experience: rightSidebarConversationExperience(session)!,
                taskID: await validatedRightSidebarConversationTaskID(session),
              },
            )
          : { agent: body.agent, extra: baseExtra }
        const identity = await resolveSessionMessageIdentity({
          session,
          requestedAgentID: runtimeContract?.identity.agentID ?? overlaid.agent,
          config: await EffectiveConfig.effective({ sessionID }),
        })
        const port = await Plugin.openHarnessPort(sessionID)
        const receipt = await port.submit({
          type: "steer",
          ...(body.requestID ? { submissionID: body.requestID, requestID: body.requestID } : {}),
          lane: body.lane,
          wakeup: body.wakeup,
          sourceKind: "user",
          author: "user",
          agent: identity.agentID,
          ...(body.variant ? { variant: body.variant } : {}),
          ...(body.model ? { model: body.model } : {}),
          parts: body.parts as unknown as Record<string, unknown>[],
          ...(overlaid.extra ? { metadata: overlaid.extra } : {}),
        })
        const detail = receipt.detail as {
          item: SessionInbox.Entry
          view: SessionInbox.View
          deduplicated: boolean
          position: number
        }
        return c.json({
          accepted: true as const,
          item: detail.item,
          view: detail.view,
          deduplicated: detail.deduplicated,
          position: detail.position,
        })
      },
    )
    .post(
      "/:sessionID/inbox/resume",
      describeRoute({
        summary: "Resume parked session inbox",
        description: "Wake the session driver to resume draining parked inbox items (for example after Stop).",
        operationId: "session.inbox.resume",
        responses: {
          200: {
            description: "Resume status and updated inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    resumed: z.boolean(),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          503: ExecutionUnavailableResponse,
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const session = await getActiveProjectSession(sessionID)
        const result = SessionInboxRunner.resumeParked({ sessionID, directory: session.directory })
        return c.json({ accepted: true as const, ...result })
      },
    )
    .patch(
      "/:sessionID/inbox/:itemID",
      describeRoute({
        summary: "Update pending session inbox item",
        description:
          "Edit using the original expectedText, steer while running, or send first and resume when parked. Move by zero-based toIndex within next_turn while running or the full resume order (next_step then next_turn) when parked. Supply expectedNeighborID for a one-place move across that neighbor.",
        operationId: "session.inbox.update",
        responses: {
          200: {
            description: "Updated session inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          503: ExecutionUnavailableResponse,
          409: namedErrorResponse(
            "Queued item is no longer pending, its text or position changed, or steering is unavailable",
            "SessionInboxItemNotPendingError",
            "SessionInboxEditConflictError",
            "SessionInboxMoveConflictError",
            "SessionInboxSteerUnavailableError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
          itemID: Identifier.schema("session_inbox_item"),
        }),
      ),
      validator(
        "json",
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("edit"), expectedText: z.string(), text: z.string().min(1) }).strict(),
          z.object({
            kind: z.literal("move"),
            toIndex: z.number().int().min(0),
            expectedNeighborID: Identifier.schema("session_inbox_item").optional(),
          }).strict(),
          z.object({ kind: z.literal("steer") }).strict(),
          z.object({ kind: z.literal("send_now") }).strict(),
        ]),
      ),
      async (c) => {
        const { sessionID, itemID } = c.req.valid("param")
        const action = c.req.valid("json")
        const session = await getActiveProjectSession(sessionID)
        let view: SessionInbox.View
        switch (action.kind) {
          case "edit":
            view = SessionInbox.edit({ sessionID, itemID, expectedText: action.expectedText, text: action.text }).view
            break
          case "move":
            view = SessionInbox.move({
              sessionID,
              itemID,
              toIndex: action.toIndex,
              expectedNeighborID: action.expectedNeighborID,
            }).view
            break
          case "steer":
            view = SessionInbox.move({ sessionID, itemID, kind: "steer" }).view
            break
          case "send_now":
            view = SessionInboxRunner.sendNow({ sessionID, directory: session.directory, itemID }).view
            break
        }
        return c.json({ accepted: true as const, view })
      },
    )
    .delete(
      "/:sessionID/inbox/:itemID",
      describeRoute({
        summary: "Remove pending session inbox item",
        description: "Cancel and remove a single pending item from the session inbox.",
        operationId: "session.inbox.remove",
        responses: {
          200: {
            description: "Updated session inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          409: namedErrorResponse("Queued item is no longer pending", "SessionInboxItemNotPendingError"),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
          itemID: Identifier.schema("session_inbox_item"),
        }),
      ),
      async (c) => {
        const { sessionID, itemID } = c.req.valid("param")
        await getActiveProjectSession(sessionID)
        const { view } = SessionInbox.remove({ sessionID, itemID })
        return c.json({ accepted: true as const, view })
      },
    )
    .delete(
      "/:sessionID/inbox",
      describeRoute({
        summary: "Clear pending session inbox",
        description: "Explicitly cancel and remove all pending queued and steering items from the session inbox.",
        operationId: "session.inbox.clear",
        responses: {
          200: {
            description: "Cleared count and empty session inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    removedCount: z.number().int().nonnegative(),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        await getActiveProjectSession(sessionID)
        const { removedCount, view } = SessionInbox.clear({ sessionID, reason: "operator_clear" })
        return c.json({ accepted: true as const, removedCount, view })
      },
    ),
)
