import { Identifier } from "@/id/id"
import { Message } from "@/session/message"
import { MessageTable, ToolPartRequestTable } from "@/session/session.sql"
import { Database, eq, inArray } from "@/storage/db"
import { Log } from "@/util/log"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { taskStopCoversIngress } from "./task-stop-fence"
import { activeControlLeaseInTransaction, releaseControlLeaseInTransaction } from "./control-lease"
import { settleIdleTaskInTransaction } from "./task-idle-settlement"
import { taskRootIngressFactsInTransaction } from "./task-root-fact-store"
import type { TaskLifecycleFact, TaskRootIngressProjection } from "./task-root-ingress-reducer"
import { reduceTaskRootIngressFacts } from "./task-root-ingress-reducer"
import { recordTaskInfrastructureError, recordTaskInfrastructureErrorInTransaction } from "./persist"
import { orchestratorControlOccurrenceIdentity } from "./control-message-identity"
import { recordTaskRootIngressDispositionInTransaction, type TaskRootDecisionOccurrence } from "./task-root-ingress-disposition"
import { readTaskRootIngressEvidence } from "./task-ingress-evidence"

export const log = Log.create({ service: "engine.task-root-fact-control" })

let operatorGateWriterForTest: ((input: Parameters<typeof recordTaskInfrastructureError>[0]) => void) | undefined

/**
 * Make a settled rest state visible.
 *
 * `host_fault` and `exhausted` are legal places for one ingress to stop, and
 * neither can be left by a timer or a fact append. Both release the Task's
 * FIFO, so the Task keeps making progress and this artifact is the only trace
 * the abandoned ingress leaves — an unsurfaced settlement is indistinguishable
 * from silently dropping the input. One deterministic artifact per
 * (ingress, state, reason) stays idempotent across the heartbeat's repeated
 * observations.
 */
export function surfaceOperatorGatedTaskRootIngress(input: {
  taskID: string
  ingressID: string
  projection: TaskRootIngressProjection
  now: number
}): boolean {
  try {
    if (input.projection.state !== "host_fault" && input.projection.state !== "exhausted") return false
    recordAbsorbingTaskRootIngressDisposition({
      taskID: input.taskID,
      ingressID: input.ingressID,
      expected: input.projection,
      now: input.now,
    })
    return true
  } catch (error) {
    // Surfacing is an observability obligation, not a scheduling one. Losing
    // it must not convert a resting Task into a faulting one.
    log.error("Could not surface an operator-gated Task-root ingress", {
      taskID: input.taskID,
      ingressID: input.ingressID,
      error,
    })
    return false
  }
}

function taskRootIngressOperatorGateID(ingressID: string, state: string, reason: string): string {
  return Identifier.deterministic("artifact", `task-control-operator-gate-v2\0${ingressID}\0${state}\0${reason}`)
}

/** Persist only reducer verdicts whose named evidence can never be undone. */
function exactTaskRootDecisionOccurrenceInTransaction(
  db: Database.TxOrDb,
  input: { ingressID: string; decisionIDs: readonly string[] },
): TaskRootDecisionOccurrence {
  let assistantMessageID: string
  if (input.decisionIDs.length === 1 && input.decisionIDs[0]!.startsWith("msg_")) {
    assistantMessageID = input.decisionIDs[0]!
  } else {
    const requests = db
      .select({ id: ToolPartRequestTable.id, assistantMessageID: ToolPartRequestTable.message_id })
      .from(ToolPartRequestTable)
      .where(inArray(ToolPartRequestTable.id, [...input.decisionIDs]))
      .all()
    if (
      requests.length !== input.decisionIDs.length ||
      new Set(requests.map((row) => row.assistantMessageID)).size !== 1
    ) {
      throw new Error(`Task-root ingress ${input.ingressID} decisions do not share one exact assistant occurrence`)
    }
    assistantMessageID = requests[0]!.assistantMessageID
  }
  const assistantRow = db
    .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
    .from(MessageTable)
    .where(eq(MessageTable.id, assistantMessageID))
    .get()
  if (!assistantRow) throw new Error(`Task-root ingress ${input.ingressID} decision assistant is missing`)
  const assistant = Message.Assistant.parse({
    ...assistantRow.data,
    id: assistantRow.id,
    sessionID: assistantRow.sessionID,
  })
  if (assistant.author !== "orchestrator" || !assistant.activationID) {
    throw new Error(`Task-root ingress ${input.ingressID} decision assistant has no Orchestrator activation authority`)
  }
  const controlRow = db
    .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
    .from(MessageTable)
    .where(eq(MessageTable.id, assistant.parentID))
    .get()
  if (!controlRow || controlRow.sessionID !== assistant.sessionID) {
    throw new Error(`Task-root ingress ${input.ingressID} decision control Message is missing or outside its Session`)
  }
  const control = Message.User.parse({ ...controlRow.data, id: controlRow.id, sessionID: controlRow.sessionID })
  const lineage = control.extra?.orchestrator_control_ingress as
    | { ingress_id?: unknown; predecessor_id?: unknown }
    | undefined
  if (
    control.author !== "orchestrator" ||
    control.agent !== "orchestrator" ||
    lineage?.ingress_id !== input.ingressID ||
    typeof lineage.predecessor_id !== "string" ||
    orchestratorControlOccurrenceIdentity(input.ingressID, lineage.predecessor_id).messageID !== control.id
  ) {
    throw new Error(`Task-root ingress ${input.ingressID} decision control lineage is invalid`)
  }
  return {
    assistant_message_id: assistant.id,
    control_message_id: control.id,
    predecessor_id: lineage.predecessor_id,
    activation_id: assistant.activationID,
  }
}

export function taskRootLifecycleDispositionEvidence(input: {
  lifecycle: readonly TaskLifecycleFact[]
  boundary: "deleted" | "stopped"
  executionEpoch: number
  sequence: number
  timeAccepted: number
}): TaskLifecycleFact | undefined {
  return input.lifecycle
    .filter((fact) => {
      if (input.boundary === "deleted") return fact.kind === "deleted" && fact.time >= input.timeAccepted
      return (
        fact.kind === "stop_settled" &&
        taskStopCoversIngress(fact, { executionEpoch: input.executionEpoch, sequence: input.sequence })
      )
    })
    .toSorted((left, right) => left.sequence - right.sequence || compareCanonicalStrings(left.id, right.id))[0]
}

export function recordAbsorbingTaskRootIngressDisposition(input: {
  taskID: string
  ingressID: string
  expected: Extract<
    TaskRootIngressProjection,
    { state: "resolved" | "terminal_inapplicable" | "exhausted" | "host_fault" | "input_rejected" }
  >
  now: number
}): void {
  Database.immediateTransaction((db) => {
    const facts = taskRootIngressFactsInTransaction(db, input.ingressID, readTaskRootIngressEvidence)
    const current = reduceTaskRootIngressFacts(facts, input.now)
    if (current.state !== input.expected.state) {
      throw new Error(
        `Task-root ingress ${input.ingressID} disposition raced from ${input.expected.state} to ${current.state}`,
      )
    }
    let evidenceIDs: string[]
    let decisionOccurrence: TaskRootDecisionOccurrence | undefined
    if (current.state === "resolved") {
      evidenceIDs = [...current.decisionIDs]
      decisionOccurrence = exactTaskRootDecisionOccurrenceInTransaction(db, {
        ingressID: input.ingressID,
        decisionIDs: evidenceIDs,
      })
    } else if (current.state === "input_rejected") {
      evidenceIDs = [...current.evidenceIDs]
    } else if (current.state === "exhausted" && facts.exhaustedDisposition?.evidenceIDs.length) {
      // Reuse committed terminal exhaustion evidence (e.g., runtime_error receipts)
      // instead of synthesizing a second gate ID with a different hash.
      evidenceIDs = [...facts.exhaustedDisposition.evidenceIDs]
    } else if (current.state === "exhausted" || current.state === "host_fault") {
      const gateID = taskRootIngressOperatorGateID(input.ingressID, current.state, current.reason)
      const exit =
        current.state === "host_fault"
          ? `Exit: later ingresses continue only after this abandonment receipt commits; repair the Host invariant ` +
            `it names, then send a new operator message to redo this work.`
          : `Exit: later ingresses continue past it; send a new operator message to redo the abandoned work.`
      const gateInput = {
        id: gateID,
        taskID: input.taskID,
        component: "task-control",
        operation: "surface-operator-gated-ingress",
        reason:
          `Task-root ingress ${input.ingressID} rests in ${current.state} (${current.reason}); ` +
          `automatic scheduling cannot resume it. ${exit}`,
        context: { ingressID: input.ingressID, state: current.state, gateReason: current.reason },
        now: input.now,
      }
      operatorGateWriterForTest?.(gateInput)
      recordTaskInfrastructureErrorInTransaction(db, gateInput)
      evidenceIDs = [gateID]
    } else {
      const lifecycle = taskRootLifecycleDispositionEvidence({
        lifecycle: facts.lifecycle,
        boundary: current.boundary,
        executionEpoch: facts.ingress.executionEpoch,
        sequence: facts.ingress.sequence,
        timeAccepted: facts.ingress.timeAccepted,
      })
      if (!lifecycle) {
        throw new Error(
          `Task-root ingress ${input.ingressID} has no exact ${current.boundary} lifecycle disposition evidence`,
        )
      }
      evidenceIDs = [lifecycle.id]
    }
    const common = {
      taskID: input.taskID,
      ingressID: input.ingressID,
      executionEpoch: facts.ingress.executionEpoch,
      evidenceIDs,
      now: input.now,
    }
    const disposition =
      current.state === "resolved"
        ? recordTaskRootIngressDispositionInTransaction(db, {
            ...common,
            disposition: "resolved",
            decisionOccurrence: decisionOccurrence!,
          })
        : recordTaskRootIngressDispositionInTransaction(db, {
            ...common,
            disposition: current.state === "host_fault" ? "operator_abandoned" : current.state,
          })
    // Settlement state and physical lease handback commit as one fact so a
    // settled Task-root ingress never retains an unexpired physical grant.
    const activeLease = activeControlLeaseInTransaction(db, "task_root_ingress", input.ingressID, input.now)
    if (activeLease) {
      const releaseNow = Math.max(input.now, activeLease.lease.time_activated)
      if (releaseNow < activeLease.lease.expires_at) {
        releaseControlLeaseInTransaction(db, {
          target: "task_root_ingress",
          targetID: input.ingressID,
          leaseID: activeLease.lease.id,
          ownerOccurrenceID: activeLease.lease.owner_occurrence_id,
          now: releaseNow,
        })
      }
    }
    // A stale scan can reach this write after another runtime has already
    // released the ingress. Only that first write owns the idle transition.
    if (disposition.created && current.state !== "terminal_inapplicable") {
      settleIdleTaskInTransaction(db, {
        taskID: input.taskID,
        ingressID: input.ingressID,
        dispositionID: disposition.id,
        assistantMessageID: decisionOccurrence?.assistant_message_id,
        now: input.now,
      })
    }
  })
}

/**
 * Name a lifecycle boundary this runtime cannot converge.
 *
 * `cancelling` is non-absorbing by design: an owner is expected to finish it.
 * When no converger is wired for the boundary, the periodic wake degenerates
 * into a silent poll — progress-free, log-free, invisible. The deterministic
 * artifact turns that into a durable operator-visible fact; repeated
 * observation reuses it.
 */
export function surfaceUnconvergedTaskBoundary(input: {
  taskID: string
  epoch: number
  status: "cancelling"
  now: number
}): void {
  try {
    recordTaskInfrastructureError({
      id: Identifier.deterministic(
        "artifact",
        `task-control-unconverged-boundary-v1\0${input.taskID}\0${input.epoch}\0${input.status}`,
      ),
      taskID: input.taskID,
      component: "task-control",
      operation: "surface-unconverged-boundary",
      reason:
        `Task epoch ${input.epoch} rests in ${input.status} with no converger available in this runtime; ` +
        `the control plane re-checks periodically but cannot finish the boundary itself. ` +
        `Exit: complete the cancellation from the Task API, ` +
        `or retry the Task to supersede this epoch.`,
      context: { epoch: input.epoch, status: input.status },
      now: input.now,
    })
  } catch (error) {
    log.error("Could not surface an unconverged Task boundary", {
      taskID: input.taskID,
      status: input.status,
      error,
    })
  }
}

export function replaceOperatorGateWriter(writer: (input: Parameters<typeof recordTaskInfrastructureError>[0]) => void): Disposable {
  const prior = operatorGateWriterForTest
  operatorGateWriterForTest = writer
  return {
    [Symbol.dispose]() {
      operatorGateWriterForTest = prior
    },
  }
}
