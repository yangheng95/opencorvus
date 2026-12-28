import z from "zod"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { NotFoundError } from "@/storage/db"
import { Session } from "."
import { SessionControl } from "./control"
import { SessionInbox } from "./inbox"
import { SessionWakeHub } from "./wake-hub"
import { activeControlLeaseInTransaction } from "@/engine/control-lease"
import { NamedError } from "@opencorvus-ai/util/error"
import { awaitWithAbort } from "@/util/abort"
import { Database } from "@/storage/db"
import { SessionPromptReplyError, SessionPromptState } from "./prompt/state"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionRuntimeContractStore, type SessionRuntimeContract as RuntimeContract } from "./runtime-contract"
import { isSettledReplyToUserMessage, readReplyForAdmission, throwIfOperatorStoppedInput } from "./completed-reply"
import { maintenanceSummaryFailureMessage } from "@/runtime/agent-loop"
import * as compactionControl from "./loop-compaction-control"
import * as stepHooks from "./loop-step-hooks"

const { log, touch } = stepHooks
const { settledSummaryForControl, actionableControlKinds } = compactionControl

export const FailedReplyReplayAdvancedError = NamedError.create(
  "FailedReplyReplayAdvancedError",
  z.object({
    sessionID: z.string(),
    messageID: z.string(),
    failedAssistantMessageID: z.string(),
  }),
)

export function shouldRunRuntimeContractTurn(sessionID: string): boolean {
  return SessionRuntimeContractStore.hasPendingWake(sessionID)
}

export async function waitForPeerPromptOwner(input: {
  sessionID: string
  resultMode: "reply" | "summary"
  replyToMessageID?: string
  summarySourceMessageID?: string
  summaryControlID?: string
  retryFailedReply: boolean
  authority: SessionPromptOwner.Authority
  signal?: AbortSignal
}): Promise<{ type: "result"; message: Message.WithParts } | { type: "retry" }> {
  const waiter = SessionWakeHub.createSignalWaiter({
    sessionID: input.sessionID,
    sources: ["event_log", "external_db", "status", "message_updated"],
    fallbackIntervalMs: SessionWakeHub.PEER_LIVENESS_INTERVAL_MS,
  })
  try {
    while (true) {
      input.signal?.throwIfAborted()
      // A retiring owner publishes its reply before release. Read that reply
      // after observing turnover, before deciding whether to acquire locally.
      const current = SessionPromptOwner.current(input.sessionID)
      const peerActive =
        current &&
        current.generation === input.authority.generation &&
        SessionPromptOwner.observation(current) !== "dead_or_reused"
      if (input.resultMode === "summary" && input.summarySourceMessageID && input.summaryControlID) {
        const summary = await settledSummaryForControl({
          sessionID: input.sessionID,
          sourceMessageID: input.summarySourceMessageID,
          controlID: input.summaryControlID,
        })
        if (summary) return { type: "result", message: summary }
      } else if (input.replyToMessageID) {
        const { reply: settled, advancedFailureID } = readReplyForAdmission(
          input.sessionID,
          input.replyToMessageID,
          input.retryFailedReply ? "retry" : "settled",
        )
        // A later owner can stay in standby indefinitely. Only the closing
        // owner may still be committing an aborted assistant for this stop.
        if (!peerActive || (!current.inbox_closing && !current.active_input_message_id) || settled) {
          throwIfOperatorStoppedInput(input.sessionID, input.replyToMessageID, settled)
        }
        if (settled) {
          if (
            settled.info.role === "assistant" &&
            (settled.info.finish === "error" || settled.info.error !== undefined)
          ) {
            if (!input.retryFailedReply) {
              throw new SessionPromptReplyError(input.sessionID, settled.info.id, settled.info.error)
            }
            if (advancedFailureID) {
              throw new FailedReplyReplayAdvancedError({
                sessionID: input.sessionID,
                messageID: input.replyToMessageID,
                failedAssistantMessageID: advancedFailureID,
              })
            }
          } else {
            return { type: "result", message: settled }
          }
        }
      }
      if (!peerActive) return { type: "retry" }
      await awaitWithAbort(waiter.waitNext(), input.signal)
    }
  } finally {
    waiter.dispose()
  }
}

type StandbyInput = {
  sessionID: string
  abort: AbortSignal
  afterOrderKey: string
  ordinaryChat?: boolean
  waitingControlID?: string
  observedRuntimeContract?: RuntimeContract
  wakeAt?: number
}

export async function beginStandby(input: StandbyInput) {
  log.info("entering standby", { sessionID: input.sessionID })
  touch(input.sessionID)
  const contract = SessionRuntimeContractStore.get(input.sessionID)
  let pending: SessionWakeHub.IdleWait | undefined
  const waitForWake = waitForUserMessage(input, (wait) => {
    pending = wait
  })
  // A wake can fail before admission has returned a consumer for it.
  void waitForWake.catch(() => undefined)
  try {
    await SessionPromptState.enterStandby(input.sessionID, input.abort, {
      idle: input.waitingControlID === undefined,
    })
    SessionInbox.publishCurrentView(input.sessionID, { ifChanged: true })
    if (contract) SessionRuntimeContractStore.settleConsumedWake(input.sessionID, contract)
    if (pending && input.ordinaryChat && !contract && !input.waitingControlID) {
      SessionPromptState.retainIdleChat(input.sessionID, input.abort, pending)
    }
    await standbyObserverForTest?.(input.sessionID)
    return { waitForWake }
  } catch (error) {
    pending?.finish()
    SessionPromptState.leaveStandby(input.sessionID, input.abort)
    throw error
  }
}

let standbyObserverForTest: ((sessionID: string) => void | Promise<void>) | undefined

export async function resolvePromptFinalMessage(input: {
  sessionID: string
  abort: AbortSignal
  resultMode: "reply" | "summary"
}) {
  const {
    messages: [message],
  } = await MessageStore.pageAcrossSessions({
    sessionIDs: [input.sessionID],
    limit: 1,
  })
  if (message?.info.role !== "assistant") return
  if (message.info.time.completed === undefined) return
  if (message.info.summary !== true) {
    if (isSettledReplyToUserMessage(message, message.info.parentID)) return { message, resultMode: "reply" as const }
    return
  }
  if (input.resultMode === "summary") return { message, resultMode: "summary" as const }
  if (!input.abort.aborted) throw new Error(maintenanceSummaryFailureMessage(message))
}

export async function terminalizeIncompleteAssistant(input: {
  sessionID: string
  owner: AbortSignal
  error: unknown
}): Promise<void> {
  const messageID = SessionPromptState.latestMessageID(input.sessionID, input.owner)
  if (!messageID) return
  let candidate: Message.Info
  try {
    candidate = MessageStore.info({ sessionID: input.sessionID, messageID })
  } catch (readError) {
    if (NotFoundError.isInstance(readError as Error)) return
    throw new AggregateError(
      [input.error, readError],
      `Session ${input.sessionID} failed and its assistant message could not be read for terminalization`,
    )
  }
  if (candidate.role !== "assistant" || candidate.time.completed !== undefined) return
  candidate.error = Message.fromError(input.error, { providerID: candidate.providerID })
  candidate.finish = "error"
  candidate.time.completed = Date.now()
  try {
    const committed = await Session.updateMessage(candidate)
    candidate.time.created = committed.time.created
  } catch (persistenceError) {
    throw new AggregateError(
      [input.error, persistenceError],
      `Session ${input.sessionID} failed before provider completion and its assistant error could not be persisted`,
    )
  }
}

export function waitForUserMessage(
  input: StandbyInput,
  onIdle?: (wait: SessionWakeHub.IdleWait) => void,
): Promise<void> {
  const { sessionID, abort, afterOrderKey, waitingControlID, observedRuntimeContract } = input
  const observedRuntimeWake =
    shouldRunRuntimeContractTurn(sessionID) && SessionRuntimeContractStore.get(sessionID) === observedRuntimeContract
      ? observedRuntimeContract
      : undefined
  const hasUnobservedRuntimeWake = () =>
    shouldRunRuntimeContractTurn(sessionID) && SessionRuntimeContractStore.get(sessionID) !== observedRuntimeWake

  return SessionWakeHub.waitUntil({
    sessionID,
    onIdle,
    abort,
    wakeAt: input.wakeAt,
    waitingControlID,
    sources: [
      "message_updated",
      "event_log",
      "runtime_contract",
      waitingControlID === undefined ? "inbox" : "control_lease_release",
      "external_db",
    ],
    isReady(notification) {
      if (hasUnobservedRuntimeWake()) return true
      if (notification?.source === "runtime_contract") return false
      if (MessageStore.hasUserMessageAfter(sessionID, afterOrderKey)) return true
      // Later controls cannot pass the control holding this turn.
      if (waitingControlID !== undefined) {
        return (
          !SessionControl.hasPending(sessionID, { id: waitingControlID }) ||
          !Database.use((db) => activeControlLeaseInTransaction(db, "session_control", waitingControlID, Date.now()))
        )
      }
      return (
        MessageStore.hasPendingInput(sessionID) ||
        SessionInbox.shouldWakeFromStandby(sessionID, abort) ||
        SessionControl.hasPending(sessionID, { kinds: actionableControlKinds })
      )
    },
  })
}

export function installStandbyObserver(observer: (sessionID: string) => void | Promise<void>): Disposable {
  if (standbyObserverForTest) throw new Error("Session standby test observer is already installed")
  standbyObserverForTest = observer
  return {
    [Symbol.dispose]() {
      if (standbyObserverForTest === observer) standbyObserverForTest = undefined
    },
  }
}
