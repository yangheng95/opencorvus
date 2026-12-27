import path from "node:path"
import { samePath } from "@/project/project-identity"
import { ProjectRuntimePaths } from "@/project/runtime-paths"

function requireBrowserEvidenceIdentity(input: {
  projectRoot?: string
  jobID?: string
  taskID: string
  targetID: string
}): void {
  const missing = [
    "projectRoot" in input && !input.projectRoot?.trim() ? "projectRoot" : undefined,
    "jobID" in input && !input.jobID?.trim() ? "jobID" : undefined,
    input.taskID.trim() ? undefined : "taskID",
    input.targetID.trim() ? undefined : "targetID",
  ].filter((item): item is string => Boolean(item))
  if (missing.length > 0) {
    throw new Error(`Browser preview evidence runner requires non-empty ${missing.join(", ")}.`)
  }
}

function requireBrowserPreviewPreparationRoot(input: {
  projectRoot: string
  taskID: string
  outDir: string
  prefix: ".browser-preview-verification-preparing-"
}): string {
  const taskRoot = path.resolve(ProjectRuntimePaths.taskRoot(input.projectRoot, input.taskID))
  const actual = path.resolve(input.outDir)
  if (!samePath(path.dirname(actual), taskRoot) || !path.basename(actual).startsWith(input.prefix)) {
    throw new Error(`Browser preview outDir must be a task runtime preparation directory under: ${taskRoot}`)
  }
  return actual
}

export { requireBrowserEvidenceIdentity, requireBrowserPreviewPreparationRoot }

export function requireRegionJobRoot(input: {
  projectRoot: string
  taskID: string
  jobID: string
  outDir: string
}): string {
  const root = ProjectRuntimePaths.browserPreviewJobRoot(input.projectRoot, input.taskID, input.jobID)
  if (!samePath(path.resolve(input.outDir), path.resolve(root)))
    throw new Error(`Browser preview region output must match job root: ${root}`)
  return root
}
