import { missionExecution } from "@/application/execution"
import { latestTaskIngressInTransaction } from "@/engine/task-stop-fence"
import { Database, sql } from "@/storage/db"
import { sleepAbortable } from "@/util/abort"
import type { CapsuleRevision } from "./eval-bank"
import type { FrozenPlan } from "./evaluation-plan"
import { RsiDomainError } from "./types"

type Execution = NonNullable<CapsuleRevision["execution"]>
export interface Coordination {
  sessionID: string
  taskIDs: string[]
  receiptID: string
  accepted: boolean
  taskSettlement?: TaskSettlement
}

type TaskSettlement = {
  ingressID: string
  executionEpoch: number
  dispositionID: string
  disposition: import("@/engine/task-root-ingress-disposition").TaskRootIngressDispositionPayload["disposition"] | "budget_suppressed"
  assistantMessageID: string | null
}

// Called only after the engine has established quiescence in this snapshot.
// An administrative closure has a release proof but no idle event. A budget
// suppression can settle a previously released ingress with a different proof.
export function settledReplayTask(db: Database.TxOrDb, taskID: string): Coordination | undefined {
  const latest = latestTaskIngressInTransaction(db, taskID)
  if (!latest) return
  const row = db.get<TaskSettlement & { sessionID: string; receiptID: string }>(sql`
    SELECT i.id ingressID,i.execution_epoch executionEpoch,d.id dispositionID,
      json_extract(d.payload,'$.disposition') disposition,
      a.id assistantMessageID,
      coalesce(e.id,d.id) receiptID,coalesce(a.session_id,t.session_id) sessionID
    FROM engine_task_root_ingress i JOIN engine_task t ON t.id=i.task_id
    LEFT JOIN protocol_event e ON e.type='task.settled' AND json_extract(e.payload,'$.ingressID')=i.id
      AND e.aggregate_type='task' AND e.aggregate_id=t.id
    JOIN engine_artifact d ON d.task_id=t.id AND json_extract(d.payload,'$.execution_epoch')=i.execution_epoch
      AND (d.id=json_extract(e.payload,'$.dispositionID') OR
        (e.id IS NULL AND d.kind='task_root_ingress_disposition' AND json_extract(d.payload,'$.ingress_id')=i.id))
    LEFT JOIN message a ON a.id=json_extract(e.payload,'$.assistantMessageID') AND json_extract(a.data,'$.role')='assistant'
    WHERE i.id=${latest.id} AND (e.id IS NOT NULL OR json_extract(d.payload,'$.disposition')!='resolved')
    ORDER BY e.seq DESC LIMIT 1`)
  if (!row) return
  const { sessionID, receiptID, ...taskSettlement } = row
  return {
    taskIDs: [taskID], sessionID, receiptID, taskSettlement,
    accepted: taskSettlement.disposition === "resolved" && !!taskSettlement.assistantMessageID,
  }
}

export function taskReplayInterruption(disposition: TaskSettlement["disposition"]) {
  switch (disposition) {
    case "operator_abandoned":
    case "terminal_inapplicable":
      return { result: "cancelled", reason: disposition } as const
    case "resolved":
      return { result: "infra", reason: "task_delivery_unavailable" } as const
    case "budget_suppressed":
    case "input_rejected":
    case "exhausted":
      return { result: "infra", reason: disposition } as const
  }
}

export async function coordinate(
  execution: Execution,
  request: string,
  plan: FrozenPlan,
  signal: AbortSignal,
): Promise<Coordination> {
  signal.throwIfAborted()
  const { Provider } = await import("@/provider/provider")
  async function validateModel() {
    signal.throwIfAborted()
    const selected = await Provider.getModel(plan.modelProviderID, plan.modelID)
    signal.throwIfAborted()
    if (selected.api.id !== plan.apiModelID) throw new RsiDomainError("genome_conflict")
  }
  const model = plan.modelProviderID + "/" + plan.modelID
  const requestID = crypto.randomUUID()
  const reason = "Evaluation was interrupted"
  if (execution.kind === "task") {
    const { EngineService } = await import("@/task-api")
    const { taskWorkInTransaction } = await import("@/engine/task-observation")
    await validateModel()
    const taskID = await EngineService.createTask(
      {
        requestID,
        model,
        request,
        title: execution.title,
        productPillar: execution.productPillar,
        promptProfile: execution.promptProfile,
        expectedPackageDigest: execution.packageDigest,
      },
      { actor: "user" },
    )
    try {
      while (true) {
        signal.throwIfAborted()
        const receipt = Database.readSnapshot((db) => {
          if (taskWorkInTransaction(db, taskID) === "settled") return settledReplayTask(db, taskID)
        })
        if (receipt) return receipt
        await sleepAbortable(1000, signal)
      }
    } catch (error) {
      await EngineService.cancelTask(taskID, {
        origin: { actor: "user", source: "task.cancel", surface: "api", requestID, reason },
      })
      throw error
    }
  }
  const [
    { createMissionDraft },
    { missionRecord },
    { closeMissionExecutionOperation },
    { SessionStatus },
  ] = await Promise.all([
    import("@/mission/session"),
    import("@/mission/projection"),
    import("@/mission/execution-closure"),
    import("@/session/status"),
  ])
  signal.throwIfAborted()
  const mission = await createMissionDraft({
    requestID,
    request,
    title: execution.title,
    productPillar: execution.productPillar,
    expertSquadIDs: execution.expertSquadIDs,
    resolveExpertSquadIDs: async () => execution.expertSquadIDs,
  })
  try {
    signal.throwIfAborted()
    await missionExecution.get().dispatch(mission, requestID, model, validateModel, () => {
      throw new RsiDomainError("workspace_unreproducible")
    })
    while (true) {
      signal.throwIfAborted()
      if (!SessionStatus.isActive(mission.id)) {
        const record = missionRecord(mission)
        if (record.outcome && record.taskStats.running === 0)
          return {
            sessionID: mission.id,
            taskIDs: record.tasks.map((t) => t.id),
            receiptID: record.outcome.toolPartID,
            accepted: record.outcome.kind === "accepted",
          }
      }
      await sleepAbortable(1000, signal)
    }
  } catch (error) {
    await closeMissionExecutionOperation({
      sessionID: mission.id,
      missionID: mission.missionID,
      source: "mission.abort",
      requestID,
      provenance: { kind: "request", surface: "api", reason },
    })
    throw error
  }
}
