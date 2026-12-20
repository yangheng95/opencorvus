import { batch, createSignal } from "solid-js"
import type {
  FileContent as SdkFileContent,
  FileCopyData,
  FileCopyResponse,
  FileCreateData,
  FileCreateResponse,
  FileDeleteResponse,
  FileListResponse,
  FileStatData,
  FileStatResponse,
  FileMoveData,
  FileMoveResponse,
  FileUploadData,
  FileUploadResponse,
  FileNode as SdkFileNode,
  FileListingNode as SdkFileListingNode,
  SourceFileRange,
} from "@opencorvus-ai/sdk"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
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
import {
  isAbsoluteServerPath,
  isWindowsPath,
  normalizeProjectFilePath,
  pathWithForwardSeparators,
  shortestDistinctPathSuffixLengths,
} from "../utils/server-path"
import { relativePathFrom } from "../utils/tool"

export type FileNode = SdkFileNode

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

type FileUploadPayload = FileUploadData["body"]["files"][number]
export type FileUploadResult = FileUploadResponse[number]
export type FileCreateRequest = FileCreateData["body"]
export type FileMoveResult = FileMoveResponse
export type FileCopyResult = FileCopyResponse
export type FileDeleteResult = FileDeleteResponse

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
  readonly id: string
  readonly target: FileEditorTarget
}

export interface FileEditorNavigationOwner {
  confirmLeave: () => Promise<number | null>
  getRevision: () => number
  isBusy: () => boolean
  isDirty: () => boolean
  save?: () => Promise<boolean>
  getDraftText?: () => string | undefined
  resourceID?: () => string | undefined
  previewPaths?: () => Iterable<string>
  requestDiskCheck?: (previewPaths?: readonly string[]) => void
}

export interface FileEditorCommitBoundary {
  isCurrent: () => boolean
  commit: () => void
}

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
const [fileEditorRevealRevision, setFileEditorRevealRevision] = createSignal(0)
const [fileEditorSplitOpenRequest, setFileEditorSplitOpenRequest] = createSignal<{
  tabID: string
  revision: number
} | null>(null)
let splitOpenRequestSeq = 0
const [fileEditorDiskChangeRevision, setFileEditorDiskChangeRevision] = createSignal(0)
const [blockedFileNavigation, setBlockedFileNavigation] = createSignal<{
  tabID: string
  target: FileEditorTarget
  authority: ApiAuthority
  revealRevision: number
}>()

let fileEditorNavigationGeneration = 0
const [fileEditorAdmission, setFileEditorAdmission] = createSignal<{ phase: "preparing" | "reserved" }>()
export const fileEditorAdmissionPhase = () => fileEditorAdmission()?.phase ?? "idle"
export const fileEditorReserved = () => fileEditorAdmissionPhase() === "reserved"

function assertFileEditorAvailable(): void {
  if (fileEditorReserved()) throw new FileEditorAdmissionError("busy")
}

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

export function fileEditorNavigationBlockedTabID(): string | null {
  const blocked = blockedFileNavigation()
  if (!blocked) return null
  const current = fileTargetForTab(blocked.tabID)
  if (
    current &&
    current === blocked.target &&
    blocked.revealRevision === fileEditorRevealRevision() &&
    isApiAuthorityCurrent(blocked.authority)
  ) {
    return blocked.tabID
  }
  return null
}

export function fileEditorNavigationBlocked(): boolean {
  return fileEditorNavigationBlockedTabID() !== null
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

function normalizeFileEditorTarget(
  path: string,
  scope: FileOperationScope,
  location?: FileRevealLocation,
): FileEditorTarget {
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

function sameFileEditorTarget(left: FileEditorTarget | null, right: FileEditorTarget | null): boolean {
  return (
    sameFileEditorResource(left, right) &&
    left?.displayName === right?.displayName &&
    left?.markdownSection === right?.markdownSection &&
    left?.documentPosition === right?.documentPosition &&
    left?.previousDocument === right?.previousDocument &&
    left?.range?.startLine === right?.range?.startLine &&
    left?.range?.endLine === right?.range?.endLine &&
    left?.range?.startColumn === right?.range?.startColumn
  )
}

function nextActiveFileTabAfterRemoval(
  current: readonly OpenFileTab[],
  removedIDs: ReadonlySet<string>,
  currentActiveID: string | null,
): string | null {
  const remaining = current.filter((tab) => !removedIDs.has(tab.id))
  if (remaining.length === 0) return null
  if (currentActiveID && remaining.some((tab) => tab.id === currentActiveID)) return currentActiveID
  const remainingIDs = new Set(remaining.map((tab) => tab.id))
  const activeIndex = current.findIndex((tab) => tab.id === currentActiveID)
  const previousTab =
    activeIndex < 0
      ? undefined
      : current
          .slice(0, activeIndex)
          .reverse()
          .find((tab) => remainingIDs.has(tab.id))
  const nextTab = current.slice(Math.max(0, activeIndex + 1)).find((tab) => remainingIDs.has(tab.id))
  return previousTab?.id ?? nextTab?.id ?? remaining[0]!.id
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

interface TabAdmissionSnapshot {
  readonly tabID: string
  readonly target: FileEditorTarget
  readonly owner: FileEditorNavigationOwner | undefined
  approvedRevision: number
}

async function prepareFileTabsAdmission(input: {
  affectedTabIDs: readonly string[]
  needsDecision: boolean
  apply: () => void
  authority: ApiAuthority
  boundary?: FileEditorCommitBoundary
}): Promise<FileEditorClosePreparation> {
  const { affectedTabIDs, needsDecision, apply, authority, boundary } = input
  assertApiAuthorityCurrent(authority)
  if (fileEditorReserved()) return { status: "busy" }

  const generation = ++fileEditorNavigationGeneration
  const tabs = openFileTabs()
  const owners = fileEditorOwners()
  const snapshots: TabAdmissionSnapshot[] = []
  for (const tabID of affectedTabIDs) {
    const tab = tabs.find((item) => item.id === tabID)
    if (!tab) continue
    const owner = owners.get(tabID)
    if (owner?.isBusy()) return { status: "busy" }
    snapshots.push({ tabID, target: tab.target, owner, approvedRevision: owner?.getRevision() ?? 0 })
  }

  const preparation = { phase: "preparing" } as const
  setFileEditorAdmission(preparation)

  const snapshotsCurrent = (): boolean => {
    const latestOwners = fileEditorOwners()
    for (const snap of snapshots) {
      const currentTarget = fileTargetForTab(snap.tabID)
      const currentOwner = latestOwners.get(snap.tabID)
      if (!sameFileEditorResource(snap.target, currentTarget)) return false
      if (currentOwner !== snap.owner) return false
      if (snap.owner && snap.owner.getRevision() !== snap.approvedRevision) return false
    }
    return true
  }

  try {
    for (const snap of snapshots) {
      if (needsDecision && snap.owner) {
        const revision = await snap.owner.confirmLeave()
        assertApiAuthorityCurrent(authority)
        if (revision === null) return { status: "cancelled" }
        snap.approvedRevision = revision
      } else if (snap.owner) {
        snap.approvedRevision = snap.owner.getRevision()
      }
      if (
        generation !== fileEditorNavigationGeneration ||
        fileEditorAdmission() !== preparation ||
        (boundary && !boundary.isCurrent()) ||
        !snapshotsCurrent()
      ) {
        return { status: "superseded" }
      }
    }

    for (const snap of snapshots) {
      if (snap.owner?.isBusy()) return { status: "busy" }
    }

    const reservation = { phase: "reserved" } as const
    setFileEditorAdmission(reservation)
    const release = () => {
      if (fileEditorAdmission() === reservation) setFileEditorAdmission(undefined)
    }
    return {
      status: "ready",
      handle: {
        isCurrent: () =>
          fileEditorAdmission() === reservation &&
          generation === fileEditorNavigationGeneration &&
          snapshotsCurrent() &&
          isApiAuthorityCurrent(authority) &&
          (!boundary || boundary.isCurrent()),
        commit: () => {
          if (fileEditorAdmission() !== reservation) return
          batch(() => {
            setBlockedFileNavigation(undefined)
            apply()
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

async function runTabAdmission(input: {
  affectedTabIDs: readonly string[]
  needsDecision: boolean
  apply: () => void
  authority: ApiAuthority
  boundary?: FileEditorCommitBoundary
  reveal?: boolean
  blockedTabID?: string
}): Promise<boolean> {
  const blockedID = input.blockedTabID
  const blockedTarget = blockedID ? fileTargetForTab(blockedID) : null
  const revealRevision = fileEditorRevealRevision()
  const result = await prepareFileTabsAdmission(input)
  if (result.status !== "ready") {
    if (
      result.status === "busy" &&
      blockedID &&
      blockedTarget &&
      fileTargetForTab(blockedID) === blockedTarget &&
      fileEditorRevealRevision() === revealRevision &&
      isApiAuthorityCurrent(input.authority)
    ) {
      setBlockedFileNavigation({
        tabID: blockedID,
        target: blockedTarget,
        authority: input.authority,
        revealRevision,
      })
    }
    return false
  }
  try {
    assertApiAuthorityCurrent(input.authority)
    if (!result.handle.isCurrent()) return false
    batch(() => {
      result.handle.commit()
      if (input.reveal) setFileEditorRevealRevision((value) => value + 1)
    })
    return true
  } finally {
    result.handle.release()
  }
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

export { fileEditorSplitOpenRequest }

export interface OpenFileEditorOptions {
  split?: boolean
}

async function openOrFocusFileTarget(
  target: FileEditorTarget,
  authority: ApiAuthority,
  boundary?: FileEditorCommitBoundary,
  reveal = true,
  options?: OpenFileEditorOptions,
): Promise<boolean> {
  const openInSplit = Boolean(options?.split)
  const existing = openFileTabs().find((tab) => sameFileEditorResource(tab.target, target))
  if (existing) {
    return runTabAdmission({
      affectedTabIDs: [existing.id],
      needsDecision: false,
      apply: () => {
        if (!sameFileEditorTarget(existing.target, target)) {
          setOpenFileTabs((current) => current.map((tab) => (tab.id === existing.id ? { ...tab, target } : tab)))
        }
        if (openInSplit) {
          if (!activeFileTabID()) setActiveFileTabID(existing.id)
          setFileEditorSplitOpenRequest({ tabID: existing.id, revision: ++splitOpenRequestSeq })
        } else {
          setActiveFileTabID(existing.id)
        }
      },
      authority,
      boundary,
      reveal: openInSplit ? false : reveal,
      blockedTabID: existing.id,
    })
  }

  return runTabAdmission({
    affectedTabIDs: [],
    needsDecision: false,
    apply: () => {
      const id = `file:${randomUUID()}`
      setOpenFileTabs((current) => [...current, { id, target }])
      if (openInSplit) {
        if (!activeFileTabID()) setActiveFileTabID(id)
        setFileEditorSplitOpenRequest({ tabID: id, revision: ++splitOpenRequestSeq })
      } else {
        setActiveFileTabID(id)
      }
    },
    authority,
    boundary,
    reveal: openInSplit ? false : reveal,
  })
}

async function replaceFileTabTarget(
  tabID: string,
  target: FileEditorTarget,
  authority: ApiAuthority,
  boundary?: FileEditorCommitBoundary,
  reveal = true,
): Promise<boolean> {
  const existing = fileTabByID(tabID)
  if (!existing) return openOrFocusFileTarget(target, authority, boundary, reveal)
  const sameResource = sameFileEditorResource(existing.target, target)
  return runTabAdmission({
    affectedTabIDs: [tabID],
    needsDecision: !sameResource,
    apply: () => {
      // If navigating in-place lands on a resource already open in another tab, focus that tab
      // and close the replaced source tab so each physical file has at most one live tab owner.
      const duplicate = openFileTabs().find((tab) => tab.id !== tabID && sameFileEditorResource(tab.target, target))
      if (duplicate) {
        setOpenFileTabs((current) =>
          current
            .filter((tab) => tab.id !== tabID)
            .map((tab) => (tab.id === duplicate.id ? { ...tab, target } : tab)),
        )
        setActiveFileTabID(duplicate.id)
        return
      }
      if (!sameFileEditorTarget(existing.target, target)) {
        setOpenFileTabs((current) => current.map((tab) => (tab.id === tabID ? { ...tab, target } : tab)))
      }
      setActiveFileTabID(tabID)
    },
    authority,
    boundary,
    reveal,
    blockedTabID: tabID,
  })
}

export function openFileEditor(
  path: string,
  scope: FileOperationScope,
  location?: FileRevealLocation,
  options?: OpenFileEditorOptions,
): Promise<boolean> {
  const authority = scope.authority ?? captureApiAuthority()
  return openOrFocusFileTarget(normalizeFileEditorTarget(path, scope, location), authority, undefined, true, options)
}

export function openStoredDocument(
  attachment: StoredAttachmentReference,
  authority: ApiAuthority,
  boundary: FileEditorCommitBoundary,
) {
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
  options?: OpenFileEditorOptions,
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
    const sourceTab = openFileTabs().find((tab) => tab.target === source)
    if (!sourceTab) return Promise.resolve(false)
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
    return replaceFileTabTarget(sourceTab.id, target, authority)
  }
  return openOrFocusFileTarget(target, authority, undefined, true, options)
}

export function returnToFileDocument(tabID?: string): Promise<boolean> {
  const resolvedID = tabID ?? activeFileTabID()
  if (!resolvedID) return Promise.resolve(false)
  const previous = fileTargetForTab(resolvedID)?.previousDocument
  return previous ? replaceFileTabTarget(resolvedID, previous, captureApiAuthority()) : Promise.resolve(false)
}

/** Following a link projects the source into a new entry with the same
 * predecessor. A path alone cannot distinguish repeated visits to a page. */
export function currentFileDocumentEntry(source: FileEditorTarget, tabID?: string): FileEditorTarget | undefined {
  const candidates = tabID
    ? [fileTargetForTab(tabID)].filter((item): item is FileEditorTarget => !!item)
    : [selectedFileTarget(), ...openFileTabs().map((tab) => tab.target)].filter(
        (item): item is FileEditorTarget => !!item,
      )
  for (const current of candidates) {
    if (current.directory !== source.directory) continue
    if (current === source) return current
    for (let entry = current.previousDocument; entry; entry = entry.previousDocument) {
      if (entry.directory !== source.directory) break
      if (entry.previousDocument === source.previousDocument && sameFileEditorResource(entry, source)) return entry
    }
  }
  return undefined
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

export function closeFileTab(tabID: string, boundary?: FileEditorCommitBoundary): Promise<boolean> {
  const existing = fileTabByID(tabID)
  if (!existing) {
    return runTabAdmission({
      affectedTabIDs: [],
      needsDecision: false,
      apply: () => {},
      authority: captureApiAuthority(),
      boundary,
      reveal: false,
    })
  }
  return runTabAdmission({
    affectedTabIDs: [tabID],
    needsDecision: true,
    apply: () => {
      const removed = new Set([tabID])
      const nextActive = nextActiveFileTabAfterRemoval(openFileTabs(), removed, activeFileTabID())
      setOpenFileTabs((current) => current.filter((tab) => tab.id !== tabID))
      setActiveFileTabID(nextActive)
    },
    authority: captureApiAuthority(),
    boundary,
    reveal: false,
    blockedTabID: tabID,
  })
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

type FileSelection = Pick<FileNode, "path" | "entryKind" | "entryIdentity">

function mutationSource(item: FileSelection) {
  return { path: item.path, expectedEntryIdentity: item.entryIdentity, expectedEntryKind: item.entryKind }
}

export async function uploadDroppedFiles(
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

export async function createFileItem(input: FileCreateRequest, scope: FileOperationScope): Promise<FileNode> {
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

export async function moveFileItem(item: FileSelection, newPath: string, scope: FileOperationScope): Promise<FileMoveResult> {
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

export async function copyFileItem(path: string, newPath: string, scope: FileOperationScope): Promise<FileCopyResult> {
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

export async function deleteFileItem(item: FileSelection, scope: FileOperationScope): Promise<FileDeleteResult> {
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
