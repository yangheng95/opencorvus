import { setAppStore } from "../store/app"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { activeProjectDirectory, projectScopedPath } from "./project-directory"
import { settingsStore } from "../store/settings"
import type { EventProjectMemoryNoticeChanged, ExperimentalProjectMemoryGetResponse } from "@opencorvus-ai/sdk"

export interface ProjectMemoryOptions { authority?: ApiAuthority; directory?: string }
function memoryScope(options: ProjectMemoryOptions) {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const directory = options.directory ?? activeProjectDirectory()
  const directoryEpoch = settingsStore.directoryEpoch
  return {
    authority,
    directory,
    directoryEpoch,
    owns: () => isApiAuthorityCurrent(authority) && directoryEpoch === settingsStore.directoryEpoch && directory === activeProjectDirectory(),
  }
}

export type ProjectMemoryNotice = Omit<EventProjectMemoryNoticeChanged["properties"], "projectID">
export type ProjectMemoryDocument = Omit<ExperimentalProjectMemoryGetResponse, "notice"> & {
  notice?: ProjectMemoryNotice
}

export interface ProjectMemoryProjection {
  directory: string
  directoryEpoch: number
  authorityRevision: number
  document: ProjectMemoryDocument
}

function publishProjectMemory(scope: ReturnType<typeof memoryScope>, document: ProjectMemoryDocument) {
  if (!scope.owns()) return
  setAppStore("projectMemory", {
    directory: scope.directory,
    directoryEpoch: scope.directoryEpoch,
    authorityRevision: scope.authority.revision,
    document,
  })
}

export async function refreshProjectMemory(options: ProjectMemoryOptions = {}): Promise<ProjectMemoryDocument> {
  const scope = memoryScope(options)
  const document = await apiJson<ProjectMemoryDocument>(projectScopedPath("experimental/project-memory", scope.directory), { authority: scope.authority })
  publishProjectMemory(scope, document)
  return document
}

export async function organizeProjectMemory(options: ProjectMemoryOptions = {}): Promise<ProjectMemoryDocument> {
  const scope = memoryScope(options)
  const response = await apiJson<{ document: ProjectMemoryDocument }>(projectScopedPath("experimental/project-memory/organize", scope.directory), {
    authority: scope.authority,
    method: "POST",
  })
  publishProjectMemory(scope, response.document)
  return response.document
}

export async function acknowledgeProjectMemoryNotice(generation: string, options: ProjectMemoryOptions = {}): Promise<void> {
  const scope = memoryScope(options)
  await apiJson(projectScopedPath("experimental/project-memory/notice/acknowledge", scope.directory), {
    authority: scope.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ generation }),
  })
  if (scope.owns()) await refreshProjectMemory(scope)
}
