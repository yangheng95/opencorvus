import { Session } from "@/session"
import { EngineService } from "@/task-api"
import { Log } from "@/util/log"
import { namedErrorResponse } from "@/server/error"
import { NotFoundError } from "@/storage/db"
import { rightSidebarConversationSelectedTaskID } from "@/chat/session"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"

// A live summarize request joins its harness-created control. The durable
// control and execution lease remain the authority for interrupt admission.
export const compactionRequests = new Map<string, { sessionID: string; controlID?: string }>()

export const log = Log.create({ service: "server" })

export const MissionSessionAuthorityConflict = namedErrorResponse(
  "Mission execution and lifecycle are owned by the canonical Mission API",
  "MissionSessionAuthorityError",
)

export function projectedWorkerPublicPromptRejection(sessionID: string): string | undefined {
  const workerTurn = WorkerTurnDescriptor.latestForSession(sessionID)
  if (!workerTurn) return
  return (
    `Session ${sessionID} is a projected worker for task ${workerTurn.payload.lifecycle.taskID}. ` +
    "Use the task-scoped operator-steer route so guidance remains durable across process restart."
  )
}

export async function validatedRightSidebarConversationTaskID(session: Session.Info): Promise<string | undefined> {
  const taskID = rightSidebarConversationSelectedTaskID(session)
  if (!taskID) return undefined
  let task: Awaited<ReturnType<typeof EngineService.getTask>>
  try {
    task = await EngineService.getTask(taskID)
  } catch (error) {
    if (error instanceof NotFoundError) return undefined
    throw error
  }
  if (task.projectID !== session.projectID || task.directory !== session.directory) {
    throw new NotFoundError({ message: `Task not found: ${taskID}` })
  }
  return taskID
}
