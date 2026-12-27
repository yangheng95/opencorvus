import { hasLiveDetachedDispatchPipeline, retireRecoveredDetachedDispatch } from "@/orchestrator/detached-dispatch"
import { sessionExecution } from "@/application/execution"
import { SessionPromptState } from "@/session/prompt/state"
import { reclaimDispatchPreparationInTransaction } from "./dispatch-lineage"
import { readSettledTaskWorkerLifecycleInTransaction } from "./task-worker-terminal-facts"
import { publishSettledSessionTerminalStatusInCurrentProject } from "@/session/status-publication"
import { Identifier } from "@/id/id"
import { type OrchestratorEvent } from "./orchestrator-event"
import { Instance } from "@/project/instance"
import {
  cachedRuntimeProcessOccurrenceObserver,
  type RuntimeProcessOccurrenceObserver,
} from "@/runtime/process-occurrence"
import { sessionLineageIdentity, taskSession } from "./task-session-lineage"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database, eq } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import { dispatchLineageRow } from "./dispatch-lineage-facts"
import { Log } from "@/util/log"
import { TASK_CONTROL_HEARTBEAT_MS } from "./task-control-driver"
import { observeProcessLiveness } from "./process-liveness"
import { currentControlLease } from "./control-lease"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import {
  findDispatchSettlementByDispatchID,
  settleDispatchOrReturnExisting,
  settleDispatchPreparationFailure,
  type DispatchSettlementRow,
} from "./dispatch-settlement"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { recordTaskInfrastructureError } from "./persist"
import { exactEngineArtifactLocator } from "@/artifact-catalog"
import { resolveDispatchOccurrenceAuthority } from "./dispatch-lineage"
import {
  dispatchCollectionWakeDecisionInTransaction,
  dispatchRecoveryCandidatesInTransaction,
  unresolvedDispatchRecoveryPageInTransaction,
  type DispatchCollectionWakeSource,
  type DispatchRecoveryFrontierCursor,
} from "./dispatch-delivery-disposition"

type Delivery = typeof import("./task-root-ingress-delivery")
type DispatchTarget = { taskID: string; sessionID: string; dispatchID: string }
export type DispatchTraversal = { after: DispatchRecoveryFrontierCursor; wakeAt?: number; retryRequired?: boolean }

function orchestratorEventForCollectionWakeSource(source: DispatchCollectionWakeSource): OrchestratorEvent {
  const outcome = source.settlement.payload.outcome
  if (source.kind === "protocol_event") {
    return {
      note: `Dispatch collection completed at worker lifecycle ${source.sourceID}`,
      agentLifecycleDelivery: {
        eventID: source.sourceID,
        sessionID: source.sessionID,
        dispatchID: source.dispatchID,
      },
    }
  }
  if (outcome.kind === "infrastructure_failure" && outcome.infrastructure_error?.artifact_id === source.sourceID) {
    return {
      note: `Dispatch collection completed with infrastructure failure ${source.sourceID}`,
      dispatchInfrastructureFailure: { infrastructureFactID: source.sourceID, outcome },
    }
  }
  if (source.sourceID !== source.settlement.artifactID) {
    throw new Error(`Dispatch collection wake source ${source.sourceID} does not match its representative settlement`)
  }
  return {
    note: `Dispatch collection settled without a terminal lifecycle projection`,
    processRecovery: { recoveryFactID: source.settlement.artifactID },
  }
}

export function collectionDeliveryPlan(input: {
  taskID: string
  sessionID: string
  dispatchID: string
}):
  | { kind: "direct" }
  | { kind: "pending" }
  | { kind: "delivered" }
  | { kind: "ready"; source: DispatchCollectionWakeSource; event: OrchestratorEvent } {
  const decision = Database.use((db) => dispatchCollectionWakeDecisionInTransaction(db, input))
  if (decision.kind === "direct" || decision.kind === "pending") return decision
  if (decision.delivered) return { kind: "delivered" }
  return { kind: "ready", source: decision.source, event: orchestratorEventForCollectionWakeSource(decision.source) }
}

// A peer may have committed delivery before the local scanner read its page.
// Reuse the scanner's exact occurrence and delivery predicates at shutdown.
export function detachedDispatchRecovered(artifactID: string): boolean {
  return Database.readSnapshot(() => Database.use((db) => {
    const row = db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, artifactID)).get()
    if (row?.kind !== "dispatch_lineage") return false
    const lineage = dispatchLineageRow(row)
    const descriptor = {
      taskID: lineage.taskID,
      dispatchID: lineage.dispatchID,
      sessionID: lineage.payload.child_session_id,
    }
    return dispatchRecoveryCandidatesInTransaction(db, { descriptors: [descriptor] }).length === 0
  }))
}

function acknowledgeDelivery(lineageID: string, result: import("./task-root-ingress-delivery").TerminalAgentLifecycleDeliveryReconciliation) {
  if (result === "delivered" || result === "already_delivered" || result === "suppressed_budget_exhausted") {
    retireRecoveredDetachedDispatch(lineageID)
  }
}

export function createDispatchRecovery(dependencies: {
  cursors: () => Map<string, DispatchTraversal>
  log: ReturnType<typeof Log.create>
  ownerOccurrenceID(): string
  reconcileSettledDispatchDelivery: Delivery["reconcileSettledDispatchDelivery"]
  reconcileTerminalAgentLifecycleDelivery: Delivery["reconcileTerminalAgentLifecycleDelivery"]
  deliverReadyCollection(
    input: DispatchTarget & { source: DispatchCollectionWakeSource; event: OrchestratorEvent },
  ): Promise<import("./task-root-ingress-delivery").TerminalAgentLifecycleDeliveryReconciliation>
}) {
  const {
    log,
    ownerOccurrenceID,
    reconcileSettledDispatchDelivery,
    reconcileTerminalAgentLifecycleDelivery,
    deliverReadyCollection,
  } = dependencies

  /**
   * Settle dispatches whose delivery owner no longer exists.
   *
   * A dispatch decision resolves its ingress the moment the worker is accepted;
   * from then on the only thing that can wake the Orchestrator is the owner's
   * in-process completion callback. If that owner dies — crash, kill, OOM — the
   * Task holds an empty ready set, no lease, and no timer: a stall no ingress
   * projection can express, because the missing fact is the worker's outcome.
   *
   * For accepted workers two cases are provable:
   *
   *   1. the worker reached a terminal lifecycle and its delivery owner is gone —
   *      recover its missing domain outcome and replay delivery idempotently;
   *   2. the accepted worker has no terminal lifecycle and its exact process
   *      owner is dead — the run is abandoned, so its interruption is recorded
   *      as an infrastructure outcome and handed back to the Orchestrator.
   * An existing domain outcome can be delivered directly. A terminal lifecycle
   * alone cannot replace a live adapter's pending post-turn domain settlement.
   *
   * A lineage without its exact Worker Turn descriptor is only a write-ahead
   * admission request. Only a fresh admission owner may settle that preparation.
   *
   * Liveness of the owner is decided from durable evidence, never from this
   * process's memory: a peer backend sharing this database owns dispatches whose
   * pipelines are absent from every local registry here, and settling those would
   * terminalize live workers on each sweep. Local registries remain as a fast
   * path for this process's own lineages.
   */
  async function reconcileAbandonedDispatches(
    taskID: string,
  ): Promise<{ recovered: number; hasMore: boolean; wakeAt?: number; retryRequired: boolean }> {
    const pageSize = 32
    const cursors = dependencies.cursors()
    const physicalConnectionEpoch = Database.physicalConnectionEpoch()
    const prior = cursors.get(taskID)
    const traversal = prior?.after.connectionEpoch === physicalConnectionEpoch ? prior : undefined
    const after = traversal?.after
    let recovered = 0
    let wakeAt = traversal?.wakeAt
    let retryRequired = traversal?.retryRequired ?? false
    const page = Database.use((db) =>
      unresolvedDispatchRecoveryPageInTransaction(db, {
        taskID,
        ...(after ? { after } : {}),
        limit: pageSize,
      }),
    )
    const observeProcess = cachedRuntimeProcessOccurrenceObserver()
    for (const candidate of page.lifecycleSettlements) {
      try {
        await reconcileSettledDispatchLifecycle(candidate)
      } catch (error) {
        retryRequired = true
        log.error("settled dispatch lifecycle reconciliation failed", {
          taskID,
          dispatchID: candidate.dispatchID,
          error,
        })
      }
    }
    for (const lineage of page.lineages) {
      const childSessionID = lineage.payload.child_session_id
      try {
        if (findDispatchSettlementByDispatchID({ taskID, dispatchID: lineage.dispatchID })) {
          const settledDescriptor = WorkerTurnDescriptor.findForDispatch({
            sessionID: childSessionID,
            dispatchID: lineage.dispatchID,
          })
          SessionPromptOwner.releaseDeadSettledExecution({
            sessionID: childSessionID,
            expectedInputMessageID: settledDescriptor?.payload.messageAuthority.user_message_id,
          })
          recovered += await recoverSettledUndeliveredDispatch({ taskID, lineage })
          continue
        }
        if (!WorkerTurnDescriptor.findForDispatch({ sessionID: childSessionID, dispatchID: lineage.dispatchID })) {
          const prior = currentControlLease("dispatch_admission", lineage.artifactID)
          const deadLeaseID =
            prior &&
            prior.expires_at > Date.now() &&
            prior.owner_occurrence_id !== ownerOccurrenceID() &&
            observeProcessLiveness(prior.owner_occurrence_id, observeProcess) === "dead_or_reused"
              ? prior.id
              : undefined
          const result = Database.immediateTransaction((db) => {
            const descriptor = { taskID, sessionID: childSessionID, dispatchID: lineage.dispatchID }
            if (!dispatchRecoveryCandidatesInTransaction(db, { descriptors: [descriptor] }).length) return "closed"
            const admission = reclaimDispatchPreparationInTransaction(db, lineage, deadLeaseID)
            if (!admission) return "owned"
            settleDispatchPreparationFailure(
              lineage,
              admission,
              DispatchOutcome.infrastructureFailure({
                operation: "prepare-dispatch-admission",
                message: `Dispatch ${lineage.dispatchID} preparation ended before Worker Turn acceptance`,
                recoveryAuthority: {
                  occurrence_status: "occurrence_committed",
                  dispatch_id: lineage.dispatchID,
                  dispatch_lineage_id: lineage.artifactID,
                },
              }),
            )
            return "settled"
          })
          if (result === "owned") wakeAt = Math.min(wakeAt ?? Infinity, Date.now() + TASK_CONTROL_HEARTBEAT_MS)
          if (result === "settled") recovered += await recoverSettledUndeliveredDispatch({ taskID, lineage })
          continue
        }
        // Session terminalization precedes adapter domain settlement. The live
        // delivery owner still owns that outcome, including post-turn effects.
        const ownerWakeAt = await dispatchDeliveryOwnerRecheckAt(lineage, Date.now(), observeProcess)
        if (ownerWakeAt !== undefined) {
          wakeAt = wakeAt === undefined ? ownerWakeAt : Math.min(wakeAt, ownerWakeAt)
          continue
        }
        const delivery = await reconcileTerminalAgentLifecycleDelivery({
          taskID,
          sessionID: childSessionID,
          dispatchID: lineage.dispatchID,
        })
        acknowledgeDelivery(lineage.artifactID, delivery)
        if (delivery === "delivered") {
          recovered += 1
          continue
        }
        if (
          delivery === "collection_pending" ||
          delivery === "suppressed_budget_exhausted" ||
          delivery === "already_delivered"
        )
          continue
        const collection = collectionDeliveryPlan({ taskID, sessionID: childSessionID, dispatchID: lineage.dispatchID })
        if (collection.kind === "delivered") {
          retireRecoveredDetachedDispatch(lineage.artifactID)
          continue
        }
        if (collection.kind === "ready") {
          const collectionDelivery = await deliverReadyCollection({
            taskID,
            sessionID: childSessionID,
            dispatchID: lineage.dispatchID,
            source: collection.source,
            event: collection.event,
          })
          acknowledgeDelivery(lineage.artifactID, collectionDelivery)
          if (collectionDelivery === "delivered") recovered += 1
          continue
        }
        if (await settleAbandonedDispatch({ taskID, lineage })) recovered += 1
      } catch (error) {
        // One unrecoverable dispatch must not stop the sweep: its siblings and
        // the rest of this Task's frontier are independent. The traversal keeps
        // one retry obligation; after its final page the driver backoff starts a
        // fresh descriptor pass, where completed siblings filter out and only
        // the still-undelivered occurrence replays.
        retryRequired = true
        log.error("abandoned dispatch reconciliation failed", {
          taskID,
          dispatchID: lineage.dispatchID,
          sessionID: childSessionID,
          error,
        })
      }
    }
    if (page.next) {
      cursors.set(taskID, {
        after: page.next,
        ...(wakeAt === undefined ? {} : { wakeAt }),
        ...(retryRequired ? { retryRequired: true } : {}),
      })
    } else cursors.delete(taskID)
    return {
      recovered,
      hasMore: page.next !== undefined,
      ...(wakeAt === undefined ? {} : { wakeAt }),
      retryRequired,
    }
  }

  /**
   * Close the gap between a dispatch's settlement and its delivery.
   *
   * The outcome is recorded before it is handed to the Orchestrator, so a failure
   * in between leaves a dispatch that is settled — invisible to abandonment
   * recovery, which by definition looks for unsettled work — yet never woke
   * anything. Every ingress reduces to `resolved`, no timer is owed, and the Task
   * rests forever with a database that looks entirely healthy. This is the only
   * sweep that can observe that state.
   */
  async function recoverSettledUndeliveredDispatch(input: {
    taskID: string
    lineage: {
      artifactID: string
      dispatchID: string
      payload: {
        child_session_id: string
        delivery_owner: { kind: "runtime_process"; process_occurrence_id: string }
      }
    }
  }): Promise<number> {
    const result = await reconcileSettledDispatchDelivery({
      taskID: input.taskID,
      sessionID: input.lineage.payload.child_session_id,
      dispatchID: input.lineage.dispatchID,
    })
    acknowledgeDelivery(input.lineage.artifactID, result)
    if (result !== "delivered") return 0
    const settlement = findDispatchSettlementByDispatchID({
      taskID: input.taskID,
      dispatchID: input.lineage.dispatchID,
    })
    log.warn("recovered a settled dispatch that never reached the Orchestrator", {
      taskID: input.taskID,
      dispatchID: input.lineage.dispatchID,
      settlementArtifactID: settlement?.artifactID,
    })
    return 1
  }

  /**
   * Whether the process responsible for delivering this dispatch still exists.
   *
   * The order matters. This process's own registries are authoritative for its
   * own lineages and answer without a query. For a lineage another process
   * claimed, the OS observes its registered physical identity. The next poll
   * time schedules discovery; it never grants authority to declare a peer dead.
   */
  async function dispatchDeliveryOwnerRecheckAt(
    lineage: {
      artifactID: string
      payload: {
        child_session_id: string
        delivery_owner: { kind: "runtime_process"; process_occurrence_id: string }
      }
    },
    now: number,
    observe: RuntimeProcessOccurrenceObserver,
  ): Promise<number | undefined> {
    const deliveryOwner = lineage.payload.delivery_owner
    const recheckAt = now + TASK_CONTROL_HEARTBEAT_MS
    const processRecheck = (occurrenceID: string) =>
      observeProcessLiveness(occurrenceID, observe) === "dead_or_reused" ? undefined : recheckAt
    if (hasLiveDetachedDispatchPipeline(lineage.artifactID)) {
      return recheckAt
    }
    if (SessionPromptState.hasGeneration(lineage.payload.child_session_id)) {
      return recheckAt
    }
    const acceptedAdmission = currentControlLease("dispatch_admission", lineage.artifactID)
    if (acceptedAdmission) {
      const owner = acceptedAdmission.owner_occurrence_id
      if (owner === ownerOccurrenceID()) return undefined
      return processRecheck(owner)
    }
    const owner = deliveryOwner.process_occurrence_id
    // This process claimed it and neither registry holds it: the work is gone,
    // and our own memory is the authority on that.
    if (owner === ownerOccurrenceID()) return undefined
    return processRecheck(owner)
  }

  async function reconcileSettledDispatchLifecycle(input: { taskID: string; sessionID: string; dispatchID: string }) {
    const candidate = Database.use((db) => readSettledTaskWorkerLifecycleInTransaction(db, input))
    if (!candidate) return
    await publishSettledSessionTerminalStatusInCurrentProject({
      session: candidate.session,
      taskID: candidate.taskID,
      inputMessageID: candidate.inputMessageID,
      status: candidate.status,
    })
    SessionPromptOwner.releaseDeadSettledExecution({
      sessionID: candidate.session.id,
      expectedInputMessageID: candidate.inputMessageID,
    })
  }

  async function recordAbandonedDispatchSettlement(input: {
    taskID: string
    lineage: { artifactID: string; dispatchID: string; payload: { child_session_id: string; target_agent_id: string } }
  }): Promise<DispatchSettlementRow> {
    const childSessionID = input.lineage.payload.child_session_id
    const descriptor = WorkerTurnDescriptor.findForDispatch({
      sessionID: childSessionID,
      dispatchID: input.lineage.dispatchID,
    })
    const ancestry = sessionLineageIdentity(childSessionID)
    const root = taskSession(input.taskID)
    if (
      !descriptor ||
      descriptor.payload.lifecycle.taskID !== input.taskID ||
      descriptor.payload.identity.agentID !== input.lineage.payload.target_agent_id ||
      ancestry?.projectID !== Instance.project.id ||
      !root ||
      !ancestry.sessionIDs.includes(root)
    ) {
      throw new Error(
        `Abandoned dispatch ${input.lineage.dispatchID} requires its accepted worker in Task ${input.taskID}`,
      )
    }
    // A peer can own a later turn in this same Session. Settle only replies to this dispatch.
    const ids = SessionPromptOwner.unfinishedAssistantMessageIDs(
      childSessionID,
      descriptor.payload.messageAuthority.user_message_id,
    )
    if (ids.length) {
      const completedAt = Date.now()
      await sessionExecution.get().terminalize(
        childSessionID,
        undefined,
        ids.map((messageID) => ({ messageID, completedAt })),
      )
    }
    SessionPromptOwner.releaseDeadSettledExecution({
      sessionID: childSessionID,
      expectedInputMessageID: descriptor.payload.messageAuthority.user_message_id,
    })
    const reason =
      `Worker Session ${childSessionID} for dispatch ${input.lineage.dispatchID} lost its delivery owner ` +
      `before any terminal lifecycle was recorded`
    const infrastructureFactID = recordTaskInfrastructureError({
      // Deterministic in the dispatch it recovers: a crash between this
      // settlement and its ingress replays to the same artifact, which the
      // ingress source index then dedupes. A fresh id each time would mint a
      // second wake carrying a second full retry budget.
      id: Identifier.deterministic("artifact", `abandoned-dispatch-v1\0${input.taskID}\0${input.lineage.dispatchID}`),
      taskID: input.taskID,
      component: "dispatch-agent",
      operation: "recover-abandoned-dispatch",
      reason,
      errorName: "AbandonedDispatchError",
      sessionID: childSessionID,
      context: { target: input.lineage.payload.target_agent_id, dispatchID: input.lineage.dispatchID },
      now: Date.now(),
    })
    const outcome = DispatchOutcome.infrastructureFailure({
      operation: "recover-abandoned-dispatch",
      message: reason,
      errorName: "AbandonedDispatchError",
      sessionID: childSessionID,
      workerTurn: WorkerTurnDescriptor.settlementEvidence(descriptor),
      recoveryAuthority: resolveDispatchOccurrenceAuthority({
        taskID: input.taskID,
        dispatchID: input.lineage.dispatchID,
      }),
      infrastructureError: exactEngineArtifactLocator({
        taskID: input.taskID,
        artifactID: infrastructureFactID,
      }),
    })
    if (outcome.kind !== "infrastructure_failure") {
      throw new Error("Abandoned dispatch recovery constructed a non-infrastructure outcome")
    }
    const settlement = settleDispatchOrReturnExisting({
      taskID: input.taskID,
      dispatchID: input.lineage.dispatchID,
      outcome,
    })
    await reconcileSettledDispatchLifecycle({
      taskID: input.taskID,
      sessionID: childSessionID,
      dispatchID: input.lineage.dispatchID,
    })
    return settlement
  }

  /** Record the interruption of one abandoned worker as its durable outcome and
   * hand it back to the Orchestrator as an ordinary accepted ingress. */
  async function settleAbandonedDispatch(input: {
    taskID: string
    lineage: {
      artifactID: string
      dispatchID: string
      payload: {
        child_session_id: string
        target_agent_id: string
        delivery_owner: { kind: "runtime_process"; process_occurrence_id: string }
      }
    }
  }): Promise<boolean> {
    await recordAbandonedDispatchSettlement(input)
    return (await recoverSettledUndeliveredDispatch(input)) > 0
  }

  return reconcileAbandonedDispatches
}
