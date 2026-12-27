import { NamedError } from "@opencorvus-ai/util/error"
import { Project } from "../project/project"
import {
  hasProjectOwnedPromptControllersForDirectory,
  ownedPromptControllersError,
  retireProjectIdleStandbyPromptControllersForDirectory,
} from "@/engine/runtime"
import z from "zod"
import { mkdir } from "node:fs/promises"
import { Worktree } from "@/worktree"
import { PublicCreateTaskInput } from "@/engine/model"
import { validateJsonRequestBody } from "./validator"

export const InvalidInitGitParameterError = NamedError.create(
  "InvalidInitGitParameterError",
  z.object({
    value: z.string(),
    message: z.string(),
  }),
)

export function isTaskCreateRequest(routePath: string, method: string) {
  return method.toUpperCase() === "POST" && routePath === "/task"
}

export function parseTaskCreateInitGit(value: string | undefined) {
  if (value === undefined) return true
  if (value === "true") return true
  if (value === "false") return false
  throw new InvalidInitGitParameterError({
    value,
    message: `Invalid init-git query parameter "${value}". Use "true" or "false".`,
  })
}

export async function prepareTaskCreateDirectory(input: { directory: string; initGit: boolean }) {
  if (Project.isGitRepo(input.directory)) return
  if (!input.initGit) {
    throw new Worktree.NotGitError({
      message: `Directory is not a Git repository (${input.directory}). Initialize Git for this project or select a Git repository before creating a task.`,
    })
  }
  await retireProjectIdleStandbyPromptControllersForDirectory(input.directory)
  if (hasProjectOwnedPromptControllersForDirectory(input.directory)) {
    throw ownedPromptControllersError("Git initialization")
  }
  await mkdir(input.directory, { recursive: true })
  await Project.initGit(input.directory)
}

export async function validateTaskCreateBodyBeforeDirectoryPrepare(request: Request) {
  return await validateJsonRequestBody(request.clone(), PublicCreateTaskInput)
}
