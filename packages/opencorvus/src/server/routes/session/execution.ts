import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { assertValidDataUrlBase64 } from "@/session/text-mime"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { Bus } from "@/bus"
import { PredictionRequest, PredictionResponse, predictNextMessage } from "@/session/composer-prediction"
import { SessionInitializer } from "@/session/initialize"
import { resolveAgentModel } from "@/agent/model"
import { resolveModelVariant } from "@/config/model-reference-validation"
import { EffectiveConfig } from "@/config/effective"
import { SessionPrompt } from "@/session/prompt"
import { checkPublicPromptParts, hasMeaningfulPromptParts } from "@/session/prompt/schema"
import { SessionLoop } from "@/session/loop"
import { Plugin } from "@/plugin"
import { SessionShell } from "@/session/shell-exec"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { Command } from "@/command"
import {
  badRequestBody,
  badRequestOrNamedErrorResponse,
  errors,
  HookBlockedResponse,
  namedErrorResponse,
  PromptUnavailableResponse,
  SessionExecutionBadRequest,
} from "@/server/error"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import {
  completedReplyToUserMessage,
  isCompletedReplyToUserMessage,
  operatorInputStop,
  operatorStopForReply,
} from "@/session/completed-reply"
import { ProjectMemory } from "@/memory/project-memory"
import { NotFoundError } from "@/storage/db"
import { conversationExecutionPrompt } from "@/chat/identity"
import { currentRuntimeProcessOccurrence, observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { currentControlLease } from "@/engine/control-lease"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { prepareUserMessage } from "@/session/prompt/parts"
import { assertActiveProjectSession, getActiveProjectSession } from "@/server/active-project-session"
import {
  assertPublicSessionOperationAuthority,
  type MissionPublicSessionOperation,
} from "@/mission/public-session-authority"
import { NamedError } from "@opencorvus-ai/util/error"
import { createHash } from "node:crypto"
import { Identifier } from "@/id/id"
import { SessionContext } from "@/session/context"
import { projectPersistedSessionMessage } from "@/orchestrator/protocol/message-bridge"
import { projectedWorkerPublicPromptRejection, validatedRightSidebarConversationTaskID } from "./shared"

// Every public Session execution mutation requires the caller-visible stable
// request occurrence — the input Message identity. A retry that lost its
// response replays the same identity and converges on the first attempt's
// occurrence instead of starting a second Turn with repeated Tool effects.
const turnOptions = {
  maxSteps: z.number().int().positive().optional(),
  appendSystemPrompt: z.string().trim().min(1).optional(),
}

function turnExtra({ maxSteps, appendSystemPrompt }: { maxSteps?: number; appendSystemPrompt?: string }) {
  return maxSteps || appendSystemPrompt ? { turnOptions: { maxSteps, appendSystemPrompt } } : {}
}

const PublicSessionPromptInput = SessionPrompt.PromptInput.omit({
  sessionID: true,
  author: true,
  noReply: true,
  tools: true,
  includeMcpTools: true,
  extra: true,
  byteMaterializationProjectID: true,
})
  .extend({
    ...turnOptions,
    messageID: Identifier.schema("message").meta({
      description:
        "Caller-minted stable identity of the input Message; retries with the same identity converge on the first attempt",
    }),
  })
  .superRefine((value, ctx) => checkPublicPromptParts(value.parts, ctx))
type SessionPromptRouteBody = z.infer<typeof PublicSessionPromptInput>

const PublicSessionCommandInput = SessionPrompt.CommandInput.omit({ sessionID: true, extra: true }).extend({
  ...turnOptions,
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

// SessionInitializer runs the same command execution path as session.command.
const commandExecutionErrors = {
  400: badRequestOrNamedErrorResponse(
    "Invalid command request, arguments, model or configuration",
    Command.ArgumentsError.Schema,
    "ProviderModelNotFoundError",
    "ConfigCandidateValidationError",
    "MissingModelConfigError",
  ),
  404: namedErrorResponse("Session, task or referenced file not found", "NotFoundError", "FileNotFoundError"),
  403: HookBlockedResponse,
  409: namedErrorResponse(
    "Mission authority conflict, public Session execution conflict, or the command changed during template lookup",
    "RootSessionExecutionAuthorityError",
    "MissionSessionAuthorityError",
    "PublicSessionExecutionBusyError",
    "PublicSessionPromptIdentityConflictError",
    "TaskGlobalProjectBindingError",
    "CommandProjectionChangedError",
    "AttachmentMediaTypeConflictError",
  ),
}

export async function lookupExecutionSession(sessionID: string) {
  try {
    return await Session.get(sessionID)
  } catch (error) {
    if (error instanceof NotFoundError) return undefined
    throw error
  }
}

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
        const ownerMatchesCancellation =
          promptGenerationOwner?.aborted &&
          (promptGenerationOwner.reason === error ||
            (isExecutionCancellationError(promptGenerationOwner.reason) &&
              promptGenerationOwner.reason.origin.requestID === error.origin.requestID))
        if (ownerMatchesCancellation && promptGenerationOwner) {
          await SessionPrompt.waitForOwnedFinish(sessionID, directory, promptGenerationOwner)
        }
        const reply = await completedReplyToUserMessage(sessionID, messageID, true)
        if (reply && (operatorStopForReply(reply)?.requestID === error.origin.requestID ||
          isCompletedReplyToUserMessage(reply, messageID))) return reply
        assertReplayableInput(sessionID, messageID)
        if (reply && ownerMatchesCancellation) return reply
        if (error.origin.source === "session.delete" || !(await lookupExecutionSession(sessionID))) {
          throw new NotFoundError({ message: `Session not found: ${sessionID}` })
        }
        throw new PublicSessionPromptIdentityConflictError({
          sessionID,
          messageID,
          message: `Message ${messageID} was cancelled before a final reply: ${error.origin.reason}`,
        })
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
  let promptGenerationOwner: AbortSignal | undefined
  try {
    return await SessionContext.provide(session, () =>
      provideInitializedProjectExecution({
        directory: session.directory,
        fn: () =>
          SessionPrompt.withPromptOwnerCapture(
            sessionID,
            (owner) => {
              promptGenerationOwner = owner
            },
            () =>
              SessionPrompt.loop({
                sessionID,
                reply_to_message_id: messageID,
                retry_failed_reply: true,
              }),
          ),
      }),
    )
  } catch (error) {
    if (isExecutionCancellationError(error) && error.sessionID === sessionID) {
      const ownerMatchesCancellation =
        promptGenerationOwner?.aborted &&
        (promptGenerationOwner.reason === error ||
          (isExecutionCancellationError(promptGenerationOwner.reason) &&
            promptGenerationOwner.reason.origin.requestID === error.origin.requestID))
      if (ownerMatchesCancellation && promptGenerationOwner) {
        await SessionPrompt.waitForOwnedFinish(sessionID, session.directory, promptGenerationOwner)
      }
      const reply = await completedReplyToUserMessage(sessionID, messageID, true)
      if (reply && (operatorStopForReply(reply)?.requestID === error.origin.requestID ||
        isCompletedReplyToUserMessage(reply, messageID))) return reply
      assertReplayableInput(sessionID, messageID)
      if (error.origin.source === "session.delete" || !(await lookupExecutionSession(sessionID))) {
        throw new NotFoundError({ message: `Session not found: ${sessionID}` })
      }
      throw new PublicSessionPromptIdentityConflictError({
        sessionID,
        messageID,
        message: `Message ${messageID} was cancelled before a final reply: ${error.origin.reason}`,
      })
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

async function awaitQueuedPublicPromptReply(
  sessionID: string,
  messageID: string,
  itemID: string,
): Promise<Message.WithParts> {
  const check = async (): Promise<Message.WithParts | undefined> => {
    const reply = await completedReplyToUserMessage(sessionID, messageID, true)
    if (reply && (isCompletedReplyToUserMessage(reply, messageID) || operatorStopForReply(reply))) return reply
    return undefined
  }
  const existing = await check()
  if (existing) return existing

  return await new Promise<Message.WithParts>((resolve, reject) => {
    let settled = false
    let checking = false
    let recheck = false
    const unsubs: Array<() => void> = []
    let timer: ReturnType<typeof setInterval> | undefined

    const finish = (outcome: { ok: true; value: Message.WithParts } | { ok: false; error: unknown }) => {
      if (settled) return
      settled = true
      if (timer) clearInterval(timer)
      for (const unsub of unsubs) unsub()
      if (outcome.ok) resolve(outcome.value)
      else reject(outcome.error)
    }

    const inspect = async () => {
      if (settled) return
      if (checking) {
        recheck = true
        return
      }
      checking = true
      try {
        do {
          recheck = false
          const reply = await check()
          if (reply) {
            finish({ ok: true, value: reply })
            return
          }
          if (!(await lookupExecutionSession(sessionID))) {
            finish({ ok: false, error: new NotFoundError({ message: `Session not found: ${sessionID}` }) })
            return
          }
          const view = SessionInbox.view(sessionID)
          const stillQueued =
            view.nextTurn.some((item) => item.id === itemID) || view.nextStep.some((item) => item.id === itemID)
          const hasUserMsg = Boolean(await MessageStore.get({ sessionID, messageID }).catch(() => undefined))
          if (!stillQueued && !hasUserMsg && !SessionInboxRunner.isDraining(sessionID) && !SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID)) {
            const late = await check()
            if (late) {
              finish({ ok: true, value: late })
              return
            }
            finish({
              ok: false,
              error: new PublicSessionPromptIdentityConflictError({
                sessionID,
                messageID,
                message: `Queued message ${messageID} was cancelled before execution started`,
              }),
            })
            return
          }
        } while (recheck && !settled)
      } catch (error) {
        finish({ ok: false, error })
      } finally {
        checking = false
      }
    }

    unsubs.push(Bus.subscribe(Message.Event.Updated, () => void inspect()))
    unsubs.push(Bus.subscribe(SessionInbox.Event.Updated, () => void inspect()))
    unsubs.push(Bus.subscribe(Session.Event.Deleted, () => void inspect()))
    timer = setInterval(() => void inspect(), 150)
    timer.unref?.()
    void inspect()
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
      if (prompt.noReply !== true) {
        await prepareUserMessage(prompt, { requireAvailableModel: true })
        const session = await Session.get(sessionID)
        if (session.kind === "assistant" && SessionInbox.hasPending(sessionID)) {
          const enqueued = SessionInboxRunner.enqueueAndWake({
            sessionID,
            directory: session.directory,
            lane: "next_turn",
            requestID: messageID,
            sourceKind: "user",
            author: prompt.author ?? "user",
            agent: prompt.agent,
            ...(prompt.model ? { model: prompt.model } : {}),
            ...(prompt.variant ? { variant: prompt.variant } : {}),
            parts: prompt.parts,
            metadata: {
              ...(prompt.extra ?? {}),
              sessionInboxMessageID: messageID,
              ...(prompt.tools ? { sessionInboxTools: prompt.tools } : {}),
              ...(prompt.includeMcpTools !== undefined ? { sessionInboxIncludeMcpTools: prompt.includeMcpTools } : {}),
              ...(prompt.format ? { sessionInboxFormat: prompt.format } : {}),
            },
            wakeup: true,
          })
          if (enqueued.view.parked) {
            SessionInboxRunner.resumeParked({ sessionID, directory: session.directory })
          }
          return await awaitQueuedPublicPromptReply(sessionID, messageID, enqueued.item.id)
        }
      } else if (prompt.variant && prompt.agent) {
        const model = await resolveAgentModel(prompt.agent, { sessionID, explicitModel: prompt.model })
        resolveModelVariant(model, prompt.variant, "prompt")
      }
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
  if (prompt.parts.length === 0) {
    return {
      ok: false as const,
      message: "Message parts must contain at least one item.",
    }
  }
  if (!hasMeaningfulPromptParts(prompt.parts)) {
    return {
      ok: false as const,
      message: "Message parts must include non-whitespace text or a file part.",
    }
  }
  for (const part of prompt.parts) {
    if (part.type === "file" && typeof part.url === "string" && part.url.trim().toLowerCase().startsWith("data:")) {
      try {
        assertValidDataUrlBase64(part.url, "session.prompt file part")
      } catch (error) {
        return {
          ok: false as const,
          message: error instanceof Error ? error.message : String(error),
        }
      }
    }
  }
  const runtimeContract = SessionPrompt.getSessionRuntimeContract(sessionID)
  const { maxSteps, appendSystemPrompt, ...identifiedPrompt } = prompt
  const publicSessionPromptIdentity = {
    version: 1 as const,
    fingerprint: publicSessionExecutionFingerprint(prompt),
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
      ...turnExtra({ maxSteps, appendSystemPrompt }),
      publicSessionPromptIdentity,
    },
  }
  const overlaidPrompt = conversationExecutionPrompt(session, authoredPrompt, await validatedRightSidebarConversationTaskID(session))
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

export function SessionExecutionRoutes() {
  return new Hono()
    .post(
      "/:sessionID/init",
      describeRoute({
        summary: "Initialize session",
        description:
          "Analyze the current application and create an AGENTS.md file with project-specific agent configurations.",
        operationId: "session.init",
        responses: {
          200: { description: "200", content: { "application/json": { schema: resolver(z.boolean()) } } },
          ...commandExecutionErrors,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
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
          ...errors(404),
          400: SessionExecutionBadRequest,
          403: HookBlockedResponse,
          409: namedErrorResponse(
            "Mission authority, execution, message identity or selected task project conflict",
            "TaskGlobalProjectBindingError",
            "RootSessionExecutionAuthorityError",
            "MissionSessionAuthorityError",
            "PublicSessionExecutionBusyError",
            "PublicSessionPromptIdentityConflictError",
            "AttachmentMediaTypeConflictError",
          ),
          502: {
            description: "Upstream provider failure or invalid compaction summary during turn preparation",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    Message.CompactionSummaryInvalidError.Schema,
                    Message.CompactionContinuationMissingError.Schema,
                    Message.APIError.Schema,
                  ]),
                ),
              },
            },
          },
          503: PromptUnavailableResponse,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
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
          ...commandExecutionErrors,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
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
        const taskID = await validatedRightSidebarConversationTaskID(session)
        const msg = await executePublicSessionExecution({
          sessionID,
          messageID: body.messageID,
          fingerprint,
          execute: () => {
            const { maxSteps, appendSystemPrompt, ...command } = body
            return SessionPrompt.command({
              ...command,
              sessionID,
              extra: { ...(taskID && { taskID }), ...turnExtra({ maxSteps, appendSystemPrompt }), publicSessionPromptIdentity: { version: 1, fingerprint } },
            })
          },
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
          ...errors(404),
          400: SessionExecutionBadRequest,
          403: HookBlockedResponse,
          409: namedErrorResponse(
            "Mission authority conflict, or the message identity is already bound to another public Session execution",
            "RootSessionExecutionAuthorityError",
            "MissionSessionAuthorityError",
            "PublicSessionExecutionBusyError",
            "PublicSessionPromptIdentityConflictError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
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
}
