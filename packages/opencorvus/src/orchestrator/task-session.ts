import type { TaskRow } from "@/engine"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"

export async function assertTaskRootSessionLineage(
  task: Pick<TaskRow, "id" | "session_id" | "project_id">,
): Promise<Session.Info> {
  if (!task.session_id) throw new Error(`Task ${task.id} has no root session`)
  return Session.assertLineageInProject({ sessionID: task.session_id, projectID: task.project_id })
}

/** Recheck after asynchronous preparation while holding the database writer. */
export async function taskOrchestratorSession(task: TaskRow): Promise<Session.Info> {
  const { id: parentID } = await assertTaskRootSessionLineage(task)

  const lookup = (db: Database.TxOrDb) => Session.latestOrchestrator(db, parentID)
  const current = Database.use(lookup)
  if (current) {
    await Session.touch(current.id)
    return current
  }
  return Session.createNext({
    kind: "orchestrator",
    parentID,
    title: `Agent: ${task.title}`,
    directory: Instance.directory,
  }, lookup)
}
