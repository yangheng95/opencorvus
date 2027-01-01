import { currentOpenCorvusVariant } from "../composer-model"
import { appStore } from "../../store/app"
import { projectDirectoryKey } from "../../utils/project-directory"
import {
  apiJson, ApiError, serverSettledRequest, captureApiAuthority, assertApiAuthorityCurrent,
  isApiAuthorityCurrent, type ApiAuthority,
} from "../api"
import {
  TaskCancellationRequestBody, type TaskCancellationRequestBody as TaskCancellationRequestBodyValue,
} from "@opencorvus-ai/transport-protocol"
import { activeDirectory, ownsWorkspaceSelection } from "./scope"
import { admitWorkspaceSelection, applyDirectory, workspaceAdmissionSequence } from "./selection"

interface GlobalComposerProjectAllocation {
  authority: ApiAuthority
  originEpoch: number
  epoch: number
  sequence: number
  phase: "pending" | "fulfilled" | "rejected"
  operation: ComposerProjectOperation
  promise: Promise<GlobalComposerProjectResolution>
}
let globalComposerProjectAllocation: GlobalComposerProjectAllocation | null = null

/**
 * Resolve the canonical Project for durable global Composer input. Empty New
 * Chat remains write-free; a real attachment or Mission submission is the
 * first durable boundary. Concurrent attachment ingresses share one Project.
 */
export type GlobalComposerProjectRequest =
  | { kind: "attachment"; selectionEpoch: number; authority?: ApiAuthority }
  | { kind: "admitted"; selectionEpoch: number; authority?: ApiAuthority }

interface GlobalComposerProjectResolution {
  directory: string
  selectionEpoch: number
}

function assertComposerProjectAllocationCurrent(owner: GlobalComposerProjectAllocation): void {
  assertApiAuthorityCurrent(owner.authority)
  if (
    globalComposerProjectAllocation !== owner ||
    owner.sequence !== workspaceAdmissionSequence ||
    !ownsWorkspaceSelection(owner.epoch)
  )
    throw new DOMException("Global Composer Project allocation superseded", "AbortError")
}

export interface ComposerProjectOperation {
  readonly promise: Promise<GlobalComposerProjectResolution>
  readonly selectionEpoch: () => number
  readonly isCurrent: () => boolean
}

function rejectedComposerProjectOperation(selectionEpoch: number, error: unknown): ComposerProjectOperation {
  return { promise: Promise.reject(error), selectionEpoch: () => selectionEpoch, isCurrent: () => false }
}

export function resolveGlobalComposerProject(request: GlobalComposerProjectRequest): ComposerProjectOperation {
  try {
    const authority = request.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    const existing = globalComposerProjectAllocation
    if (
      existing &&
      isApiAuthorityCurrent(existing.authority) &&
      (existing.epoch === request.selectionEpoch ||
        (request.kind === "attachment" && existing.originEpoch === request.selectionEpoch))
    ) {
      assertComposerProjectAllocationCurrent(existing)
      return existing.operation
    }
    if (!ownsWorkspaceSelection(request.selectionEpoch))
      throw new DOMException("Global Composer Project creation superseded", "AbortError")
    const current = activeDirectory().trim()
    if (current)
      return {
        promise: Promise.resolve({ directory: current, selectionEpoch: request.selectionEpoch }),
        selectionEpoch: () => request.selectionEpoch,
        isCurrent: () => ownsWorkspaceSelection(request.selectionEpoch) && isApiAuthorityCurrent(authority),
      }

    // Install the sole owner synchronously, before admission can migrate its
    // epoch. Inputs share both its pending Promise and accepted identity.
    const owner: GlobalComposerProjectAllocation = {
      authority,
      originEpoch: request.selectionEpoch,
      epoch: request.selectionEpoch,
      sequence: workspaceAdmissionSequence,
      phase: "pending",
      get operation() {
        return operation
      },
      promise: Promise.resolve().then(async () => {
        try {
          assertComposerProjectAllocationCurrent(owner)
          if (request.kind === "attachment") {
            await admitWorkspaceSelection(undefined, {
              requested: (sequence) => {
                owner.sequence = sequence
              },
              committed: (epoch) => {
                owner.epoch = epoch
              },
            })
            assertComposerProjectAllocationCurrent(owner)
          }
          const directory = await createAnonymousProject(authority)
          assertComposerProjectAllocationCurrent(owner)
          const activated = await applyDirectory(directory, {
            openProjectHome: request.kind === "attachment",
            save: false,
            persist: false,
            restoreWorkspace: false,
            selectionEpoch: owner.epoch,
            authority,
          })
          assertComposerProjectAllocationCurrent(owner)
          if (!activated) throw new DOMException("Global Composer Project activation superseded", "AbortError")
          owner.phase = "fulfilled"
          return { directory, selectionEpoch: owner.epoch }
        } catch (error) {
          owner.phase = "rejected"
          throw error
        } finally {
          if (globalComposerProjectAllocation === owner) globalComposerProjectAllocation = null
        }
      }),
    }
    const operation: ComposerProjectOperation = {
      promise: owner.promise,
      selectionEpoch: () => owner.epoch,
      isCurrent: () =>
        isApiAuthorityCurrent(authority) &&
        ownsWorkspaceSelection(owner.epoch) &&
        (owner.phase === "fulfilled" ||
          (owner.phase === "pending" &&
            globalComposerProjectAllocation === owner &&
            owner.sequence === workspaceAdmissionSequence)),
    }
    globalComposerProjectAllocation = owner
    return operation
  } catch (error) {
    return rejectedComposerProjectOperation(request.selectionEpoch, error)
  }
}

export interface GlobalComposerSubmissionContext {
  directory: string
  model: string | undefined
  variant: string | undefined
}

/**
 * Snapshot the directory-free Composer model before Project activation can
 * replace the active frontend projection, then resolve its durable owner.
 */
export async function resolveGlobalComposerSubmissionContext(
  selectionEpoch: number,
  authority = captureApiAuthority(),
): Promise<GlobalComposerSubmissionContext> {
  const model = appStore.composerModel.trim() || undefined
  const variant = currentOpenCorvusVariant()
  const { directory } = await resolveGlobalComposerProject({ kind: "admitted", selectionEpoch, authority }).promise
  assertApiAuthorityCurrent(authority)
  return { directory, model, variant }
}

interface ProjectDeleteResult {
  ok: true
  status: "committed" | "committed_with_residue"
  projectID: string
  directory: string
  deletedTaskCount: number
  residue: Array<{ path: string; message: string }>
}

export type ProjectDeleteOutcome =
  | { status: "deleted"; result: ProjectDeleteResult }
  | { status: "already_absent"; directory: string }

const projectDeletionOperations = new Map<string, { authority: ApiAuthority; promise: Promise<ProjectDeleteOutcome> }>()

export interface ProjectRenameResult {
  id: string
  worktree: string
  name: string
}

export interface AnonymousProjectPromotionResult {
  project: ProjectRenameResult
  sourceDirectory: string
  directory: string
  cleanupPending: boolean
}

export async function promoteAnonymousProject(
  directory: string,
  destinationParent: string,
  name: string,
  authority = captureApiAuthority(),
): Promise<AnonymousProjectPromotionResult> {
  assertApiAuthorityCurrent(authority)
  const source = directory.trim()
  const parent = destinationParent.trim()
  const projectName = name.trim()
  if (!source || !parent || !projectName)
    throw new Error("Anonymous project conversion requires source, parent, and name")
  const query = new URLSearchParams({ directory: source })
  const result: unknown = await apiJson(
    `project/current/promote-anonymous?${query.toString()}`,
    serverSettledRequest({
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ destinationParent: parent, name: projectName }),
    }),
  )
  if (
    !result ||
    typeof result !== "object" ||
    typeof (result as Record<string, unknown>).directory !== "string" ||
    typeof (result as Record<string, unknown>).sourceDirectory !== "string" ||
    typeof (result as Record<string, unknown>).cleanupPending !== "boolean"
  ) {
    throw new Error("POST project/current/promote-anonymous returned an invalid result")
  }
  return result as AnonymousProjectPromotionResult
}

/** Rename one project record without renaming its workspace directory. */
export async function renameProjectRecord(
  directory: string,
  name: string,
  authority = captureApiAuthority(),
): Promise<ProjectRenameResult> {
  assertApiAuthorityCurrent(authority)
  const projectDirectory = directory.trim()
  const projectName = name.trim()
  if (!projectDirectory) throw new Error("renameProjectRecord requires a project directory")
  if (!projectName) throw new Error("renameProjectRecord requires a project name")
  const query = new URLSearchParams({ directory: projectDirectory })
  const result: unknown = await apiJson(`project/current?${query.toString()}`, {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: projectName }),
  })
  if (
    !result ||
    typeof result !== "object" ||
    typeof (result as Record<string, unknown>).id !== "string" ||
    typeof (result as Record<string, unknown>).worktree !== "string" ||
    typeof (result as Record<string, unknown>).name !== "string" ||
    !(result as Record<string, unknown>).name
  ) {
    throw new Error("PATCH project/current returned an invalid ProjectRenameResult")
  }
  return result as ProjectRenameResult
}

/**
 * Delete one project's OpenCorvus-owned state through the canonical backend
 * lifecycle. The workspace source directory is intentionally outside that
 * endpoint's deletion boundary.
 */
export async function deleteProjectState(
  directory: string,
  provenance: TaskCancellationRequestBodyValue,
  authority = captureApiAuthority(),
  options?: { forceDirtyWorktrees?: Record<string, string> },
): Promise<ProjectDeleteOutcome> {
  assertApiAuthorityCurrent(authority)
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error("deleteProjectState requires a project directory")
  const baseBody = TaskCancellationRequestBody.parse(provenance)
  const forceDirtyWorktrees =
    options?.forceDirtyWorktrees && Object.keys(options.forceDirtyWorktrees).length > 0
      ? options.forceDirtyWorktrees
      : undefined
  const body = forceDirtyWorktrees ? { ...baseBody, forceDirtyWorktrees } : baseBody
  const operationKey = projectDirectoryKey(projectDirectory)
  const existing = projectDeletionOperations.get(operationKey)
  if (existing && isApiAuthorityCurrent(existing.authority)) return existing.promise

  const operation = (async (): Promise<ProjectDeleteOutcome> => {
    const query = new URLSearchParams({ directory: projectDirectory })
    let result: unknown
    try {
      result = await apiJson(
        `project/current?${query.toString()}`,
        serverSettledRequest({
          authority,
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      )
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return { status: "already_absent", directory: projectDirectory }
      }
      throw error
    }
    if (
      !result ||
      typeof result !== "object" ||
      (result as Record<string, unknown>).ok !== true ||
      typeof (result as Record<string, unknown>).projectID !== "string" ||
      typeof (result as Record<string, unknown>).directory !== "string" ||
      !["committed", "committed_with_residue"].includes(String((result as Record<string, unknown>).status)) ||
      (() => {
        const residue = (result as Record<string, unknown>).residue
        return (
          !Array.isArray(residue) ||
          residue.some(
            (item) =>
              !item ||
              typeof item !== "object" ||
              typeof (item as Record<string, unknown>).path !== "string" ||
              typeof (item as Record<string, unknown>).message !== "string",
          )
        )
      })() ||
      !Number.isInteger((result as Record<string, unknown>).deletedTaskCount) ||
      Number((result as Record<string, unknown>).deletedTaskCount) < 0
    ) {
      throw new Error("DELETE project/current returned an invalid ProjectDeleteResult")
    }
    return { status: "deleted", result: result as ProjectDeleteResult }
  })()
  const pending = { authority, promise: operation }
  projectDeletionOperations.set(operationKey, pending)
  try {
    return await operation
  } finally {
    if (projectDeletionOperations.get(operationKey) === pending) projectDeletionOperations.delete(operationKey)
  }
}

async function createAnonymousProject(authority: ApiAuthority): Promise<string> {
  const result: unknown = await apiJson("global/projects/anonymous", serverSettledRequest({ method: "POST", authority }))
  if (
    !result ||
    typeof result !== "object" ||
    typeof (result as Record<string, unknown>).directory !== "string" ||
    !(result as Record<string, string>).directory.trim()
  ) {
    throw new Error("global/projects/anonymous returned an invalid directory")
  }
  return (result as Record<string, string>).directory.trim()
}
