import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"

export function resolveGenomeProjectID(directory?: string): string | null {
  const active = ProjectInstanceContext.tryUse()
  if (!directory) return active?.project.id ?? null
  if (active && (Project.samePath(active.directory, directory) || Project.samePath(active.project.worktree, directory)))
    return active.project.id
  return Project.findByRegisteredDirectory(directory)?.project.id ?? null
}
