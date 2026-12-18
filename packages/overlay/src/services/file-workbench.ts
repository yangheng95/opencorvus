import { batch, createSignal } from "solid-js"
import type {
  FileContent as SdkFileContent,
  FileNode as SdkFileNode,
  FileListingNode as SdkFileListingNode,
  SourceFileRange,
} from "@opencorvus-ai/sdk"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import {
  apiJson,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { activeProjectDirectory, projectScopedPath } from "./project-directory"
import type { StoredAttachmentReference } from "./attachment-reference"
import type { FileDocumentPosition, FileRevealLocation } from "../utils/file-reference"
import { projectDirectoryKey } from "../utils/project-directory"
import { randomUUID } from "../utils/random-id"
import { isAbsoluteServerPath, isWindowsPath, normalizeProjectFilePath } from "../utils/server-path"
import { relativePathFrom } from "../utils/tool"

export type FileNode = SdkFileNode
export type FileListingNode = SdkFileListingNode

export type FileContent = SdkFileContent

export interface FileUploadPayload {
  name: string
  contentBase64: string
  mimeType?: string
}

export interface FileUploadResult {
  name: string
  path: string
  bytes: number
}

export interface FileCreateRequest {
  path: string
  type: "file" | "directory"
  content?: string
}

export interface FileMoveResult {
  previousPath: string
  path: string
  node: FileNode
}

export interface FileCopyResult {
  sourcePath: string
  path: string
  node: FileNode
}

export interface FileDeleteResult {
  path: string
}

export interface FileOperationScope {
  directory: string
  authority?: ApiAuthority
}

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

export interface FileEditorTarget extends FileOperationScope {
  attachment?: StoredAttachmentReference
  path: string
  range?: SourceFileRange
  markdownSection?: string
  sourceAbsolutePath?: string
  displayName?: string
  documentPosition?: FileDocumentPosition
  previousDocument?: FileEditorTarget
}

export interface FileDocumentOrigin {
  target: FileEditorTarget
  position?: FileDocumentPosition
}

export interface OpenFileTab {
  id: string
  resourceKey: string
  target: FileEditorTarget
  revealRevision: number
}

const UNKEYED_OWNER_ID = "__default__"
const MAX_RECENT_FILE_TARGETS = 12

const [openFileTabs, setOpenFileTabs] = createSignal<OpenFileTab[]>([])
const [activeFileTabID, setActiveFileTabID] = createSignal<string | null>(null)
const [recentFileTargets, setRecentFileTargets] = createSignal<FileEditorTarget[]>([])
const [fileWorkbenchRevision, setFileWorkbenchRevision] = createSignal(0)
const [fileEditorRevealRevision, setFileEditorRevealRevision] = createSignal(0)
const [fileEditorDiskChangeRevision, setFileEditorDiskChangeRevision] = createSignal(0)
const [fileEditorOwnersVersion, setFileEditorOwnersVersion] = createSignal(0)
const [blockedFileNavigation, setBlockedFileNavigation] = createSignal<{
  target: FileEditorTarget
  authority: ApiAuthority
  revealRevision: number
}>()

const activeFileTab = (): OpenFileTab | null => {
  const id = activeFileTabID()
  if (!id) return null
  return openFileTabs().find((tab) => tab.id === id) ?? null
}

const selectedFileTarget = (): FileEditorTarget | null => activeFileTab()?.target ?? null
const fileWorkbenchOpen = (): boolean => openFileTabs().length > 0
const selectedFilePath = () => selectedFileTarget()?.path ?? ""

export function fileTabByID(tabID: string): OpenFileTab | undefined {
  return openFileTabs().find((tab) => tab.id === tabID)
}

export function fileEditorResourceKey(target: FileEditorTarget): string {
  return JSON.stringify([
    target.directory,
    target.path,
    target.sourceAbsolutePath ?? "",
    target.attachment?.url ?? "",
  ])
}

export function fileEditorNavigationBlocked(): boolean {
  const blocked = blockedFileNavigation()
  return (
    !!blocked &&
    blocked.target === selectedFileTarget() &&
    blocked.revealRevision === fileEditorRevealRevision() &&
    isApiAuthorityCurrent(blocked.authority)
  )
}

export interface FileEditorNavigationOwner {
  confirmLeave: () => Promise<number | null>
  getRevision: () => number
  isBusy: () => boolean
  isDirty: () => boolean
  resourceID?: () => string | undefined
  previewPaths?: () => Iterable<string>
  requestDiskCheck?: (previewPaths?: readonly string[]) => void
}
export interface FileEditorCommitBoundary {
  isCurrent: () => boolean
  commit: () => void
}

const fileEditorOwners = new Map<string, FileEditorNavigationOwner>()
let fileEditorNavigationGeneration = 0
const [fileEditorAdmission, setFileEditorAdmission] = createSignal<{ phase: "preparing" | "reserved" }>()
export const fileEditorAdmissionPhase = () => fileEditorAdmission()?.phase ?? "idle"
export const fileEditorReserved = () => fileEditorAdmissionPhase() === "reserved"

export interface FileEditorCloseHandle {
  isCurrent: () => boolean
  commit: () => void
  release: () => void
}
export type FileEditorClosePreparation =
  | { status: "ready"; handle: FileEditorCloseHandle }
  | { status: "cancelled" | "superseded" | "busy" }

export class FileEditorAdmissionError extends DOMException {
  constructor(readonly reason: "cancelled" | "superseded" | "busy") {
    super(`File editor admission ${reason}`, "AbortError")
  }
}

function assertFileEditorAvailable(): void {
  if (fileEditorReserved()) throw new FileEditorAdmissionError("busy")
}

function ownerForTab(tabID: string): FileEditorNavigationOwner | undefined {
  const exact = fileEditorOwners.get(tabID)
  if (exact) return exact
  if (tabID === activeFileTabID()) return fileEditorOwners.get(UNKEYED_OWNER_ID)
  return undefined
}

export function fileTabIsDirty(tabID: string): boolean {
  fileEditorOwnersVersion()
  return ownerForTab(tabID)?.isDirty() ?? false
}

export function hasUnsavedFileChanges(): boolean {
  fileEditorOwnersVersion()
  for (const owner of fileEditorOwners.values()) {
    if (owner.isDirty()) return true
  }
  return false
}

export {
  openFileTabs,
  activeFileTabID,
  recentFileTargets,
  selectedFilePath,
  selectedFileTarget,
  fileWorkbenchOpen,
  fileWorkbenchRevision,
  fileEditorRevealRevision,
  fileEditorDiskChangeRevision,
}

export function clearRecentFileTargets(): void {
  setRecentFileTargets([])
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
  const key = projectDirectoryKey(directory)
  const hasMatchingOpenFile = openFileTabs().some(
    (tab) => !tab.target.attachment && !tab.target.sourceAbsolutePath && projectDirectoryKey(tab.target.directory) === key,
  )
  if (hasMatchingOpenFile) {
    setFileEditorDiskChangeRevision((current) => current + 1)
  }
}

export function requestOpenFileDiskCheck(change?: { directory: string; path: string; resourceID?: string }): void {
  for (const tab of openFileTabs()) {
    const target = tab.target
    const editor = ownerForTab(tab.id)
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

function normalizeFileEditorRange(range: SourceFileRange): SourceFileRange {
  if (
    !Number.isInteger(range.startLine) ||
    !Number.isInteger(range.endLine) ||
    range.startLine < 1 ||
    range.endLine < range.startLine
  ) {
    throw new Error("openFileEditor: range must be a positive inclusive line range")
  }
  if (
    range.startColumn !== undefined &&
    (!Number.isSafeInteger(range.startColumn) || range.startColumn < 1 || range.startLine !== range.endLine)
  ) {
    throw new Error("openFileEditor: startColumn must be a positive safe integer within a single-line range")
  }
  return {
    startLine: range.startLine,
    endLine: range.endLine,
    ...(range.startColumn === undefined ? {} : { startColumn: range.startColumn }),
  }
}

function fileEditorLocation(location?: FileRevealLocation): Pick<FileEditorTarget, "range" | "markdownSection"> {
  if (!location) return {}
  if ("markdownSection" in location) return { markdownSection: location.markdownSection }
  return { range: normalizeFileEditorRange(location) }
}

function normalizeFileEditorTarget(path: string, scope: FileOperationScope, location?: FileRevealLocation): FileEditorTarget {
  const next = String(path || "")
  const directory = scope.directory.trim()
  if (!next || !directory) throw new Error("openFileEditor: path and directory are required")
  return {
    path: normalizeProjectFilePath(next, directory),
    directory,
    ...fileEditorLocation(location),
  }
}

function normalizeSourceFileEditorTarget(
  absolutePath: string,
  scope: FileOperationScope,
  location?: FileRevealLocation,
  displayName?: string,
): FileEditorTarget {
  const sourceAbsolutePath = String(absolutePath || "")
  const directory = scope.directory.trim()
  if (!sourceAbsolutePath || !directory) {
    throw new Error("openSourceFileEditor: absolutePath and directory are required")
  }
  if (!isAbsoluteServerPath(sourceAbsolutePath)) {
    throw new Error("openSourceFileEditor: source path must be absolute")
  }
  return {
    path: sourceAbsolutePath,
    directory,
    sourceAbsolutePath,
    ...(displayName === undefined ? {} : { displayName }),
    ...fileEditorLocation(location),
  }
}

function sameFileEditorResource(left: FileEditorTarget | null, right: FileEditorTarget | null): boolean {
  return (
    left?.path === right?.path &&
    left?.attachment?.url === right?.attachment?.url &&
    left?.directory === right?.directory &&
    left?.sourceAbsolutePath === right?.sourceAbsolutePath
  )
}

function recordRecentFileTarget(target: FileEditorTarget | null): void {
  if (!target || target.attachment) return
  const snapshot: FileEditorTarget = {
    directory: target.directory,
    path: target.path,
    ...(target.sourceAbsolutePath ? { sourceAbsolutePath: target.sourceAbsolutePath } : {}),
    ...(target.displayName ? { displayName: target.displayName } : {}),
  }
  setRecentFileTargets((current) => {
    const filtered = current.filter((item) => !sameFileEditorResource(item, snapshot))
    return [snapshot, ...filtered].slice(0, MAX_RECENT_FILE_TARGETS)
  })
}

export function activateFileTab(tabID: string): boolean {
  const existing = openFileTabs().find((tab) => tab.id === tabID)
  if (!existing) return false
  setBlockedFileNavigation(undefined)
  setActiveFileTabID(tabID)
  recordRecentFileTarget(existing.target)
  return true
}

function commitOpenOrFocusFileTarget(target: FileEditorTarget, reveal: boolean): OpenFileTab {
  setBlockedFileNavigation(undefined)
  const key = fileEditorResourceKey(target)
  const tabs = openFileTabs()
  const existing = tabs.find((tab) => sameFileEditorResource(tab.target, target))
  if (existing) {
    const nextReveal = reveal ? existing.revealRevision + 1 : existing.revealRevision
    const updated: OpenFileTab = {
      ...existing,
      resourceKey: key,
      target,
      revealRevision: nextReveal,
    }
    setOpenFileTabs((current) => current.map((tab) => (tab.id === existing.id ? updated : tab)))
    setActiveFileTabID(existing.id)
    recordRecentFileTarget(target)
    if (reveal) setFileEditorRevealRevision((value) => value + 1)
    return updated
  }
  const created: OpenFileTab = {
    id: `file:${randomUUID()}`,
    resourceKey: key,
    target,
    revealRevision: reveal ? 1 : 0,
  }
  setOpenFileTabs((current) => [...current, created])
  setActiveFileTabID(created.id)
  recordRecentFileTarget(target)
  if (reveal) setFileEditorRevealRevision((value) => value + 1)
  return created
}

function removeFileTabByID(tabID: string): void {
  const current = openFileTabs()
  const index = current.findIndex((tab) => tab.id === tabID)
  if (index < 0) return
  const remaining = current.filter((tab) => tab.id !== tabID)
  setBlockedFileNavigation(undefined)
  setOpenFileTabs(remaining)
  if (activeFileTabID() === tabID) {
    const fallback = remaining[index - 1] ?? remaining[index] ?? null
    setActiveFileTabID(fallback?.id ?? null)
  }
}

interface OwnerSnapshot {
  tabID: string
  target: FileEditorTarget | null
  owner: FileEditorNavigationOwner
  approvedRevision: number
}

async function prepareOwnersDecision(
  tabIDs: readonly string[],
  applyCommit: () => void,
  authority: ApiAuthority,
  boundary?: FileEditorCommitBoundary,
): Promise<FileEditorClosePreparation> {
  assertApiAuthorityCurrent(authority)
  if (fileEditorReserved()) return { status: "busy" }
  const generation = ++fileEditorNavigationGeneration

  const candidates: Array<{ tabID: string; target: FileEditorTarget | null; owner: FileEditorNavigationOwner }> = []
  const seenOwners = new Set<FileEditorNavigationOwner>()
  for (const tabID of tabIDs) {
    const tab = openFileTabs().find((item) => item.id === tabID)
    const owner = ownerForTab(tabID)
    if (owner && !seenOwners.has(owner)) {
      seenOwners.add(owner)
      candidates.push({ tabID, target: tab?.target ?? null, owner })
    }
  }
  if (tabIDs.length === 0) {
    const unkeyed = fileEditorOwners.get(UNKEYED_OWNER_ID)
    if (unkeyed) {
      candidates.push({ tabID: UNKEYED_OWNER_ID, target: null, owner: unkeyed })
    }
  }

  for (const item of candidates) {
    if (item.owner.isBusy()) return { status: "busy" }
  }

  const preparation = { phase: "preparing" } as const
  setFileEditorAdmission(preparation)
  const confirmed: OwnerSnapshot[] = []
  try {
    for (const item of candidates) {
      if (item.owner.isDirty() && item.tabID !== UNKEYED_OWNER_ID && activeFileTabID() !== item.tabID) {
        setActiveFileTabID(item.tabID)
      }
      const revision = await item.owner.confirmLeave()
      assertApiAuthorityCurrent(authority)
      if (revision === null) return { status: "cancelled" }
      if (
        generation !== fileEditorNavigationGeneration ||
        fileEditorAdmission() !== preparation ||
        (boundary && !boundary.isCurrent())
      ) {
        return { status: "superseded" }
      }
      const currentOwner = item.tabID === UNKEYED_OWNER_ID ? fileEditorOwners.get(UNKEYED_OWNER_ID) : ownerForTab(item.tabID)
      const currentTab = item.tabID === UNKEYED_OWNER_ID ? null : openFileTabs().find((tab) => tab.id === item.tabID) ?? null
      if (
        currentOwner !== item.owner ||
        !sameFileEditorResource(item.target, currentTab?.target ?? null) ||
        item.owner.getRevision() !== revision
      ) {
        return { status: "superseded" }
      }
      if (item.owner.isBusy()) return { status: "busy" }
      confirmed.push({ ...item, approvedRevision: revision })
    }

    if (
      generation !== fileEditorNavigationGeneration ||
      fileEditorAdmission() !== preparation ||
      (boundary && !boundary.isCurrent())
    ) {
      return { status: "superseded" }
    }

    const reservation = { phase: "reserved" } as const
    setFileEditorAdmission(reservation)
    const release = () => {
      if (fileEditorAdmission() === reservation) setFileEditorAdmission(undefined)
    }
    const isCurrent = () => {
      if (
        fileEditorAdmission() !== reservation ||
        generation !== fileEditorNavigationGeneration ||
        !isApiAuthorityCurrent(authority) ||
        (boundary && !boundary.isCurrent())
      ) {
        return false
      }
      for (const snap of confirmed) {
        const currentOwner = snap.tabID === UNKEYED_OWNER_ID ? fileEditorOwners.get(UNKEYED_OWNER_ID) : ownerForTab(snap.tabID)
        const currentTab = snap.tabID === UNKEYED_OWNER_ID ? null : openFileTabs().find((tab) => tab.id === snap.tabID) ?? null
        if (
          currentOwner !== snap.owner ||
          !sameFileEditorResource(snap.target, currentTab?.target ?? null) ||
          snap.owner.getRevision() !== snap.approvedRevision
        ) {
          return false
        }
      }
      return true
    }

    return {
      status: "ready",
      handle: {
        isCurrent,
        commit: () => {
          if (fileEditorAdmission() !== reservation) return
          batch(() => {
            applyCommit()
            try {
              boundary?.commit()
            } finally {
              release()
            }
          })
        },
        release,
      },
    }
  } finally {
    if (fileEditorAdmission() === preparation) setFileEditorAdmission(undefined)
  }
}

export function prepareFileEditorClose(boundary?: FileEditorCommitBoundary): Promise<FileEditorClosePreparation> {
  const tabIDs = openFileTabs().map((tab) => tab.id)
  return prepareOwnersDecision(
    tabIDs,
    () => {
      setBlockedFileNavigation(undefined)
      setOpenFileTabs([])
      setActiveFileTabID(null)
    },
    captureApiAuthority(),
    boundary,
  )
}

async function openOrFocusFileTarget(
  target: FileEditorTarget,
  authority: ApiAuthority,
  boundary?: FileEditorCommitBoundary,
  reveal = true,
): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  const current = selectedFileTarget()
  const revealRevision = fileEditorRevealRevision()
  if (fileEditorReserved()) {
    if (current && selectedFileTarget() === current && fileEditorRevealRevision() === revealRevision && isApiAuthorityCurrent(authority)) {
      setBlockedFileNavigation({ target: current, authority, revealRevision })
    }
    return false
  }
  fileEditorNavigationGeneration += 1
  if (boundary && !boundary.isCurrent()) return false
  batch(() => {
    commitOpenOrFocusFileTarget(target, reveal)
    boundary?.commit()
  })
  return true
}

export function registerFileEditorBeforeNavigate(owner: FileEditorNavigationOwner, tabID?: string): () => void {
  const key = tabID ?? UNKEYED_OWNER_ID
  const existing = fileEditorOwners.get(key)
  if (existing && existing !== owner) {
    throw new Error("File editor already has a navigation decision owner")
  }
  fileEditorOwners.set(key, owner)
  setFileEditorOwnersVersion((version) => version + 1)
  return () => {
    if (fileEditorOwners.get(key) === owner) {
      fileEditorOwners.delete(key)
      setFileEditorOwnersVersion((version) => version + 1)
    }
  }
}

export function openFileEditor(path: string, scope: FileOperationScope, location?: FileRevealLocation): Promise<boolean> {
  const authority = scope.authority ?? captureApiAuthority()
  return openOrFocusFileTarget(normalizeFileEditorTarget(path, scope, location), authority)
}

export function openStoredDocument(
  attachment: StoredAttachmentReference,
  authority: ApiAuthority,
  boundary: FileEditorCommitBoundary,
): Promise<boolean> {
  return openOrFocusFileTarget(
    {
      path: attachment.url,
      displayName: attachment.filename,
      directory: activeProjectDirectory(),
      attachment,
    },
    authority,
    boundary,
  )
}

/** Citations share the same resource identity as direct opens. */
export function openFileReference(
  path: string,
  scope: FileOperationScope,
  location?: FileRevealLocation,
  document?: FileDocumentOrigin,
): Promise<boolean> {
  const authority = scope.authority ?? captureApiAuthority()
  const absolute = isAbsoluteServerPath(path)
  const relative = absolute ? relativePathFrom(scope.directory.trim(), path) : path
  const target =
    absolute && !relative
      ? normalizeSourceFileEditorTarget(path, scope, location)
      : normalizeFileEditorTarget(relative, scope, location)
  if (document) {
    const source = document.target
    if (selectedFileTarget() !== source) return Promise.resolve(false)
    if (sameFileEditorResource(source, target)) target.previousDocument = source.previousDocument
    else {
      const { path, directory, sourceAbsolutePath, displayName, previousDocument } = source
      target.previousDocument = {
        path,
        directory,
        sourceAbsolutePath,
        displayName,
        previousDocument,
        documentPosition: document.position,
      }
    }
  }
  return openOrFocusFileTarget(target, authority)
}

export function returnToFileDocument(): Promise<boolean> {
  const previous = selectedFileTarget()?.previousDocument
  return previous ? openOrFocusFileTarget(previous, captureApiAuthority()) : Promise.resolve(false)
}

/** Following a link projects the source into a new entry with the same
 * predecessor. A path alone cannot distinguish repeated visits to a page. */
export function currentFileDocumentEntry(source: FileEditorTarget): FileEditorTarget | undefined {
  const current = selectedFileTarget()
  if (!current || current.directory !== source.directory) return
  if (current === source) return current
  for (let entry = current.previousDocument; entry; entry = entry.previousDocument) {
    if (entry.directory !== source.directory) return
    if (entry.previousDocument === source.previousDocument && sameFileEditorResource(entry, source)) return entry
  }
}

export function openSourceFileEditor(
  absolutePath: string,
  scope: FileOperationScope,
  location?: FileRevealLocation,
  displayName?: string,
): Promise<boolean> {
  const authority = scope.authority ?? captureApiAuthority()
  return openOrFocusFileTarget(normalizeSourceFileEditorTarget(absolutePath, scope, location, displayName), authority)
}

export async function closeFileTab(tabID: string, boundary?: FileEditorCommitBoundary): Promise<boolean> {
  const authority = captureApiAuthority()
  const existing = openFileTabs().find((tab) => tab.id === tabID)
  if (!existing) {
    if (boundary && !boundary.isCurrent()) return false
    boundary?.commit()
    return true
  }
  const current = selectedFileTarget()
  const revealRevision = fileEditorRevealRevision()
  const result = await prepareOwnersDecision([tabID], () => removeFileTabByID(tabID), authority, boundary)
  if (result.status !== "ready") {
    if (
      result.status === "busy" &&
      current &&
      selectedFileTarget() === current &&
      fileEditorRevealRevision() === revealRevision &&
      isApiAuthorityCurrent(authority)
    ) {
      setBlockedFileNavigation({ target: current, authority, revealRevision })
    }
    return false
  }
  try {
    assertApiAuthorityCurrent(authority)
    if (!result.handle.isCurrent()) return false
    result.handle.commit()
    return true
  } finally {
    result.handle.release()
  }
}

export async function closeFileEditor(boundary?: FileEditorCommitBoundary): Promise<boolean> {
  const authority = captureApiAuthority()
  const current = selectedFileTarget()
  const revealRevision = fileEditorRevealRevision()
  const result = await prepareFileEditorClose(boundary)
  if (result.status !== "ready") {
    if (
      result.status === "busy" &&
      current &&
      selectedFileTarget() === current &&
      fileEditorRevealRevision() === revealRevision &&
      isApiAuthorityCurrent(authority)
    ) {
      setBlockedFileNavigation({ target: current, authority, revealRevision })
    }
    return false
  }
  try {
    assertApiAuthorityCurrent(authority)
    if (!result.handle.isCurrent()) return false
    result.handle.commit()
    return true
  } finally {
    result.handle.release()
  }
}

/** Keep the same editor tabs across a project launch without stealing focus. */
export async function retainFileEditor(boundary: FileEditorCommitBoundary): Promise<boolean> {
  const authority = captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (fileEditorReserved()) return false
  for (const owner of fileEditorOwners.values()) {
    if (owner.isBusy()) return false
  }
  if (!boundary.isCurrent()) return false
  boundary.commit()
  return true
}

async function admitFileMutation(
  path: string,
  scope: FileOperationScope,
  applyCommit: () => void,
  authority: ApiAuthority,
): Promise<FileEditorCloseHandle | undefined> {
  assertApiAuthorityCurrent(authority)
  assertFileEditorAvailable()
  const affected = openFileTabs().filter(
    (tab) =>
      !tab.target.sourceAbsolutePath &&
      !tab.target.attachment &&
      tab.target.directory === scope.directory.trim() &&
      descendantSuffix(tab.target.path, path, scope.directory) !== null,
  )
  if (affected.length === 0) return
  const prepared = await prepareOwnersDecision(
    affected.map((tab) => tab.id),
    applyCommit,
    authority,
  )
  if (prepared.status !== "ready") throw new FileEditorAdmissionError(prepared.status)
  return prepared.handle
}

async function droppedFilePayload(file: File): Promise<FileUploadPayload> {
  return {
    name: file.name,
    contentBase64: uint8ToBase64(new Uint8Array(await file.arrayBuffer())),
    mimeType: file.type || undefined,
  }
}

function fileQueryPath(path: string, params: Record<string, string>, scope: FileOperationScope): string {
  const directory = scope.directory.trim()
  if (!directory) throw new Error("fileQueryPath: directory is required")
  const query = new URLSearchParams({ ...params, directory })
  return `${path}?${query.toString()}`
}

export async function loadFileDirectory(path: string, scope: FileOperationScope): Promise<FileListingNode[]> {
  const authority = scope.authority ?? captureApiAuthority()
  return (await apiJson(fileQueryPath("file", { path }, scope), { authority })) as FileListingNode[]
}

export async function uploadDroppedFiles(
  targetDir: string,
  files: File[],
  scope: FileOperationScope,
): Promise<FileUploadResult[]> {
  assertFileEditorAvailable()
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const payloads = await Promise.all(files.map(droppedFilePayload))
  assertFileEditorAvailable()
  const result = (await apiJson(projectScopedPath("file/upload", scope.directory), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetDir, files: payloads }),
  })) as FileUploadResult[]
  bumpFileWorkbenchRevision()
  return result
}

export async function createFileItem(input: FileCreateRequest, scope: FileOperationScope): Promise<FileNode> {
  assertFileEditorAvailable()
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const result = (await apiJson(projectScopedPath("file/item", scope.directory), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })) as FileNode
  bumpFileWorkbenchRevision()
  return result
}

export async function moveFileItem(path: string, newPath: string, scope: FileOperationScope): Promise<FileMoveResult> {
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  let result: FileMoveResult
  const admission = await admitFileMutation(
    path,
    scope,
    () => {
      setOpenFileTabs((tabs) =>
        tabs.map((tab) => {
          if (
            tab.target.sourceAbsolutePath ||
            tab.target.attachment ||
            tab.target.directory !== scope.directory.trim()
          ) {
            return tab
          }
          const suffix = descendantSuffix(tab.target.path, result.previousPath, scope.directory)
          if (suffix === null) return tab
          const nextPath = suffix
            ? joinWorkbenchPath(result.path, suffix, scope.directory)
            : normalizeProjectFilePath(result.path, scope.directory)
          const nextTarget: FileEditorTarget = { ...tab.target, path: nextPath }
          return {
            ...tab,
            resourceKey: fileEditorResourceKey(nextTarget),
            target: nextTarget,
          }
        }),
      )
    },
    authority,
  )
  try {
    if (!admission) assertFileEditorAvailable()
    result = (await apiJson(projectScopedPath("file/item", scope.directory), {
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, newPath }),
    })) as FileMoveResult
    admission?.commit()
    setRecentFileTargets((current) =>
      current.map((item) => {
        if (item.sourceAbsolutePath || item.attachment || item.directory !== scope.directory.trim()) return item
        const suffix = descendantSuffix(item.path, result.previousPath, scope.directory)
        if (suffix === null) return item
        return {
          ...item,
          path: suffix
            ? joinWorkbenchPath(result.path, suffix, scope.directory)
            : normalizeProjectFilePath(result.path, scope.directory),
        }
      }),
    )
    bumpFileWorkbenchRevision()
    return result
  } finally {
    admission?.release()
  }
}

export async function copyFileItem(path: string, newPath: string, scope: FileOperationScope): Promise<FileCopyResult> {
  assertFileEditorAvailable()
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const result = (await apiJson(projectScopedPath("file/item/copy", scope.directory), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, newPath }),
  })) as FileCopyResult
  bumpFileWorkbenchRevision()
  return result
}

export async function deleteFileItem(path: string, scope: FileOperationScope): Promise<FileDeleteResult> {
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const admission = await admitFileMutation(
    path,
    scope,
    () => {
      const surviving = openFileTabs().filter(
        (tab) =>
          tab.target.sourceAbsolutePath ||
          tab.target.attachment ||
          tab.target.directory !== scope.directory.trim() ||
          descendantSuffix(tab.target.path, path, scope.directory) === null,
      )
      setOpenFileTabs(surviving)
      const activeID = activeFileTabID()
      if (activeID && !surviving.some((tab) => tab.id === activeID)) {
        setActiveFileTabID(surviving[surviving.length - 1]?.id ?? null)
      }
    },
    authority,
  )
  try {
    if (!admission) assertFileEditorAvailable()
    const result = (await apiJson(fileQueryPath("file/item", { path }, scope), {
      authority,
      method: "DELETE",
    })) as FileDeleteResult
    admission?.commit()
    setRecentFileTargets((current) =>
      current.filter(
        (item) =>
          item.sourceAbsolutePath ||
          item.attachment ||
          item.directory !== scope.directory.trim() ||
          descendantSuffix(item.path, path, scope.directory) === null,
      ),
    )
    bumpFileWorkbenchRevision()
    return result
  } finally {
    admission?.release()
  }
}
