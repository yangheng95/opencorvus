import path from "node:path"
import type { TaskRow } from "@/engine"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"

export async function assertTaskRootSessionLineage(
  task: Pick<TaskRow, "id" | "session_id" | "project_id">,
): Promise<Session.Info> {
  if (!task.session_id) throw new Error(`Task ${task.id} has no root session`)
  return Session.assertLineageInProject({ sessionID: task.session_id, projectID: task.project_id })
}

/** Recheck after asynchronous preparation while holding the database writer. */
export async function taskOrchestratorSession(task: TaskRow): Promise<Session.Info> {
  const root = await assertTaskRootSessionLineage(task)
  const expectedDirectory = path.resolve(root.directory)
  const expectedNormalized = Filesystem.normalizePath(expectedDirectory)

  const lookup = (db: Database.TxOrDb) => Session.latestOrchestrator(db, root.id)
  const current = Database.use(lookup)
  if (current) {
    const currentNormalized = Filesystem.normalizePath(path.resolve(current.directory))
    if (currentNormalized !== expectedNormalized) {
      throw new Error(
        `Task ${task.id} orchestrator Session ${current.id} directory ${current.directory} does not match Task root directory ${expectedDirectory}`,
      )
    }
    await Session.touch(current.id)
    return current
  }
  return Session.createNext({
    kind: "orchestrator",
    parentID: root.id,
    title: `Agent: ${task.title}`,
    directory: expectedDirectory,
  }, lookup)
}
