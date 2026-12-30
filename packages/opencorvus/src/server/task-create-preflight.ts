import { NamedError } from "@opencorvus-ai/util/error"
import { Project } from "../project/project"
import { assertDirectoryIntegrity } from "../project/project-identity"
import { findByRegisteredDirectory, findByRegisteredSandbox } from "../project/project-registry"
import {
  hasProjectOwnedPromptControllersForDirectory,
  ownedPromptControllersError,
  retireProjectIdleStandbyPromptControllersForDirectory,
} from "@/engine/runtime"
import z from "zod"
import { mkdir } from "node:fs/promises"
import { Worktree } from "@/worktree"
import { Filesystem } from "@/util/filesystem"
import { PublicCreateTaskInput } from "@/engine/model"
import { validateJsonRequestBody } from "./validator"

export const InvalidInitGitParameterError = NamedError.create(
  "InvalidInitGitParameterError",
  z.object({
    value: z.string(),
    message: z.string(),
  }),
)

/** Conflict error names that `prepareTaskCreateDirectory` can raise before Task creation. */
export const TASK_CREATE_DIRECTORY_CONFLICT_ERRORS = ["OwnedPromptControllersError"] as const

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
  const directory = Filesystem.resolveAbsolute(input.directory)
  // Resolve durable registered directory/sandbox ownership BEFORE any mkdir or
  // git init so a vanished registered worktree never materializes a rogue
  // nested `.git` on disk before failing directory integrity / conflict checks.
  const registeredSandbox = findByRegisteredSandbox(directory)
  if (registeredSandbox) {
    await assertDirectoryIntegrity(directory)
    if (Project.isGitRepo(directory)) return
    throw new Worktree.NotGitError({
      message: `Registered worktree directory is not a Git repository (${directory}).`,
    })
  }
  if (findByRegisteredDirectory(directory)) {
    await assertDirectoryIntegrity(directory)
  }
  if (Project.isGitRepo(directory)) return
  if (!input.initGit) {
    throw new Worktree.NotGitError({
      message: `Directory is not a Git repository (${directory}). Initialize Git for this project or select a Git repository before creating a task.`,
    })
  }
  await retireProjectIdleStandbyPromptControllersForDirectory(directory)
  if (hasProjectOwnedPromptControllersForDirectory(directory)) {
    throw ownedPromptControllersError("Git initialization")
  }
  await mkdir(directory, { recursive: true })
  await Project.initGit(directory)
}

export async function validateTaskCreateBodyBeforeDirectoryPrepare(request: Request) {
  return await validateJsonRequestBody(request.clone(), PublicCreateTaskInput)
}
