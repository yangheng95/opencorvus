import z from "zod"
import { Info, NotGitError, CreateFailedError } from "./contracts"
import { Project } from "../project/project"
import { Instance } from "../project/instance"
import { canonicalWorktreeName } from "./names"
import { primaryWorktreeInfo } from "./registry"
import path from "path"
import { worktreesRoot } from "./git-operations"

export const NamedPlan = z
  .object({
    projectID: z.string().min(1),
    projectGeneration: z.string().uuid(),
    primaryDirectory: z.string().min(1),
    primaryBranch: z.string().min(1),
    info: Info,
  })
  .strict()
export type NamedPlan = z.infer<typeof NamedPlan>

/** Resolve the immutable path/ref identity of a caller-named managed tree.
 * This is read-only and must run before a higher-level lifecycle publishes
 * its intent. Creation consumes and revalidates the plan under the Git lease. */
export async function planNamed(name: string): Promise<NamedPlan> {
  if (!Project.isGitRepo(Instance.directory)) {
    throw new NotGitError({ message: "Worktrees are only supported for git projects" })
  }
  const base = canonicalWorktreeName(name)
  if (!base) throw new CreateFailedError({ message: "Managed worktree name must contain at least one letter or number" })
  const primary = await primaryWorktreeInfo()
  const projectOccurrence = Project.occurrence(Instance.project.id)
  if (!projectOccurrence) throw new CreateFailedError({ message: `Project not found: ${Instance.project.id}` })
  return NamedPlan.parse({
    projectID: Instance.project.id,
    projectGeneration: projectOccurrence.generation,
    primaryDirectory: primary.directory,
    primaryBranch: primary.branch,
    info: {
      name: base,
      branch: `opencorvus/${base}`,
      directory: path.join(worktreesRoot(primary.directory), base),
    },
  })
}
