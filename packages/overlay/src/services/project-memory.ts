import { appStore, setAppStore, type ProjectMemoryDocument } from "../store/app"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, serverSettledRequest, type ApiAuthority } from "./api"
import { activeProjectDirectory, projectScopedPath } from "./project-directory"
import { settingsStore } from "../store/settings"
import type {
  ExperimentalProjectMemoryRolloutGetResponse,
  ExperimentalProjectMemoryRolloutListResponse,
  GlobalUserMemoryGetResponse,
} from "@opencorvus-ai/sdk"

export interface ProjectMemoryOptions { authority?: ApiAuthority; directory?: string; ownsResponse?: () => boolean }

export function captureProjectOrganization(directory: string) {
  const authority = captureApiAuthority()
  const owner = Object.freeze({ directory, authority })
  return {
    owner,
    current: (active: typeof owner | undefined, selected: string | undefined) =>
      active === owner && selected === directory && isApiAuthorityCurrent(authority),
  }
}
function memoryScope(options: ProjectMemoryOptions) {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const directory = options.directory ?? activeProjectDirectory()
  const directoryEpoch = settingsStore.directoryEpoch
  return {
    authority,
    directory,
    directoryEpoch,
    owns: () => isApiAuthorityCurrent(authority) && directoryEpoch === settingsStore.directoryEpoch &&
      directory === activeProjectDirectory() && (options.ownsResponse?.() ?? true),
  }
}

export type { ProjectMemoryNotice, ProjectMemoryDocument } from "../store/app"
export type GlobalUserMemoryDocument = GlobalUserMemoryGetResponse & {
  tokenLimit?: number
}
export function latestGlobalMemory<T extends Pick<GlobalUserMemoryDocument, "revision">>(current: T | undefined, incoming: T): T {
  return current && current.revision > incoming.revision ? current : incoming
}

export function rolloutScope(authority: ApiAuthority, directory: string | undefined, query: string) {
  return { authorityRevision: authority.revision, directory, query }
}

export function shouldRefreshProjectMemoryForRollouts(
  doc: Pick<ProjectMemoryDocument, "rolloutCount"> | undefined,
  query: string,
  loadedCount: number,
  limit: number,
): boolean {
  if (!doc) return false
  const headerCount = doc.rolloutCount ?? 0
  if (loadedCount > headerCount) return true
  return query.trim() === "" && loadedCount < limit && loadedCount !== headerCount
}

export type GlobalUserMemoryNote = GlobalUserMemoryGetResponse["notes"][number]
export type ProjectRolloutListItem = ExperimentalProjectMemoryRolloutListResponse["items"][number]
export type ProjectRolloutDetail = ExperimentalProjectMemoryRolloutGetResponse

let memorySequence = 0
let acceptedSequence = 0

function publishProjectMemory(scope: ReturnType<typeof memoryScope>, document: ProjectMemoryDocument, sequence: number) {
  if (!scope.owns()) return document
  const current = appStore.projectMemory
  if (current && current.directory === scope.directory && current.directoryEpoch === scope.directoryEpoch &&
      current.authorityRevision === scope.authority.revision) {
    if (sequence < acceptedSequence || document.revision < current.document.revision) return current.document
    const notice = current.document.notice
    if (notice?.acknowledged && document.notice?.generation === notice.generation) {
      document = { ...document, notice: { ...document.notice, acknowledged: true } }
    }
  }
  acceptedSequence = Math.max(acceptedSequence, sequence)
  setAppStore("projectMemory", {
    directory: scope.directory,
    directoryEpoch: scope.directoryEpoch,
    authorityRevision: scope.authority.revision,
    document,
  })
  return document
}

export function activeProjectMemoryDocument() {
  const current = appStore.projectMemory
  if (current?.directory === activeProjectDirectory() &&
      current.directoryEpoch === settingsStore.directoryEpoch &&
      current.authorityRevision === captureApiAuthority().revision) return current.document
}

export async function refreshProjectMemory(options: ProjectMemoryOptions & { signal?: AbortSignal } = {}): Promise<ProjectMemoryDocument> {
  const scope = memoryScope(options)
  const sequence = ++memorySequence
  const document = await apiJson<ProjectMemoryDocument>(projectScopedPath("experimental/project-memory", scope.directory), { authority: scope.authority, signal: options.signal })
  options.signal?.throwIfAborted()
  return publishProjectMemory(scope, document, sequence)
}

export async function organizeProjectMemory(options: ProjectMemoryOptions = {}): Promise<ProjectMemoryDocument> {
  const scope = memoryScope(options)
  const response = await apiJson<{ document: ProjectMemoryDocument }>(
    projectScopedPath("experimental/project-memory/organize", scope.directory),
    serverSettledRequest({ authority: scope.authority, method: "POST" }),
  )
  return publishProjectMemory(scope, response.document, ++memorySequence)
}

export async function acknowledgeProjectMemoryNotice(generation: string, options: ProjectMemoryOptions = {}): Promise<void> {
  const scope = memoryScope(options)
  await apiJson(projectScopedPath("experimental/project-memory/notice/acknowledge", scope.directory), {
    authority: scope.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ generation }),
  })
  if (!scope.owns()) return
  const current = appStore.projectMemory
  if (current?.directory === scope.directory && current.directoryEpoch === scope.directoryEpoch &&
      current.authorityRevision === scope.authority.revision && current.document.notice?.generation === generation) {
    publishProjectMemory(scope, {
      ...current.document, notice: { ...current.document.notice, acknowledged: true },
    }, ++memorySequence)
  }
  await refreshProjectMemory({ ...options, authority: scope.authority, directory: scope.directory })
}

export async function listProjectRollouts(
  query = "",
  options: ProjectMemoryOptions & { signal?: AbortSignal; limit?: number } = {},
): Promise<ExperimentalProjectMemoryRolloutListResponse> {
  const scope = memoryScope(options)
  const params = new URLSearchParams()
  const trimmed = query.trim()
  if (trimmed) params.set("query", trimmed)
  if (options.limit) params.set("limit", String(options.limit))
  const suffix = params.size > 0 ? `?${params.toString()}` : ""
  return apiJson<ExperimentalProjectMemoryRolloutListResponse>(
    projectScopedPath(`experimental/project-memory/rollouts${suffix}`, scope.directory),
    {
      authority: scope.authority,
      signal: options.signal,
    },
  )
}

export async function readProjectRollout(
  sessionID: string,
  options: ProjectMemoryOptions & { signal?: AbortSignal } = {},
): Promise<ProjectRolloutDetail> {
  const scope = memoryScope(options)
  return apiJson<ProjectRolloutDetail>(
    projectScopedPath(`experimental/project-memory/rollouts/${encodeURIComponent(sessionID)}`, scope.directory),
    {
      authority: scope.authority,
      signal: options.signal,
    },
  )
}

export async function deleteProjectRollout(
  sessionID: string,
  options: ProjectMemoryOptions = {},
): Promise<{ deleted: boolean; sessionID: string }> {
  const scope = memoryScope(options)
  return apiJson<{ deleted: boolean; sessionID: string }>(
    projectScopedPath(`experimental/project-memory/rollouts/${encodeURIComponent(sessionID)}`, scope.directory),
    {
      authority: scope.authority,
      method: "DELETE",
    },
  )
}

export async function fetchGlobalUserMemory(options: { authority?: ApiAuthority; signal?: AbortSignal } = {}): Promise<GlobalUserMemoryDocument> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<GlobalUserMemoryDocument>("global/user-memory", {
    authority,
    signal: options.signal,
  })
}

export async function addGlobalUserMemoryNote(
  content: string,
  options: { authority?: ApiAuthority } = {},
): Promise<{ note: GlobalUserMemoryNote; document: GlobalUserMemoryDocument }> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  // Note mutations commit before the route waits for the streaming organizer.
  return apiJson<{ note: GlobalUserMemoryNote; document: GlobalUserMemoryDocument }>(
    "global/user-memory/notes",
    serverSettledRequest({
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  )
}

export async function deleteGlobalUserMemoryNote(
  noteID: string,
  options: { authority?: ApiAuthority } = {},
): Promise<{ deleted: boolean; document: GlobalUserMemoryDocument }> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<{ deleted: boolean; document: GlobalUserMemoryDocument }>(
    `global/user-memory/notes/${encodeURIComponent(noteID)}`,
    serverSettledRequest({ authority, method: "DELETE" }),
  )
}

export async function organizeGlobalUserMemory(
  options: { authority?: ApiAuthority } = {},
): Promise<{ document: GlobalUserMemoryDocument }> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<{ document: GlobalUserMemoryDocument }>(
    "global/user-memory/organize",
    serverSettledRequest({ authority, method: "POST" }),
  )
}

export function normalizeGlobalMemoryContent(value: string): string {
  return value.trim()
}

export function isGlobalMemoryDraftDirty(draft: string, initial: string): boolean {
  return normalizeGlobalMemoryContent(draft) !== normalizeGlobalMemoryContent(initial)
}

export function isGlobalMemoryClearIntent(draft: string, initial: string): boolean {
  return Boolean(normalizeGlobalMemoryContent(initial)) && !normalizeGlobalMemoryContent(draft)
}

export async function updateGlobalUserMemory(
  content: string,
  expectedRevision: number,
  options: { authority?: ApiAuthority } = {},
): Promise<{ document: GlobalUserMemoryDocument }> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<{ document: GlobalUserMemoryDocument }>("global/user-memory", {
    authority,
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, expectedRevision }),
  })
}
