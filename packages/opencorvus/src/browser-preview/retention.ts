import { EngineArtifactTable, EngineTaskTable } from "@/engine/engine.sql"
import { taskRootDirectory } from "@/engine/task-directory"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Database, NotFoundError, and, eq, inArray } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { BROWSER_PREVIEW_EVIDENCE_KIND, BROWSER_PREVIEW_TARGET_KIND } from "./persist.schema"

/** The public preview reader excludes tombstones. Read the retained Task and its exact execution root. */
export function hasRetainedBrowserPreviewEvidence(projectID: string, taskID: string): boolean {
  const task = Database.use(db => db.select({
    id: EngineTaskTable.id, session_id: EngineTaskTable.session_id, project_id: EngineTaskTable.project_id,
  }).from(EngineTaskTable).where(and(eq(EngineTaskTable.id, taskID), eq(EngineTaskTable.project_id, projectID))).get())
  if (!task) throw new NotFoundError({ message: `Task not found in current project: ${taskID}` })
  const artifact = Database.use(db => db.select({ id: EngineArtifactTable.id }).from(EngineArtifactTable).where(and(
    eq(EngineArtifactTable.task_id, taskID),
    inArray(EngineArtifactTable.kind, [BROWSER_PREVIEW_TARGET_KIND, BROWSER_PREVIEW_EVIDENCE_KIND]),
  )).limit(1).get())
  if (artifact) return true
  const directory = ProjectRuntimePaths.taskAbsolute(taskRootDirectory(task), taskID, "browser-preview")
  return Filesystem.stat(directory)?.isDirectory() === true
}
