import { batch, createSignal } from "solid-js"
import type {
  FileContent as SdkFileContent, FileListResponse, FileStatData, FileStatResponse,
  FileListingNode as SdkFileListingNode,
} from "@opencorvus-ai/sdk"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { activeProjectDirectory, projectScopedPath } from "./project-directory"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  isAbsoluteServerPath, isWindowsPath, normalizeProjectFilePath, pathWithForwardSeparators,
  shortestDistinctPathSuffixLengths,
} from "../utils/server-path"
import { relativePathFrom } from "../utils/tool"
import {
  createTabAdmission, nextActiveFileTabAfterRemoval, type FileOperationScope, type FileEditorTarget,
  type FileEditorNavigationOwner, type FileEditorCommitBoundary, type FileEditorClosePreparation,
  type OpenFileTab,
} from "./file-workbench/tab-admission"
import { createFileDocuments } from "./file-workbench/documents"
import { createFileMutations, fileQueryPath, type FileNode } from "./file-workbench/mutations"

export {
  type FileOperationScope, type FileEditorTarget, type FileDocumentOrigin, type OpenFileTab,
  type FileEditorNavigationOwner, type FileEditorCommitBoundary, type FileEditorCloseHandle,
  type FileEditorClosePreparation, FileEditorAdmissionError,
} from "./file-workbench/tab-admission"

export { type OpenFileEditorOptions } from "./file-workbench/documents"

export {
  type FileNode, type FileUploadResult, type FileCreateRequest, type FileMoveResult, type FileCopyResult,
  type FileDeleteResult,
} from "./file-workbench/mutations"

export function replacedDirectories(
  previous: readonly Pick<SdkFileListingNode, "path" | "entryIdentity" | "entryKind" | "directoryTarget">[] | undefined,
  children: ReadonlyMap<string, Pick<SdkFileListingNode, "entryIdentity" | "entryKind" | "directoryTarget">>,
) {
  const replaced = new Set<string>()
  for (const node of previous ?? []) {
    const accepted = children.get(node.path)
    if (node.directoryTarget && (node.entryIdentity !== accepted?.entryIdentity ||
        node.entryKind !== accepted.entryKind || !accepted.directoryTarget))
      replaced.add(node.path)
  }
  return replaced
}

export function committedFileWarning(receipt: object) {
  return "formatWarning" in receipt && typeof receipt.formatWarning === "string" && receipt.formatWarning
    ? { key: "file_editor.format_warning", diagnostic: receipt.formatWarning } : undefined
}
export type FileListingNode = SdkFileListingNode

export type FileContent = SdkFileContent

export interface FileExplorerFolderRequest {
  directory: string
  authority: ApiAuthority
  selectionEpoch: number
  path: string
  origin: HTMLElement
  focusWasOnOrigin: boolean
}

const [fileExplorerFolderRequest, setFileExplorerFolderRequest] = createSignal<FileExplorerFolderRequest>()
export { fileExplorerFolderRequest }
let folderRequestSequence = 0

export async function revealFileExplorerFolder(
  scope: Omit<FileExplorerFolderRequest, "path" | "focusWasOnOrigin">,
  resolvePath: () => string | Promise<string>,
  ownsSource: () => boolean,
): Promise<"requested" | "outside-project" | "superseded"> {
  const sequence = ++folderRequestSequence
  setFileExplorerFolderRequest(undefined)
  const target = await resolvePath()
  if (sequence !== folderRequestSequence || !ownsSource()) return "superseded"
  if (!isAbsoluteServerPath(target)) throw new TypeError("Invalid absolute folder reference")
  const path = relativePathFrom(scope.directory, target)
  if (!path && projectDirectoryKey(scope.directory) !== projectDirectoryKey(target)) return "outside-project"
  requestFileExplorerFolder({ ...scope, path })
  return "requested"
}

export function requestFileExplorerFolder(request: Omit<FileExplorerFolderRequest, "focusWasOnOrigin">): void {
  folderRequestSequence += 1
  setFileExplorerFolderRequest({
    ...request,
    focusWasOnOrigin: request.origin.ownerDocument.activeElement === request.origin,
  })
}

export function completeFileExplorerFolderRequest(request: FileExplorerFolderRequest): void {
  if (fileExplorerFolderRequest() === request) setFileExplorerFolderRequest(undefined)
}

export function cancelFileExplorerFolderReveal(): void {
  folderRequestSequence += 1
  setFileExplorerFolderRequest(undefined)
}

export type FileRefreshState =
  | { status: "loaded" }
  | { status: "failed"; error: unknown }
  | {
      status: "retired"
      reason: "scope" | "superseded" | "not-started"
      observedFailure?: { error: unknown }
    }

export type FileRefreshTarget = { kind: "directory"; path: string } | { kind: "search"; query: string }
export interface FileRefreshReceipt {
  target: FileRefreshTarget
  state: FileRefreshState
}

/** Collect every started read without replacing a preceding failure or implying ownership. */
export async function collectFileRefreshReceipts(
  reads: readonly { target: FileRefreshTarget; result: Promise<FileRefreshState> }[],
): Promise<FileRefreshReceipt[]> {
  const settled = await Promise.allSettled(reads.map((read) => read.result))
  return settled.map((result, index) => ({
    target: reads[index]!.target,
    state: result.status === "fulfilled" ? result.value : { status: "failed", error: result.reason },
  }))
}

const UNBOUND_OWNER_KEY = "__unbound__"

const [openFileTabs, setOpenFileTabs] = createSignal<OpenFileTab[]>([])
const [activeFileTabID, setActiveFileTabIDSignal] = createSignal<string | null>(null)
const [recentFileTabIDs, setRecentFileTabIDs] = createSignal<string[]>([])
const [fileEditorOwners, setFileEditorOwners] = createSignal<ReadonlyMap<string, FileEditorNavigationOwner>>(new Map())

function setActiveFileTabID(tabID: string | null): void {
  setActiveFileTabIDSignal(tabID)
  if (!tabID) return
  setRecentFileTabIDs((current) => [tabID, ...current.filter((id) => id !== tabID)].slice(0, 60))
}
const [fileWorkbenchRevision, setFileWorkbenchRevision] = createSignal(0)

const [fileEditorDiskChangeRevision, setFileEditorDiskChangeRevision] = createSignal(0)

const registry = {
  openFileTabs, setOpenFileTabs, activeFileTabID, setActiveFileTabID, fileTabByID,
  fileTargetForTab, selectedFileTarget, fileEditorOwners, bumpFileWorkbenchRevision,
}
const admission = createTabAdmission(registry)
const { prepareFileTabsAdmission, runTabAdmission } = admission
export const {
  fileEditorAdmissionPhase, fileEditorReserved, fileEditorNavigationBlockedTabID, fileEditorNavigationBlocked,
  approveDestructiveDeleteTabs,
} = admission
const { fileEditorRevealRevision } = admission
export const {
  fileEditorSplitOpenRequest, openFileEditor, openStoredDocument, openFileReference, returnToFileDocument,
  currentFileDocumentEntry, openSourceFileEditor,
} = createFileDocuments(registry, admission)
export const {
  uploadDroppedFiles, createFileItem, moveFileItem, copyFileItem, deleteFileItem,
} = createFileMutations(registry, admission)

export function fileTabByID(tabID: string): OpenFileTab | undefined {
  return openFileTabs().find((tab) => tab.id === tabID)
}

export function fileTargetForTab(tabID: string): FileEditorTarget | null {
  return fileTabByID(tabID)?.target ?? null
}

export function activeFileTab(): OpenFileTab | null {
  const id = activeFileTabID()
  if (!id) return null
  return fileTabByID(id) ?? null
}

export function selectedFileTarget(): FileEditorTarget | null {
  return activeFileTab()?.target ?? null
}

export function fileWorkbenchOpen(): boolean {
  return openFileTabs().length > 0
}

export function isFileTabDirty(tabID: string): boolean {
  return fileEditorOwners().get(tabID)?.isDirty() ?? false
}

export function dirtyFileTabCount(): number {
  let count = 0
  for (const owner of fileEditorOwners().values()) {
    if (owner.isDirty()) count += 1
  }
  return count
}

export function dirtyOpenFilePathsForDirectory(directory: string): string[] {
  const dirKey = projectDirectoryKey(directory.trim())
  if (!dirKey) return []
  const owners = fileEditorOwners()
  const paths: string[] = []
  for (const tab of openFileTabs()) {
    if (tab.target.attachment || tab.target.sourceAbsolutePath) continue
    if (projectDirectoryKey(tab.target.directory) !== dirKey) continue
    if (owners.get(tab.id)?.isDirty()) paths.push(tab.target.path)
  }
  return paths
}

export function dirtyOpenFileTabsMatchingTargets(
  targets: readonly { path: string; type?: string }[],
  directory: string,
): OpenFileTab[] {
  const dirKey = projectDirectoryKey(directory.trim())
  if (!dirKey || targets.length === 0) return []
  const normalizedTargets = targets
    .map((item) => normalizeProjectFilePath(item.path, directory))
    .filter((value) => value.length > 0)
  if (normalizedTargets.length === 0) return []
  const owners = fileEditorOwners()
  return openFileTabs().filter((tab) => {
    if (tab.target.attachment || tab.target.sourceAbsolutePath) return false
    if (projectDirectoryKey(tab.target.directory) !== dirKey) return false
    if (!owners.get(tab.id)?.isDirty()) return false
    const tabPath = normalizeProjectFilePath(tab.target.path, directory)
    return normalizedTargets.some((targetPath) => tabPath === targetPath || tabPath.startsWith(`${targetPath}/`))
  })
}

export function openFilePathsForDirectory(directory: string): string[] {
  const dirKey = projectDirectoryKey(directory.trim())
  if (!dirKey) return []
  const paths: string[] = []
  for (const tab of openFileTabs()) {
    if (tab.target.attachment || tab.target.sourceAbsolutePath) continue
    if (projectDirectoryKey(tab.target.directory) !== dirKey) continue
    paths.push(tab.target.path)
  }
  return paths
}

export function fileTabDraftText(tabID: string): string | undefined {
  return fileEditorOwners().get(tabID)?.getDraftText?.()
}

export type SaveBatchProgress = { total: number; saved: number; failed: number }

export async function saveAllDirtyFileTabs(progress?: (state: SaveBatchProgress) => void): Promise<{ saved: number; failed: number }> {
  const authority = captureApiAuthority()
  const owners = fileEditorOwners()
  const dirtyTabs = openFileTabs().filter((tab) => {
    const owner = owners.get(tab.id)
    return Boolean(owner?.isDirty() && owner.save)
  })
  let saved = 0
  let failed = 0
  const report = () => progress?.({ total: dirtyTabs.length, saved, failed })
  report()
  for (const tab of dirtyTabs) {
    const owner = owners.get(tab.id)
    if (!isApiAuthorityCurrent(authority) || fileEditorOwners().get(tab.id) !== owner || !owner?.save || !owner.isDirty()) {
      failed++
      report()
      continue
    }
    try {
      const ok = await owner.save()
      if (ok) saved += 1
      else failed += 1
    } catch {
      failed += 1
    }
    report()
  }
  return { saved, failed }
}

export function hasUnsavedFileChanges(): boolean {
  return dirtyFileTabCount() > 0
}

let cachedTitleTabs: OpenFileTab[] | undefined
let cachedTabDisplayTitles: ReadonlyMap<string, string> = new Map()

export function fileTabDisplayTitles(): ReadonlyMap<string, string> {
  const tabs = openFileTabs()
  if (tabs === cachedTitleTabs) return cachedTabDisplayTitles
  const titles = new Map<string, string>()
  const pathGroups = new Map<string, Array<{ id: string; basename: string; parents: string[] }>>()

  for (const tab of tabs) {
    const target = tab.target
    if (target.displayName || target.attachment?.filename) {
      titles.set(tab.id, filePathLabel(target.displayName || target.attachment!.filename))
      continue
    }
    const normalized = pathWithForwardSeparators(target.path, target.sourceAbsolutePath || target.directory)
    const parts = normalized.split("/").filter(Boolean)
    const basename = parts.at(-1) || normalized
    const parents = parts.slice(0, -1)
    const groupKey = basename.toLowerCase()
    const peers = pathGroups.get(groupKey)
    if (peers) peers.push({ id: tab.id, basename, parents })
    else pathGroups.set(groupKey, [{ id: tab.id, basename, parents }])
  }

  for (const peers of pathGroups.values()) {
    if (peers.length === 1) {
      const only = peers[0]!
      titles.set(only.id, filePathLabel(only.basename))
      continue
    }
    const lengths = shortestDistinctPathSuffixLengths(peers.map((peer) => peer.parents))
    peers.forEach((peer, index) => {
      const suffixLength = lengths[index] ?? 0
      const baseLabel = filePathLabel(peer.basename)
      if (suffixLength === 0 || peer.parents.length === 0) {
        titles.set(peer.id, baseLabel)
        return
      }
      const suffix = peer.parents.slice(-suffixLength).join("/")
      const prefix = suffixLength < peer.parents.length ? `…/${suffix}` : suffix
      titles.set(peer.id, `${filePathLabel(prefix)}/${baseLabel}`)
    })
  }

  cachedTitleTabs = tabs
  cachedTabDisplayTitles = titles
  return titles
}

export {
  openFileTabs,
  activeFileTabID,
  recentFileTabIDs,
  fileWorkbenchRevision,
  fileEditorRevealRevision,
  fileEditorDiskChangeRevision,
}

export function selectFileTab(tabID: string): boolean {
  if (!openFileTabs().some((tab) => tab.id === tabID)) return false
  setActiveFileTabID(tabID)
  return true
}

export function bumpFileWorkbenchRevision(): void {
  setFileWorkbenchRevision((current) => current + 1)
}

export function observeFileWorkbenchCheckout(directory: string): void {
  const key = projectDirectoryKey(directory)
  batch(() => {
    if (key === projectDirectoryKey(activeProjectDirectory())) bumpFileWorkbenchRevision()
    observeFileEditorDiskChange(directory)
  })
}

export function observeFileEditorDiskChange(directory: string): void {
  const dirKey = projectDirectoryKey(directory)
  const hasMatchingOpenTab = openFileTabs().some(
    ({ target }) =>
      !target.attachment && !target.sourceAbsolutePath && projectDirectoryKey(target.directory) === dirKey,
  )
  if (hasMatchingOpenTab) {
    setFileEditorDiskChangeRevision((current) => current + 1)
  }
}

export function requestOpenFileDiskCheck(change?: { directory: string; path: string; resourceID?: string }): void {
  const owners = fileEditorOwners()
  for (const tab of openFileTabs()) {
    const target = tab.target
    const editor = owners.get(tab.id)
    if (!editor?.requestDiskCheck || target.sourceAbsolutePath || target.attachment) continue
    if (change) {
      if (projectDirectoryKey(change.directory) !== projectDirectoryKey(target.directory)) continue
      const windows = isWindowsPath(target.directory)
      const key = (path: string) => {
        const relative = normalizeProjectFilePath(path, target.directory)
        return windows ? relative.toLowerCase() : relative
      }
      const changed = key(change.path)
      const matchesPath = (path: string) => {
        const open = key(path)
        return changed === open || (changed !== "" && open.startsWith(`${changed}/`))
      }
      if (!matchesPath(target.path) && (!change.resourceID || change.resourceID !== editor.resourceID?.())) {
        const affected = Array.from(editor.previewPaths?.() ?? []).filter(matchesPath)
        if (affected.length) editor.requestDiskCheck(affected)
        continue
      }
    }
    editor.requestDiskCheck()
  }
}

function isProjectFileForDirectory(target: FileEditorTarget, directory: string): boolean {
  const trimmed = directory.trim()
  return Boolean(
    trimmed &&
      !target.attachment &&
      !target.sourceAbsolutePath &&
      projectDirectoryKey(target.directory) === projectDirectoryKey(trimmed),
  )
}

export function prepareFileEditorClose(boundary?: FileEditorCommitBoundary): Promise<FileEditorClosePreparation> {
  const tabIDs = openFileTabs().map((tab) => tab.id)
  return prepareFileTabsAdmission({
    affectedTabIDs: tabIDs,
    needsDecision: tabIDs.length > 0,
    apply: () => {
      setOpenFileTabs([])
      setActiveFileTabID(null)
    },
    authority: captureApiAuthority(),
    boundary,
  })
}

export function registerFileEditorBeforeNavigate(owner: FileEditorNavigationOwner, tabID?: string): () => void {
  const key = tabID ?? activeFileTabID() ?? UNBOUND_OWNER_KEY
  const existing = fileEditorOwners().get(key)
  if (existing && existing !== owner) {
    throw new Error("File editor already has a navigation decision owner")
  }
  setFileEditorOwners((current) => {
    const next = new Map(current)
    next.set(key, owner)
    return next
  })
  return () => {
    setFileEditorOwners((current) => {
      if (current.get(key) !== owner) return current
      const next = new Map(current)
      next.delete(key)
      return next
    })
  }
}

export function closeFileTabs(tabIDs: readonly string[], boundary?: FileEditorCommitBoundary): Promise<boolean> {
  const existingIDs = Array.from(new Set(tabIDs)).filter((id) => Boolean(fileTabByID(id)))
  if (existingIDs.length === 0) {
    return runTabAdmission({
      affectedTabIDs: [],
      needsDecision: false,
      apply: () => {},
      authority: captureApiAuthority(),
      boundary,
      reveal: false,
    })
  }
  const removed = new Set(existingIDs)
  return runTabAdmission({
    affectedTabIDs: existingIDs,
    needsDecision: true,
    apply: () => {
      const nextActive = nextActiveFileTabAfterRemoval(openFileTabs(), removed, activeFileTabID())
      setOpenFileTabs((current) => current.filter((tab) => !removed.has(tab.id)))
      setActiveFileTabID(nextActive)
    },
    authority: captureApiAuthority(),
    boundary,
    reveal: false,
    blockedTabID: existingIDs.includes(activeFileTabID() ?? "") ? activeFileTabID()! : existingIDs[0],
  })
}

export function closeFileTab(tabID: string, boundary?: FileEditorCommitBoundary): Promise<boolean> {
  return closeFileTabs([tabID], boundary)
}

export function closeFileEditor(boundary?: FileEditorCommitBoundary): Promise<boolean> {
  const tabIDs = openFileTabs().map((tab) => tab.id)
  return runTabAdmission({
    affectedTabIDs: tabIDs,
    needsDecision: tabIDs.length > 0,
    apply: () => {
      setOpenFileTabs([])
      setActiveFileTabID(null)
    },
    authority: captureApiAuthority(),
    boundary,
    reveal: false,
    blockedTabID: activeFileTabID() ?? tabIDs[0],
  })
}

/**
 * Reconcile open file tabs for a workspace transition into `targetDirectory`:
 * writable project files belonging to `targetDirectory` remain open untouched,
 * while session attachments, read-only source files, and files from other
 * projects go through leave confirmation and close atomically.
 */
export function reconcileFileTabsForProject(
  targetDirectory: string,
  boundary?: FileEditorCommitBoundary,
): Promise<boolean> {
  const tabs = openFileTabs()
  const closingIDs = tabs
    .filter((tab) => !isProjectFileForDirectory(tab.target, targetDirectory))
    .map((tab) => tab.id)
  if (closingIDs.length === 0) {
    return retainFileEditor(boundary)
  }
  const closingSet = new Set(closingIDs)
  return runTabAdmission({
    affectedTabIDs: closingIDs,
    needsDecision: true,
    apply: () => {
      const nextActive = nextActiveFileTabAfterRemoval(openFileTabs(), closingSet, activeFileTabID())
      setOpenFileTabs((current) => current.filter((tab) => !closingSet.has(tab.id)))
      setActiveFileTabID(nextActive)
    },
    authority: captureApiAuthority(),
    boundary,
    reveal: false,
    blockedTabID: closingIDs.includes(activeFileTabID() ?? "") ? (activeFileTabID() ?? undefined) : closingIDs[0],
  })
}

/** Keep open project file owners across a same-project transition without stealing focus. */
export function retainFileEditor(boundary?: FileEditorCommitBoundary): Promise<boolean> {
  const tabIDs = openFileTabs().map((tab) => tab.id)
  return runTabAdmission({
    affectedTabIDs: tabIDs,
    needsDecision: false,
    apply: () => {},
    authority: captureApiAuthority(),
    boundary,
    reveal: false,
    blockedTabID: activeFileTabID() ?? tabIDs[0],
  })
}

export async function loadFileDirectory(path: string, scope: FileOperationScope, signal?: AbortSignal): Promise<FileListingNode[]> {
  const authority = scope.authority ?? captureApiAuthority()
  return apiJson<FileListResponse>(fileQueryPath("file", { path }, scope), { authority, signal })
}

export async function loadFileEntries(paths: string[], scope: FileOperationScope, signal: AbortSignal): Promise<FileNode[]> {
  if (!paths.length) return []
  return apiJson<FileStatResponse>(projectScopedPath("file/stat", scope.directory), {
    authority: scope.authority, signal, method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths } satisfies FileStatData["body"]),
  })
}
