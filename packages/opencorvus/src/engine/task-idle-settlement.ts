import { enqueueTaskNotice } from "@/channel/ingress/outbound"
import { Bus } from "@/bus"
import { enqueueSchedulerMessageInTransaction } from "@/protocol/delivery"
import { signalSchedulerMessageDrain } from "@/protocol/scheduler-drain-signal"
import { runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { MessageTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { TaskCreatorMetadata } from "@/task-api/task-creator"
import { Log } from "@/util/log"
import { EngineTaskTable } from "./engine.sql"
import { Event } from "./model"
import { Ownership } from "./ownership"
import { EngineProtocol } from "./protocol"
import { interactionRowsInTransaction, projectInteractionRowInTransaction, taskDeletedInTransaction } from "./store"
import { taskWorkInTransaction } from "./task-observation"

const log = Log.create({ service: "engine.task-idle-settlement" })

function taskHasPendingInteractionsInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  return interactionRowsInTransaction(db, { taskIDs: [taskID] })
    .some((row) => projectInteractionRowInTransaction(db, row).status === "pending")
}

/**
 * Emit `task.settled`, release managed worktree ownership, and notify any
 * owning Mission scheduler when a Task has no remaining unsettled work or
 * pending operator interactions.
 *
 * Shared by both normal ingress reconciliation (`task-root-ingress-delivery`)
 * and immediate orchestrator failure exhaustion (`orchestrator/agent`) so no
 * absorbing disposition can leave a parent Mission permanently parked.
 */
export function settleIdleTaskInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    ingressID: string
    dispositionID: string
    assistantMessageID?: string
    assistantSessionID?: string
    now: number
  },
): void {
  if (taskDeletedInTransaction(db, input.taskID)) return
  if (taskWorkInTransaction(db, input.taskID) !== "settled") return
  if (taskHasPendingInteractionsInTransaction(db, input.taskID)) return
  const taskRow = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, input.taskID)).get()
  if (!taskRow) return
  const assistantSessionID =
    input.assistantSessionID ??
    (input.assistantMessageID
      ? db
          .select({ sessionID: MessageTable.session_id })
          .from(MessageTable)
          .where(eq(MessageTable.id, input.assistantMessageID))
          .get()?.sessionID
      : undefined)
  const summary = `Task ${input.taskID} settled ingress ${input.ingressID}`
  const settledEvent = EngineProtocol.emitInTransaction(
    Event.TaskSettled,
    {
      taskID: input.taskID,
      ingressID: input.ingressID,
      dispositionID: input.dispositionID,
      ...(input.assistantMessageID ? { assistantMessageID: input.assistantMessageID } : {}),
      ...(assistantSessionID ? { assistantSessionID } : {}),
      summary,
    },
    { source: "task-control", emittedAt: input.now },
  )
  enqueueTaskNotice(db,input.taskID,input.ingressID,input.dispositionID,`Task update: ${summary}`)
  Bus.publishOwnedInTransaction(Event.TaskSettled, {
    taskID: input.taskID,
    ingressID: input.ingressID,
    dispositionID: input.dispositionID,
    ...(input.assistantMessageID ? { assistantMessageID: input.assistantMessageID } : {}),
    ...(assistantSessionID ? { assistantSessionID } : {}),
    summary,
  })
  const parsedCreator = TaskCreatorMetadata.safeParse(taskRow.metadata)
  const project = Project.get(taskRow.project_id)
  const release = project && Ownership.Worktree.captureTaskRelease({
    taskID: input.taskID, projectID: project.id, primaryWorktreeDir: project.worktree,
  })
  Database.effect(() => {
    if (!release) {
      log.error("missing project for settled Task ownership release", { taskID: input.taskID })
      return
    }
    return runOutsideInstanceContext(release).catch((error) => {
      log.error("failed to release managed worktree task owners on idle settlement", {
        taskID: input.taskID,
        error,
      })
    })
  })
  if (!parsedCreator.success || parsedCreator.data.actor !== "mission") return
  const creator = parsedCreator.data
  if (!taskRow.session_id) throw new Error(`Mission-owned Task ${input.taskID} has no root Session.`)
  enqueueSchedulerMessageInTransaction(db, {
    invocationID: `task-settled:${input.ingressID}`,
    kind: "notification",
    source: {
      kind: "task_scheduler",
      project_id: taskRow.project_id,
      task_id: taskRow.id,
      root_session_id: taskRow.session_id,
    },
    target: {
      kind: "mission_scheduler",
      project_id: taskRow.project_id,
      mission_id: creator.mission.id,
      session_id: creator.mission.session_id,
    },
    subject: `Task ${taskRow.id} settled`,
    sourceSettlementEventID: settledEvent.id,
    correlationID: settledEvent.id,
    threadID: `task:${taskRow.id}:settlement`,
    now: input.now,
  })
  Database.effect(() => signalSchedulerMessageDrain())
}
