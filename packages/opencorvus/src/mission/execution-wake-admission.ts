import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Identifier } from "@/id/id"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { canonicalDigestSource, canonicalJSONValue } from "@/util/canonical-digest"
import { PersistedWakeReplay } from "@/session/persisted-wake-replay"
import { MissionOperatorWakeReason } from "./operator-wake-reason"

export const MissionExecutionOccurrenceConflictError = NamedError.create(
  "MissionExecutionOccurrenceConflictError",
  z
    .object({
      message: z.string(),
      missionID: z.string().min(1),
      sessionID: z.string().min(1),
      requestID: z.string().min(1),
      winningEventID: z.string().min(1).optional(),
    })
    .strict(),
)

export interface WakeAdmissionTypes {}
type MissionExecutionClosure = WakeAdmissionTypes["closure"]
type UserMessagePersistenceHooks = WakeAdmissionTypes["hooks"]
type Transaction = WakeAdmissionTypes["transaction"]

type MissionExecutionWakeAdmissionBase = {
  closureEventID: string
  operationID: string
  messageID: string
  textPartID: string
  controlID: string
  preflightBundle: NonNullable<UserMessagePersistenceHooks["preflightBundle"]>
  commitBundle: NonNullable<UserMessagePersistenceHooks["commitBundle"]>
  ownerPreflight: (db: Transaction) => void
  ownerLifecycle: (owner: AbortSignal) => Disposable
}

export type MissionOperatorWakeAdmission = MissionExecutionWakeAdmissionBase & {
  kind: "operator"
  operatorRequest: { requestID: string; requestFingerprint: string }
}

export type MissionNonOperatorWakeAdmission = MissionExecutionWakeAdmissionBase & {
  kind: "non_operator"
}

export type MissionExecutionWakeAdmission = MissionOperatorWakeAdmission | MissionNonOperatorWakeAdmission

export function missionOperatorWakeReason(admission: MissionOperatorWakeAdmission, missionID: string) {
  return MissionOperatorWakeReason.parse({
    source: "mission.operator",
    missionID,
    requestID: admission.operatorRequest.requestID,
    requestFingerprint: admission.operatorRequest.requestFingerprint,
    openedEventID: admission.closureEventID,
  })
}

export function wakeAdmission(ops: WakeAdmissionTypes["operations"]) {
  const {
    assertMissionExecutionWakeAdmissionInTransaction, exactOperatorRequestClosure, operatorRequestIdentityKey,
    assertExactOperatorRequestOpen, Database, eq, MessageTable, SessionTable, SessionPromptState, log, Session,
    MissionDispatchDraftConflictError, missionPendingPrompt, currentMissionExecutionClosureInTransaction,
    MissionExecutionClosingError, MissionExecutionWakeNotOpenedError, MissionExecutionWakeInputConflictError,
    MissionOperatorAcceptedInput, missionOperatorAttachmentInputs, operatorAcceptedInputFingerprint,
    deterministicOperationUUID, currentMissionExecutionClosure, assertMissionRetentionAdmissionInTransaction,
    appendMissionExecutionClosureInTransaction, closedWakeError,
  } = ops
  function assertOperatorWakeMessageBundle(input: {
    admission: Pick<MissionExecutionWakeAdmissionBase, "messageID" | "textPartID" | "closureEventID">
    acceptedInput: z.output<typeof MissionOperatorAcceptedInput>
    missionID: string
    sessionID: string
    requestID: string
    requestFingerprint: string
    message: WakeAdmissionTypes["user"]
    parts: readonly WakeAdmissionTypes["part"][]
  }) {
    const { admission, acceptedInput, message, parts, missionID, sessionID, requestID, requestFingerprint } = input
    if (message.id !== admission.messageID) {
      throw new Error(`Mission operator request ${requestID} persisted an unexpected Message identity`)
    }
    const textPart = parts.find((part) => part.id === admission.textPartID && part.type === "text")
    const text = textPart?.type === "text" ? textPart.text : undefined
    const attachments = missionOperatorAttachmentInputs(parts.filter((part) => part.type === "file"))
    const reason = message.extra?.wake_reason
    const modelReference = `${message.model.providerID}/${message.model.modelID}`
    const expectedReason = MissionOperatorWakeReason.parse({
      source: "mission.operator",
      missionID,
      requestID,
      requestFingerprint,
      openedEventID: admission.closureEventID,
    })
    if (
      text !== acceptedInput.text ||
      canonicalJSONValue(attachments) !== canonicalJSONValue(acceptedInput.attachments) ||
      (acceptedInput.model !== null && modelReference !== acceptedInput.model) ||
      (typeof acceptedInput.variant === "string" && message.variant !== acceptedInput.variant) ||
      canonicalJSONValue(reason) !== canonicalJSONValue(expectedReason)
    ) {
      throw new MissionExecutionWakeInputConflictError({
        message: `Mission ${missionID} operator request ${requestID} Message bundle differs from its accepted input.`,
        missionID,
        sessionID,
        requestID,
        acceptedFingerprint: requestFingerprint,
        receivedFingerprint: canonicalDigestSource("mission-operator-message-bundle-v1", { text, attachments }).sha256,
        closureEventID: admission.closureEventID,
      })
    }
  }

  function missionExecutionWakeAdmission(
    closure: Extract<MissionExecutionClosure, { state: "opened" }>,
    identityKey: string,
    operator: {
      requestID: string
      requestFingerprint: string
      acceptedInput: z.output<typeof MissionOperatorAcceptedInput>
      commitInputInTransaction?: (db: Transaction) => void
    },
  ): MissionOperatorWakeAdmission
  function missionExecutionWakeAdmission(
    closure: Extract<MissionExecutionClosure, { state: "opened" }>,
    identityKey?: string,
    operator?: undefined,
  ): MissionNonOperatorWakeAdmission
  function missionExecutionWakeAdmission(
    closure: Extract<MissionExecutionClosure, { state: "opened" }>,
    identityKey = `mission-wake\0${closure.sessionID}\0${closure.source}\0${closure.requestID}`,
    operator?: {
      requestID: string
      requestFingerprint: string
      acceptedInput: z.output<typeof MissionOperatorAcceptedInput>
      commitInputInTransaction?: (db: Transaction) => void
    },
  ): MissionExecutionWakeAdmission {
    const input = {
      sessionID: closure.sessionID,
      missionID: closure.missionID,
      closureEventID: closure.eventID,
      operationID: closure.operationID,
      messageID: Identifier.deterministic("message", `${identityKey}\0message`),
      textPartID: Identifier.deterministic("part", `${identityKey}\0text`),
      controlID: Identifier.deterministic("session_control", `${identityKey}\0control`),
    }
    const ownerLifecycle = (owner: AbortSignal): Disposable => {
      const observe = () => {
        if (owner.aborted) return
        try {
          const current = currentMissionExecutionClosure(closure.sessionID)
          if (current?.state === "opened" && current.eventID === closure.eventID) return
          const close = current?.state === "closing" || current?.state === "closed" ? current : undefined
          const provenance = close?.provenance ?? {
            surface: "mission-lifecycle",
            reason: `Mission execution occurrence ${closure.eventID} was superseded`,
          }
          SessionPromptState.cancelOwned(closure.sessionID, undefined, owner, {
            settlementRequired: true,
            origin: createExecutionCancellationOrigin({
              actor: "runtime",
              source: close?.source ?? "runtime.prompt_owner",
              surface: provenance.surface,
              requestID: close?.requestID ?? closure.requestID,
              reason: provenance.reason,
              targetSessionID: closure.sessionID,
              missionID: closure.missionID,
              causationEventID: close?.eventID,
            }),
          })
        } catch (error) {
          log.error("Mission Prompt owner closure observation failed", {
            sessionID: closure.sessionID,
            openedEventID: closure.eventID,
            error,
          })
        }
      }
      const timer = setInterval(observe, 100)
      timer.unref()
      observe()
      return { [Symbol.dispose]: () => clearInterval(timer) }
    }
    const base: MissionExecutionWakeAdmissionBase = {
      closureEventID: closure.eventID,
      operationID: closure.operationID,
      messageID: input.messageID,
      textPartID: input.textPartID,
      controlID: input.controlID,
      preflightBundle: (message, parts) => {
        if (operator) assertOperatorWakeMessageBundle({ ...input, ...operator, admission: input, message, parts })
        Database.use((db) => {
          assertMissionExecutionWakeAdmissionInTransaction(db, input)
          const persisted = db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.id, input.messageID)).get()
          if (persisted) throw new PersistedWakeReplay(input.sessionID, input.messageID)
        })
      },
      commitBundle: () => {
        if (operator?.commitInputInTransaction) Database.use(operator.commitInputInTransaction)
      },
      ownerPreflight: (db) => assertMissionExecutionWakeAdmissionInTransaction(db, input),
      ownerLifecycle,
    }
    return operator
      ? {
          ...base,
          kind: "operator",
          operatorRequest: { requestID: operator.requestID, requestFingerprint: operator.requestFingerprint },
        }
      : { ...base, kind: "non_operator" }
  }

  /** A queued operator input already has its own immutable identity and config.
   * Its first Message after a Stop must reopen the exact closed occurrence in
   * the same transaction that records inbox admission. */
  function prepareMissionInboxReopen(input: {
    closure: Extract<MissionExecutionClosure, { state: "closed" }>
    itemID: string
    acceptedInput: z.output<typeof MissionOperatorAcceptedInput>
  }): MissionOperatorWakeAdmission {
    const { closure, itemID } = input
    const acceptedInput = MissionOperatorAcceptedInput.parse(input.acceptedInput)
    return prepareOperatorWakeAdmission({
      sessionID: closure.sessionID,
      missionID: closure.missionID,
      requestID: itemID,
      source: "mission.wake",
      acceptedInput,
      requestFingerprint: operatorAcceptedInputFingerprint(acceptedInput),
      boundary: operatorWakeBoundary(closure, closure.eventID),
    })
  }

  function operatorWakeBoundary(
    input: { sessionID: string; missionID: string },
    resumeClosedEventID?: string,
  ) {
    const current = currentMissionExecutionClosure(input.sessionID)
    if (resumeClosedEventID && (current?.state !== "closed" ||
      current.source !== "mission.abort" || current.eventID !== resumeClosedEventID)) {
      throw new MissionExecutionWakeNotOpenedError({
        sessionID: input.sessionID,
        missionID: input.missionID,
        message: `Mission ${input.missionID} inbox resume no longer owns the selected stop`,
      })
    }
    if (current && current.missionID !== input.missionID) {
      throw new Error(`Mission execution closure for Session ${input.sessionID} belongs to Mission ${current.missionID}`)
    }
    if (current?.state === "closing") {
      throw new MissionExecutionClosingError({
        message: `Mission ${input.missionID} execution is still closing; complete the durable close before reopening it.`,
        missionID: input.missionID,
        sessionID: input.sessionID,
        operationID: current.operationID,
        closureEventID: current.eventID,
      })
    }
    return current
  }

  function prepareOperatorWakeAdmission(input: WakeAdmissionTypes["identity"] & {
    boundary: ReturnType<typeof operatorWakeBoundary>
    requestFingerprint: string
    acceptedInput: z.output<typeof MissionOperatorAcceptedInput>
    commitInputInTransaction?: (db: Transaction) => void
  }): MissionOperatorWakeAdmission {
    const requestIdentityKey = operatorRequestIdentityKey(input)
    const plannedMessageID = Identifier.deterministic("message", `${requestIdentityKey}\0message`)
    const exactRequest = exactOperatorRequestClosure({ ...input, messageID: plannedMessageID })
    if (exactRequest) {
      const opened = assertExactOperatorRequestOpen(input, exactRequest, currentMissionExecutionClosure(input.sessionID))
      return missionExecutionWakeAdmission(opened, requestIdentityKey, input)
    }
    const current = input.boundary
    if (current?.state === "opened") return missionExecutionWakeAdmission(current, requestIdentityKey, input)

    const occurrenceIdentityKey = `mission-operator-wake\0${input.sessionID}\0${input.source}\0${input.requestID}\0${input.requestFingerprint}`
    const plannedOpenedEventID = Identifier.deterministic("protocol_event", `${occurrenceIdentityKey}\0opened`)
    const planned: Extract<MissionExecutionClosure, { state: "opened" }> = {
      missionID: input.missionID,
      sessionID: input.sessionID,
      requestID: input.requestID,
      source: input.source,
      state: "opened",
      requestFingerprint: input.requestFingerprint,
      operationID: deterministicOperationUUID(occurrenceIdentityKey),
      eventID: plannedOpenedEventID,
    }
    const baselineEventID = current?.eventID
    const admission = missionExecutionWakeAdmission(planned, requestIdentityKey, input)
    return {
      ...admission,
      preflightBundle: (message, parts) =>
        Database.use((db) => {
          Database.requireActiveTransaction("prepareOperatorWakeAdmission.preflightBundle")
          const before = currentMissionExecutionClosureInTransaction(db, input.sessionID)
          if (before?.eventID === planned.eventID) return admission.preflightBundle(message, parts)
          if (before?.eventID !== baselineEventID || (before && before.state !== "closed")) {
            const winningRequest = exactOperatorRequestClosure({ ...input, messageID: plannedMessageID })
            if (winningRequest) assertExactOperatorRequestOpen(input, winningRequest, before)
            if (before?.state === "closing" || before?.state === "closed") {
              throw closedWakeError(before,
                `Mission ${input.missionID} closure changed before operator wake commit.`)
            }
            if (input.source === "mission.dispatch") {
              const currentRow = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
              const pending = currentRow ? missionPendingPrompt(Session.fromRow(currentRow)) : undefined
              throw new MissionDispatchDraftConflictError({
                message:
                  "Mission pending draft changed before dispatch acceptance; submit the current draft with a new or unaccepted request identity.",
                missionID: input.missionID,
                sessionID: input.sessionID,
                requestID: input.requestID,
                reason: pending ? "changed" : "missing",
              })
            }
            throw new MissionExecutionOccurrenceConflictError({
              message: `Mission ${input.missionID} execution occurrence changed before operator wake commit`,
              missionID: input.missionID,
              sessionID: input.sessionID,
              requestID: input.requestID,
              winningEventID: before?.eventID,
            })
          }
          if (before) {
            if (before.state !== "closed") {
              throw new Error(`Mission ${input.missionID} has no closed occurrence before operator wake commit`)
            }
            assertMissionRetentionAdmissionInTransaction(db, {
              missionID: input.missionID,
              sessionID: input.sessionID,
              closure: before,
            })
          }
          appendMissionExecutionClosureInTransaction({
            missionID: planned.missionID,
            sessionID: planned.sessionID,
            requestID: planned.requestID,
            source: planned.source,
            state: "opened",
            operationID: planned.operationID,
            eventID: planned.eventID,
            requestFingerprint: planned.requestFingerprint,
          })
          admission.preflightBundle(message, parts)
        }),
    }
  }

  return { assertOperatorWakeMessageBundle, missionExecutionWakeAdmission, prepareMissionInboxReopen,
    operatorWakeBoundary, prepareOperatorWakeAdmission }
}
