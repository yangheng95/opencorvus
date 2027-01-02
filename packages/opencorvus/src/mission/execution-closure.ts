import {
  assertMissionExecutionWakeAdmissionInTransaction, exactOperatorRequestClosure, operatorRequestIdentityKey,
  type MissionOperatorWakeIdentity, assertExactOperatorRequestOpen,
} from "./execution-wake-occurrence"
import { projectExecution, sessionExecution } from "@/application/execution"
import { settleOccurrence } from "@/rsi/occurrence"
import { randomUUID } from "node:crypto"
import z from "zod"
import { Database, NotFoundError, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import {
  acquireControlLease,
  assertControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
} from "@/engine/control-lease"
import { executeMissionClosingEffects } from "./execution-close-effects"
import { abortAfterAny } from "@/util/abort"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { findActiveMissionTaskIDInTransaction } from "@/engine/store"
import { createTaskCancellationIncomplete } from "@/engine/cancellation-error"
import { missionStopRevision } from "@/engine/durable-activity"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { SessionPromptState } from "@/session/prompt/state"
import { Log } from "@/util/log"
import { Session } from "@/session"
import { ProtocolStore } from "@/protocol/store"
import { assertSessionArchiveTarget } from "@/session/archive-target"
import {
  consumeMissionPendingPromptInTransaction,
  MissionDispatchDraftConflictError,
  missionPendingPrompt,
} from "./session"
import { MessageStore } from "@/session/message-store"
import type { Message } from "@/session/message"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { runWithIndependentProjectIdentity } from "@/project/independent-project-identity"
import type { UserMessagePersistenceHooks } from "@/session/prompt/parts"
import type { SessionWake } from "@/session/wake"
import { MissionExecutionCloseProvenance } from "./execution-closure-schema"
import {
  currentMissionExecutionClosureInTransaction,
  findMissionExecutionCloseByRequestInTransaction,
  type MissionExecutionClosure,
} from "./execution-closure-facts"
import {
  MissionExecutionClosingError,
  MissionExecutionWakeNotOpenedError,
  MissionExecutionWakeInputConflictError,
  MissionOperatorAcceptedInput,
  missionOperatorConfigPatch,
  missionOperatorAttachmentInputs,
  operatorAcceptedInputFingerprint,
  deterministicOperationUUID,
  currentMissionExecutionClosure,
  assertMissionRetentionAdmissionInTransaction,
  commitMissionRetentionGateInTransaction,
  appendMissionExecutionClosureInTransaction,
  unansweredMissionSchedulerWakeInTransaction,
  closedWakeError,
} from "./execution-closure-transactions"
import {
  wakeAdmission, missionOperatorWakeReason, type MissionOperatorWakeAdmission, type MissionNonOperatorWakeAdmission,
} from "./execution-wake-admission"

export {
  MissionExecutionClosingError,
  MissionExecutionWakeClosedError,
  MissionExecutionWakeNotOpenedError,
  MissionExecutionWakeInputConflictError,
  MissionOperatorAcceptedInput,
  missionOperatorConfigPatch,
  missionOperatorAttachmentInputs,
  currentMissionExecutionClosure,
} from "./execution-closure-transactions"

export {
  currentMissionExecutionClosureInTransaction,
  type MissionExecutionClosure,
  MissionExecutionCloseProvenance,
}

const log = Log.create({ service: "mission.execution-closure" })
let afterCloseLeaseAcquiredForTest:
  | ((closure: Extract<MissionExecutionClosure, { state: "closing" }>) => void | Promise<void>)
  | undefined
let afterClosedCommittedForTest:
  | ((closure: Extract<MissionExecutionClosure, { state: "closed" }>) => void | Promise<void>)
  | undefined

const wakeOperations = {
  assertMissionExecutionWakeAdmissionInTransaction, exactOperatorRequestClosure, operatorRequestIdentityKey,
  assertExactOperatorRequestOpen, Database, eq, MessageTable, SessionTable, SessionPromptState, log, Session,
  MissionDispatchDraftConflictError, missionPendingPrompt, currentMissionExecutionClosureInTransaction,
  MissionExecutionClosingError, MissionExecutionWakeNotOpenedError, MissionExecutionWakeInputConflictError,
  MissionOperatorAcceptedInput, missionOperatorAttachmentInputs, operatorAcceptedInputFingerprint,
  deterministicOperationUUID, currentMissionExecutionClosure, assertMissionRetentionAdmissionInTransaction,
  appendMissionExecutionClosureInTransaction, closedWakeError,
}
declare module "./execution-wake-admission" {
  interface WakeAdmissionTypes {
    operations: typeof wakeOperations
    closure: MissionExecutionClosure
    hooks: UserMessagePersistenceHooks
    transaction: Database.TxOrDb
    user: Message.User
    part: Message.Part
    identity: MissionOperatorWakeIdentity
  }
}
const { assertOperatorWakeMessageBundle, missionExecutionWakeAdmission, prepareMissionInboxReopen,
  operatorWakeBoundary, prepareOperatorWakeAdmission } = wakeAdmission(wakeOperations)
export { prepareMissionInboxReopen, missionOperatorWakeReason }
export type { MissionExecutionWakeAdmission, MissionOperatorWakeAdmission, MissionNonOperatorWakeAdmission } from "./execution-wake-admission"

let beforeOperatorWakeBundleCommitForTest:
  | ((input: {
      missionID: string
      sessionID: string
      source: "mission.dispatch" | "mission.wake"
      requestID: string
      admission: MissionOperatorWakeAdmission
    }) => void | Promise<void>)
  | undefined

export async function openMissionExecutionWithWake(input: MissionOperatorWakeIdentity & {
  reviewedDraftText?: string
  acceptedInput: MissionOperatorAcceptedInput |
    ((persisted: { text: string } | undefined) => Promise<MissionOperatorAcceptedInput>)
  wake: (
    admission: MissionOperatorWakeAdmission,
    selection: Awaited<ReturnType<typeof Session.prepareConfigOverlayMergeInProject>>,
  ) => Promise<SessionWake.WakeReceipt>
}): Promise<SessionWake.WakeReceipt> {
  const session = await Session.assertLineageInProject({ sessionID: input.sessionID, projectID: Instance.project.id })
  const identityKey = operatorRequestIdentityKey(input)
  const messageID = Identifier.deterministic("message", `${identityKey}\0message`)
  const message = await MessageStore.get({ sessionID: session.id, messageID }).catch((error) => {
    if (NotFoundError.isInstance(error)) return undefined
    throw error
  })
  const textPartID = Identifier.deterministic("part", `${identityKey}\0text`)
  const part = message?.parts.find((part) => part.id === textPartID)
  const userMessage = message?.info.role === "user" && part?.type === "text" ? { info: message.info, text: part.text } : undefined
  if (message && !userMessage) throw new Error(`Mission operator Message ${messageID} has no accepted user text Part`)
  // Stop can finish during model resolution or attachment materialization.
  // Only an input submitted after that stop may reopen the Mission.
  const boundary = message ? undefined : operatorWakeBoundary(input)
  if (!message && boundary?.state === "closed") {
    Database.transaction((db) =>
      assertMissionRetentionAdmissionInTransaction(db, {
        missionID: input.missionID,
        sessionID: input.sessionID,
        closure: boundary,
      }),
    )
  }
  const acceptedInput = MissionOperatorAcceptedInput.parse(
    typeof input.acceptedInput === "function"
      ? await input.acceptedInput(userMessage)
      : input.acceptedInput,
  )
  const requestFingerprint = operatorAcceptedInputFingerprint(acceptedInput)
  if (message && userMessage) {
    const opened = Database.transaction((db) => {
      const exact = exactOperatorRequestClosure({ ...input, messageID })
      if (!exact) throw new Error(`Mission operator Message ${messageID} has no matching opened authority`)
      return assertExactOperatorRequestOpen(
        { ...input, requestFingerprint }, exact, currentMissionExecutionClosureInTransaction(db, session.id),
      )
    })
    const admission = missionExecutionWakeAdmission(opened, identityKey)
    assertOperatorWakeMessageBundle({
      ...input, acceptedInput, requestFingerprint, admission, message: userMessage.info, parts: message.parts,
    })
    const resumePersistedWakeWithReceipt = await sessionExecution.get().resumeWake()
    const receipt = {
      sessionID: session.id,
      messageID,
      ...resumePersistedWakeWithReceipt({
        sessionID: session.id,
        messageID,
        directory: session.directory,
        ownerPreflight: admission.ownerPreflight,
        ownerLifecycle: admission.ownerLifecycle,
      }),
    }
    await receipt.activation
    return receipt
  }
  const preparedConfig = await Session.prepareConfigOverlayMergeInProject({
    sessionID: input.sessionID,
    projectID: Instance.project.id,
    patch: (current) => missionOperatorConfigPatch(current, acceptedInput.configPatch),
  })
  const admission = prepareOperatorWakeAdmission({
    ...input,
    boundary,
    acceptedInput,
    requestFingerprint,
    commitInputInTransaction: (db) => {
      preparedConfig.commitInTransaction(db)
      if (input.source === "mission.dispatch") {
        consumeMissionPendingPromptInTransaction(db, {
          sessionID: input.sessionID,
          missionID: input.missionID,
          requestID: input.requestID,
          text: input.reviewedDraftText ?? acceptedInput.text,
        })
      }
    },
  })
  await beforeOperatorWakeBundleCommitForTest?.({ ...input, admission })
  const receipt = await input.wake(admission, preparedConfig)
  await receipt.activation
  return receipt
}

/**
 * Prepare Mission execution-closure preflight & live-closure observation hooks
 * for resuming an already-opened Mission occurrence (e.g., after a recovered
 * `question` tool reply). Returns `undefined` if the Mission is closing/closed.
 */
export function prepareMissionContinuationOwnership(sessionID: string) {
  const current = currentMissionExecutionClosure(sessionID)
  if (!current || current.state !== "opened") return undefined
  const admission = missionExecutionWakeAdmission(current)
  return {
    missionID: current.missionID,
    closureEventID: current.eventID,
    ownerPreflight: admission.ownerPreflight,
    ownerLifecycle: admission.ownerLifecycle,
  }
}

/**
 * Admit a non-operator wake only while the current Mission occurrence remains
 * active. This never opens or reopens an occurrence; explicit operator ingress
 * is the sole authority for that transition.
 */
export async function admitMissionExecutionWake<Receipt extends { activation: Promise<unknown> }>(input: {
  missionID: string
  sessionID: string
  wake: (admission: MissionNonOperatorWakeAdmission) => Receipt | Promise<Receipt>
}): Promise<Receipt> {
  const current = currentMissionExecutionClosure(input.sessionID)
  if (!current) {
    throw new MissionExecutionWakeNotOpenedError({
      message: `Mission ${input.missionID} has no opened execution occurrence for non-operator wake activation.`,
      missionID: input.missionID,
      sessionID: input.sessionID,
    })
  }
  if (current.missionID !== input.missionID) {
    throw new Error(`Mission execution closure for Session ${input.sessionID} belongs to Mission ${current.missionID}`)
  }
  if (current.state === "closing" || current.state === "closed") {
    throw closedWakeError(current,
      `Mission ${input.missionID} ${current.state} occurrence rejects non-operator wake activation under closure event ${current.eventID}.`)
  }
  const receipt = await input.wake(missionExecutionWakeAdmission(current))
  await receipt.activation
  return receipt
}

export async function closeMissionExecutionOperation(input: {
  missionID: string
  sessionID: string
  source: "mission.abort" | "mission.delete" | "mission.archive"
  expectedArchivedAt?: number
  expectedStopRevision?: string
  requestID: string
  idempotent?: boolean
  provenance: z.input<typeof MissionExecutionCloseProvenance>
  signal?: AbortSignal
}): Promise<MissionExecutionClosure> {
  const { closing, projectOwner } = Database.immediateTransaction((db) => {
    if (input.idempotent) {
      const prior = findMissionExecutionCloseByRequestInTransaction(db, {
        sessionID: input.sessionID,
        missionID: input.missionID,
        source: input.source,
        requestID: input.requestID,
      })
      if (prior) {
        if (prior.state === "closed") {
          return { closing: prior, projectOwner: undefined }
        }
        const currentForPrior = currentMissionExecutionClosureInTransaction(db, input.sessionID)
        if (currentForPrior?.state !== "closing" || currentForPrior.operationID !== prior.operationID) {
          return { closing: prior, projectOwner: undefined }
        }
        const ownerForPrior = db
          .select({ projectID: SessionTable.project_id, directory: SessionTable.directory })
          .from(SessionTable)
          .where(eq(SessionTable.id, input.sessionID))
          .get()
        if (!ownerForPrior) throw new NotFoundError({ message: `Mission Session not found: ${input.sessionID}` })
        return { closing: prior, projectOwner: ownerForPrior }
      }
    }
    assertSessionArchiveTarget(db, input.sessionID, input.expectedArchivedAt)
    const current = currentMissionExecutionClosureInTransaction(db, input.sessionID)
    if (current && current.missionID !== input.missionID) {
      throw new Error(
        `Mission execution closure for Session ${input.sessionID} belongs to Mission ${current.missionID}`,
      )
    }
    if (current?.state === "closed") {
      if (input.idempotent && input.requestID && (current.source !== input.source || current.requestID !== input.requestID)) {
        ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "mission.closure.replayed",
          aggregate: "session",
          aggregate_id: input.sessionID,
          session_id: input.sessionID,
          source: input.source,
          correlation_id: current.operationID,
          causation_id: current.eventID,
          payload: {
            missionID: input.missionID,
            requestID: input.requestID,
            closureEventID: current.eventID,
          },
        })
      }
      return { closing: current, projectOwner: undefined }
    }
    const projectOwner = db.select({ projectID: SessionTable.project_id, directory: SessionTable.directory })
      .from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
    if (!projectOwner) throw new NotFoundError({ message: `Mission Session not found: ${input.sessionID}` })
    if (input.expectedStopRevision !== undefined && input.expectedStopRevision !== missionStopRevision(db, {
      missionID: input.missionID, sessionID: input.sessionID, projectID: projectOwner.projectID,
    })) {
      throw createTaskCancellationIncomplete({ handle: input.source, cause: "Mission execution changed since stop confirmation." })
    }
    const closing = current?.state === "closing" ? current : appendMissionExecutionClosureInTransaction({
      missionID: input.missionID,
      sessionID: input.sessionID,
      operationID: randomUUID(),
      state: "closing",
      source: input.source,
      requestID: input.requestID,
      provenance: input.provenance,
    })
    return { closing, projectOwner }
  })
  if (closing.state === "closed") return closing
  if (!projectOwner) return closing
  if (closing.state !== "closing") throw new Error("Mission close has no canonical Project owner.")
  return runWithIndependentProjectIdentity({
    directory: projectOwner.directory,
    fn: () => {
      if (Instance.project.id !== projectOwner.projectID || !Project.samePath(Instance.directory, projectOwner.directory)) {
        throw new NotFoundError({ message: `Mission Session not found in its Project: ${closing.sessionID}` })
      }
      return settleMissionClosing(closing, input.signal, input.expectedArchivedAt)
    },
  })
}

async function settleMissionClosing(
  closing: Extract<MissionExecutionClosure, { state: "closing" }>,
  signal?: AbortSignal,
  expectedArchivedAt?: number,
): Promise<MissionExecutionClosure> {
  const ownerOccurrenceID = Identifier.ascending("call")
  const targetID = `mission:${closing.sessionID}`
  const leaseMilliseconds = 120_000
  const acquired = acquireControlLease({
    target: "lifecycle",
    targetID,
    ownerOccurrenceID,
    now: Date.now(),
    leaseMilliseconds,
  })
  if (!acquired.acquired) {
    const current = currentMissionExecutionClosure(closing.sessionID)
    if (current?.state === "closed") return current
    throw new MissionExecutionClosingError({
      message:
        `Mission ${closing.missionID} ${closing.source} operation ${closing.operationID} is durably recorded as closing ` +
        `and awaiting lifecycle lease handoff (current owner expires at ${acquired.lease.expires_at}).`,
      missionID: closing.missionID,
      sessionID: closing.sessionID,
      operationID: closing.operationID,
      closureEventID: closing.eventID,
    })
  }
  const postAcquire = currentMissionExecutionClosure(closing.sessionID)
  if (postAcquire?.state === "closed") {
    // The canonical terminal fact is already committed by the winning
    // owner. Hand this now-redundant lease back without replacing that
    // successful result if storage becomes unavailable during handoff.
    releaseControlLeaseOnErrorPath({
      target: "lifecycle",
      targetID,
      leaseID: acquired.lease.id,
      ownerOccurrenceID,
      now: Date.now(),
    })
    return postAcquire
  }
  if (
    !postAcquire ||
    postAcquire.state !== "closing" ||
    postAcquire.missionID !== closing.missionID ||
    postAcquire.operationID !== closing.operationID
  ) {
    releaseControlLeaseOnErrorPath({
      target: "lifecycle",
      targetID,
      leaseID: acquired.lease.id,
      ownerOccurrenceID,
      now: Date.now(),
    })
    throw new Error(`Mission execution closure ${closing.sessionID} changed while acquiring its lifecycle lease`)
  }
  const ownedClosing = postAcquire
  const owner = new AbortController()
  const deadline = abortAfterAny(120_000, owner.signal, ...(signal ? [signal] : []))
  let renewalFailure: unknown
  const renewal = setInterval(() => {
    if (renewalFailure || deadline.signal.aborted) {
      clearInterval(renewal)
      return
    }
    try {
      renewControlLease({
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        leaseMilliseconds,
      })
    } catch (error) {
      renewalFailure = error
      clearInterval(renewal)
      owner.abort(error)
    }
  }, 40_000)
  renewal.unref()
  let settled = false
  try {
    // A disconnected caller has already committed closing. Install its
    // recovery owner before observing that caller's aborted signal.
    await projectExecution.get().cleanup()
    deadline.signal.throwIfAborted()
    await afterCloseLeaseAcquiredForTest?.(ownedClosing)
    await executeMissionClosingEffects({
      closure: ownedClosing,
      signal: deadline.signal,
      assertOwner(db) {
        assertControlLeaseInTransaction(db, {
          target: "lifecycle", targetID, leaseID: acquired.lease.id, ownerOccurrenceID, now: Date.now(),
        })
        const current = currentMissionExecutionClosureInTransaction(db, closing.sessionID)
        if (current?.state !== "closing" || current.eventID !== closing.eventID ||
            SessionPromptOwner.currentInTransaction(db, closing.sessionID)) {
          throw new Error(`Mission closure ${closing.eventID} lost exclusive wake settlement authority`)
        }
      },
    })
    if (renewalFailure) throw renewalFailure
    deadline.signal.throwIfAborted()
    if (closing.source === "mission.archive" || closing.source === "mission.delete") {
      const missionSession = Database.use((db) =>
        db
          .select({ id: SessionTable.id, directory: SessionTable.directory })
          .from(SessionTable)
          .where(eq(SessionTable.id, closing.sessionID))
          .get(),
      )
      if (missionSession) {
        const { retireSessionExecutionRuntimes } = await import("@/session/runtime-retirement")
        await retireSessionExecutionRuntimes([missionSession], {
          reason: closing.source === "mission.delete" ? "Mission deleted" : "Mission archived",
          signal: deadline.signal,
        })
      }
    }
    const pauseGoal =
      closing.source === "mission.archive" || closing.source === "mission.delete"
        ? await sessionExecution.get().archiveGoal()
        : undefined
    deadline.signal.throwIfAborted()
    const closed = Database.immediateTransaction((db) => {
      const settledAt = Date.now()
      assertControlLeaseInTransaction(db, {
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: settledAt,
      })
      const current = currentMissionExecutionClosureInTransaction(db, closing.sessionID)
      if (
        !current ||
        current.state !== "closing" ||
        current.eventID !== closing.eventID ||
        current.operationID !== closing.operationID
      ) {
        throw new Error(`Mission execution closure ${closing.sessionID} changed before terminal commit`)
      }
      if (SessionPromptOwner.currentInTransaction(db, closing.sessionID)) {
        throw new Error(`Mission ${closing.missionID} still has a durable Prompt owner before closed`)
      }
      const projectID = db
        .select({ projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, closing.sessionID))
        .get()?.projectID
      if (!projectID) throw new Error(`Mission ${closing.missionID} Session disappeared before closed`)
      const activeChildID = findActiveMissionTaskIDInTransaction(db, {
        projectID,
        missionID: closing.missionID,
        sessionID: closing.sessionID,
      })
      if (activeChildID) {
        throw new Error(
          `Mission ${closing.missionID} still has active child Task before closed: ${activeChildID}`,
        )
      }
      const pending = unansweredMissionSchedulerWakeInTransaction(db, current)
      if (pending) throw new Error(`Scheduler wake ${pending.inboxID} remains unsettled before closed`)
      const result = appendMissionExecutionClosureInTransaction({
        missionID: closing.missionID,
        sessionID: closing.sessionID,
        operationID: closing.operationID,
        state: "closed",
        source: closing.source,
        requestID: closing.requestID,
        provenance: ownedClosing.provenance,
      })
      settleOccurrence(db, {
        kind: "mission", projectID, sessionID: closing.sessionID,
        missionID: closing.missionID, closureOperationID: closing.operationID, terminal:"cancelled",
      })
      pauseGoal?.({ sessionID: current.sessionID })
      commitMissionRetentionGateInTransaction(db, { closure: current, settledAt, expectedArchivedAt })
      // The closure fact is terminal, so this owner is finished. Contenders
      // receive the typed durable `closing` projection and never busy-poll.
      releaseControlLeaseInTransaction(db, {
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: settledAt,
      })
      return result
    })
    settled = true
    await afterClosedCommittedForTest?.(closed as Extract<MissionExecutionClosure, { state: "closed" }>)
    return closed
  } finally {
    clearInterval(renewal)
    deadline.clearTimeout()
    // A close that ended without a closure fact leaves the Mission open for
    // another attempt. That attempt cannot start while this dead owner still
    // holds the lease.
    if (!settled) {
      releaseControlLeaseOnErrorPath({
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: Date.now(),
      })
    }
  }
}

/** Resume the one durable Mission close occurrence without inventing a new
 * request. Startup recovery and peer takeover use this same executor. */
export function resumeMissionExecutionClosure(input: {
  sessionID: string
  signal?: AbortSignal
}): Promise<MissionExecutionClosure> {
  const current = currentMissionExecutionClosure(input.sessionID)
  if (!current || current.state === "opened") {
    throw new Error(`Mission Session ${input.sessionID} has no durable closing occurrence to resume`)
  }
  if (current.state === "closed") return Promise.resolve(current)
  return closeMissionExecutionOperation({
    missionID: current.missionID,
    sessionID: current.sessionID,
    source: current.source,
    requestID: current.requestID,
    provenance: current.provenance,
    signal: input.signal,
  })
}

export const MissionExecutionClosureTestHooks = {
  installBeforeOperatorWakeBundleCommit(
    hook: (input: {
      missionID: string
      sessionID: string
      source: "mission.dispatch" | "mission.wake"
      requestID: string
      admission: MissionOperatorWakeAdmission
    }) => void | Promise<void>,
  ): Disposable {
    if (beforeOperatorWakeBundleCommitForTest) {
      throw new Error("Mission operator wake bundle-commit hook is already installed")
    }
    beforeOperatorWakeBundleCommitForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeOperatorWakeBundleCommitForTest === hook) beforeOperatorWakeBundleCommitForTest = undefined
      },
    }
  },
  installAfterCloseLeaseAcquired(
    hook: (closure: Extract<MissionExecutionClosure, { state: "closing" }>) => void | Promise<void>,
  ): Disposable {
    if (afterCloseLeaseAcquiredForTest) throw new Error("Mission close lease-acquired hook is already installed")
    afterCloseLeaseAcquiredForTest = hook
    return {
      [Symbol.dispose]() {
        if (afterCloseLeaseAcquiredForTest === hook) afterCloseLeaseAcquiredForTest = undefined
      },
    }
  },
  installAfterClosedCommitted(
    hook: (closure: Extract<MissionExecutionClosure, { state: "closed" }>) => void | Promise<void>,
  ): Disposable {
    if (afterClosedCommittedForTest) throw new Error("Mission closed-commit hook is already installed")
    afterClosedCommittedForTest = hook
    return {
      [Symbol.dispose]() {
        if (afterClosedCommittedForTest === hook) afterClosedCommittedForTest = undefined
      },
    }
  },
}
