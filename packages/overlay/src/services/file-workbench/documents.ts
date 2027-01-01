import { createSignal } from "solid-js"
import type { SourceFileRange } from "@opencorvus-ai/sdk"
import { captureApiAuthority, type ApiAuthority } from "../api"
import { activeProjectDirectory } from "../project-directory"
import type { StoredAttachmentReference } from "../attachment-reference"
import type { FileRevealLocation } from "../../utils/file-reference"
import { randomUUID } from "../../utils/random-id"
import { classifyProjectPathInput, isAbsoluteServerPath, normalizeProjectFilePath } from "../../utils/server-path"
import { relativePathFrom } from "../../utils/tool"
import {
  sameFileEditorResource, type FileTabRegistry, type TabAdmission, type FileEditorTarget,
  type FileEditorCommitBoundary, type FileOperationScope, type FileDocumentOrigin,
} from "./tab-admission"

export interface OpenFileEditorOptions {
  split?: boolean
  zipMember?: import("@opencorvus-ai/util/zip-archive").ZipMemberLocation
  /** Passive background layout restoration must not steal focus or supersede user navigation. */
  passive?: boolean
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

export function normalizeFileEditorTarget(
  path: string,
  scope: FileOperationScope,
  location?: FileRevealLocation,
): FileEditorTarget {
  const next = String(path || "")
  const directory = scope.directory.trim()
  if (!next || !directory) throw new Error("openFileEditor: path and directory are required")
  if (classifyProjectPathInput(next, directory) === "rooted") {
    return normalizeSourceFileEditorTarget(next, scope, location)
  }
  return {
    path: normalizeProjectFilePath(next, directory),
    directory,
    historyID: randomUUID(),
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
    historyID: randomUUID(),
    sourceAbsolutePath,
    ...(displayName === undefined ? {} : { displayName }),
    ...fileEditorLocation(location),
  }
}

function sameFileEditorTarget(left: FileEditorTarget | null, right: FileEditorTarget | null): boolean {
  return (
    sameFileEditorResource(left, right) &&
    left?.attachment === right?.attachment &&
    left?.displayName === right?.displayName &&
    left?.markdownSection === right?.markdownSection &&
    left?.htmlFragment === right?.htmlFragment &&
    left?.documentPosition === right?.documentPosition &&
    left?.previousDocument === right?.previousDocument &&
    left?.range?.startLine === right?.range?.startLine &&
    left?.range?.endLine === right?.range?.endLine &&
    left?.range?.startColumn === right?.range?.startColumn
  )
}

export function createFileDocuments(
  { openFileTabs, setOpenFileTabs, activeFileTabID, setActiveFileTabID, fileTabByID, fileTargetForTab, selectedFileTarget }: FileTabRegistry,
  { runTabAdmission }: TabAdmission,
  onReselectActive?: (target: { directory: string; path: string }) => void,
) {
  const [fileEditorSplitOpenRequest, setFileEditorSplitOpenRequest] = createSignal<{
    tabID: string
    revision: number
  } | null>(null)
  let splitOpenRequestSeq = 0

  async function openOrFocusFileTarget(
    target: FileEditorTarget,
    authority: ApiAuthority,
    boundary?: FileEditorCommitBoundary,
    reveal = true,
    options?: OpenFileEditorOptions,
  ): Promise<boolean> {
    const openInSplit = Boolean(options?.split)
    const passive = Boolean(options?.passive)
    const effectiveReveal = passive ? false : reveal
    const existing = openFileTabs().find((tab) => sameFileEditorResource(tab.target, target))
    if (existing) {
      const alreadyActive = !openInSplit && activeFileTabID() === existing.id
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
            if (alreadyActive && !existing.target.attachment && !existing.target.sourceAbsolutePath) {
              onReselectActive?.({
                directory: existing.target.directory,
                path: existing.target.path,
              })
            }
          }
        },
        authority,
        boundary,
        reveal: effectiveReveal,
        revealTarget: () => ({ tabID: existing.id, split: openInSplit, zipMember: options?.zipMember }),
        blockedTabID: existing.id,
        passive,
      })
    }

    let createdID: string | null = null
    return runTabAdmission({
      affectedTabIDs: [],
      needsDecision: false,
      apply: () => {
        const id = `file:${randomUUID()}`
        createdID = id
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
      reveal: effectiveReveal,
      revealTarget: () => ({ tabID: createdID, split: openInSplit, zipMember: options?.zipMember }),
      passive,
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
    const duplicate = openFileTabs().find((tab) => tab.id !== tabID && sameFileEditorResource(tab.target, target))
    const preserveSourceTab = Boolean(duplicate && target.previousDocument)
    const affectedTabIDs = preserveSourceTab && duplicate ? [tabID, duplicate.id] : [tabID]
    return runTabAdmission({
      affectedTabIDs,
      needsDecision: !sameResource || preserveSourceTab,
      apply: () => {
        // Keep one live tab owner per physical file. When navigating in-tab with a
        // return history chain, retain the source tab so suspended ancestor previews survive.
        const currentDuplicate = openFileTabs().find((tab) => tab.id !== tabID && sameFileEditorResource(tab.target, target))
        if (currentDuplicate) {
          if (target.previousDocument) {
            setOpenFileTabs((current) =>
              current
                .filter((tab) => tab.id !== currentDuplicate.id)
                .map((tab) => (tab.id === tabID ? { ...tab, target } : tab)),
            )
            setActiveFileTabID(tabID)
            return
          }
          setOpenFileTabs((current) =>
            current
              .filter((tab) => tab.id !== tabID)
              .map((tab) => (tab.id === currentDuplicate.id ? { ...tab, target } : tab)),
          )
          setActiveFileTabID(currentDuplicate.id)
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
      revealTarget: () => ({ tabID: activeFileTabID(), split: false }),
      blockedTabID: tabID,
    })
  }

  function openFileEditor(
    path: string,
    scope: FileOperationScope,
    location?: FileRevealLocation,
    options?: OpenFileEditorOptions,
  ): Promise<boolean> {
    const authority = scope.authority ?? captureApiAuthority()
    return openOrFocusFileTarget(normalizeFileEditorTarget(path, scope, location), authority, undefined, true, options)
  }

  function openStoredDocument(
    attachment: StoredAttachmentReference,
    authority: ApiAuthority,
    boundary: FileEditorCommitBoundary,
    displayName?: string | (() => string),
  ) {
    return openOrFocusFileTarget(
      {
        path: attachment.url,
        get displayName() {
          return (typeof displayName === "function" ? displayName() : displayName) || attachment.filename
        },
        directory: activeProjectDirectory(),
        attachment,
      },
      authority,
      boundary,
    )
  }

  /** Citations share the same resource identity as direct opens. */
  function openFileReference(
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
      if (document.fragment !== undefined) target.htmlFragment = document.fragment
      if (sameFileEditorResource(source, target)) {
        target.historyID = source.historyID
        target.previousDocument = source.previousDocument
      } else {
        const sourceHistoryID = source.historyID ?? randomUUID()
        source.historyID = sourceHistoryID
        const { path, directory, sourceAbsolutePath, displayName, previousDocument, htmlFragment } = source
        target.previousDocument = {
          path,
          directory,
          historyID: sourceHistoryID,
          sourceAbsolutePath,
          displayName,
          previousDocument,
          htmlFragment,
          documentPosition: document.position,
        }
      }
      return replaceFileTabTarget(sourceTab.id, target, authority)
    }
    return openOrFocusFileTarget(target, authority, undefined, true, options)
  }

  function returnToFileDocument(tabID?: string): Promise<boolean> {
    const resolvedID = tabID ?? activeFileTabID()
    if (!resolvedID) return Promise.resolve(false)
    const previous = fileTargetForTab(resolvedID)?.previousDocument
    return previous ? replaceFileTabTarget(resolvedID, previous, captureApiAuthority()) : Promise.resolve(false)
  }

  /** Following a link projects the source into a new entry with the same
   * predecessor. A path alone cannot distinguish repeated visits to a page. */
  function currentFileDocumentEntry(source: FileEditorTarget, tabID?: string): FileEditorTarget | undefined {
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

  function openSourceFileEditor(
    absolutePath: string,
    scope: FileOperationScope,
    location?: FileRevealLocation,
    displayName?: string,
    options?: OpenFileEditorOptions,
  ): Promise<boolean> {
    const authority = scope.authority ?? captureApiAuthority()
    return openOrFocusFileTarget(
      normalizeSourceFileEditorTarget(absolutePath, scope, location, displayName),
      authority,
      undefined,
      true,
      options,
    )
  }

  return {
    fileEditorSplitOpenRequest, openFileEditor, openStoredDocument, openFileReference, returnToFileDocument,
    currentFileDocumentEntry, openSourceFileEditor,
  }
}
