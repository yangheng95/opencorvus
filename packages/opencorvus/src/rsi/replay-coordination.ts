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
          const error = db.get<{ disposition: string }>(sql`SELECT json_extract(payload,'$.disposition') disposition
            FROM engine_artifact WHERE task_id=${taskID} AND kind='task_root_ingress_disposition'
            AND json_extract(payload,'$.disposition') IN ('exhausted','operator_abandoned','input_rejected') LIMIT 1`)
          if (error) throw new RsiDomainError("task_execution_failed")
          if (taskWorkInTransaction(db, taskID) !== "settled") return
          return db.get<{ receiptID: string; sessionID: string }>(sql`
            SELECT e.id receiptID,a.session_id sessionID FROM engine_task_root_ingress i
            JOIN protocol_event e ON e.type='task.settled' AND json_extract(e.payload,'$.ingressID')=i.id
            JOIN message a ON a.id=json_extract(e.payload,'$.assistantMessageID')
            WHERE i.task_id=${taskID} ORDER BY i.execution_epoch DESC,i.sequence DESC LIMIT 1`)
        })
        if (receipt) return { ...receipt, taskIDs: [taskID], accepted: true }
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
    { dispatchMissionDraft },
    { missionRecord },
    { closeMissionExecutionOperation },
    { SessionStatus },
  ] = await Promise.all([
    import("@/mission/session"),
    import("@/mission/dispatch"),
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
    await dispatchMissionDraft(mission, requestID, model, validateModel, () => {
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
