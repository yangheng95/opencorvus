import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { Database } from "@/storage/db"
import { WorkspaceTable } from "./workspace.sql"

export const WorkspaceLifecycleIdentityConflictError = NamedError.create(
  "WorkspaceLifecycleIdentityConflictError",
  z.object({ workspaceID: z.string(), projectID: z.string(), message: z.string() }),
)

export function workspaceWorktreeName(id: string) {
  const bytes = Buffer.from(id, "utf8")
  if (bytes.toString("utf8") !== id) throw new Error("Workspace ID must be well-formed Unicode")
  const prefix = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 16)
    .replace(/-+$/, "")
  return `workspace-${prefix}-${bytes.toString("hex")}`
}

// A branch belongs to a repository, a physical directory to the whole database.
// Resolve aliases inside the writer transaction as well as immediately before teardown.
export function assertWorkspaceOwnership(
  input: { projectID: string; workspaceID?: string; directory: string; branch: string | null },
  db?: Database.TxOrDb,
): void {
  if (!db) return Database.use((tx) => assertWorkspaceOwnership(input, tx))
  const key = ProjectDirectoryAdmission.keySync(input.directory)
  for (const row of db.select().from(WorkspaceTable).all()) {
    const sameID = row.id === input.workspaceID
    const sameProject = row.project_id === input.projectID
    const sameDirectory = ProjectDirectoryAdmission.keySync(row.config.directory) === key
    const sameBranch = sameProject && input.branch !== null && row.branch === input.branch
    if (!sameID && !sameDirectory && !sameBranch) continue
    if (sameID && sameDirectory && sameBranch) continue
    throw new WorkspaceLifecycleIdentityConflictError({
      projectID: input.projectID,
      workspaceID: input.workspaceID ?? row.id,
      message: `Workspace ownership conflict with ${row.id} for ${input.directory} (${input.branch})`,
    })
  }
}
