import type {
  FileCopyData, FileCopyResponse, FileCreateData, FileCreateResponse, FileDeleteResponse, FileMoveData,
  FileMoveResponse, FileUploadData, FileUploadResponse, FileNode as SdkFileNode,
} from "@opencorvus-ai/sdk"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "../api"
import { projectScopedPath } from "../project-directory"
import { normalizeProjectFilePath } from "../../utils/server-path"
import {
  FileEditorAdmissionError, nextActiveFileTabAfterRemoval, type FileOperationScope,
  type FileEditorCloseHandle, type OpenFileTab, type FileTabRegistry, type TabAdmission,
} from "./tab-admission"

export type FileNode = SdkFileNode

type FileUploadPayload = FileUploadData["body"]["files"][number]
export type FileUploadResult = FileUploadResponse[number]
export type FileCreateRequest = FileCreateData["body"]
export type FileMoveResult = FileMoveResponse
export type FileCopyResult = FileCopyResponse
export type FileDeleteResult = FileDeleteResponse

function joinWorkbenchPath(parent: string, child: string, directory: string): string {
  const normalizedParent = normalizeProjectFilePath(parent, directory)
  const normalizedChild = normalizeProjectFilePath(child, directory)
  return [normalizedParent, normalizedChild].filter(Boolean).join("/")
}

function descendantSuffix(path: string, base: string, directory: string): string | null {
  const normalizedPath = normalizeProjectFilePath(path, directory)
  const normalizedBase = normalizeProjectFilePath(base, directory)
  if (!normalizedBase) return normalizedPath ? normalizedPath : null
  if (normalizedPath === normalizedBase) return ""
  const prefix = `${normalizedBase}/`
  return normalizedPath.startsWith(prefix) ? normalizedPath.slice(prefix.length) : null
}

async function droppedFilePayload(file: File): Promise<FileUploadPayload> {
  return {
    name: file.name,
    contentBase64: uint8ToBase64(new Uint8Array(await file.arrayBuffer())),
    mimeType: file.type || undefined,
  }
}

export function fileQueryPath(path: string, params: Record<string, string>, scope: FileOperationScope): string {
  const directory = scope.directory.trim()
  if (!directory) throw new Error("fileQueryPath: directory is required")
  const query = new URLSearchParams({ ...params, directory })
  return `${path}?${query.toString()}`
}

type FileSelection = Pick<FileNode, "path" | "entryKind" | "entryIdentity">

function mutationSource(item: FileSelection) {
  return { path: item.path, expectedEntryIdentity: item.entryIdentity, expectedEntryKind: item.entryKind }
}

export function createFileMutations(
  { openFileTabs, setOpenFileTabs, activeFileTabID, setActiveFileTabID, bumpFileWorkbenchRevision }: FileTabRegistry,
  { prepareFileTabsAdmission, assertFileEditorAvailable }: TabAdmission,
) {
  async function admitFileMutation(
    path: string,
    scope: FileOperationScope,
    applyMutation: (affected: readonly OpenFileTab[]) => void,
    authority: ApiAuthority,
  ): Promise<FileEditorCloseHandle | undefined> {
    assertApiAuthorityCurrent(authority)
    assertFileEditorAvailable()
    const affected = openFileTabs().filter(({ target }) => {
      if (target.sourceAbsolutePath || target.attachment || target.directory !== scope.directory.trim()) return false
      return descendantSuffix(target.path, path, scope.directory) !== null
    })
    if (affected.length === 0) return
    const prepared = await prepareFileTabsAdmission({
      affectedTabIDs: affected.map((tab) => tab.id),
      needsDecision: true,
      apply: () => applyMutation(affected),
      authority,
    })
    if (prepared.status !== "ready") throw new FileEditorAdmissionError(prepared.status)
    return prepared.handle
  }

  async function uploadDroppedFiles(
    targetDir: string,
    files: File[],
    scope: FileOperationScope,
    signal?: AbortSignal,
    beforeSend?: () => void,
  ): Promise<FileUploadResult[]> {
    assertFileEditorAvailable()
    const authority = scope.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    signal?.throwIfAborted()
    const payloads = await Promise.all(files.map(droppedFilePayload))
    signal?.throwIfAborted()
    assertApiAuthorityCurrent(authority)
    assertFileEditorAvailable()
    beforeSend?.()
    const result = await apiJson<FileUploadResponse>(projectScopedPath("file/upload", scope.directory), {
      signal, authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetDir, files: payloads } satisfies FileUploadData["body"]),
    })
    bumpFileWorkbenchRevision()
    return result
  }

  async function createFileItem(input: FileCreateRequest, scope: FileOperationScope): Promise<FileNode> {
    assertFileEditorAvailable()
    const authority = scope.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    const result = await apiJson<FileCreateResponse>(projectScopedPath("file/item", scope.directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
    bumpFileWorkbenchRevision()
    return result
  }

  async function moveFileItem(item: FileSelection, newPath: string, scope: FileOperationScope): Promise<FileMoveResult> {
    const source = mutationSource(item)
    const { path } = source
    const authority = scope.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    let result: FileMoveResult
    const admission = await admitFileMutation(
      path,
      scope,
      (affected) => {
        const affectedIDs = new Set(affected.map((tab) => tab.id))
        setOpenFileTabs((current) =>
          current.map((tab) => {
            if (!affectedIDs.has(tab.id)) return tab
            const suffix = descendantSuffix(tab.target.path, result.previousPath, scope.directory)
            if (suffix === null) return tab
            return {
              ...tab,
              target: {
                ...tab.target,
                path: suffix
                  ? joinWorkbenchPath(result.path, suffix, scope.directory)
                  : normalizeProjectFilePath(result.path, scope.directory),
              },
            }
          }),
        )
      },
      authority,
    )
    try {
      if (!admission) assertFileEditorAvailable()
      result = await apiJson<FileMoveResponse>(projectScopedPath("file/item", scope.directory), {
        authority,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...source, newPath } satisfies FileMoveData["body"]),
      })
      admission?.commit()
      bumpFileWorkbenchRevision()
      return result
    } finally {
      admission?.release()
    }
  }

  async function copyFileItem(path: string, newPath: string, scope: FileOperationScope): Promise<FileCopyResult> {
    assertFileEditorAvailable()
    const authority = scope.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    const result = await apiJson<FileCopyResponse>(projectScopedPath("file/item/copy", scope.directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, newPath } satisfies FileCopyData["body"]),
    })
    bumpFileWorkbenchRevision()
    return result
  }

  async function deleteFileItem(item: FileSelection, scope: FileOperationScope): Promise<FileDeleteResult> {
    const source = mutationSource(item)
    const { path } = source
    const authority = scope.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    const admission = await admitFileMutation(
      path,
      scope,
      (affected) => {
        const removed = new Set(affected.map((tab) => tab.id))
        const nextActive = nextActiveFileTabAfterRemoval(openFileTabs(), removed, activeFileTabID())
        setOpenFileTabs((current) => current.filter((tab) => !removed.has(tab.id)))
        setActiveFileTabID(nextActive)
      },
      authority,
    )
    try {
      if (!admission) assertFileEditorAvailable()
      const result = await apiJson<FileDeleteResponse>(fileQueryPath("file/item", source, scope), {
        authority,
        method: "DELETE",
      })
      admission?.commit()
      bumpFileWorkbenchRevision()
      return result
    } finally {
      admission?.release()
    }
  }

  return { uploadDroppedFiles, createFileItem, moveFileItem, copyFileItem, deleteFileItem }
}
