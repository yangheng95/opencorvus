import z from "zod"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { preflightInboxAttachments } from "@/session/inbox-admission"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { hasUndecidedStandalonePermissionWait } from "@/permission/authority-continuations"
import { Event as QuestionEvent, hasUndecidedStandaloneQuestionWait } from "@/question/publication"
import { Bus } from "@/bus"
import { resolveAgentModel } from "@/agent/model"
import { resolveModelVariant } from "@/config/model-reference-validation"
import { SessionPrompt } from "@/session/prompt"
import { SessionLoop } from "@/session/loop"
import { Plugin } from "@/plugin"
import { SessionShell } from "@/session/shell-exec"
import { SessionPromptState, SessionPromptReplyError } from "@/session/prompt/state"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import {
  completedReplyToUserMessage,
  isCompletedReplyToUserMessage,
  operatorInputStop,
  readReplyForAdmission,
  operatorStopForReply,
} from "@/session/completed-reply"
import { NotFoundError } from "@/storage/db"
import { AttachmentStore } from "@/storage/attachment-store"
import { currentRuntimeProcessOccurrence, observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { currentControlLease } from "@/engine/control-lease"
import { prepareUserMessage } from "@/session/prompt/parts"
import { NamedError } from "@opencorvus-ai/util/error"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { createHash } from "node:crypto"
import { SessionContext } from "@/session/context"

const PublicSessionPromptIdentity = z
  .object({
    version: z.literal(1),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()

export async function lookupExecutionSession(sessionID: string) {
  try {
    return await Session.get(sessionID)
  } catch (error) {
    if (error instanceof NotFoundError) return undefined
    throw error
  }
}

export const PublicSessionPromptIdentityConflictError = NamedError.create(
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

export function publicSessionExecutionFingerprint(body: unknown): string {
  return canonicalWireSha256("public-session-execution-v1", body)
}

/**
 * The one replay-identity implementation for every public Session execution
 * mutation (prompt, command, shell). The caller-minted input Message identity
 * is the request occurrence: a request whose Message is already durable and
 * carries the same body fingerprint converges through the operation's own
 * `converge` policy; a different body presenting the same identity is refused;
 * only an unseen identity executes.
 */
export async function executePublicSessionExecution(input: {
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
    const queued = queuedOccurrence(sessionID, messageID, fingerprint)
    if (existing) return convergeExisting(existing)
    if (queued) {
      // Recovery may transfer a durable wake from a dead owner. Parked
      // positions have no wake to transfer and stay parked until explicit resume.
      const outstanding = SessionPromptOwner.transferDeadOwnerWake(sessionID)
      if (outstanding) SessionInboxRunner.wakeReleased(sessionID, Instance.directory, outstanding)
      return awaitQueuedPublicPromptReply(sessionID, messageID, queued.itemID)
    }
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
      if (SessionInbox.RequestConflictError.isInstance(error)) {
        throw new PublicSessionPromptIdentityConflictError({ sessionID, messageID, message: error.data.message })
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
export async function convergePromptTurn(sessionID: string, messageID: string): Promise<Message.WithParts> {
  const prior = await completedReplyToUserMessage(sessionID, messageID, true)
  if (prior && (isCompletedReplyToUserMessage(prior, messageID) || operatorStopForReply(prior))) return prior
  assertReplayableInput(sessionID, messageID)
  const session = await Session.get(sessionID)
  if (
    session.kind === "assistant" &&
    (hasUndecidedStandalonePermissionWait({ projectID: session.projectID, sessionID }) ||
      hasUndecidedStandaloneQuestionWait({ projectID: session.projectID, sessionID }))
  ) {
    const waited = await awaitStandalonePermissionWaitSettlement(sessionID, session.projectID, messageID)
    if (waited.kind === "reply") return waited.reply
    const settledAfterWait = await completedReplyToUserMessage(sessionID, messageID, true)
    if (
      settledAfterWait &&
      (isCompletedReplyToUserMessage(settledAfterWait, messageID) || operatorStopForReply(settledAfterWait))
    ) {
      return settledAfterWait
    }
    assertReplayableInput(sessionID, messageID)
  }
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
export async function convergeShellExecution(sessionID: string, messageID: string): Promise<Message.WithParts> {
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

function queuedOccurrence(sessionID: string, messageID: string, fingerprint: string) {
  const existing = SessionInbox.requestOccurrence(sessionID, messageID)
  if (!existing) return
  const identity = PublicSessionPromptIdentity.safeParse(existing.metadata?.publicSessionPromptIdentity)
  if (existing.disposition === "cancelled" || !identity.success || identity.data.fingerprint !== fingerprint ||
      existing.metadata?.sessionInboxMessageID !== messageID) {
    throw new PublicSessionPromptIdentityConflictError({
      sessionID, messageID, message: `Inbox request ${messageID} was cancelled or belongs to a different execution`,
    })
  }
  return existing
}

function queuedAdmissionError(failure: SessionInbox.AdmissionFailure) {
  if (AttachmentStore.MediaTypeConflictError.isInstance(failure)) return new AttachmentStore.MediaTypeConflictError(failure.data)
  if (AttachmentStore.ProjectBoundaryError.isInstance(failure)) return new AttachmentStore.ProjectBoundaryError(failure.data)
  const { name, message, data } = failure
  if (name === NotFoundError.name) return new NotFoundError({ message })
  if (data !== undefined) {
    // Preserve the original named error envelope for the shared HTTP status resolver.
    return Object.assign(new Error(message), { name, data, toObject: () => ({ name, data }) })
  }
  return Object.assign(new Error(message), { name })
}

export async function awaitQueuedPublicPromptReply(
  sessionID: string,
  messageID: string,
  itemID: string,
): Promise<Message.WithParts> {
  return await new Promise<Message.WithParts>((resolve, reject) => {
    let settled = false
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

    const inspect = () => {
      if (settled) return
      try {
        const { reply } = readReplyForAdmission(sessionID, messageID, "settled")
        if (reply) {
          if (reply.info.role === "assistant" && !operatorStopForReply(reply) &&
              (reply.info.finish === "error" || reply.info.error !== undefined)) {
            throw new SessionPromptReplyError(sessionID, reply.info.id, reply.info.error)
          }
          return finish({ ok: true, value: reply })
        }
        assertReplayableInput(sessionID, messageID)
        const current = SessionInbox.requestOccurrence(sessionID, messageID)
        if (!current || current.itemID !== itemID || current.disposition === "cancelled") {
          throw new PublicSessionPromptIdentityConflictError({
            sessionID, messageID, message: `Queued message ${messageID} was cancelled before execution started`,
          })
        }
        if (current.disposition === "pending" && current.admissionFailure) {
          const failure = current.admissionFailure
          if (failure.itemID === itemID) throw queuedAdmissionError(failure)
          throw new PublicSessionExecutionBusyError({
            sessionID, messageID,
            message: `Queued message ${messageID} is blocked by inbox item ${failure.itemID} (claim ${failure.claimID})`,
          })
        }
      } catch (error) {
        finish({ ok: false, error })
      }
    }
    let checkingSession = false
    const poll = async () => {
      inspect()
      if (settled || checkingSession) return
      checkingSession = true
      try {
        if (!(await lookupExecutionSession(sessionID))) {
          throw new NotFoundError({ message: `Session not found: ${sessionID}` })
        }
      } catch (error) {
        finish({ ok: false, error })
      } finally {
        checkingSession = false
      }
    }
    unsubs.push(Bus.subscribe(Message.Event.Updated, event => {
      if (event.properties.info.sessionID === sessionID) inspect()
    }))
    unsubs.push(Bus.subscribe(SessionInbox.Event.Updated, event => {
      if (event.properties.sessionID === sessionID) inspect()
    }))
    unsubs.push(Bus.subscribe(Session.Event.Deleted, () => void poll()))
    timer = setInterval(() => void poll(), 150)
    timer.unref?.()
    void poll()
  })
}

async function awaitStandalonePermissionWaitSettlement(
  sessionID: string,
  projectID: string,
  messageID: string,
): Promise<{ kind: "reply"; reply: Message.WithParts } | { kind: "proceed" }> {
  return await new Promise((resolve, reject) => {
    let settled = false
    const unsubs: Array<() => void> = []
    let timer: ReturnType<typeof setInterval> | undefined

    const finish = (
      outcome:
        | { ok: true; value: { kind: "reply"; reply: Message.WithParts } | { kind: "proceed" } }
        | { ok: false; error: unknown },
    ) => {
      if (settled) return
      settled = true
      if (timer) clearInterval(timer)
      for (const unsub of unsubs) unsub()
      if (outcome.ok) resolve(outcome.value)
      else reject(outcome.error)
    }

    const inspect = () => {
      if (settled) return
      try {
        const { reply } = readReplyForAdmission(sessionID, messageID, "settled")
        if (reply) {
          if (
            reply.info.role === "assistant" &&
            !operatorStopForReply(reply) &&
            (reply.info.finish === "error" || reply.info.error !== undefined)
          ) {
            throw new SessionPromptReplyError(sessionID, reply.info.id, reply.info.error)
          }
          return finish({ ok: true, value: { kind: "reply", reply } })
        }
        assertReplayableInput(sessionID, messageID)
        if (
          !hasUndecidedStandalonePermissionWait({ projectID, sessionID }) &&
          !hasUndecidedStandaloneQuestionWait({ projectID, sessionID })
        ) {
          return finish({ ok: true, value: { kind: "proceed" } })
        }
      } catch (error) {
        finish({ ok: false, error })
      }
    }

    let checkingSession = false
    const poll = async () => {
      inspect()
      if (settled || checkingSession) return
      checkingSession = true
      try {
        if (!(await lookupExecutionSession(sessionID))) {
          throw new NotFoundError({ message: `Session not found: ${sessionID}` })
        }
      } catch (error) {
        finish({ ok: false, error })
      } finally {
        checkingSession = false
      }
    }

    unsubs.push(
      Bus.subscribe(Message.Event.Updated, (event) => {
        if (event.properties.info.sessionID === sessionID) inspect()
      }),
    )
    for (const eventDef of [
      QuestionEvent.Replied,
      QuestionEvent.Rejected,
      QuestionEvent.Expired,
      QuestionEvent.Abandoned,
    ]) {
      unsubs.push(
        Bus.subscribe(eventDef, (event) => {
          if (event.properties.sessionID === sessionID) inspect()
        }),
      )
    }
    unsubs.push(Bus.subscribe(Session.Event.Deleted, () => void poll()))
    timer = setInterval(() => void poll(), 150)
    timer.unref?.()
    void poll()
  })
}

function publicPromptReply(reply: Message.WithParts) {
  const failure = reply.info.role === "assistant" ? reply.info.error : undefined
  if (Message.APIError.isInstance(failure)) throw new Message.APIError(failure.data)
  if (Message.CompactionSummaryInvalidError.isInstance(failure)) throw new Message.CompactionSummaryInvalidError(failure.data)
  if (Message.CompactionContinuationMissingError.isInstance(failure)) throw new Message.CompactionContinuationMissingError(failure.data)
  return reply
}

export async function executePublicSessionPrompt(
  sessionID: string,
  prompt: SessionPrompt.PromptInput,
): Promise<Message.WithParts> {
  if (!prompt.messageID) {
    throw new Error(`Public Session prompt for ${sessionID} is missing its caller-minted input Message identity`)
  }
  const messageID = prompt.messageID
  const expectedIdentity = PublicSessionPromptIdentity.parse(prompt.extra?.publicSessionPromptIdentity)
  const reply = await executePublicSessionExecution({
    sessionID,
    messageID,
    fingerprint: expectedIdentity.fingerprint,
    execute: async () => {
      if (prompt.noReply !== true) {
        await prepareUserMessage(prompt, { requireAvailableModel: true })
        const session = await Session.get(sessionID)
        const prior = queuedOccurrence(sessionID, messageID, expectedIdentity.fingerprint)
        if (prior) return awaitQueuedPublicPromptReply(sessionID, messageID, prior.itemID)
        const pendingStandaloneWait =
          session.kind === "assistant" &&
          (hasUndecidedStandalonePermissionWait({ projectID: session.projectID, sessionID }) ||
            hasUndecidedStandaloneQuestionWait({ projectID: session.projectID, sessionID }))
        if (session.kind === "assistant" && (SessionInbox.hasPending(sessionID) || pendingStandaloneWait)) {
          await preflightInboxAttachments(session.projectID, prompt.parts)
          const enqueued = SessionInboxRunner.enqueueAndWake({
            sessionID,
            directory: session.directory,
            lane: "next_turn",
            requestID: messageID,
            sourceKind: "user",
            author: prompt.author ?? "user",
            agent: prompt.agent,
            ...(prompt.model ? { model: prompt.model } : {}),
            ...(typeof prompt.variant === "string" ? { variant: prompt.variant } : {}),
            parts: prompt.parts,
            metadata: {
              ...(prompt.extra ?? {}),
              sessionInboxMessageID: messageID,
              ...(prompt.variant === null ? { sessionInboxExplicitBaseVariant: true } : {}),
              ...(prompt.tools ? { sessionInboxTools: prompt.tools } : {}),
              ...(prompt.includeMcpTools !== undefined ? { sessionInboxIncludeMcpTools: prompt.includeMcpTools } : {}),
              ...(prompt.format ? { sessionInboxFormat: prompt.format } : {}),
            },
            wakeup: true,
          })
          if (!enqueued.deduplicated && enqueued.view.parked) {
            SessionInboxRunner.resumeParked({ sessionID, directory: session.directory })
          }
          return await awaitQueuedPublicPromptReply(sessionID, messageID, enqueued.item.id)
        }
      } else if (typeof prompt.variant === "string" && prompt.agent) {
        const model = await resolveAgentModel(prompt.agent, { sessionID, explicitModel: prompt.model })
        resolveModelVariant(model, prompt.variant, "prompt")
      }
      const port = await Plugin.openHarnessPort(sessionID)
      const queued = queuedOccurrence(sessionID, messageID, expectedIdentity.fingerprint)
      if (queued) return awaitQueuedPublicPromptReply(sessionID, messageID, queued.itemID)
      const receipt = await port.submit({
        type: "user_turn",
        submissionID: messageID,
        messageID,
        author: prompt.author,
        ...(prompt.agent ? { agent: prompt.agent } : {}),
        ...(prompt.model ? { model: prompt.model } : {}),
        ...(prompt.variant !== undefined ? { variant: prompt.variant } : {}),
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
  }).catch(error => {
    if (!(error instanceof SessionPromptReplyError)) throw error
    // Waiters identify the exact failed assistant, even if a retry has started.
    return MessageStore.get({ sessionID, messageID: error.messageID })
  })
  return publicPromptReply(reply)
}
