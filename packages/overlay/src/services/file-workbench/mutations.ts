import type {
  FileCopyData, FileCopyResponse, FileCreateData, FileCreateResponse, FileDeleteResponse, FileMoveData,
  FileMoveResponse, FileReadResponse, FileStatData, FileStatResponse, FileUploadData, FileUploadResponse, FileNode as SdkFileNode,
} from "@opencorvus-ai/sdk"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../api"
import { isUncertainMutationReceipt, settleMutationReceipt } from "../mutation-receipt"
import { projectScopedPath } from "../project-directory"
import { projectDirectoryKey } from "../../utils/project-directory"
import { isWindowsPath, normalizeProjectFilePath } from "../../utils/server-path"
import { remapClosedRightDockFileHistory, retireClosedRightDockFileHistory } from "../../store/right-dock"
import {
  FileEditorAdmissionError, nextActiveFileTabAfterRemoval, type FileOperationScope, type FileEditorTarget,
  type FileEditorCloseHandle, type FileSaveReceipt, type OpenFileTab, type FileTabRegistry, type TabAdmission,
} from "./tab-admission"

export type FileNode = SdkFileNode

type FileUploadPayload = FileUploadData["body"]["files"][number]
export type FileUploadResult = FileUploadResponse[number]
export type FileCreateRequest = FileCreateData["body"]
export type FileMoveResult = FileMoveResponse
export type FileCopyResult = FileCopyResponse
export type FileDeleteResult = FileDeleteResponse
export type FileMutationOperationKind = "create" | "move" | "copy" | "delete" | "upload"

export class FileMutationUnconfirmedError extends Error {
  readonly operation: FileMutationOperationKind
  readonly receiptError: unknown
  readonly verificationError: unknown
  readonly observedPath?: string

  constructor(
    operation: FileMutationOperationKind,
    receiptError: unknown,
    verificationError: unknown,
    observedPath?: string,
  ) {
    super(`File ${operation} receipt could not be confirmed`, { cause: receiptError })
    this.name = "FileMutationUnconfirmedError"
    this.operation = operation
    this.receiptError = receiptError
    this.verificationError = verificationError
    this.observedPath = observedPath
  }
}

export function reconcileMoveReceiptFromStat(input: {
  source: { path: string; expectedEntryIdentity: string; expectedEntryKind: FileNode["entryKind"] }
  newPath: string
  directory: string
  entries: readonly FileNode[]
}): FileMoveResult | undefined {
  const sourcePath = normalizeProjectFilePath(input.source.path, input.directory)
  const targetPath = normalizeProjectFilePath(input.newPath, input.directory)
  if (!sourcePath || !targetPath) return undefined
  const caseOnlyWindowsRename =
    isWindowsPath(input.directory) && sourcePath.toLowerCase() === targetPath.toLowerCase() && sourcePath !== targetPath
  const targetEntry = input.entries.find((entry) => {
    const normalized = normalizeProjectFilePath(entry.path, input.directory)
    return caseOnlyWindowsRename
      ? normalized === targetPath
      : descendantSuffix(entry.path, targetPath, input.directory) === ""
  })
  if (
    !targetEntry ||
    targetEntry.entryIdentity !== input.source.expectedEntryIdentity ||
    targetEntry.entryKind !== input.source.expectedEntryKind
  ) {
    return undefined
  }
  if (!caseOnlyWindowsRename) {
    const sourceEntry = input.entries.find((entry) => descendantSuffix(entry.path, sourcePath, input.directory) === "")
    if (sourceEntry && sourceEntry.entryIdentity === input.source.expectedEntryIdentity) {
      return undefined
    }
  }
  return {
    previousPath: sourcePath,
    path: targetEntry.path,
    node: targetEntry,
  }
}

export function reconcileDeleteReceiptFromStat(input: {
  source: { path: string; expectedEntryIdentity: string; expectedEntryKind: FileNode["entryKind"] }
  directory: string
  entries: readonly FileNode[]
}): FileDeleteResult | undefined {
  const sourcePath = normalizeProjectFilePath(input.source.path, input.directory)
  if (!sourcePath) return undefined
  const sourceEntry = input.entries.find((entry) => descendantSuffix(entry.path, sourcePath, input.directory) === "")
  if (
    sourceEntry &&
    sourceEntry.entryIdentity === input.source.expectedEntryIdentity &&
    sourceEntry.entryKind === input.source.expectedEntryKind
  ) {
    return undefined
  }
  return { path: sourcePath }
}

function joinWorkbenchPath(parent: string, child: string, directory: string): string {
  const normalizedParent = normalizeProjectFilePath(parent, directory)
  const normalizedChild = normalizeProjectFilePath(child, directory)
  return [normalizedParent, normalizedChild].filter(Boolean).join("/")
}

export function isProjectFileForDirectory(target: FileEditorTarget, directory: string): boolean {
  return Boolean(directory.trim() && !target.attachment && !target.sourceAbsolutePath &&
    projectDirectoryKey(target.directory) === projectDirectoryKey(directory))
}

function projectPathIdentity(path: string, directory: string) {
  const root = directory.trim()
  const normalized = normalizeProjectFilePath(path, root)
  return { normalized, key: isWindowsPath(root) ? normalized.toLowerCase() : normalized }
}

/** Compare normalized keys, but slice the original segments to preserve case and Unicode length. */
export function descendantSuffix(path: string, base: string, directory: string): string | null {
  const prefix = projectPathIdentity(base, directory).key
  if (!prefix) return null
  const { key, normalized } = projectPathIdentity(path, directory)
  if (key === prefix) return ""
  if (!key.startsWith(prefix + "/")) return null
  return normalized.split("/").slice(prefix.split("/").length).join("/")
}

export function createDirtyPathLookup(paths: readonly string[], directory: string) {
  const files = new Set<string>()
  const folders = new Set<string>()
  for (const path of paths) {
    const { key } = projectPathIdentity(path, directory)
    files.add(key)
    for (let end = key.lastIndexOf("/"); end > 0; end = key.lastIndexOf("/", end - 1)) {
      folders.add(key.slice(0, end))
    }
  }
  return (path: string, isDirectory: boolean) =>
    files.size > 0 && (isDirectory ? folders : files).has(projectPathIdentity(path, directory).key)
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
  {
    openFileTabs, setOpenFileTabs, activeFileTabID, setActiveFileTabID, fileEditorOwners, bumpFileWorkbenchRevision,
  }: FileTabRegistry,
  { prepareFileTabsAdmission, assertFileEditorAvailable }: TabAdmission,
) {
  async function admitFileMutation(
    path: string,
    scope: FileOperationScope,
    applyMutation: (affected: readonly OpenFileTab[]) => void,
    authority: ApiAuthority,
  ): Promise<{ handle: FileEditorCloseHandle; savedExactTarget?: FileSaveReceipt } | undefined> {
    assertApiAuthorityCurrent(authority)
    assertFileEditorAvailable()
    const affected = openFileTabs().filter(({ target }) => {
      if (!isProjectFileForDirectory(target, scope.directory)) return false
      return descendantSuffix(target.path, path, scope.directory) !== null
    })
    if (affected.length === 0) return
    const ownersBefore = fileEditorOwners()
    const exactDirtyBefore = affected
      .filter(({ target }) => descendantSuffix(target.path, path, scope.directory) === "")
      .map((tab) => {
        const owner = ownersBefore.get(tab.id)
        return owner?.isDirty() ? { tabID: tab.id, owner, preRevision: owner.getRevision() } : undefined
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    const prepared = await prepareFileTabsAdmission({
      affectedTabIDs: affected.map((tab) => tab.id),
      needsDecision: true,
      apply: () => applyMutation(affected),
      authority,
    })
    if (prepared.status !== "ready") throw new FileEditorAdmissionError(prepared.status)
    const ownersAfter = fileEditorOwners()
    for (const { tabID, owner, preRevision } of exactDirtyBefore) {
      if (ownersAfter.get(tabID) !== owner || owner.getRevision() === preRevision || owner.isDirty()) continue
      const savedExactTarget = owner.getSavedSnapshot?.()
      if (savedExactTarget) return { handle: prepared.handle, savedExactTarget }
    }
    return { handle: prepared.handle }
  }

  async function refreshSourceAfterSave(
    source: ReturnType<typeof mutationSource>,
    saved: FileSaveReceipt,
    scope: FileOperationScope,
    authority: ApiAuthority,
  ): Promise<ReturnType<typeof mutationSource>> {
    const entries = await apiJson<FileStatResponse>(projectScopedPath("file/stat", scope.directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths: [source.path] } satisfies FileStatData["body"]),
    })
    const fresh = entries.find((entry) => descendantSuffix(entry.path, source.path, scope.directory) === "")
    if (!fresh || fresh.entryKind !== source.expectedEntryKind) return source
    // Stat first. A replacement after this read must still pass the server's
    // physical-entry check against the candidate we actually verified.
    const live = await apiJson<FileReadResponse>(
      fileQueryPath("file/content", { path: source.path, includeDiff: "false" }, scope),
      { authority },
    )
    if (live.resourceID !== saved.resourceID || live.revision !== saved.revision) {
      if (fresh.entryIdentity === source.expectedEntryIdentity) {
        throw new DOMException("The saved file changed before the operation", "FileEntryChangedError")
      }
      return source
    }
    return { ...source, expectedEntryIdentity: fresh.entryIdentity }
  }

  async function statPaths(paths: string[], scope: FileOperationScope, authority: ApiAuthority): Promise<FileNode[]> {
    return apiJson<FileStatResponse>(projectScopedPath("file/stat", scope.directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths } satisfies FileStatData["body"]),
    })
  }

  async function probeObservedPath(
    path: string,
    scope: FileOperationScope,
    authority: ApiAuthority,
  ): Promise<{ observedPath?: string; verificationError?: unknown }> {
    try {
      const entries = await statPaths([path], scope, authority)
      assertApiAuthorityCurrent(authority)
      const observed = entries.find((entry) => descendantSuffix(entry.path, path, scope.directory) === "")
      return { observedPath: observed?.path }
    } catch (verificationError) {
      return { verificationError }
    }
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
    let result: FileUploadResponse
    try {
      result = await apiJson<FileUploadResponse>(projectScopedPath("file/upload", scope.directory), {
        signal, authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetDir, files: payloads } satisfies FileUploadData["body"]),
      })
    } catch (receiptError) {
      if (
        signal?.aborted ||
        (receiptError instanceof DOMException && receiptError.name === "AbortError") ||
        !isApiAuthorityCurrent(authority) ||
        !isUncertainMutationReceipt(receiptError)
      ) {
        throw receiptError
      }
      throw new FileMutationUnconfirmedError("upload", receiptError, undefined)
    }
    bumpFileWorkbenchRevision()
    return result
  }

  async function createFileItem(input: FileCreateRequest, scope: FileOperationScope): Promise<FileNode> {
    assertFileEditorAvailable()
    const authority = scope.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    let result: FileCreateResponse
    try {
      result = await apiJson<FileCreateResponse>(projectScopedPath("file/item", scope.directory), {
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    } catch (receiptError) {
      if (!isApiAuthorityCurrent(authority) || !isUncertainMutationReceipt(receiptError)) {
        throw receiptError
      }
      const probe = await probeObservedPath(input.path, scope, authority)
      if (!isApiAuthorityCurrent(authority)) throw probe.verificationError ?? receiptError
      throw new FileMutationUnconfirmedError("create", receiptError, probe.verificationError, probe.observedPath)
    }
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
      const effectiveSource = admission?.savedExactTarget
        ? await refreshSourceAfterSave(source, admission.savedExactTarget, scope, authority)
        : source
      result = await settleMutationReceipt({
        authority,
        write: () =>
          apiJson<FileMoveResponse>(projectScopedPath("file/item", scope.directory), {
            authority,
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...effectiveSource, newPath } satisfies FileMoveData["body"]),
          }),
        verify: async () => {
          const probePaths = effectiveSource.path === newPath ? [newPath] : [effectiveSource.path, newPath]
          const entries = await statPaths(probePaths, scope, authority)
          const reconciled = reconcileMoveReceiptFromStat({
            source: effectiveSource,
            newPath,
            directory: scope.directory,
            entries,
          })
          if (!reconciled) {
            throw new Error(`Move receipt for ${effectiveSource.path} -> ${newPath} could not be confirmed by stat`)
          }
          return reconciled
        },
        UnconfirmedError: class extends FileMutationUnconfirmedError {
          constructor(receiptError: unknown, verificationError: unknown) {
            super("move", receiptError, verificationError)
          }
        },
      })
      admission?.handle.commit()
      remapClosedRightDockFileHistory(scope.directory, result.previousPath, result.path)
      bumpFileWorkbenchRevision()
      return result
    } finally {
      admission?.handle.release()
    }
  }

  async function copyFileItem(item: FileSelection, newPath: string, scope: FileOperationScope): Promise<FileCopyResult> {
    assertFileEditorAvailable()
    const authority = scope.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    let result: FileCopyResponse
    try {
      result = await apiJson<FileCopyResponse>(projectScopedPath("file/item/copy", scope.directory), {
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...mutationSource(item), newPath } satisfies FileCopyData["body"]),
      })
    } catch (receiptError) {
      if (!isApiAuthorityCurrent(authority) || !isUncertainMutationReceipt(receiptError)) {
        throw receiptError
      }
      const probe = await probeObservedPath(newPath, scope, authority)
      if (!isApiAuthorityCurrent(authority)) throw probe.verificationError ?? receiptError
      throw new FileMutationUnconfirmedError("copy", receiptError, probe.verificationError, probe.observedPath)
    }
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
      const effectiveSource = admission?.savedExactTarget
        ? await refreshSourceAfterSave(source, admission.savedExactTarget, scope, authority)
        : source
      const result = await settleMutationReceipt({
        authority,
        write: () =>
          apiJson<FileDeleteResponse>(fileQueryPath("file/item", effectiveSource, scope), {
            authority,
            method: "DELETE",
          }),
        verify: async () => {
          const entries = await statPaths([effectiveSource.path], scope, authority)
          const reconciled = reconcileDeleteReceiptFromStat({
            source: effectiveSource,
            directory: scope.directory,
            entries,
          })
          if (!reconciled) {
            throw new Error(`Delete receipt for ${effectiveSource.path} could not be confirmed by stat`)
          }
          return reconciled
        },
        UnconfirmedError: class extends FileMutationUnconfirmedError {
          constructor(receiptError: unknown, verificationError: unknown) {
            super("delete", receiptError, verificationError)
          }
        },
      })
      admission?.handle.commit()
      retireClosedRightDockFileHistory(scope.directory, result.path)
      bumpFileWorkbenchRevision()
      return result
    } finally {
      admission?.handle.release()
    }
  }

  return { uploadDroppedFiles, createFileItem, moveFileItem, copyFileItem, deleteFileItem }
}
