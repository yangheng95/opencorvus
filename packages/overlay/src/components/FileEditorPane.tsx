import { batch, createEffect, createMemo, createResource, createSignal, createUniqueId, For, lazy, Match, on, onCleanup, Show, Suspense, Switch, untrack } from "solid-js"
import { base64ToUint8 } from "@opencorvus-ai/transport-protocol"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { baseMediaType, delimitedTextFormat } from "@opencorvus-ai/util/mime"
import { decodeText } from "@opencorvus-ai/util/text-decoding"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { ApiError, apiJson, apiRequest, assertApiAuthorityCurrent, captureApiAuthority, fetchResourceAsObjectUrl, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { getHostTransport } from "../services/host-transport-runtime"
import { jsonArtifactTree } from "../services/json-artifact"
import { settingsStore } from "../store/settings"
import { nativeOpen } from "../utils/native"
import { createDocumentReads, shareResourceRead, type SharedResourceRead } from "../services/shared-resource-read"
import { showAppDialog } from "../services/app-dialog"
import {
  activeFileTabID,
  bumpFileWorkbenchRevision,
  uploadDroppedFiles,
  closeFileTab,
  createFileItem,
  currentFileDocumentEntry,
  fileEditorDiskChangeRevision,
  fileEditorRevealRevision,
  fileEditorAdmissionPhase,
  fileEditorNavigationBlocked,
  fileEditorReserved,
  fileTargetForTab,
  observeFileEditorDiskChange,
  registerFileEditorBeforeNavigate,
  requestFileExplorerFolder,
  requestOpenFileDiskCheck,
  returnToFileDocument,
  type FileContent,
  type FileEditorTarget,
} from "../services/file-workbench"
import { projectScopedPath } from "../services/project-directory"
import { artifactExportBlob, downloadBlob } from "../services/file-download"
import { officeFormat } from "../utils/office-file"
import { createDocumentSelection, DocumentSelectionActions, observeMarkdownSelection } from "./DocumentSelectionActions"
import { documentName } from "../utils/document-selection"
import { sameTableOwner, type TableOwner } from "../utils/delimited-text-edit"
import { DocumentOutputActions } from "./DocumentOutputActions"
import type { DocumentOutputSource } from "../services/document-output"
import { MarkdownWritingToolbar } from "./MarkdownWritingToolbar"
import { MarkdownPreviewFind } from "./MarkdownPreviewFind"
import { createStreamingTextPartModel } from "./text-part-model"
import { syncMarkdownScroll } from "./markdown-scroll-sync"
import type { MarkdownCommand } from "../utils/markdown-edits"
import type { TaskMarker } from "../utils/markdown-source-map"
import { imageExtension, imageReferences, markdownImageTarget, validateImageDimensions } from "../utils/markdown-image-target"
import { OfficePreview } from "./OfficePreview"
import { activeDirectory, openProjectPathInEditor } from "../services/workspace"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { fileIconName } from "../utils/file-icon"
import { restoreRightDockFocus } from "../utils/right-dock-focus"
import { closeArtifactWorkspace, openArtifactWorkspace, topLayerPortalMount } from "../utils/top-layer"
import {
  classifyProjectPathInput,
  decodeMarkdownFilePath,
  isAbsoluteServerPath,
  isWindowsPath,
  normalizeProjectFilePath,
  parentProjectPath,
  pathWithForwardSeparators,
  projectFileLocation,
  projectWebResource,
  resolveDocumentFilePath,
} from "../utils/server-path"
import { currentConversationFileChangeSource } from "../utils/file-change-summary"
import { toolFileChangesFromState } from "../utils/tool-file-changes"
import { relativePathFrom } from "../utils/tool"
import type { MarkdownImageReader } from "./MarkdownDocumentImages"
import { bytesToArrayBuffer } from "../utils/binary"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { restoreFileDocumentPosition } from "../utils/file-reference"
import { extToLang } from "../utils/markdown"
import { StaticTextPart, type MarkdownNavigation, type MarkdownRenderedHandler } from "./TextPart"
import { MarkdownOutline } from "./MarkdownOutline"
import type { CodeEditorNavigation, CodeEditorSelectionInfo } from "./ui/CodeEditor"
import {
  documentChatTarget,
  formatFileContextForChat,
  formatFileLineReference,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import { copyText } from "../services/clipboard"
import {
  activeDocumentSymbolAtLine,
  extractDocumentSymbols,
  filterDocumentSymbols,
  type DocumentSymbol,
} from "../utils/document-symbols"
import { SearchField } from "./ui/SearchField"
import { Icon } from "./ui/Icon"
// CodeMirror and its Lezer grammars are only needed once a file is actually
// open. This pane stays mounted to keep its state, so the editor itself is what
// loads on demand.
const CodeEditor = lazy(async () => ({ default: (await import("./ui/CodeEditor")).CodeEditor }))
const PdfPreview = lazy(async () => ({ default: (await import("./PdfPreview")).PdfPreview }))
const WorkspaceHtmlPreview = lazy(async () => ({ default: (await import("./WorkspaceHtmlPreview")).WorkspaceHtmlPreview }))
const WorkspaceTablePreview = lazy(async () => ({ default: (await import("./WorkspaceTablePreview")).WorkspaceTablePreview }))
const TreeArtifact = lazy(async () => ({ default: (await import("./interactive-artifact/TreeArtifact")).TreeArtifact }))
import { Button } from "./ui/Button"
import { Badge } from "./ui/Badge"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { Dialog, dialogOpeningFocusTarget } from "./ui/Dialog"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Feedback } from "./ui/Feedback"
import { PreviewableImage } from "./ImagePreview"
import { TextDiffView } from "./DiffView"
import { compareText, type ComparisonHunk } from "../utils/text-comparison"
import {
  decideHunk, diskBaseForReview, migrateDecisions, ReviewConflict,
  type ComparisonMode, type DocumentReview, type ReviewSnapshot,
} from "../utils/document-review"
import { SegmentedControl } from "./ui/SegmentedControl"
import { isZipArchive } from "../services/zip-archive"
import { ZipPreview } from "./ZipPreview"

function fileContentPath(target: FileEditorTarget): string {
  const query = new URLSearchParams({
    path: target.sourceAbsolutePath || target.path,
    directory: target.directory,
  })
  if (!target.sourceAbsolutePath) query.set("includeDiff", "false")
  return `file/${target.sourceAbsolutePath ? "source-content" : "content"}?${query.toString()}`
}

async function readFileContent(target: FileEditorTarget | null, authority: ApiAuthority, signal?: AbortSignal): Promise<FileContent | null> {
  if (!target) return null
  if (target.attachment) {
    const { mime, size, filename } = target.attachment
    if (isDecodableText(mime, filename)) {
      const blob = await artifactExportBlob(target.attachment, { authority, signal })
      const bytes = new Uint8Array(await blob.arrayBuffer())
      try {
        return { type: "text", content: decodeText(bytes, mime), mimeType: mime, sizeBytes: size }
      } catch {
        return { type: "binary", content: "", mimeType: mime, sizeBytes: size }
      }
    }
    return { type: "binary", content: "", mimeType: mime, sizeBytes: size }
  }
  return (await apiJson(fileContentPath(target), { authority, signal })) as FileContent
}

async function readFileOriginal(resource: FileEditorTarget, authority: ApiAuthority, signal: AbortSignal): Promise<Blob> {
  if (resource.attachment) return artifactExportBlob(resource.attachment, { authority, signal })
  const requestPath = `file/download?${new URLSearchParams({
    path: resource.sourceAbsolutePath || resource.path,
    directory: resource.directory,
    ...(resource.sourceAbsolutePath ? { scope: "source" } : {}),
  })}`
  const response = await apiRequest<Uint8Array>(requestPath, { authority, responseKind: "binary", signal })
  assertApiAuthorityCurrent(authority)
  signal.throwIfAborted()
  if (!response.ok) throw new ApiError(response.status, requestPath, response.body, response.headers, "GET")
  return new Blob([bytesToArrayBuffer(response.body)], { type: response.headers["content-type"] ?? "application/octet-stream" })
}

async function writeFileContent(
  target: FileEditorTarget,
  content: string,
  expectedRevision: string,
  authority: ApiAuthority,
): Promise<FileContent> {
  if (target.sourceAbsolutePath) throw new Error("Absolute source files are read-only")
  return (await apiJson(projectScopedPath("file/content", target.directory), {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: target.path, content, expectedRevision }),
  })) as FileContent
}

function canEdit(content: FileContent | null | undefined): boolean {
  return !!content && content.type === "text" && !content.encoding
}

function textPreviewKind(filePath: string, mimeType?: string) {
  const format = delimitedTextFormat(mimeType)
  if (format) return format
  const trimmed = filePath.trim()
  if (/\.csv$/i.test(trimmed)) return "csv"
  if (/\.tsv$/i.test(trimmed)) return "tsv"
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase()
  if (mime === "text/html" || /\.html?$/i.test(trimmed)) return "html"
  if (mime === "image/svg+xml" || /\.svg$/i.test(trimmed)) return "svg"
  if (mime === "application/json" || /\.json$/i.test(trimmed)) return "json"
  if (extToLang(filePath) === "markdown") return "markdown"
}

function binaryMediaKind(filePath: string, mimeType?: string): "audio" | "video" | undefined {
  if (mimeType?.trim()) {
    try {
      const mime = baseMediaType(mimeType)
      if (mime.startsWith("audio/")) return "audio"
      if (mime.startsWith("video/")) return "video"
    } catch {
      // Malformed MIME strings should not block extension-based classification or other binary previews.
    }
  }
  const lower = filePath.trim().toLowerCase()
  if (/\.(?:mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(lower)) return "audio"
  if (/\.(?:mp4|webm|mov|m4v|ogv)$/i.test(lower)) return "video"
  return undefined
}

type EditableFileSnapshot = FileContent & { revision: string; resourceID: string }

function isEditableFileSnapshot(content: FileContent | null | undefined): content is EditableFileSnapshot {
  return canEdit(content) && typeof content?.content === "string" &&
    typeof content.revision === "string" && Boolean(content.revision) &&
    typeof content.resourceID === "string" && Boolean(content.resourceID)
}

function fileReadFailureKind(error: unknown): "missing" | "invalid_path" | "failed" {
  if (error instanceof ApiError && error.body && typeof error.body === "object") {
    const name = (error.body as { name?: unknown }).name
    if (error.status === 404 && name === "FileNotFoundError") return "missing"
    if (error.status === 400 && name === "FileInvalidPathError") return "invalid_path"
  }
  return "failed"
}

function saveFailureMessageKey(error: unknown): string {
  if (
    error instanceof ApiError &&
    error.body &&
    typeof error.body === "object"
  ) {
    const name = (error.body as { name?: unknown }).name
    if (error.status === 409 && name === "FileWriteConflictError") return "file_editor.save_conflict"
    if (error.status === 404 && name === "FileNotFoundError") return "file_editor.save_missing"
    if (error.status === 400 && (name === "FileInvalidPathError" ||
      ("success" in error.body && error.body.success === false && "error" in error.body && Array.isArray(error.body.error)))) {
      return "file_editor.save_failed"
    }
  }
  return "file_editor.save_unconfirmed"
}

function isUnconfirmedSave(key: string | undefined): boolean {
  return key === "file_editor.save_unconfirmed" || key === "file_editor.save_unconfirmed_resource_changed"
}

function sameFileResourceTarget(left: FileEditorTarget | null, right: FileEditorTarget | null): boolean {
  return (
    left?.directory === right?.directory &&
    left?.path === right?.path &&
    left?.sourceAbsolutePath === right?.sourceAbsolutePath
  )
}

type FileEditorFailure = { messageKey: string; cause?: unknown; observationCause?: unknown }

function isReloadFailure(failure: FileEditorFailure | null): boolean {
  return failure?.messageKey === "file_editor.reload_failed" || failure?.messageKey === "file_editor.reload_missing"
}

type AcceptedFileContent = { value: FileContent; target: FileEditorTarget; readerAuthority: ApiAuthority }
type FileComparison = {
  generation: number
  target: FileEditorTarget
  authority: ApiAuthority
  controller: AbortController
  observationKey: string | null
  observedDiskRevision?: string | null
} & (
  | { status: "loading" }
  | { status: "loaded"; content: FileContent | null }
  | { status: "failed"; cause: unknown }
)

export type FileEditorTextShortcuts = {
  find: () => void
  replace: () => void
  goToLine: (event: KeyboardEvent) => boolean
}

// A publication can outlive its initiating tab. Keep its receipt with the original project.
type ImageNotice = { directory: string; authority: ApiAuthority; parent: string; paths: string[]; confirmed: boolean }
const [imageNotices, setImageNotices] = createSignal<ImageNotice[]>([])

export function FileEditorPane(props: {
  tabID: string
  active: () => boolean
  onTextShortcutsChange: (shortcuts: FileEditorTextShortcuts | undefined) => void
  onCloseTab?: () => Promise<boolean>
  onNavigateToLocation: (location: import("../services/lsp").EditorLocation) => void
  onOpenProblems: () => void
}) {
  const tabTarget = () => fileTargetForTab(props.tabID)
  function ownsFileTarget(candidate: FileEditorTarget): boolean {
    const current = tabTarget()
    return (
      current?.directory === candidate.directory &&
      current.path === candidate.path &&
      current.sourceAbsolutePath === candidate.sourceAbsolutePath
    )
  }
  const [draft, setDraft] = createSignal("")
  const htmlDependencies = createDocumentReads<FileContent>()
  const [previewRevision, setPreviewRevision] = createSignal(0)
  const [savedBaseline, setSavedBaseline] = createSignal<Pick<FileContent, "content" | "revision" | "resourceID"> | null>(null)
  const [saving, setSaving] = createSignal(false)
  const [reloading, setReloading] = createSignal(false)
  const [downloading, setDownloading] = createSignal(false)
  const [textView, setTextView] = createSignal<"source" | "split" | "preview" | null>(null)
  const [outlineOpen, setOutlineOpen] = createSignal(false)
  const [outlineQuery, setOutlineQuery] = createSignal("")
  let outlineSearchInput: HTMLInputElement | undefined
  const [editorNavigation, setEditorNavigation] = createSignal<CodeEditorNavigation>()
  const [selectionInfo, setSelectionInfo] = createSignal<CodeEditorSelectionInfo | undefined>()
  const [error, setError] = createSignal<FileEditorFailure | null>(null)
  const [savedDraftCopyPath, setSavedDraftCopyPath] = createSignal<string>()
  const [loadFailure, setLoadFailure] = createSignal<{ error: unknown } | null>(null)
  const [leaveDialogOpen, setLeaveDialogOpen] = createSignal(false)
  const [leaveSaving, setLeaveSaving] = createSignal(false)
  const [leavePrompt, setLeavePrompt] = createSignal<{ reason: "leave" | "reload"; path: string }>({
    reason: "leave",
    path: "",
  })
  const [comparison, setComparison] = createSignal<FileComparison | null>(null)
  const [comparisonMode, setComparisonMode] = createSignal<ComparisonMode>("disk-draft")
  const [comparisonView, setComparisonView] = createSignal<"source" | "rendered">("source")
  const [ignoreWhitespace, setIgnoreWhitespace] = createSignal(false)
  const [progress, setProgress] = createSignal<DocumentReview>()
  const [reviewError, setReviewError] = createSignal("")
  const [adopting, setAdopting] = createSignal(false)
  let pendingLeaveDecision: Promise<number | null> | undefined
  let settleLeaveDecision: ((revision: number | null) => void) | undefined
  let leaveFocus: {
    element: HTMLElement
    targetIdentity: string
    authority: ReturnType<typeof captureApiAuthority>
  } | undefined
  let decisionRevision = 0
  let loadGeneration = 0
  let adoptedComparisonGeneration: number | undefined
  const [draftRevision, bumpDraftRevision] = createSignal(0)
  const [pendingCell, setPendingCell] = createSignal<() => boolean>()
  const commitCell = () => pendingCell()?.() ?? true
  let saveGeneration = 0
  let reloadGeneration = 0
  let activeTargetIdentity = ""
  let contentAuthority: ApiAuthority | undefined
  let downloadController: AbortController | undefined
  let draftCopyDialog: AbortController | undefined
  const [markdownPreview, setMarkdownPreview] = createSignal<HTMLElement>()
  const [markdownNavigation, setMarkdownNavigation] = createSignal<MarkdownNavigation>()
  const [markdownOutlineOpen, setMarkdownOutlineOpen] = createSignal(false)
  const markdownOutlineID = createUniqueId()
  const unsavedDialogID = createUniqueId()
  const comparisonDialogID = createUniqueId()
  let markdownOutlineTrigger: HTMLButtonElement | undefined
  let moreActionsTrigger: HTMLButtonElement | undefined
  const [linkedSectionMiss, setLinkedSectionMiss] = createSignal<{ revision: number; text: string }>()
  const [imagePreviewTrigger, setImagePreviewTrigger] = createSignal<HTMLButtonElement>()
  const [pdfNavigation, setPdfNavigation] = createSignal<HTMLDivElement>()
  let loadRetryButton: HTMLButtonElement | undefined
  let keepEditingButton: HTMLButtonElement | undefined
  let binaryDownloadButton: HTMLButtonElement | undefined
  let binaryDownloadFeedback: HTMLDivElement | undefined
  let previewRevealedRevision: number | undefined
  let previewReadingPosition: { scrollTop: number; revealRevision: number; draftRevision: number } | undefined

  const contentTarget = createMemo(
    () => {
      const current = tabTarget()
      return current
        ? {
            directory: current.directory,
            path: current.path,
            sourceAbsolutePath: current.sourceAbsolutePath,
            attachment: current.attachment,
          }
        : null
    },
    null,
    { equals: sameFileResourceTarget },
  )

  const [acceptedContent, setAcceptedContent] = createSignal<AcceptedFileContent | null>(null)
  const content = createMemo(() => acceptedContent()?.value ?? null)
  const [loadedObservationKey, setLoadedObservationKey] = createSignal<string | null>(null)
  const observationKey = createMemo(() => {
    const file = contentTarget()
    if (!file || file.sourceAbsolutePath || file.attachment) return null
    const diskChangeRevision = fileEditorDiskChangeRevision()
    const source = currentConversationFileChangeSource()
    const relevantInputs = source.directory === file.directory ? source.inputs : []
    const matchesPath = (path: string) => {
      const relative = isAbsoluteServerPath(path) ? relativePathFrom(file.directory, path) : path
      return Boolean(relative) && normalizeProjectFilePath(relative, file.directory) === file.path
    }
    const identities = relevantInputs.flatMap(({ part }) => {
      if (!part || typeof part !== "object") return []
      const tool = part as { type?: unknown; id?: unknown; sessionID?: unknown; messageID?: unknown; state?: unknown }
      if (tool.type !== "tool" || typeof tool.id !== "string" || typeof tool.sessionID !== "string" || typeof tool.messageID !== "string") return []
      const affected = toolFileChangesFromState(tool.state, file.directory).some(
        (change) => matchesPath(change.openPath) || Boolean(change.previousPath && matchesPath(change.previousPath)),
      )
      return affected ? [JSON.stringify([tool.sessionID, tool.messageID, tool.id])] : []
    })
    return diskChangeRevision || identities.length ? JSON.stringify([diskChangeRevision, [...new Set(identities)].sort()]) : null
  })
  const [loading, setLoading] = createSignal(false)
  const target = createMemo(() => tabTarget())
  const [pendingDiskCheck, setPendingDiskCheck] = createSignal<{
    file: FileEditorTarget
    authority: ReturnType<typeof captureApiAuthority>
    previewPaths?: readonly string[]
  }>()
  const revealFocusOrigin = createMemo(() => {
    fileEditorRevealRevision()
    return document.activeElement
  })
  const path = createMemo(() => target()?.path ?? "")
  const displayName = createMemo(() => target()?.displayName ?? content()?.displayName)
  const fileTitle = createMemo(() => displayName() ?? pathWithForwardSeparators(
    path(), target()?.sourceAbsolutePath || target()?.directory || "",
  ).split("/").at(-1) ?? "")
  const fileTitleLabel = createMemo(() => displayName() ?? filePathLabel(fileTitle()))
  const fileLocation = createMemo(() => pathWithForwardSeparators(
    path(), target()?.directory || "",
  ))
  const fullFileLocation = createMemo(() => {
    const file = target()
    return file?.attachment?.filename ?? (file ? file.sourceAbsolutePath || projectFileLocation(file) : "")
  })
  const pathClipboard = createClipboardCopy({
    text: () => isWindowsPath(fullFileLocation()) ? fullFileLocation().replaceAll("/", "\\") : fullFileLocation(),
    label: () => `${t("explorer.copy_full_path")}: ${filePathLabel(fullFileLocation())}`,
    diagnosticID: "file-editor-path",
  })
  const fileIdentityLabel = createMemo(() => {
    const title = fileTitleLabel()
    const location = filePathLabel(fullFileLocation())
    return title === location ? title : `${title} · ${location}`
  })
  const textContent = createMemo(() => canEdit(content()))
  const previewableFile = createMemo(() => {
    const loaded = acceptedContent()
    const file = target()
    if (!loaded || !file || !sameFileResourceTarget(file, loaded.target) || !textContent()) return undefined
    return textPreviewKind(file.attachment?.filename ?? file.path, loaded.value.mimeType)
  })
  const tableFormat = () => {
    const kind = previewableFile()
    return kind === "csv" || kind === "tsv" ? kind : undefined
  }
  const markdownSplitVisible = () => previewableFile() === "markdown" && textView() === "split"
  const previewVisible = () => Boolean(previewableFile() && (textView() === "preview" || markdownSplitVisible()))
  const markdownPreviewVisible = () =>
    previewableFile() === "markdown" && (textView() === "preview" || textView() === "split")
  const documentSymbols = createMemo<DocumentSymbol[]>(() =>
    textContent() ? extractDocumentSymbols(draft(), path()) : [],
  )
  const filteredDocumentSymbols = createMemo<DocumentSymbol[]>(() =>
    filterDocumentSymbols(documentSymbols(), outlineQuery()),
  )
  const activeBreadcrumbSymbol = createMemo<DocumentSymbol | null>(() => {
    if (!textContent()) return null
    const line = selectionInfo()?.line ?? 1
    return activeDocumentSymbolAtLine(documentSymbols(), line)
  })
  // Keep just the last project page mounted across Source and linked files.
  // Its draft always comes from the active editor, never from the return stack.
  const htmlPage = createMemo<{
    target: FileEditorTarget
    authority: ApiAuthority
    resourceID?: string
    active: boolean
  } | undefined>((previous) => {
    const file = target()
    if (!file) return
    const loaded = acceptedContent()
    if (loaded && sameFileResourceTarget(file, loaded.target) && isApiAuthorityCurrent(loaded.readerAuthority) &&
        !loading() && !loadFailure()) {
      if (!file.attachment && previewableFile() === "html" && textView() === "preview") {
        return { target: file, authority: loaded.readerAuthority, resourceID: loaded.value.resourceID, active: true }
      }
      if (previous?.target === file && previewableFile() !== "html") return
    }
    if (!previous || previous.target.sourceAbsolutePath || previous.target.attachment ||
        !isApiAuthorityCurrent(previous.authority)) return
    const entry = currentFileDocumentEntry(previous.target, props.tabID)
    if (entry) return { ...previous, target: entry, active: false }
  })
  async function readImage({ target: document, readerAuthority }: AcceptedFileContent, path: string, signal: AbortSignal) {
    const image = await readFileContent({
      directory: document.directory,
      path,
      ...(document.sourceAbsolutePath ? { sourceAbsolutePath: path } : {}),
    }, readerAuthority, signal)
    if (image?.encoding === "base64" && image.mimeType?.startsWith("image/")) {
      return `data:${image.mimeType};base64,${image.content}`
    }
    throw new Error(t("file.load_failed", { name: path }))
  }
  const previewImages = createMemo<(MarkdownImageReader & { reads: Map<string, SharedResourceRead | undefined> }) | undefined>(() => {
    if (!markdownPreviewVisible()) return
    const loaded = acceptedContent()
    if (!loaded) return
    const { target: document } = loaded
    const reads = new Map<string, SharedResourceRead | undefined>()
    const load = (path: string, signal: AbortSignal) => readImage(loaded, path, signal)
    return {
      reads,
      refresh: document.sourceAbsolutePath ? undefined : previewRevision,
      read: async (reference, signal) => {
        const path = resolveDocumentFilePath(decodeMarkdownFilePath(reference), document)
        if (document.sourceAbsolutePath) return load(path, signal)
        signal.throwIfAborted()
        const cached = reads.get(path)
        if (cached && !cached.signal.aborted) return cached.read(signal)
        const entry = shareResourceRead((shared) => load(path, shared))
        reads.set(path, entry)
        entry.promise.catch(() => {
          // Keep the path observable for a later write, but allow a fresh retry.
          if (reads.get(path) === entry) reads.set(path, undefined)
        })
        return entry.read(signal)
      },
    }
  })
  createEffect(() => {
    fileEditorRevealRevision()
    if (target()?.range) {
      if (!fileEditorReserved() && untrack(commitCell)) setTextView("source")
    }
    else if (target()?.markdownSection || target()?.documentPosition) setTextView("preview")
  })
  const storedImageResource = createMemo(() => {
    const loaded = acceptedContent()
    const stored = loaded?.target.attachment
    if (!stored || !isApiAuthorityCurrent(loaded.readerAuthority)) return undefined
    const mime = baseMediaType(stored.mime)
    if (!mime.startsWith("image/") || mime === "image/svg+xml") return undefined
    return { url: stored.url, authority: loaded.readerAuthority }
  })
  const [storedImageUrl] = createResource(storedImageResource, (source) =>
    fetchResourceAsObjectUrl(source.url, { authority: source.authority }),
  )
  const imageSource = createMemo(() => {
    const stored = storedImageUrl()
    if (storedImageResource() && stored) return stored
    const file = content()
    return file?.encoding === "base64" && file.mimeType?.startsWith("image/")
      ? `data:${file.mimeType};base64,${file.content}`
      : undefined
  })
  const mediaKind = createMemo<"audio" | "video" | undefined>(() => {
    const loaded = acceptedContent()
    const resource = contentTarget()
    if (!loaded || !resource || !sameFileResourceTarget(resource, loaded.target) || loaded.value.type !== "binary") {
      return undefined
    }
    return binaryMediaKind(resource.attachment?.filename ?? resource.path, loaded.value.mimeType ?? resource.attachment?.mime)
  })
  const mediaResource = createMemo(() => {
    const kind = mediaKind()
    const loaded = acceptedContent()
    if (!props.active() || !kind || !loaded || !isApiAuthorityCurrent(loaded.readerAuthority)) return undefined
    return { kind, target: loaded.target, authority: loaded.readerAuthority }
  })
  const [mediaSource, setMediaSource] = createSignal<{ url: string }>()
  const [mediaFailure, setMediaFailure] = createSignal<{ cause: unknown }>()
  createEffect(() => {
    const source = mediaResource()
    setMediaSource(undefined)
    setMediaFailure(undefined)
    if (!source) return
    const controller = new AbortController()
    const { signal } = controller
    let ownedUrl: string | undefined
    onCleanup(() => {
      controller.abort()
      if (ownedUrl) URL.revokeObjectURL(ownedUrl)
    })
    const current = () => !signal.aborted && source === mediaResource() && isApiAuthorityCurrent(source.authority)
    const load = async () => {
      try {
        // Attachment URLs belong to the shared resource cache. Only local file URLs belong to this read.
        const attachment = source.target.attachment
        const url = attachment
          ? await fetchResourceAsObjectUrl(attachment.url, { authority: source.authority, signal })
          : URL.createObjectURL(await readFileOriginal(source.target, source.authority, signal))
        if (!current()) {
          if (!attachment) URL.revokeObjectURL(url)
          return
        }
        if (!attachment) ownedUrl = url
        setMediaSource({ url })
      } catch (cause) {
        if (current()) setMediaFailure({ cause })
      }
    }
    void load()
  })
  const pdfSource = createMemo(() => {
    const file = content()
    const stored = acceptedContent()?.target.attachment
    if (stored) {
      const mime = baseMediaType(stored.mime)
      if (mime === "application/pdf" || /\.pdf$/i.test(stored.filename ?? stored.url)) return stored.url
    }
    return file?.encoding === "base64" && file.mimeType === "application/pdf"
      ? `data:${file.mimeType};base64,${file.content}`
      : undefined
  })
  const jsonPreviewPayload = createMemo(() => {
    const loaded = acceptedContent()
    const file = target()
    if (!loaded || !file || !sameFileResourceTarget(file, loaded.target)) return undefined
    if (previewableFile() !== "json" || !previewVisible()) return undefined
    try {
      return jsonArtifactTree(fileTitleLabel(), draft())
    } catch {
      return undefined
    }
  })
  const svgPreviewUrl = createMemo(() => {
    if (previewableFile() !== "svg" || !previewVisible()) return undefined
    const source = draft()
    if (!source.trim()) return undefined
    const url = URL.createObjectURL(new Blob([source], { type: "image/svg+xml;charset=utf-8" }))
    onCleanup(() => URL.revokeObjectURL(url))
    return url
  })
  const storedHtmlPreview = () => Boolean(target()?.attachment && previewableFile() === "html" && previewVisible())
  const writable = createMemo(() => isEditableFileSnapshot(content()) && !target()?.attachment && !target()?.sourceAbsolutePath)
  const dirty = createMemo(() => writable() && (!!pendingCell() || draft() !== savedBaseline()?.content))
  const showFileLocation = () => !target()?.attachment && !target()?.sourceAbsolutePath && fileLocation() !== fileTitle()
  const folderTarget = () => {
    const file = target()
    return file?.directory === activeDirectory().trim() && !file.sourceAbsolutePath && !file.attachment && content() ? file : undefined
  }
  const saveStatus = () => {
    if (saving()) return t("common.saving")
    if (dirty()) return t(previewVisible() ? "file_editor.preview_draft_hint" : "file_editor.unsaved")
    return t("file_editor.no_unsaved_changes")
  }
  const identityOf = (file: FileEditorTarget | null) => file
    ? `${file.directory}\u0000${file.path}\u0000${file.sourceAbsolutePath ?? ""}` : ""
  const projectBinary = createMemo(() => content()?.type === "binary" && !target()?.sourceAbsolutePath)
  const officeSource = createMemo(() => {
    const file = content()
    const resource = contentTarget()
    if (!file || !resource || file.type !== "binary") return
    const format = officeFormat(resource.attachment?.filename ?? resource.path, file.mimeType)
    if (!format) return
    const authority = captureApiAuthority()
    return {
      format,
      key: identityOf(resource),
      authority,
      read: (signal: AbortSignal) => readFileOriginal(resource, authority, signal),
    }
  })
  const zipSource = createMemo(() => {
    const file = content()
    const resource = target()
    if (!projectBinary() || !file || !resource || !isZipArchive(file.mimeType, resource.path)) return undefined
    const authority = captureApiAuthority()
    boardStore.selectEpoch
    return { size: file.sizeBytes, read: async (signal: AbortSignal) => {
      const blob = file.encoding === "base64"
        ? new Blob([bytesToArrayBuffer(base64ToUint8(file.content))])
        : await readFileOriginal(resource, authority, signal)
      signal.throwIfAborted()
      assertApiAuthorityCurrent(authority)
      if (!ownsFileTarget(resource)) throw new Error("ZIP preview resource changed")
      return blob
    } }
  })
  const originalDownloadOnly = () =>
    projectBinary() && content()?.encoding !== "base64" && !officeSource() && !pdfSource() && !mediaKind() && !imageSource()
  const binarySizeLabel = createMemo(() => {
    const size = originalDownloadOnly() ? content()?.sizeBytes : undefined
    if (size === undefined) return undefined
    return new Intl.NumberFormat(localeTag(), { style: "unit", unit: "byte", unitDisplay: "long" }).format(size)
  })
  const originalDownloadFailure = () => {
    const failure = error()
    return originalDownloadOnly() && failure?.messageKey === "file.download_failed" ? failure : null
  }
  const downloadable = () => textContent() || content()?.encoding === "base64" || projectBinary() || !!officeSource()
  const resourceReady = () => !loading() && identityOf(target()) === activeTargetIdentity
  let readerFrame!: HTMLElement
  const [expanded, setExpanded] = createSignal(false)
  const expandLabel = () => t(expanded() ? "artifact.workspace.close_label" : "artifact.workspace.open_label", { title: fileTitle() })
  const syncExpanded = () => {
    const open = readerFrame.matches(":popover-open")
    setExpanded(open)
    if (!open) closeArtifactWorkspace(readerFrame)
  }
  createEffect(() => {
    if (expanded() && (!props.active() || !(officeSource() || pdfSource()))) closeArtifactWorkspace(readerFrame)
  })
  const previewFocusTarget = () => markdownPreviewVisible() ? markdownPreview()
    : imageSource() ? imagePreviewTrigger()
    : pdfSource() ? pdfNavigation() : undefined
  const ownsRenderedPreview = (preview: HTMLElement): boolean => {
    const loaded = acceptedContent()
    return !!loaded && resourceReady() && !fileEditorReserved() && ownsFileTarget(loaded.target) &&
      isApiAuthorityCurrent(loaded.readerAuthority) && preview.isConnected &&
      preview.clientWidth > 0 && preview.clientHeight > 0 && !preview.closest("[inert], [hidden]")
  }
  const claimPreviewFocus = (preview: HTMLElement, revision: number): boolean => {
    if (previewRevealedRevision === revision) return false
    previewRevealedRevision = revision
    const active = document.activeElement
    return active === revealFocusOrigin() || active === document.body || active === preview
  }
  const revealPreview = createAnimationFrameScheduler(() => {
    if (previewVisible() && (target()?.markdownSection || target()?.documentPosition)) return
    const preview = previewFocusTarget()
    if (preview && ownsRenderedPreview(preview) && claimPreviewFocus(preview, fileEditorRevealRevision())) {
      preview.focus({ preventScroll: true })
    }
  })
  const revealRenderedDocument = createMemo<MarkdownRenderedHandler | undefined>(() => {
    const fragment = target()?.markdownSection
    const position = target()?.documentPosition
    const readingPosition = previewVisible() ? previewReadingPosition : undefined
    if (!fragment && !position && !readingPosition) return
    const revision = fileEditorRevealRevision()
    return (revealSection) => {
      const preview = markdownPreview()
      if (!preview || revision !== fileEditorRevealRevision() || !previewVisible() || !ownsRenderedPreview(preview)) return
      if (readingPosition && readingPosition === previewReadingPosition) {
        previewReadingPosition = undefined
        if (readingPosition.revealRevision === revision && readingPosition.draftRevision === draftRevision()) {
          preview.scrollTop = readingPosition.scrollTop
          return
        }
      }
      if (!fragment && !position) return
      const moveFocus = claimPreviewFocus(preview, revision)
      if (position) {
        if (moveFocus) restoreFileDocumentPosition(preview, position)
      } else if (fragment) {
        const result = revealSection(fragment, moveFocus)
        setLinkedSectionMiss(result === "missing" ? { revision, text: draft() } : undefined)
        if (moveFocus && result !== "found") preview.focus({ preventScroll: true })
      }
    }
  })
  const missingLinkedSection = () => {
    const miss = linkedSectionMiss()
    return miss?.revision === fileEditorRevealRevision() && miss.text === draft()
  }
  createEffect(() => {
    if (!markdownPreviewVisible() || !markdownNavigation()) setMarkdownOutlineOpen(false)
  })
  createEffect(() => {
    fileEditorRevealRevision()
    if (previewFocusTarget() && resourceReady() && !fileEditorReserved()) revealPreview.schedule()
    else revealPreview.cancel()
  })
  const isBusy = () => !resourceReady() || saving() || reloading()
  const ownsWritableProject = () => {
    const loaded = acceptedContent()
    return !!loaded && writable() && ownsFileTarget(loaded.target) && loaded.target.directory === activeDirectory().trim() &&
      isApiAuthorityCurrent(loaded.readerAuthority) && loaded.value.resourceID === savedBaseline()?.resourceID
  }
  const activeEditor = () => props.active() && activeFileTabID() === props.tabID
  const tableFile = () => JSON.stringify([props.tabID, identityOf(target()), savedBaseline()?.resourceID,
    acceptedContent()?.readerAuthority.revision])
  const tableOwner = (): TableOwner => ({ file: tableFile(), loadGeneration, draftRevision: draftRevision() })
  const editTable = (next: string, owner: TableOwner) => {
    if (!ownsWritableProject() || !sameTableOwner(owner, tableOwner()) || isBusy() || fileEditorReserved() ||
      !editorNavigation() || comparison() || leaveDialogOpen() || (!activeEditor() && !pendingCell())) return false
    if (next !== draft()) updateDraft(next)
    return true
  }
  // Tabs remain mounted when hidden. Finish their own cell after any navigation
  // reservation ends, retaining both the input and dirty flag on failure.
  createEffect(on(() => !activeEditor() && !fileEditorReserved() && !isBusy(), hidden => {
    if (hidden) commitCell()
  }))
  const comparisonReading = () => comparison()?.status === "loading"
  const comparisonUnavailable = () => comparisonReading() || isBusy() || fileEditorReserved() || adopting()
  const pendingDiskUpdate = () => observationKey() !== null && observationKey() !== loadedObservationKey()
  const switchTextView = (view: "source" | "split" | "preview") => {
    if (view !== "preview" && !commitCell()) return false
    if (view === "source" && markdownPreviewVisible()) {
      const preview = markdownPreview()
      if (preview && ownsRenderedPreview(preview)) {
        previewReadingPosition = { scrollTop: preview.scrollTop, revealRevision: fileEditorRevealRevision(), draftRevision: draftRevision() }
      }
    }
    setTextView(view)
    return true
  }

  const toggleDocumentOutline = () => {
    if (!textContent()) return
    const next = !outlineOpen()
    setOutlineOpen(next)
    if (next) {
      setOutlineQuery("")
      queueMicrotask(() => outlineSearchInput?.focus({ preventScroll: true }))
    }
  }

  const jumpToDocumentSymbol = (symbol: DocumentSymbol) => {
    setOutlineOpen(false)
    if (textView() === "preview") {
      if (!switchTextView(previewableFile() === "markdown" ? "split" : "source")) return
    }
    queueMicrotask(() => {
      editorNavigation()?.revealLine(symbol.line)
    })
  }
  const textNavigationTarget = () => {
    const file = target()
    const navigation = editorNavigation()
    if (!file || !navigation || !textContent() || isBusy() || fileEditorReserved()) return
    return { file, navigation }
  }
  const runTextNavigation = (action: "find" | "replace" | "goToLine") => {
    const current = textNavigationTarget()
    if (!current) return
    const { file, navigation } = current
    const generation = loadGeneration
    const authority = captureApiAuthority()
    if (textView() === "preview" && !switchTextView("source")) return
    // Solid reveals the retained editor before its native panel claims focus.
    queueMicrotask(() => {
      if (
        generation === loadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority) &&
        editorNavigation() === navigation && !isBusy() && !fileEditorReserved()
      ) navigation[action]()
    })
  }
  let openPreviewFind: (() => void) | undefined
  const [lastPane, setLastPane] = createSignal<"source" | "preview">("source")
  const inPreview = () => textView() === "preview" || (markdownSplitVisible() && lastPane() === "preview")
  const findInFile = () => {
    if (markdownPreviewVisible() && inPreview() && openPreviewFind) openPreviewFind()
    else runTextNavigation("find")
  }
  const replaceInFile = () => runTextNavigation("replace")
  const handleGoToLineShortcut = (event: KeyboardEvent) =>
    !event.getModifierState("AltGraph") && (textNavigationTarget()?.navigation.handleGoToLineShortcut(event) ?? false)
  const textShortcuts = { find: findInFile, replace: replaceInFile, goToLine: handleGoToLineShortcut }
  createEffect(() => props.onTextShortcutsChange(textNavigationTarget() ? textShortcuts : undefined))
  onCleanup(() => props.onTextShortcutsChange(undefined))
  const currentErrorMessage = () => {
    const failure = error()
    return failure && t(failure.messageKey)
  }
  const fileErrorDetails = (failure: FileEditorFailure) =>
    [failure.cause, failure.observationCause].map(formatErrorDetails).filter(Boolean).join("\n\n") || undefined
  const needsDiskComparison = () => {
    const key = error()?.messageKey
    return key === "file_editor.save_conflict" || isUnconfirmedSave(key)
  }
  const readFailureKind = createMemo(() => fileReadFailureKind(loadFailure()?.error))

  const comparisonDiskContent = () => {
    const read = comparison()
    return read?.status === "loaded" ? read.content : null
  }
  const comparisonOutdated = () => {
    const read = comparison()
    return read?.status === "loaded" && isEditableFileSnapshot(read.content) &&
      read.observedDiskRevision !== undefined && read.observedDiskRevision !== read.content.revision
  }
  const observeComparedDiskRevision = (file: FileEditorTarget, revision: string | null) => {
    setComparison((read) => {
      if (!read || read.status === "failed" || read.observedDiskRevision === revision ||
        (read.status === "loaded" && read.observedDiskRevision === undefined && read.content?.revision === revision) ||
        !sameFileResourceTarget(read.target, file) || !isApiAuthorityCurrent(read.authority)) return read
      return { ...read, observedDiskRevision: revision }
    })
  }
  const comparisonPair = createMemo(() => {
    const baseline = savedBaseline()
    if (!baseline || !comparison() || comparisonReading()) return undefined
    const mode = comparisonMode()
    if (mode === "base-draft") {
      return { before: baseline.content, after: draft(), left: "file_editor.compare_base", right: "file_editor.compare_draft" }
    }
    const disk = comparisonDiskContent()
    if (!disk || !canEdit(disk)) return undefined
    return mode === "base-disk"
      ? { before: baseline.content, after: disk.content, left: "file_editor.compare_base", right: "file_editor.compare_disk" }
      : { before: disk.content, after: draft(), left: "file_editor.compare_disk", right: "file_editor.compare_draft" }
  })
  const comparisonData = createMemo(() => {
    const pair = comparisonPair()
    if (pair) return compareText(pair.before, pair.after, ignoreWhitespace())
  })
  const snapshot = createMemo<ReviewSnapshot | undefined>(() => {
    const read = comparison(), base = savedBaseline(), disk = comparisonDiskContent(), data = comparisonData()
    if (!read || !base?.revision || !base.resourceID || !data || !ownsWritableProject() ||
      read.controller.signal.aborted || !ownsFileTarget(read.target) || !isApiAuthorityCurrent(read.authority) ||
      read.generation !== loadGeneration || comparisonOutdated()) return
    if (comparisonMode() !== "base-draft" && (!isEditableFileSnapshot(disk) || disk.resourceID !== base.resourceID)) return
    return {
      session: read.controller, file: identityOf(read.target), authority: read.authority.revision,
      resourceID: base.resourceID, loadGeneration, baselineRevision: base.revision, diskRevision: disk?.revision,
      draftRevision: draftRevision(), mode: comparisonMode(), data,
    }
  })
  const review = createMemo<DocumentReview | undefined>(() => {
    const current = snapshot()
    if (!current || current.mode === "base-disk") return
    return progress()?.snapshot === current ? progress() : { snapshot: current, kept: new Set<ComparisonHunk>() }
  })
  createEffect(on(snapshot, current => {
    if (progress()?.snapshot !== current) setProgress(undefined)
    setReviewError("")
  }))
  const reviewUnavailable = () => comparisonUnavailable() || comparisonOutdated() || !activeEditor() ||
    !ownsWritableProject() || !editorNavigation() || !snapshot() || snapshot()!.loadGeneration !== loadGeneration
  const decide = (prior: DocumentReview, hunk: ComparisonHunk, choice: "keep" | "replace") => {
    const current = snapshot()
    if (reviewUnavailable() || !current || prior !== review() || current.draftRevision !== draftRevision() ||
        current.data.after !== draft() || current.data.before !==
          (current.mode === "base-draft" ? savedBaseline()?.content : comparisonDiskContent()?.content)) {
      setReviewError("review.stale")
      return
    }
    try {
      const decision = decideHunk(prior, current, hunk, choice)
      setReviewError("")
      if (decision.kind === "keep") {
        setProgress({ snapshot: current, kept: decision.kept })
        return
      }
      batch(() => {
        updateDraft(decision.draft)
        const next = snapshot()
        if (next) setProgress({ snapshot: next, kept: migrateDecisions(prior, hunk, next) })
      })
    } catch (error) {
      if (!(error instanceof ReviewConflict)) throw error
      setReviewError("review.stale")
    }
  }
  const documentDiff = {
    get data() { return comparisonData()! },
    get rendered() { return comparisonView() === "rendered" },
    get disabled() { return reviewUnavailable() },
    get review() { return comparisonData()?.reason ? undefined : review() },
    get decide() { return this.review ? decide : undefined },
    setIgnoreWhitespace,
  }
  const changeMode = (mode: ComparisonMode) => batch(() => {
    setComparisonMode(mode)
    setIgnoreWhitespace(false)
    setProgress(undefined)
  })
  const retireComparison = () => {
    comparison()?.controller.abort()
    setProgress(undefined)
    setAdopting(false)
    setComparison(null)
  }
  const comparedDiskForBase = () => {
    const current = review(), base = savedBaseline(), disk = comparisonDiskContent()
    if (!current || !base?.revision || !base.resourceID || !isEditableFileSnapshot(disk)) return
    return diskBaseForReview(current, disk, { content: base.content, revision: base.revision, resourceID: base.resourceID }, draft())
  }
  const adoptComparedDiskBase = async () => {
    if (reviewUnavailable()) return
    const read = comparison()
    const disk = comparedDiskForBase()
    const current = snapshot()
    if (!read || !disk || !current) return
    setAdopting(true)
    try {
      const latest = await readFileContent(read.target, read.authority, read.controller.signal)
      if (read.controller.signal.aborted) return
      if (!isEditableFileSnapshot(latest) || latest.resourceID !== disk.resourceID ||
          latest.revision !== disk.revision || latest.content !== disk.content) {
        observeComparedDiskRevision(read.target, null)
        return
      }
    } catch {
      if (!read.controller.signal.aborted) setReviewError("file_editor.compare_failed")
      return
    } finally {
      if (!read.controller.signal.aborted) setAdopting(false)
    }
    if (reviewUnavailable() || current !== snapshot() || disk !== comparedDiskForBase()) return
    batch(() => {
      setAcceptedContent({ value: disk, target: read.target, readerAuthority: read.authority })
      setSavedBaseline({ content: disk.content, revision: disk.revision, resourceID: disk.resourceID })
      setLoadedObservationKey(read.observationKey)
      // The adopted snapshot replaces the base that produced this conflict.
      if (needsDiskComparison()) setError(null)
      adoptedComparisonGeneration = loadGeneration
      retireComparison()
    })
  }
  const compareWithDisk = async (resetMode = true) => {
    const file = target()
    if (!file || !writable() || !savedBaseline() || comparisonUnavailable() || !commitCell()) return
    adoptedComparisonGeneration = undefined
    comparison()?.controller.abort()
    if (resetMode) {
      changeMode("disk-draft")
      setComparisonView("source")
    }
    const authority = captureApiAuthority()
    const controller = new AbortController()
    const request = { target: file, authority, controller, observationKey: observationKey(), generation: loadGeneration }
    setComparison({ ...request, status: "loading" })
    const current = () => {
      const read = comparison()
      if (read?.status !== "loading" || read.controller !== controller || controller.signal.aborted ||
        request.generation !== loadGeneration || !ownsFileTarget(file) || !isApiAuthorityCurrent(authority)) return undefined
      return read
    }
    try {
      const next = await readFileContent(file, authority, controller.signal)
      const read = current()
      if (read) setComparison({ ...read, status: "loaded", content: next })
    } catch (cause) {
      const read = current()
      if (read) setComparison({ ...read, status: "failed", cause })
    }
  }
  const canSaveDraftCopy = () => {
    const key = error()?.messageKey
    return dirty() && (
      key === "file_editor.reload_missing" || key === "file_editor.save_missing" ||
      key === "file_editor.save_conflict" || pendingDiskUpdate()
    )
  }

  async function saveDraftCopy(opener: HTMLButtonElement): Promise<void> {
    const file = target()
    if (!file || !canSaveDraftCopy() || isBusy() || fileEditorReserved() || draftCopyDialog || !commitCell()) return
    const authority = captureApiAuthority()
    const generation = loadGeneration
    const dialog = new AbortController()
    draftCopyDialog = dialog
    const owns = () => generation === loadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)
    const windows = isWindowsPath(file.directory)
    const originalPath = normalizeProjectFilePath(file.path, file.directory)
    let destination = ""
    try {
      await showAppDialog({
        kind: "file-draft-copy",
        title: t("file_editor.save_draft_copy"),
        message: t("file_editor.draft_copy_destination", { directory: file.directory }),
        input: true,
        inputLabel: t("file_editor.draft_copy_path"),
        inputValue: `recovered-${originalPath.split("/").at(-1)}`,
        inputRequired: true,
        cancel: true,
        okLabel: t("file_editor.save_draft_copy"),
        signal: dialog.signal,
        openingGuard: owns,
        returnFocusTarget: () => owns() ? opener : null,
        validateInput: (value) => {
          if (classifyProjectPathInput(value, file.directory) === "rooted") return t("explorer.destination_relative_required")
          const path = normalizeProjectFilePath(value, file.directory)
          if (path.split("/").some((name) => classifyEntryBasename(name, windows) !== "valid")) {
            return t("file_editor.draft_copy_invalid_path")
          }
          if (windows ? path.toLowerCase() === originalPath.toLowerCase() : path === originalPath) {
            return t("file_editor.draft_copy_distinct_path")
          }
        },
        confirmErrorSummary: (cause) => {
          if (cause instanceof ApiError && cause.status === 409 &&
            (cause.body as { name?: unknown } | null)?.name === "FileConflictError") {
            return t("explorer.error.destination_exists", { path: destination })
          }
          return t("file_editor.draft_copy_failed")
        },
        onConfirm: async (value) => {
          if (!owns()) return
          if (!dirty()) throw new Error(t("file_editor.draft_copy_changed"))
          destination = normalizeProjectFilePath(value ?? "", file.directory)
          const revision = draftRevision()
          try {
            const copy = await createFileItem({ path: destination, type: "file", content: draft() }, { directory: file.directory, authority })
            if (owns() && revision === draftRevision()) setSavedDraftCopyPath(copy.path)
          } catch (cause) {
            if (owns()) throw cause
          }
        },
      })
    } catch (cause) {
      if (owns()) setError({ messageKey: "file_editor.draft_copy_failed", cause })
    } finally {
      if (draftCopyDialog === dialog) draftCopyDialog = undefined
    }
  }

  const saveComparisonAction = () => needsDiskComparison() ? (
      <Button type="button" variant="outline" size="sm" tone="neutral"
        disabled={!resourceReady() || fileEditorReserved()} aria-disabled={comparisonUnavailable() || undefined}
        onClick={() => void compareWithDisk()}>
        {t("file_editor.compare")}
      </Button>
  ) : undefined

  const saveDraftCopyAction = () => canSaveDraftCopy() ? (
      <Button type="button" variant="outline" size="sm" tone="neutral"
        disabled={!resourceReady() || fileEditorReserved()} aria-disabled={isBusy() || undefined}
        onClick={(event) => void saveDraftCopy(event.currentTarget)}>
        {t("file_editor.save_draft_copy")}
      </Button>
  ) : undefined

  const fileFeedbackAction = () => canSaveDraftCopy() || needsDiskComparison() ? (
    <>
      {saveDraftCopyAction()}
      {saveComparisonAction()}
    </>
  ) : undefined

  const fileFeedbackMessage = () => (
    <>
      {currentErrorMessage()}
      <Show when={canSaveDraftCopy() && savedDraftCopyPath()}>
        {(path) => <p>{t("file_editor.draft_copy_saved", { path: path() })}</p>}
      </Show>
    </>
  )

  const retireDownload = () => {
    downloadController?.abort()
    downloadController = undefined
    setDownloading(false)
  }

  const withDownload = async (action: (controller: AbortController) => Promise<void>) => {
    if (downloading() || isBusy() || fileEditorReserved()) return
    const controller = new AbortController()
    downloadController = controller
    setDownloading(true)
    try {
      await action(controller)
    } finally {
      if (downloadController === controller) {
        downloadController = undefined
        setDownloading(false)
      }
    }
  }

  const downloadCurrentFile = async (linked?: { path: string; current: () => boolean }) => {
    const file = content()
    const resource = target()
    if (!file || !resource || !downloadable() || isBusy() || fileEditorReserved() || downloading() || !commitCell()) return
    const authority = captureApiAuthority()
    const filename = linked ? linked.path.split("/").at(-1)! : fileTitle()
    await withDownload(async controller => {
      const current = () => downloadController === controller && ownsFileTarget(resource) && isApiAuthorityCurrent(authority) &&
        (!linked || linked.current())
      try {
        let blob: Blob
        if (linked) {
          blob = await readFileOriginal({ directory: resource.directory, path: linked.path }, authority, controller.signal)
        } else if (file.encoding === "base64") {
          blob = new Blob([bytesToArrayBuffer(base64ToUint8(file.content))], { type: file.mimeType ?? "application/octet-stream" })
        } else if (file.type === "text" && writable()) {
          blob = new Blob([draft()], { type: `${file.mimeType ?? "text/plain"};charset=utf-8` })
        } else {
          blob = await readFileOriginal(resource, authority, controller.signal)
        }
        if (current()) {
          await downloadBlob(blob, filename)
          if (!current()) return
          if (originalDownloadFailure() && binaryDownloadButton?.isConnected &&
            binaryDownloadFeedback?.contains(binaryDownloadButton.ownerDocument.activeElement)) {
            binaryDownloadButton.focus({ preventScroll: true })
          }
          setError((failure) => failure?.messageKey === "file.download_failed" ? null : failure)
        }
      } catch (cause) {
        if (current() && !controller.signal.aborted) setError({ messageKey: "file.download_failed", cause })
      }
    })
  }

  const applyContent = (loaded: AcceptedFileContent | null, observed: string | null) => batch(() => {
    const next = loaded?.value ?? null
    if (next && textView() === null) {
      const previewKind = textPreviewKind(loaded?.target.attachment?.filename ?? path(), next.mimeType)
      const canPreviewJson =
        previewKind !== "json" ||
        (() => {
          try {
            jsonArtifactTree(loaded?.target.attachment?.filename ?? path(), next.content)
            return true
          } catch {
            return false
          }
        })()
      setTextView(
        canEdit(next) && previewKind && canPreviewJson && !target()?.range &&
          (next.content.length > 0 || target()?.markdownSection || target()?.documentPosition)
          ? "preview"
          : "source",
      )
    }
    setAcceptedContent(loaded)
    setLoadedObservationKey(next ? observed : null)
    setError(null)
    setSavedDraftCopyPath(undefined)
    bumpDraftRevision(n => n + 1)
    setDraft(canEdit(next) ? next!.content : "")
    setSavedBaseline(canEdit(next) ? { content: next!.content, revision: next!.revision, resourceID: next!.resourceID } : null)
  })

  createEffect((previousRevealRevision: number) => {
    const file = contentTarget()
    const authority = captureApiAuthority()
    const observed = observationKey()
    const revealRevision = fileEditorRevealRevision()
    const revealRequested = revealRevision !== previousRevealRevision
    const admissionActive = fileEditorAdmissionPhase() !== "idle"
    untrack(() => {
      const identity = identityOf(file)
      if (identity === activeTargetIdentity && contentAuthority && isApiAuthorityCurrent(contentAuthority)) {
        // Keep the live project preview mounted while the same file is
        // re-read. The existing disk check owns pending reads and draft races.
        if (file && !file.sourceAbsolutePath && !file.attachment && previewableFile() === "html" && previewVisible() &&
            !dirty() && observed !== loadedObservationKey()) {
          setPendingDiskCheck({ file, authority })
          return
        }
        if (comparison()) {
          if (file && observed !== comparison()?.observationKey && !reloading()) setPendingDiskCheck({ file, authority })
          return
        }
        if (dirty() || saving() || reloading() || downloading() || admissionActive) return
        if (content() && observed === loadedObservationKey()) return
      }
      retireComparison()
      retireDownload()
      draftCopyDialog?.abort()
      draftCopyDialog = undefined
      setSavedDraftCopyPath(undefined)
      previewReadingPosition = undefined
      const retainDraft = identity === activeTargetIdentity && dirty()
      if (identity !== activeTargetIdentity) {
        setTextView(null)
        setOutlineOpen(false)
        setOutlineQuery("")
      }
      activeTargetIdentity = identity
      contentAuthority = authority
      const generation = ++loadGeneration
      saveGeneration += 1
      reloadGeneration += 1
      setSaving(false)
      setReloading(false)
      setLoading(false)
      finishLeaveDecision(false)
      if (retainDraft) {
        setAcceptedContent((previous) => previous && { ...previous, readerAuthority: authority })
        return
      }
      applyContent(null, null)
      setLoadFailure(null)
      if (!file) return
      const focusOrigin = revealRequested ? revealFocusOrigin() : null
      setLoading(true)
      const current = () => generation === loadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)
      void readFileContent(file, authority).then((next) => {
        if (current()) applyContent(next && { value: next, target: file, readerAuthority: authority }, observed)
      }, (cause) => {
        if (current()) setLoadFailure({ error: cause })
      }).finally(() => {
        if (!current()) return
        setLoading(false)
        const action = loadFailure() ? loadRetryButton : originalDownloadOnly() ? binaryDownloadButton : undefined
        if (
          !revealRequested || fileEditorRevealRevision() !== revealRevision || fileEditorReserved() ||
          !action?.isConnected || !action.clientWidth || !action.clientHeight || !current()
        ) return
        const { activeElement, body } = action.ownerDocument
        if (activeElement === focusOrigin || activeElement === body) action.focus({ preventScroll: true })
      })
    })
    return revealRevision
  }, 0)

  const save = async (): Promise<boolean> => {
    const file = target()
    if (fileEditorReserved() || isBusy() || !commitCell()) return false
    if (!file || !writable() || !dirty()) return !dirty()
    const baseline = savedBaseline()
    const expectedRevision = baseline?.revision
    if (!expectedRevision) {
      setError({ messageKey: "file_editor.revision_required" })
      return false
    }
    const authority = captureApiAuthority()
    const observed = observationKey()
    const submittedDraft = draft()
    const submittedRevision = draftRevision()
    const requestGeneration = ++saveGeneration
    const owns = () => requestGeneration === saveGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)
    const acceptSavedSnapshot = (next: EditableFileSnapshot): boolean => {
      const ownsSubmittedDraft = draftRevision() === submittedRevision
      batch(() => {
        setSavedBaseline({ content: next.content, revision: next.revision, resourceID: next.resourceID })
        setLoadedObservationKey(observed)
        if (ownsSubmittedDraft) setDraft(next.content)
        bumpDraftRevision(n => n + 1)
      })
      return ownsSubmittedDraft
    }
    setSaving(true)
    setError(null)
    try {
      const next = await writeFileContent(file, submittedDraft, expectedRevision, authority)
      if (!owns()) return false
      if (!isEditableFileSnapshot(next)) throw new Error("File write did not return a complete editable snapshot")
      return acceptSavedSnapshot(next)
    } catch (cause) {
      if (!owns()) return false
      let messageKey = saveFailureMessageKey(cause)
      let observationCause: unknown
      if (messageKey === "file_editor.save_unconfirmed" && baseline?.resourceID) {
        try {
          const disk = await readFileContent(file, authority)
          if (!owns()) return false
          if (isEditableFileSnapshot(disk)) {
            if (disk.resourceID !== baseline.resourceID) messageKey = "file_editor.save_unconfirmed_resource_changed"
            else if (disk.content === submittedDraft) return acceptSavedSnapshot(disk)
          }
        } catch (error) {
          observationCause = error
        }
      }
      if (owns()) setError({ messageKey, cause, observationCause })
      return false
    } finally {
      if (owns()) setSaving(false)
    }
  }

  const updateDraft = (next: string) => {
    if (fileEditorReserved()) return
    bumpDraftRevision(n => n + 1)
    setSavedDraftCopyPath(undefined)
    setDraft(next)
  }

  const finishLeaveDecision = (allowed: boolean, approvedRevision = decisionRevision) => {
    const settle = settleLeaveDecision
    settleLeaveDecision = undefined
    pendingLeaveDecision = undefined
    if (allowed) leaveFocus = undefined
    setLeaveDialogOpen(false)
    setLeaveSaving(false)
    settle?.(allowed ? approvedRevision : null)
  }

  const decideBeforeNavigate = (reason: "leave" | "reload" = "leave"): Promise<number | null> => {
    if (fileEditorReserved() || isBusy() || !commitCell()) return Promise.resolve(null)
    const file = target()
    if (!file || !dirty()) return Promise.resolve(draftRevision())
    if (pendingLeaveDecision) return pendingLeaveDecision
    decisionRevision = draftRevision()
    const focused = document.activeElement
    leaveFocus = focused instanceof HTMLElement
      ? { element: dialogOpeningFocusTarget(focused), targetIdentity: activeTargetIdentity, authority: captureApiAuthority() }
      : undefined
    setLeavePrompt({ reason, path: projectFileLocation(file) })
    setLeaveDialogOpen(true)
    pendingLeaveDecision = new Promise<number | null>((resolve) => {
      settleLeaveDecision = resolve
    })
    return pendingLeaveDecision
  }

  const unregisterBeforeNavigate = registerFileEditorBeforeNavigate({
    confirmLeave: decideBeforeNavigate,
    isDirty: dirty,
    save,
    getDraftText: () => (textContent() ? draft() : undefined),
    getRevision: () => draftRevision(),
    isBusy,
    resourceID: () => savedBaseline()?.resourceID,
    previewPaths: () => previewImages()?.reads.keys() ?? htmlDependencies.keys(),
    requestDiskCheck: (previewPaths) => {
      const file = target()
      if (!file) return
      const authority = captureApiAuthority()
      setPendingDiskCheck((pending) => {
        if (!pending || !sameFileResourceTarget(pending.file, file) || !isApiAuthorityCurrent(pending.authority)) {
          return { file, authority, previewPaths }
        }
        // An unscoped check (e.g. after reconnect) covers every dependency.
        if (!previewPaths || !pending.previewPaths) return { file, authority }
        return { file, authority, previewPaths: [...new Set([...pending.previewPaths, ...previewPaths])] }
      })
    },
  }, props.tabID)
  createEffect(on(props.active, (active) => {
    const loaded = acceptedContent()
    if (
      active && loaded &&
      !loaded.target.sourceAbsolutePath && !loaded.target.attachment &&
      ownsFileTarget(loaded.target) && isApiAuthorityCurrent(loaded.readerAuthority)
    ) {
      requestOpenFileDiskCheck({
        directory: loaded.target.directory,
        path: loaded.target.path,
        resourceID: loaded.value.resourceID,
      })
    }
  }, { defer: true }))
  createEffect(() => {
    const request = pendingDiskCheck()
    if (!request) return
    if (!ownsFileTarget(request.file) || !isApiAuthorityCurrent(request.authority)) {
      setPendingDiskCheck(undefined)
      return
    }
    if (isBusy() || fileEditorAdmissionPhase() !== "idle" || downloading() || leaveDialogOpen()) return
    setPendingDiskCheck(undefined)
    untrack(() => void reload("disk-check", request.previewPaths))
  })
  onCleanup(() => {
    readerFrame?.removeEventListener("toggle", syncExpanded)
    if (readerFrame?.hasAttribute("data-artifact-workspace")) closeArtifactWorkspace(readerFrame)
    revealPreview.cancel()
    retireComparison()
    retireDownload()
    draftCopyDialog?.abort()
    loadGeneration += 1
    reloadGeneration += 1
    saveGeneration += 1
    unregisterBeforeNavigate()
    leaveFocus = undefined
    finishLeaveDecision(false)
  })

  async function reload(reason: "explicit" | "disk-check" = "explicit", previewPaths?: readonly string[]): Promise<void> {
    const file = target()
    const checkingDisk = reason === "disk-check"
    if (!file || fileEditorReserved() || isBusy() || (checkingDisk && file.sourceAbsolutePath)) return
    const generation = ++reloadGeneration
    const authority = captureApiAuthority()
    const approvedRevision = checkingDisk ? draftRevision() : await decideBeforeNavigate("reload")
    if (approvedRevision === null || approvedRevision !== draftRevision() || fileEditorReserved()) return
    if (generation !== reloadGeneration || !ownsFileTarget(file) || !isApiAuthorityCurrent(authority)) return
    const requestedDraftRevision = draftRevision()
    const observed = observationKey()
    setReloading(true)
    if (!checkingDisk) setError(null)
    try {
      const next = await readFileContent(file, authority)
      if (generation !== reloadGeneration || !ownsFileTarget(file) || !isApiAuthorityCurrent(authority)) return
      if (checkingDisk) {
        const baseline = savedBaseline()
        const disk = isEditableFileSnapshot(next) ? next : null
        const sameResource = baseline && disk && disk.resourceID === baseline.resourceID
        observeComparedDiskRevision(file, sameResource ? disk.revision : null)
        setError((failure) => {
          if (isReloadFailure(failure) || (sameResource && failure?.messageKey === "file_editor.save_missing")) return null
          return failure
        })
        if (sameResource && disk.revision === baseline.revision) {
          setLoadedObservationKey(observed)
          const images = previewImages()
          if (images?.reads.size || htmlDependencies.size) {
            htmlDependencies.invalidate(previewPaths)
            if (previewPaths) {
              for (const path of previewPaths) images?.reads.delete(path)
            } else {
              images?.reads.clear()
            }
            setPreviewRevision(value => value + 1)
          }
          return
        }
      }
      if (checkingDisk && comparison()) {
        if (!pendingDiskUpdate()) observeFileEditorDiskChange(file.directory)
        return
      }
      if (draftRevision() !== requestedDraftRevision || (checkingDisk && dirty())) {
        if (checkingDisk) observeFileEditorDiskChange(file.directory)
        else setError({ messageKey: "file_editor.reload_edited" })
        return
      }
      setLoadFailure(null)
      loadGeneration++
      applyContent(next && { value: next, target: file, readerAuthority: authority }, observed)
    } catch (cause) {
      if (generation === reloadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)) {
        const missing = fileReadFailureKind(cause) === "missing"
        if (checkingDisk && missing) observeComparedDiskRevision(file, null)
        if (loadFailure()) setLoadFailure({ error: cause })
        else {
          const messageKey = missing ? "file_editor.reload_missing" : "file_editor.reload_failed"
          setError((failure) => checkingDisk && failure && !isReloadFailure(failure) ? failure : { messageKey, cause })
        }
      }
    } finally {
      if (generation === reloadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)) setReloading(false)
    }
  }

  const closeCurrentFile = async (): Promise<void> => {
    if (isBusy() || fileEditorReserved()) return
    const file = target()
    const authority = captureApiAuthority()
    const generation = loadGeneration
    const origin = document.activeElement
    const dock = origin?.closest<HTMLElement>("#rightDock")
    try {
      const closed = props.onCloseTab ? await props.onCloseTab() : await closeFileTab(props.tabID)
      if (closed && origin && dock) {
        requestAnimationFrame(() => {
          if (isApiAuthorityCurrent(authority)) restoreRightDockFocus(dock, origin)
        })
      }
    } catch (cause) {
      if (generation === loadGeneration && isApiAuthorityCurrent(authority) && (!file || ownsFileTarget(file))) {
        setError({ messageKey: "file_editor.close_failed", cause })
      }
    }
  }

  const returnToPreviousDocument = async (): Promise<void> => {
    if (isBusy() || fileEditorReserved()) return
    const file = target()
    const authority = captureApiAuthority()
    try {
      await returnToFileDocument(props.tabID)
    } catch (cause) {
      if (file === target() && isApiAuthorityCurrent(authority)) {
        setError({ messageKey: "file_editor.return_to_document_failed", cause })
      }
    }
  }

  function showContainingFolder(origin: HTMLButtonElement, folderPath?: string): void {
    const file = folderTarget()
    if (!file || isBusy() || fileEditorReserved()) return
    requestFileExplorerFolder({
      directory: file.directory,
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
      path: folderPath !== undefined ? folderPath : parentProjectPath(file.path, file.directory),
      origin,
    })
  }

  const selection = createDocumentSelection(() => {
    const loaded = acceptedContent()
    return props.active() && loaded && ownsFileTarget(loaded.target) && isApiAuthorityCurrent(loaded.readerAuthority) &&
      [props.tabID, loaded, draft(), textView(), markdownNavigation(), fileEditorRevealRevision()]
  })
  const markdownOutput = createMemo<DocumentOutputSource | undefined>(() => {
    const loaded = acceptedContent()
    if (!loaded || previewableFile() !== "markdown" || !props.active() || activeFileTabID() !== props.tabID ||
        !ownsFileTarget(loaded.target) || !isApiAuthorityCurrent(loaded.readerAuthority) ||
        isBusy() || fileEditorReserved() || leaveDialogOpen()) return
    const file = loaded.target
    const project = !file.attachment && !file.sourceAbsolutePath && file.directory === activeDirectory().trim()
    previewRevision()
    fileEditorRevealRevision()
    return {
      title: documentName(file.attachment?.filename ?? fileTitle()) || t("document.untitled"),
      markdown: draft(), revision: draftRevision(),
      readImage: project ? async (reference, signal) => {
        const resource = projectWebResource(reference, file)
        if (!resource) throw new Error("invalid-document-image")
        return readImage(loaded, resource.path, signal)
      } : undefined,
    }
  })
  const [syncScroll, setSyncScroll] = createSignal(true)
  const markdownModel = createStreamingTextPartModel({
    document: true,
    get text() { return previewableFile() === "markdown" ? draft() : "" },
  })
  const stats = createMemo(() => {
    if (markdownModel.pending() || markdownModel.error()) return
    const first = markdownModel.frozenHtml()[0]
    const data = first && typeof first !== "string" && "html" in first ? first.stats : undefined
    const n = new Intl.NumberFormat(localeTag())
    return t("markdown.stats", {
      words: n.format(data?.words ?? 0), characters: n.format(data?.characters ?? 0), minutes: n.format(data?.minutes ?? 0),
    })
  })
  const sourceActive = () => {
    setLastPane("source")
    if (selection.snapshot()) selection.clear()
  }
  const previewActive = () => setLastPane("preview")
  createEffect(() => {
    const mode = textView()
    if (mode === "preview" || mode === "source") setLastPane(mode)
  })
  createEffect(() => {
    const region = markdownPreview()
    if (props.active() && region && markdownPreviewVisible() && markdownNavigation())
      observeMarkdownSelection(region, selection, fileTitle(), previewActive)
  })
  createEffect(() => {
    if (!props.active() || !markdownSplitVisible() || !syncScroll() || !markdownNavigation()) return
    const editor = editorNavigation(), region = markdownPreview()
    if (editor && region) syncMarkdownScroll(editor, region, untrack(lastPane))
  })
  const [uploading, setUploading] = createSignal(false)
  const [writingError, setWritingError] = createSignal<{ key: string; cause?: unknown }>()
  const canWriteMarkdown = () => {
    const loaded = acceptedContent()
    return !!loaded && props.active() && activeFileTabID() === props.tabID && writable() && previewableFile() === "markdown" &&
      !isBusy() && !comparison() && fileEditorAdmissionPhase() === "idle" && !leaveDialogOpen() &&
      loaded.target.directory === activeDirectory().trim() && ownsFileTarget(loaded.target) && isApiAuthorityCurrent(loaded.readerAuthority) &&
      loaded.value.resourceID === savedBaseline()?.resourceID && !!editorNavigation()
  }
  function applyWriting(command: MarkdownCommand | { kind: "check"; task: TaskMarker }, expected = draft()) {
    if (canWriteMarkdown() && draft() === expected) {
      if (command.kind !== "check" && textView() === "preview") switchTextView("split")
      try {
        if (editorNavigation()!.applyMarkdownEdit(command, expected)) {
          setWritingError(undefined)
          return true
        }
      } catch (cause) {
        setWritingError({ key: "markdown.stale", cause })
        return false
      }
    }
    setWritingError({ key: "markdown.stale" })
    return false
  }
  const checkTask = (task: TaskMarker, source: string) => applyWriting({ kind: "check", task }, source)
  let upload: AbortController | undefined
  createEffect(() => {
    const available = canWriteMarkdown()
    const loaded = acceptedContent()
    const epoch = boardStore.selectEpoch
    if (!available) upload?.abort()
    onCleanup(() => {
      if (loaded !== acceptedContent() || boardStore.selectEpoch !== epoch) upload?.abort()
    })
  })
  onCleanup(() => upload?.abort())
  async function insertImages(files: File[]) {
    if (!canWriteMarkdown() || upload || !files.length) {
      setWritingError({ key: "markdown.stale" })
      return
    }
    if (textView() === "preview") switchTextView("split")
    const loaded = acceptedContent()!
    const { readerAuthority: authority, target: file } = loaded
    const { directory } = file
    const generation = loadGeneration, revision = draftRevision(), baseline = savedBaseline()
    const editor = editorNavigation()!, cursor = editor.selectionKey()
    editor.focus()
    const controller = upload = new AbortController()
    const current = () => !controller.signal.aborted && upload === controller && loaded === acceptedContent() &&
      generation === loadGeneration && revision === draftRevision() && baseline === savedBaseline() &&
      canWriteMarkdown() && editor === editorNavigation() && cursor === editor.selectionKey() && textView() !== "preview" &&
      readerFrame.isConnected && !readerFrame.closest("[inert],[hidden]") &&
      (document.activeElement === document.body || readerFrame.contains(document.activeElement))
    const targets: (ReturnType<typeof markdownImageTarget> & { bytes: number })[] = []
    let sent = false, published = false
    setUploading(true)
    setWritingError(undefined)
    try {
      const prepared: File[] = []
      for (const image of files) {
        controller.signal.throwIfAborted()
        const ext = imageExtension(image.type, image.size, new Uint8Array(await image.slice(0, 12).arrayBuffer()))
        const bitmap = await createImageBitmap(image)
        try { validateImageDimensions(bitmap.width, bitmap.height) } finally { bitmap.close() }
        const target = markdownImageTarget(file.path, directory, crypto.randomUUID(), ext)
        targets.push({ ...target, bytes: image.size })
        prepared.push(new File([image], target.name, { type: image.type }))
      }
      if (!current()) throw new Error("stale-revision")
      const receipts = await uploadDroppedFiles(targets[0].parent, prepared, { directory, authority }, controller.signal, () => {
        if (!current()) throw new Error("stale-revision")
        sent = true
      })
      published = true
      const references = imageReferences(targets, receipts, revision, draftRevision())
      if (!current() || !applyWriting({ kind: "image", references })) throw new Error("stale-revision")
    } catch (cause) {
      if (cause instanceof Error && cause.message === "invalid-receipt") published = false
      if (published || (sent && !(cause instanceof ApiError && cause.status < 500))) {
        if (!published && isApiAuthorityCurrent(authority) && directory === activeDirectory().trim()) bumpFileWorkbenchRevision()
        setImageNotices(items => [...items, {
          directory, authority, parent: targets[0].parent, paths: targets.map(item => item.path), confirmed: published,
        }])
      } else if (loaded === acceptedContent() && !controller.signal.aborted) {
        const key = cause instanceof ApiError ? (cause.status === 409 ? "markdown.conflict" : "markdown.failed")
          : cause instanceof Error && cause.message === "stale-revision" ? "markdown.stale" : "markdown.invalid_image"
        setWritingError({ key, cause })
      }
    } finally {
      if (upload === controller) { upload = undefined; setUploading(false) }
    }
  }
  const projectNotices = () => imageNotices().filter(item => item.directory === activeDirectory().trim() &&
    isApiAuthorityCurrent(item.authority) && props.active() && activeFileTabID() === props.tabID)
  const [sourceTarget, setSourceTarget] = createSignal<string>()
  const hasSourceSelection = () => !inPreview() && textContent() && (selectionInfo()?.selectedChars ?? 0) > 0
  const hasTextSelection = createMemo(() => !!selection.snapshot() || hasSourceSelection())
  const [refCopied, setRefCopied] = createSignal(false)
  let refCopiedTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (refCopiedTimer !== undefined) clearTimeout(refCopiedTimer)
  })
  const currentLineRefBadge = createMemo(() => {
    const info = selectionInfo()
    if (!info) return "L1"
    if (info.selectedChars > 0 && info.endLine > info.startLine) return `L${info.startLine}-L${info.endLine}`
    return `L${info.line}`
  })
  const currentLineReference = createMemo(() => {
    const filePath = fileLocation() || path()
    if (!filePath) return ""
    const info = selectionInfo()
    return formatFileLineReference({
      path: filePath,
      line: info?.line,
      startLine: info && info.selectedChars > 0 ? info.startLine : undefined,
      endLine: info && info.selectedChars > 0 ? info.endLine : undefined,
    })
  })
  async function copyLineReference(): Promise<void> {
    const refText = currentLineReference()
    if (!refText) return
    try {
      await copyText(refText)
      setRefCopied(true)
      if (refCopiedTimer !== undefined) clearTimeout(refCopiedTimer)
      refCopiedTimer = setTimeout(() => {
        setRefCopied(false)
        refCopiedTimer = undefined
      }, 1800)
    } catch {
      /* clipboard rejected */
    }
  }
  async function revertDraft(opener: HTMLButtonElement): Promise<void> {
    if (!commitCell()) return
    const base = savedBaseline()
    const file = target()
    if (!base || !file || !dirty() || isBusy() || fileEditorReserved()) return
    const generation = loadGeneration
    const authority = captureApiAuthority()
    const owns = () => generation === loadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)
    await showAppDialog({
      title: t("file_editor.revert_title"),
      message: t("file_editor.revert_message", { path: fileIdentityLabel() }),
      cancel: true,
      okLabel: t("file_editor.revert"),
      openingGuard: owns,
      returnFocusTarget: () => (owns() ? opener : null),
      onConfirm: async () => {
        if (!owns()) return
        const currentBase = savedBaseline()
        if (!currentBase) return
        updateDraft(currentBase.content)
        setError(null)
      },
    })
  }

  const breadcrumbSegments = createMemo(() => {
    const loc = fileLocation()
    if (!loc || !loc.includes("/")) return []
    const parts = loc.split("/").filter(Boolean)
    if (parts.length <= 1) return []
    return parts.slice(0, -1).map((segment, index) => ({
      label: segment,
      path: parts.slice(0, index + 1).join("/"),
    }))
  })

  function addSelectionOrFileToChat(): void {
    if (!props.active() || fileEditorReserved()) return
    if (selection.snapshot()) return selection.send(selection.commenting())
    const filePath = target()?.attachment?.filename || (target()?.sourceAbsolutePath ? fileTitle() : fileLocation())
    if (!filePath) return
    const info = selectionInfo()
    if (hasSourceSelection() && sourceTarget() !== documentChatTarget()) {
      selection.setError("document.stale")
      return
    }
    const formatted =
      hasSourceSelection() && info
        ? formatFileContextForChat({
            path: filePath,
            selectedText: info.selectedText,
            startLine: info.startLine,
            endLine: info.endLine,
          })
        : formatFileContextForChat({ path: filePath })
    selection.setError(sendContextToChat(formatted) ? "" : "document.unavailable")
  }

  const saveAndLeave = async () => {
    if (leaveSaving()) return
    const decision = pendingLeaveDecision
    setLeaveSaving(true)
    try {
      if (await save() && decision === pendingLeaveDecision) finishLeaveDecision(true, draftRevision())
    } finally {
      if (decision === pendingLeaveDecision) setLeaveSaving(false)
    }
  }

  return (
    <section
      class="file-editor-pane"
      ref={(frame) => {
        readerFrame = frame
        frame.addEventListener("toggle", syncExpanded)
      }}
      role={expanded() ? "dialog" : undefined}
      aria-label={expanded() ? fileTitle() : t("file_editor.title")}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey)) return
        const key = event.key.toLowerCase()
        if (tableFormat() && previewVisible() && !event.altKey && (key === "z" || key === "y") &&
          !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) &&
          !pendingCell() && activeEditor() && ownsWritableProject() && !isBusy() && !fileEditorReserved() && !comparison()) {
          event.preventDefault()
          editorNavigation()?.history(key === "y" || event.shiftKey ? "redo" : "undo")
          return
        }
        if (event.shiftKey && !event.altKey && key === "l") {
          event.preventDefault()
          event.stopPropagation()
          addSelectionOrFileToChat()
          return
        }
        if (event.shiftKey && !event.altKey && key === "o" && textContent()) {
          event.preventDefault()
          event.stopPropagation()
          toggleDocumentOutline()
          return
        }
        if (event.shiftKey) return
        if (event.altKey) {
          if (handleGoToLineShortcut(event)) {
            event.preventDefault()
            event.stopPropagation()
          }
          return
        }
        if (key === "s") {
          event.preventDefault()
          void save()
        } else if (key === "f" && textContent()) {
          event.preventDefault()
          event.stopPropagation()
          findInFile()
        } else if (key === "h" && textContent()) {
          event.preventDefault()
          event.stopPropagation()
          replaceInFile()
        }
      }}
    >
      <Show
        when={path()}
        fallback={
          <div class="file-editor-empty">
            <Icon name="file-document" size="medium" />
            <p>{t("file_editor.empty")}</p>
          </div>
        }
      >
        <header class="file-editor-header" data-text-navigation={textContent() ? "" : undefined}>
          <div class="file-editor-header-top">
            <div class="file-editor-identity">
              <Show when={target()?.previousDocument}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  disabled={isBusy() || fileEditorReserved()}
                  title={t("file_editor.return_to_document")} aria-label={t("file_editor.return_to_document")}
                  onClick={() => void returnToPreviousDocument()}>
                  <Icon name="nav-back" />
                </Button>
              </Show>
              <div class="file-editor-title" title={[displayName(), filePathLabel(fullFileLocation())].filter(Boolean).join("\n")}>
                <span class="file-editor-title-name">{fileTitleLabel()}</span>
              </div>
              <Show when={!target()?.attachment}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  class="file-editor-copy-path"
                  title={pathClipboard.label()} aria-label={pathClipboard.label()}
                  aria-disabled={pathClipboard.pending() || undefined} aria-busy={pathClipboard.pending() || undefined}
                  onClick={() => void pathClipboard.copy()}>
                  <Icon name={pathClipboard.copied() ? "check" : "copy"} size="compact" />
                </Button>
              </Show>
            </div>
            <div class="file-editor-actions">
              <Show
                when={!loading() && content() && !writable() || target()?.sourceAbsolutePath}
                fallback={
                  <>
                    <Show when={writable() && dirty() && Boolean(savedBaseline())}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        class="file-editor-revert"
                        data-ui="file-editor-revert"
                        disabled={isBusy() || fileEditorReserved()}
                        title={t("file_editor.revert_hint")}
                        aria-label={t("file_editor.revert")}
                        onClick={(event) => void revertDraft(event.currentTarget)}
                      >
                        <Icon name="rewind" size="compact" />
                        <span>{t("file_editor.revert")}</span>
                      </Button>
                    </Show>
                    <Button
                      type="button"
                      variant={dirty() ? "solid" : "ghost"}
                      size="sm"
                      tone={dirty() ? "accent" : "neutral"}
                      data-ui="file-editor-save"
                      data-dirty={dirty() ? "true" : "false"}
                      title={`${t("common.save")} (Ctrl/Cmd+S)`}
                      aria-keyshortcuts="Control+s Meta+s"
                      disabled={!resourceReady() || fileEditorReserved()}
                      aria-disabled={!dirty() || isBusy() || fileEditorReserved() || undefined}
                      aria-busy={saving() || undefined}
                      onClick={() => void save()}
                    >
                      {t("common.save")}
                    </Button>
                  </>
                }
              >
                <Badge tone="neutral" size="sm">{t("file_editor.read_only")}</Badge>
              </Show>
              <Button
                type="button"
                variant={hasTextSelection() ? "outline" : "ghost"}
                size={hasTextSelection() ? "sm" : "icon"}
                tone={hasTextSelection() ? "accent" : "neutral"}
                class="file-editor-add-to-chat"
                data-ui="file-editor-add-to-chat"
                disabled={!path() || fileEditorReserved()}
                title={`${t(hasTextSelection() ? "file_editor.add_selection_to_chat" : "file_editor.reference_in_chat")} (Ctrl/Cmd+Shift+L)`}
                aria-label={t(hasTextSelection() ? "file_editor.add_selection_to_chat" : "file_editor.reference_in_chat")}
                onClick={addSelectionOrFileToChat}
              >
                <Icon name="quotation" size="compact" />
                <Show when={hasTextSelection()}>
                  <span>{t("file_editor.add_to_chat_short")}</span>
                </Show>
              </Button>
              <Show when={textContent()}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  disabled={!textNavigationTarget()}
                  title={`${t("file_editor.find")} (Ctrl/Cmd+F)`}
                  aria-label={t("file_editor.find")} aria-keyshortcuts="Control+f Meta+f"
                  onClick={findInFile}>
                  <Icon name="search" size="compact" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="file-editor-outline-toggle"
                  aria-pressed={outlineOpen()}
                  disabled={!resourceReady() || fileEditorReserved()}
                  title={`${t("file_editor.outline")} (Ctrl/Cmd+Shift+O)`}
                  aria-label={t("file_editor.outline")}
                  aria-keyshortcuts="Control+Shift+O Meta+Shift+O"
                  onClick={toggleDocumentOutline}
                >
                  <Icon name="config-expert-squad-details" size="compact" />
                </Button>
              </Show>
              <Show when={officeSource() || pdfSource()}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  title={expandLabel()} aria-label={expandLabel()} aria-expanded={expanded()}
                  onClick={() => expanded() ? closeArtifactWorkspace(readerFrame) : openArtifactWorkspace(readerFrame)}>
                  <Icon name={expanded() ? "restore" : "maximize"} size="compact" />
                </Button>
              </Show>
              <DropdownMenu.Root placement="bottom-end" gutter={6} fitViewport>
                <DropdownMenu.Trigger
                  as={Button}
                  ref={moreActionsTrigger}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="file-editor-more"
                  disabled={!resourceReady() || fileEditorReserved()}
                  title={t("common.more")}
                  aria-label={t("common.more")}
                >
                  <Icon name="more-horizontal" size="compact" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal mount={topLayerPortalMount(moreActionsTrigger)}>
                  <DropdownMenu.Content class="file-editor-more-menu" data-ui="file-editor-more-menu">
                    <Show when={writable()}>
                      <DropdownMenu.Item
                        data-ui="file-editor-compare"
                        disabled={!resourceReady() || fileEditorReserved() || comparisonUnavailable()}
                        onSelect={() => void compareWithDisk()}
                      >
                        <Icon name="git-compare" size="compact" />
                        <span>{t("file_editor.compare")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={textContent()}>
                      <DropdownMenu.Item
                        disabled={!textNavigationTarget()}
                        onSelect={() => runTextNavigation("goToLine")}
                      >
                        <Icon name="locate-current" size="compact" />
                        <span>{t("code_editor.go_to_line")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={folderTarget()}>
                      <DropdownMenu.Item
                        disabled={isBusy() || fileEditorReserved()}
                        onSelect={() => {
                          if (moreActionsTrigger) showContainingFolder(moreActionsTrigger)
                        }}
                      >
                        <Icon name="folder-open" size="compact" />
                        <span>{t("file_editor.show_containing_folder")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={!target()?.attachment && getHostTransport().capabilities.nativeCommands["workspace.openProjectEditor"]}>
                      <DropdownMenu.Item
                        data-ui="file-editor-open-external-editor"
                        disabled={!resourceReady() || fileEditorReserved()}
                        onSelect={() => void openProjectPathInEditor(settingsStore.projectEditor, fullFileLocation(), target()?.range)}
                      >
                        <Icon name="file-code" size="compact" />
                        <span>{t("file_editor.open_in_external_editor")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={!target()?.attachment && getHostTransport().capabilities.nativeCommands["open-path"]}>
                      <DropdownMenu.Item
                        data-ui="file-editor-open-system-app"
                        disabled={!resourceReady() || fileEditorReserved()}
                        onSelect={() => void nativeOpen(fullFileLocation())}
                      >
                        <Icon name="open-external" size="compact" />
                        <span>{t("file_editor.open_with_system_app")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={downloadable() && !originalDownloadOnly()}>
                      <DropdownMenu.Item
                        disabled={!resourceReady() || fileEditorReserved() || isBusy() || downloading()}
                        onSelect={() => void downloadCurrentFile()}
                      >
                        <Icon name={downloading() ? "loading" : "download"} size="compact" />
                        <span>{t(downloading() ? "file.downloading" : dirty() ? "file_editor.download_draft" : "file.download")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item
                      data-ui="file-editor-reload"
                      disabled={!resourceReady() || fileEditorReserved() || isBusy()}
                      onSelect={() => void reload()}
                    >
                      <Icon name={reloading() ? "loading" : "refresh"} size="compact" />
                      <span>{t("file_editor.reload")}</span>
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="file-editor-close"
                disabled={!resourceReady() || fileEditorReserved()}
                aria-disabled={isBusy() || fileEditorReserved() || undefined}
                onClick={() => void closeCurrentFile()}
                title={t("file_editor.close", { path: fileIdentityLabel() })}
                aria-label={t("file_editor.close", { path: fileIdentityLabel() })}
              >
                <Icon name="close" size="compact" />
              </Button>
            </div>
          </div>
          <Show when={showFileLocation() || writable() || (textContent() && currentLineReference())}>
            <div class="file-editor-meta">
              <Show when={showFileLocation()}>
                <Show
                  when={(folderTarget() && breadcrumbSegments().length > 0) || activeBreadcrumbSymbol()}
                  fallback={
                    <span class="file-editor-title-path" title={filePathLabel(fullFileLocation())}>
                      {filePathLabel(fileLocation())}
                    </span>
                  }
                >
                  <nav
                    class="file-editor-breadcrumbs"
                    data-ui="file-editor-breadcrumbs"
                    aria-label={filePathLabel(fullFileLocation())}
                  >
                    <Show when={folderTarget()}>
                      <For each={breadcrumbSegments()}>
                        {(segment) => (
                          <>
                            <button
                              type="button"
                              class="file-editor-breadcrumb-btn"
                              title={t("file_editor.reveal_folder", { path: segment.path })}
                              onClick={(event) => showContainingFolder(event.currentTarget, segment.path)}
                            >
                              {segment.label}
                            </button>
                            <span class="file-editor-breadcrumb-sep" aria-hidden="true">/</span>
                          </>
                        )}
                      </For>
                    </Show>
                    <span class="file-editor-breadcrumb-leaf">{fileTitleLabel()}</span>
                    <Show when={activeBreadcrumbSymbol()}>
                      {(sym) => (
                        <>
                          <span class="file-editor-breadcrumb-sep" aria-hidden="true">›</span>
                          <button
                            type="button"
                            class="file-editor-breadcrumb-symbol"
                            data-ui="file-editor-breadcrumb-symbol"
                            data-symbol-kind={sym().kind}
                            title={`${sym().name} · ${t("file_editor.outline")} (Ctrl/Cmd+Shift+O)`}
                            onClick={toggleDocumentOutline}
                          >
                            <span class="file-editor-breadcrumb-symbol__kind">{sym().detail || sym().kind}</span>
                            <span class="file-editor-breadcrumb-symbol__name">{sym().name}</span>
                          </button>
                        </>
                      )}
                    </Show>
                  </nav>
                </Show>
              </Show>
              <div class="file-editor-meta-end">
                <Show when={textContent() && currentLineReference()}>
                  <button
                    type="button"
                    class="file-editor-copy-ref"
                    data-ui="file-editor-copy-ref"
                    data-copied={refCopied() ? "true" : undefined}
                    title={t(refCopied() ? "file_editor.ref_copied" : "file_editor.copy_ref_hint", {
                      ref: currentLineReference(),
                    })}
                    aria-label={t(refCopied() ? "file_editor.ref_copied" : "file_editor.copy_ref_hint", {
                      ref: currentLineReference(),
                    })}
                    onClick={() => void copyLineReference()}
                  >
                    <Icon name={refCopied() ? "check" : "copy"} size="compact" />
                    <span>{currentLineRefBadge()}</span>
                  </button>
                </Show>
                <Show when={writable()}>
                  <span class="file-editor-save-status" role="status" aria-atomic="true" data-dirty={dirty() && !saving() || undefined}>
                    {saveStatus()}
                  </span>
                </Show>
              </div>
            </div>
          </Show>
        </header>
        <Show when={fileEditorNavigationBlocked()}>
          <Feedback tone="info">
            {isBusy() || fileEditorReserved() ? t("file_editor.navigation_busy") : t("file_editor.navigation_ready_retry")}
          </Feedback>
        </Show>
        <Show when={pathClipboard.failure()}>
          {(failure) => <Feedback tone="error" title={t("clipboard.copy_failed")} details={failure().details}>{failure().message}</Feedback>}
        </Show>
        <Show when={textContent() && outlineOpen()}>
          <div class="file-editor-outline" data-ui="file-editor-outline-panel" role="region" aria-label={t("file_editor.outline")}>
            <div class="file-editor-outline__bar">
              <SearchField
                class="file-editor-outline__search"
                size="sm"
                clearable
                inputRef={(el) => {
                  outlineSearchInput = el
                }}
                inputDataUI="file-editor-outline-input"
                value={outlineQuery()}
                placeholder={t("file_editor.outline_placeholder")}
                onValueChange={setOutlineQuery}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault()
                    setOutlineOpen(false)
                  } else if (event.key === "Enter") {
                    const first = filteredDocumentSymbols()[0]
                    if (first) {
                      event.preventDefault()
                      jumpToDocumentSymbol(first)
                    }
                  }
                }}
              />
              <span class="file-editor-outline__count">
                {filteredDocumentSymbols().length.toLocaleString(localeTag())}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                title={t("common.close")}
                aria-label={t("common.close")}
                onClick={() => setOutlineOpen(false)}
              >
                <Icon name="close" size="compact" />
              </Button>
            </div>
            <div class="file-editor-outline__list" role="list">
              <Show
                when={filteredDocumentSymbols().length > 0}
                fallback={<div class="file-editor-outline__empty">{t("file_editor.outline_empty")}</div>}
              >
                <For each={filteredDocumentSymbols()}>
                  {(sym) => (
                    <button
                      type="button"
                      class="file-editor-outline__item"
                      data-ui="file-editor-outline-item"
                      data-symbol-kind={sym.kind}
                      style={{ "--outline-depth": String(sym.depth) }}
                      onClick={() => jumpToDocumentSymbol(sym)}
                    >
                      <span class="file-editor-outline__kind">{sym.detail || sym.kind}</span>
                      <span class="file-editor-outline__name" title={sym.name}>
                        {sym.name}
                      </span>
                      <span class="file-editor-outline__line">L{sym.line}</span>
                    </button>
                  )}
                </For>
              </Show>
            </div>
          </div>
        </Show>
        <Show when={previewableFile()}>
          <div class="file-editor-text-toolbar">
            <Show
              when={previewableFile() === "markdown"}
              fallback={
                <SegmentedControl<"source" | "preview">
                  size="sm"
                  value={textView() === "preview" ? "preview" : "source"}
                  ariaLabel={t("file_editor.view")}
                  options={[
                    { value: "source", label: t("file_editor.view_source") },
                    { value: "preview", label: t(tableFormat() ? "file.table_view" : previewableFile() === "json" ? "file.tree_view" : "file_editor.view_preview") },
                  ]}
                  onChange={switchTextView}
                />
              }
            >
              <SegmentedControl<"source" | "split" | "preview">
                size="sm"
                value={textView() === "preview" ? "preview" : textView() === "split" ? "split" : "source"}
                ariaLabel={t("file_editor.view")}
                options={[
                  { value: "source", label: t("file_editor.view_source") },
                  { value: "split", label: t("file_editor.view_split") },
                  { value: "preview", label: t("file_editor.view_preview") },
                ]}
                onChange={switchTextView}
              />
            </Show>
            <Show when={markdownOutput()}>{source =>
              <DocumentOutputActions source={source()} disabled={downloading()} run={withDownload} />
            }</Show>
            <Show when={markdownSplitVisible()}>
              <Button type="button" size="sm" variant="ghost" tone="neutral"
                class="file-editor-toolbar-toggle"
                data-active={syncScroll() ? "true" : undefined}
                data-ui="markdown-scroll-sync-toggle" aria-pressed={syncScroll()} onClick={() => setSyncScroll(!syncScroll())}>
                {t("markdown.sync")}
              </Button>
            </Show>
            <Show when={markdownPreviewVisible()}>
              <Button ref={markdownOutlineTrigger} type="button" variant="ghost" size="sm" tone="neutral"
                class="file-editor-toolbar-toggle"
                data-active={markdownOutlineOpen() ? "true" : undefined}
                disabled={!resourceReady() || fileEditorReserved() || !markdownNavigation()?.sections.length}
                aria-expanded={markdownOutlineOpen()} aria-controls={markdownOutlineID}
                onClick={() => setMarkdownOutlineOpen(!markdownOutlineOpen())}>
                <Icon name="config-expert-squad-details" size="compact" />
                <span>{t("file_editor.contents")}</span>
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={previewableFile() === "markdown" && writable() && contentTarget()} keyed>
          <MarkdownWritingToolbar apply={applyWriting} insertImages={insertImages} uploading={uploading()}
            disabled={!canWriteMarkdown()} />
        </Show>
        <Show when={markdownPreviewVisible()}>
          <MarkdownPreviewFind region={markdownPreview()} revision={markdownNavigation()} onReady={open => { openPreviewFind = open }} />
        </Show>
        <Show when={writingError()}>{failure =>
          <Feedback tone="warning" details={failure().cause ? formatErrorDetails(failure().cause) : undefined}
            actions={<Button type="button" size="sm" tone="neutral" variant="ghost"
              onClick={() => setWritingError(undefined)}>{t("common.close")}</Button>}>{t(failure().key)}</Feedback>}
        </Show>
        <For each={projectNotices()}>{item =>
          <Feedback tone="warning" actions={<>
            <Button type="button" size="sm" tone="neutral" variant="outline"
              onClick={event => requestFileExplorerFolder({
                origin: event.currentTarget, directory: item.directory, authority: item.authority,
                path: item.parent, selectionEpoch: boardStore.selectEpoch,
              })}>{t("markdown.reveal")}</Button>
            <Button type="button" size="sm" tone="neutral" variant="ghost"
              onClick={() => setImageNotices(items => items.filter(other => other !== item))}>{t("common.close")}</Button>
          </>}>
            {t(item.confirmed ? "markdown.published" : "markdown.unknown", { paths: item.paths.join(", ") })}
          </Feedback>}
        </For>
        <Show when={markdownPreviewVisible() && markdownOutlineOpen() && markdownNavigation()}>
          {(navigation) => <MarkdownOutline id={markdownOutlineID} name={fileIdentityLabel()} navigation={navigation()}
            onClose={() => {
              setMarkdownOutlineOpen(false)
              markdownOutlineTrigger?.focus({ preventScroll: true })
            }}
            onSelect={(fragment) => {
              const preview = markdownPreview()
              if (preview && ownsRenderedPreview(preview) && markdownNavigation() === navigation())
                navigation().revealSection(fragment)
            }} />}
        </Show>
        <Show when={pendingDiskUpdate() && content() && resourceReady() && !needsDiskComparison()}>
          <Feedback
            class="file-editor-load-feedback file-editor-compare-feedback"
            tone="info"
            actions={<>
              <Show when={writable()}>
                <Button type="button" variant="outline" size="sm" tone="neutral"
                  disabled={isBusy() || fileEditorReserved()} aria-disabled={comparisonUnavailable() || undefined}
                  onClick={() => void compareWithDisk()}>
                  {t("file_editor.compare")}
                </Button>
              </Show>
              {saveDraftCopyAction()}
              <Button type="button" variant="outline" size="sm" tone="accent"
                disabled={isBusy() || fileEditorReserved()} onClick={() => void reload()}>
                {t("file_editor.reload")}
              </Button>
            </>}
          >
            {t(dirty() ? "file_editor.disk_update_dirty" : "file_editor.disk_update")}
          </Feedback>
        </Show>
        <div class="file-editor-body" data-md-split={markdownSplitVisible() ? "true" : undefined}>
          <Show when={htmlPage()}>
            {(page) => (
              <WorkspaceHtmlPreview
                active={page().active}
                title={`${fileIdentityLabel()} · ${t("file_editor.view_preview")}`}
                draft={draft()}
                target={page().target}
                resourceID={page().resourceID}
                authority={page().authority}
                claimReturnFocus={(frame) => ownsRenderedPreview(frame) && claimPreviewFocus(frame, fileEditorRevealRevision())}
                refresh={previewRevision()}
                dependencies={htmlDependencies}
                read={readFileContent}
                download={(path, current) => downloadCurrentFile({ path, current })}
              />
            )}
          </Show>
          <Show
            when={!loading()}
            fallback={
              <div class="file-editor-empty">
                <p>{t("common.loading")}</p>
              </div>
            }
          >
            <Show
              when={!loadFailure()}
              fallback={
                <Feedback
                  class="file-editor-load-feedback"
                  data-ui="file-editor-load-error"
                  tone="error"
                  title={t(`file_editor.load_${readFailureKind()}`)}
                  details={loadFailure() ? formatErrorDetails(loadFailure()!.error) : undefined}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      ref={loadRetryButton}
                      disabled={!resourceReady() || fileEditorReserved()}
                      aria-disabled={isBusy() || fileEditorReserved() || undefined}
                      aria-busy={reloading() || undefined}
                      onClick={() => void reload()}
                    >
                      {reloading() ? t("common.loading") : t("common.retry")}
                    </Button>
                  }
                >
                  <div class="file-editor-failure-path">{target()?.sourceAbsolutePath || path()}</div>
                  <div>{t(`file_editor.load_${readFailureKind()}_hint`)}</div>
                </Feedback>
              }
            >
              <Switch fallback={
                <div class="file-editor-empty" classList={{ "file-editor-empty--archive": Boolean(zipSource()) }}>
                  <Show when={!zipSource()}><Icon name={fileIconName(fileTitle())} size="medium" /></Show>
                  <Show when={!zipSource()}><p>{t(projectBinary() ? "file_editor.binary_download_hint" : "file_editor.binary")}</p></Show>
                  <Show when={binarySizeLabel()}>{(size) => <p>{size()}</p>}</Show>
                  <Show when={zipSource()}>{(source) => <ZipPreview name={fileTitle()} source={source()} />}</Show>
                  <Show when={projectBinary()}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      ref={binaryDownloadButton}
                      disabled={!resourceReady() || fileEditorReserved()}
                      aria-disabled={isBusy() || fileEditorReserved() || downloading() || undefined}
                      aria-busy={downloading() || undefined}
                      onClick={() => void downloadCurrentFile()}
                    >
                      {t(downloading() ? "file.downloading" : originalDownloadFailure() ? "file_editor.retry_download" : "file.download")}
                    </Button>
                  </Show>
                  <Show when={originalDownloadFailure()}>
                    {(failure) => (
                      <Feedback class="file-editor-binary-download-feedback" ref={binaryDownloadFeedback}
                        tone="error" details={fileErrorDetails(failure())}>
                        {t(failure().messageKey)}
                      </Feedback>
                    )}
                  </Show>
                </div>
              }>
                <Match when={imageSource()}>
                  {(src) => (
                    <div class="file-editor-image">
                      <PreviewableImage src={src()} alt={displayName() ?? path()} filename={path()} triggerRef={setImagePreviewTrigger} />
                    </div>
                  )}
                </Match>
                <Match when={mediaKind() && mediaFailure()}>
                  {(failure) => (
                    <Feedback tone="error" details={formatErrorDetails(failure().cause)}>
                      {t("file_editor.preview_resource_failed", { name: fileIdentityLabel() })}
                    </Feedback>
                  )}
                </Match>
                <Match when={mediaKind() && mediaSource()?.url}>
                  <div class="file-editor-media">
                    <Show
                      when={mediaKind() === "video"}
                      fallback={
                        <audio class="file-editor-media__audio" controls preload="metadata" src={mediaSource()!.url} aria-label={fileIdentityLabel()} />
                      }
                    >
                      <video class="file-editor-media__video" controls preload="metadata" src={mediaSource()!.url} aria-label={fileIdentityLabel()} />
                    </Show>
                  </div>
                </Match>
                <Match when={officeSource()} keyed>
                  {(source) => <OfficePreview selection={selection} source={source} name={fileTitle()} />}
                </Match>
                <Match when={pdfSource()}>
                  {(url) => (
                    <PdfPreview selection={selection} filename={fileTitle()} hideFilename url={url()} label={displayName() ?? path()} class="file-editor-pdf"
                      stateKey={identityOf(contentTarget())}
                      onNavigationReady={setPdfNavigation} />
                  )}
                </Match>
                <Match when={textContent()}>
                  <CodeEditor
                    directory={folderTarget()?.directory}
                    savedRevision={savedBaseline()?.revision}
                    onNavigateToLocation={location => { if (props.active()) props.onNavigateToLocation(location) }}
                    onOpenProblems={props.onOpenProblems}
                    hidden={
                      textView() === "preview" &&
                      Boolean(previewableFile()) &&
                      (previewableFile() !== "json" || Boolean(jsonPreviewPayload()))
                    }
                    value={draft()}
                    path={path()}
                    lineRange={target()?.range}
                    revealRevision={fileEditorRevealRevision()}
                    revealFocusOrigin={revealFocusOrigin()}
                    ariaLabel={fileIdentityLabel()}
                    onValueChange={updateDraft}
                    onNavigationReady={setEditorNavigation}
                    onSelectionInfoChange={info => { setSelectionInfo(info); setSourceTarget(documentChatTarget()) }}
                    onSourceActive={sourceActive} onWheel={sourceActive}
                    onImagePaste={writable() && previewableFile() === "markdown" ? insertImages : undefined}
                    onGoToLineShortcut={() => runTextNavigation("goToLine")}
                    readOnly={!writable() || fileEditorReserved()}
                  />
                  <Show when={storedHtmlPreview()}>
                    <iframe
                      class="file-editor-html-attachment-frame"
                      title={`${fileIdentityLabel()} · ${t("file_editor.view_preview")}`}
                      sandbox="allow-scripts allow-forms"
                      referrerPolicy="no-referrer"
                      srcdoc={draft()}
                    />
                  </Show>
                  <Show when={previewVisible() && previewableFile() !== "html"}>
                    <Switch
                      fallback={
                        <>
                          <Show when={missingLinkedSection()}>
                            <Feedback class="file-editor-section-feedback" tone="info">
                              {t("file_editor.linked_section_missing")}
                            </Feedback>
                          </Show>
                          <section
                            ref={setMarkdownPreview}
                            onPointerDown={previewActive} onFocusIn={previewActive} onWheel={previewActive}
                            class="file-editor-markdown-preview md-content"
                            tabIndex={0}
                            aria-label={`${fileIdentityLabel()} · ${t("file_editor.view_preview")}`}
                          >
                            <StaticTextPart model={markdownModel} onTask={writable() ? checkTask : undefined} text={draft()} images={previewImages()} onRendered={revealRenderedDocument()}
                              onNavigationReady={setMarkdownNavigation} />
                          </section>
                        </>
                      }
                    >
                      <Match when={tableFormat()}>{(format) => (
                        <Suspense fallback={<div class="file-editor-empty"><p>{t("common.loading")}</p></div>}>
                          <WorkspaceTablePreview
                            title={fileTitleLabel()}
                            draft={draft()}
                            format={format()}
                            stateKey={JSON.stringify(["workspace-table", tableFile(), loadGeneration])}
                            owner={tableOwner()}
                            selection={selection}
                            canStart={activeEditor() && !isBusy() && !!editorNavigation() && !comparison() &&
                              !leaveDialogOpen() && fileEditorAdmissionPhase() === "idle"}
                            onEdit={ownsWritableProject() ? editTable : undefined}
                            onPending={commit => setPendingCell(() => commit)}
                          />
                        </Suspense>
                      )}</Match>
                      <Match when={jsonPreviewPayload()}>{(payload) => (
                        <Suspense fallback={<div class="file-editor-empty"><p>{t("common.loading")}</p></div>}>
                          <TreeArtifact
                            stateKey={JSON.stringify(["workspace-json", identityOf(contentTarget()), content()?.revision, draftRevision()])}
                            payload={payload()}
                          />
                        </Suspense>
                      )}</Match>
                      <Match when={svgPreviewUrl()}>{(src) => (
                        <div class="file-editor-image file-editor-svg">
                          <img class="file-editor-svg__image" src={src()} alt={fileIdentityLabel()} />
                        </div>
                      )}</Match>
                    </Switch>
                  </Show>
                </Match>
              </Switch>
            </Show>
          </Show>
        </div>
        <DocumentSelectionActions controller={selection} />
        <Show when={previewableFile() === "markdown" && stats()}>
          <div class="markdown-stats" data-ui="markdown-reading-stats" title={t("markdown.estimate")}>{stats()}</div>
        </Show>
        <Show when={!leaveDialogOpen() && !originalDownloadFailure() && error()}>{(failure) =>
          <Feedback
              class="file-editor-error file-editor-compare-feedback"
            tone={isUnconfirmedSave(failure().messageKey) ? "warning" : "error"}
            details={fileErrorDetails(failure())}
            actions={fileFeedbackAction()}
          >
            {fileFeedbackMessage()}
          </Feedback>
        }
        </Show>
      </Show>
      <Dialog
        id={unsavedDialogID}
        class="file-editor-unsaved-dialog"
        open={leaveDialogOpen()}
        title={t("file_editor.unsaved")}
        backdropClose={false}
        onOpenAutoFocus={(event) => {
          const origin = document.activeElement
          event.preventDefault()
          queueMicrotask(() => {
            if (!leaveDialogOpen() || !keepEditingButton?.isConnected) return
            const { activeElement, body } = keepEditingButton.ownerDocument
            if (activeElement === origin || activeElement === body) keepEditingButton.focus({ preventScroll: true })
          })
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const intent = leaveFocus
          leaveFocus = undefined
          if (
            intent && intent.targetIdentity === activeTargetIdentity && isApiAuthorityCurrent(intent.authority) &&
            intent.element.isConnected && intent.element.getClientRects().length > 0
          ) intent.element.focus({ preventScroll: true })
        }}
        onClose={() => {
          if (!leaveSaving()) finishLeaveDecision(false)
        }}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="md"
              tone="neutral"
              data-ui="file-editor-leave-cancel"
              ref={keepEditingButton}
              aria-disabled={leaveSaving() || undefined}
              onClick={() => { if (!leaveSaving()) finishLeaveDecision(false) }}
            >
              {t("file_editor.keep_editing")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="md"
              tone="danger"
              aria-disabled={leaveSaving() || undefined}
              data-ui="file-editor-discard"
              onClick={() => { if (!leaveSaving()) finishLeaveDecision(true) }}
            >
              {t(leavePrompt().reason === "reload" ? "file_editor.discard_reload" : "file_editor.discard")}
            </Button>
            <Button
              type="button"
              variant="solid"
              size="md"
              tone="accent"
              aria-disabled={leaveSaving() || undefined}
              aria-busy={leaveSaving() || undefined}
              data-ui="file-editor-save-and-leave"
              onClick={() => void saveAndLeave()}
            >
              {leaveSaving() ? t("common.saving") : t(leavePrompt().reason === "reload" ? "file_editor.save_reload" : "file_editor.save_continue")}
            </Button>
          </>
        }
      >
        <p>
          {t(leavePrompt().reason === "reload" ? "file_editor.reload_unsaved_message" : "file_editor.unsaved_message")}
        </p>
        <p class="file-editor-dialog-path">
          <bdi>{leavePrompt().path}</bdi>
        </p>
        <Show when={error()}>{(failure) =>
            <Feedback class="file-editor-compare-feedback" tone={isUnconfirmedSave(failure().messageKey) ? "warning" : "error"}
              details={fileErrorDetails(failure())} actions={fileFeedbackAction()}>
            {fileFeedbackMessage()}
          </Feedback>
        }
        </Show>
      </Dialog>
      <Dialog
        id={comparisonDialogID}
        open={comparison() !== null}
        title={t("file_editor.compare_title", { path: fileTitleLabel() })}
        wide
        formClass="file-comparison-frame"
        onClose={retireComparison}
        onCloseAutoFocus={(event) => {
          const generation = adoptedComparisonGeneration
          adoptedComparisonGeneration = undefined
          if (generation !== loadGeneration || error()) return
          const action = leaveDialogOpen()
            ? document.getElementById(unsavedDialogID)?.querySelector<HTMLButtonElement>('[data-ui="file-editor-leave-cancel"]')
            : (readerFrame?.querySelector<HTMLButtonElement>('[data-ui="file-editor-compare"]')
              ?? readerFrame?.querySelector<HTMLButtonElement>('[data-ui="file-editor-more"]'))
          if (
            !action?.isConnected || action.disabled || action.getAttribute("aria-disabled") === "true" ||
            !action.getClientRects().length
          ) return
          event.preventDefault()
          action.focus({ preventScroll: true })
        }}
        footer={
          <>
            <Button type="button" variant="outline" size="md" tone="neutral" class="file-comparison-refresh"
                aria-disabled={comparisonUnavailable() || undefined}
                aria-busy={comparisonReading() || undefined}
                onClick={() => void compareWithDisk(false)}>
              {t(comparisonReading() ? "common.loading" : "file_editor.compare_refresh")}
            </Button>
            <Show when={comparedDiskForBase()}>
              <Button type="button" variant="outline" size="md" tone="accent"
                disabled={reviewUnavailable()} aria-busy={adopting()} onClick={() => void adoptComparedDiskBase()}>
                {t("file_editor.compare_adopt_disk")}
              </Button>
            </Show>
            <Button type="button" variant="outline" size="md" tone="neutral" onClick={retireComparison}>
              {t("common.close")}
            </Button>
          </>
        }
      >
        <Show when={comparison()}>
          {(read) => (
            <div class="file-comparison-content">
              <div class="file-comparison-context">
                <p class="file-editor-dialog-path" title={projectFileLocation(read().target)}>
                  <bdi>{projectFileLocation(read().target)}</bdi>
                </p>
                <p class="file-comparison-hint">{t("file_editor.compare_hint")}</p>
                <Show when={comparisonDiskContent()?.content === savedBaseline()?.content && savedBaseline()?.content === draft()}>
                  <p class="file-comparison-hint">{t("review.current_only")}</p>
                </Show>
              </div>
              <Show when={comparisonOutdated()} fallback={
                <Show when={comparedDiskForBase()}>
                  <Feedback tone="warning">{t("file_editor.compare_adopt_hint")}</Feedback>
                </Show>
              }>
                <Feedback tone="warning">{t("file_editor.compare_disk_outdated")}</Feedback>
              </Show>
              <SegmentedControl<ComparisonMode>
                value={comparisonMode()} onChange={changeMode} ariaLabel={t("file_editor.compare_versions")}
                options={[
                  { value: "disk-draft", label: t("file_editor.compare_disk_draft") },
                  { value: "base-disk", label: t("file_editor.compare_base_disk") },
                  { value: "base-draft", label: t("file_editor.compare_base_draft") },
                ]}
              />
              <Switch>
                <Match when={read().status === "loading"}>
                  <div class="file-comparison-loading" role="status">
                    <Icon name="loading" size="compact" />
                    <span>{t("common.loading")}</span>
                  </div>
                </Match>
                <Match when={read().status === "failed"}>
                  <Feedback tone="error" details={read().status === "failed" ? formatErrorDetails((read() as Extract<FileComparison, { status: "failed" }>).cause) : undefined}>
                    {t("file_editor.compare_failed")}
                  </Feedback>
                </Match>
                <Match when={read().status === "loaded" && !canEdit(comparisonDiskContent())}>
                  <Feedback tone="warning">{t("file_editor.compare_non_text")}</Feedback>
                </Match>
              </Switch>
              <Show when={comparisonMode() === "base-disk"}>
                <div class="file-comparison-switch">
                  <span>{t("review.external")}</span>
                  <Button type="button" variant="outline" size="sm" tone="accent" data-ui="review-switch-disk-draft"
                    onClick={() => changeMode("disk-draft")}>{t("review.switch")}</Button>
                </div>
              </Show>
              <Show when={reviewError() || (comparisonPair() && !snapshot() && !comparisonOutdated())}>
                <Feedback tone="warning">{t(reviewError() || "review.stale")}</Feedback>
              </Show>
              <Show when={comparisonPair()}>
                {(pair) => (
                  <>
                    <Show when={previewableFile() === "markdown"}>
                      <SegmentedControl<"source" | "rendered"> size="sm" value={comparisonView()}
                        onChange={setComparisonView} ariaLabel={t("file_editor.view")}
                        itemAttributes={option => ({ "data-ui": "comparison-view-" + option.value })}
                        options={[
                          { value: "source", label: t("file_editor.view_source") },
                          { value: "rendered", label: t("review.rendered") },
                        ]} />
                    </Show>
                    <div class="file-comparison-labels">
                      <span>− {t(pair().left)}</span><span>+ {t(pair().right)}</span>
                    </div>
                    <div class="file-comparison-diff">
                      <TextDiffView before={pair().before} after={pair().after} path={path()} document={documentDiff}
                        beforeLabel={t(pair().left)} afterLabel={t(pair().right)}
                        showLineHeader={pair().before !== pair().after} />
                    </div>
                  </>
                )}
              </Show>
            </div>
          )}
        </Show>
      </Dialog>
    </section>
  )
}
