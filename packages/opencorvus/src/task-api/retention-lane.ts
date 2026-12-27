import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"

type TaskRetentionQueueEntry = {
  tail: Promise<unknown>
  archiveTail?: {
    archived: boolean
    promise: Promise<boolean>
  }
}

const taskRetentionQueues = new Map<string, TaskRetentionQueueEntry>()

function taskRetentionLaneKey(projectID: string, taskID: string): string {
  return `${Filesystem.normalizeForCompare(Database.Path())}\0${projectID}\0${taskID}`
}

/**
 * Serialize archive, restore, and delete admission per (database, project, task)
 * so concurrent archive requests coalesce onto one in-flight settlement and a
 * queued restore always linearizes strictly after any earlier archive.
 */
export function enqueueTaskRetention<T>(
  projectID: string,
  taskID: string,
  fn: () => Promise<T>,
  archiveIntent?: boolean,
): Promise<T> {
  const key = taskRetentionLaneKey(projectID, taskID)
  const existing = taskRetentionQueues.get(key)
  if (archiveIntent !== undefined && existing?.archiveTail && existing.archiveTail.archived === archiveIntent) {
    return existing.archiveTail.promise as Promise<T>
  }
  const prior = existing?.tail ?? Promise.resolve()
  const run = prior.then(fn)
  const cleanup = () => {
    if (entry.archiveTail?.promise === (run as unknown as Promise<boolean>)) {
      entry.archiveTail = undefined
    }
    if (entry.tail === settled && taskRetentionQueues.get(key) === entry) {
      taskRetentionQueues.delete(key)
    }
  }
  const settled = run.then(cleanup, cleanup)
  const entry: TaskRetentionQueueEntry = existing ?? { tail: settled }
  entry.tail = settled
  entry.archiveTail =
    archiveIntent === undefined ? undefined : { archived: archiveIntent, promise: run as Promise<boolean> }
  taskRetentionQueues.set(key, entry)
  return run
}
