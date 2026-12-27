import {
  createEffect, createMemo, createResource, createSignal, createUniqueId, onCleanup, untrack,
} from "solid-js"
import { base64ToUint8 } from "@opencorvus-ai/transport-protocol"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import {
  assertApiAuthorityCurrent, captureApiAuthority, fetchResourceAsObjectUrl, isApiAuthorityCurrent,
  type ApiAuthority,
} from "../services/api"
import { jsonArtifactTree } from "../services/json-artifact"
import {
  createDocumentReads, shareResourceRead, type SharedResourceRead,
} from "../services/shared-resource-read"
import {
  activeFileTabID, currentFileDocumentEntry, fileEditorDiskChangeRevision, fileEditorRevealRevision,
  fileEditorReserved, fileTargetForTab, type FileContent, type FileEditorTarget,
} from "../services/file-workbench"
import { downloadBlob } from "../services/file-download"
import { classifyResource } from "../utils/resource-classification"
import { activeDirectory } from "../services/workspace"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { closeArtifactWorkspace } from "../utils/top-layer"
import {
  decodeMarkdownFilePath, isAbsoluteServerPath, isWindowsPath, normalizeProjectFilePath,
  pathWithForwardSeparators, projectFileLocation, resolveDocumentFilePath,
} from "../utils/server-path"
import { currentConversationFileChangeSource } from "../utils/file-change-summary"
import { toolFileChangesFromState } from "../utils/tool-file-changes"
import { relativePathFrom } from "../utils/tool"
import type { MarkdownImageReader } from "./MarkdownDocumentImages"
import { bytesToArrayBuffer } from "../utils/binary"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { restoreFileDocumentPosition } from "../utils/file-reference"
import { type MarkdownNavigation, type MarkdownRenderedHandler } from "./TextPart"
import type { CodeEditorNavigation, CodeEditorSelectionInfo } from "./ui/CodeEditor"
import {
  extractDocumentSymbols, filterDocumentSymbols, type DocumentSymbol,
} from "../utils/document-symbols"
import { createClipboardCopy } from "./ui/clipboard-copy"
import {
  type FileEditorFailure, type AcceptedFileContent, type FileEditorPaneProps,
} from "./FileEditorPane.review"
import {
  sameFileResourceTarget, canEdit, textPreviewKind, readFileContent, binaryMediaKind, readFileOriginal, FileDecodingError,
  isEditableFileSnapshot,
} from "./FileEditorPane.io"

export function createFileDocumentPreview(props: FileEditorPaneProps) {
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
  const [loadFailure, setLoadFailure] = createSignal<{ error: unknown } | null>(null)
  let loadGeneration = 0
  const [draftRevision, bumpDraftRevision] = createSignal(0)
  const [pendingCell, setPendingCell] = createSignal<() => boolean>()
  const commitCell = () => pendingCell()?.() ?? true
  let activeTargetIdentity = ""
  let downloadController: AbortController | undefined
  const [markdownPreview, setMarkdownPreview] = createSignal<HTMLElement>()
  const [markdownNavigation, setMarkdownNavigation] = createSignal<MarkdownNavigation>()
  const [markdownOutlineOpen, setMarkdownOutlineOpen] = createSignal(false)
  const markdownOutlineID = createUniqueId()
  let markdownOutlineTrigger: HTMLButtonElement | undefined
  let moreActionsTrigger: HTMLButtonElement | undefined
  const [linkedSectionMiss, setLinkedSectionMiss] = createSignal<{ revision: number; text: string }>()
  const [imagePreviewTrigger, setImagePreviewTrigger] = createSignal<HTMLButtonElement>()
  const [pdfNavigation, setPdfNavigation] = createSignal<HTMLDivElement>()
  const [jsonTreeContainer, setJsonTreeContainer] = createSignal<HTMLDivElement>()
  const [officeStage, setOfficeStage] = createSignal<HTMLDivElement>()
  let loadRetryButton: HTMLButtonElement | undefined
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
    if (image?.type === "text" && !image.encoding && image.mimeType === "image/svg+xml") {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image.content)}`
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
    const view = classifyResource(stored.filename, stored.mime)
    if (view.kind !== "image" || view.canReadText) return undefined
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return { url: stored.url, authority: loaded.readerAuthority, signal: controller.signal }
  })
  const [storedImageUrl] = createResource(storedImageResource, async (source) => {
    try {
      const url = await fetchResourceAsObjectUrl(source.url, { authority: source.authority, signal: source.signal })
      return { url, source }
    } catch (error) {
      if (!source.signal.aborted) throw error
    }
  })
  const imageSource = createMemo(() => {
    const stored = storedImageUrl()
    if (stored && stored.source === storedImageResource()) return stored.url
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
    if (stored && classifyResource(stored.filename, stored.mime).pdf) return stored.url
    return file?.encoding === "base64" && file.mimeType === "application/pdf"
      ? `data:${file.mimeType};base64,${file.content}`
      : undefined
  })
  const jsonPreviewState = createMemo<
    | { kind: "ready"; payload: ReturnType<typeof jsonArtifactTree> }
    | { kind: "invalid"; error: string }
    | undefined
  >(() => {
    const loaded = acceptedContent()
    const file = target()
    if (!loaded || !file || !sameFileResourceTarget(file, loaded.target)) return undefined
    if (previewableFile() !== "json" || !previewVisible()) return undefined
    try {
      return { kind: "ready", payload: jsonArtifactTree(fileTitleLabel(), draft()) }
    } catch (cause) {
      return { kind: "invalid", error: formatErrorDetails(cause) }
    }
  })
  const jsonPreviewPayload = () => {
    const state = jsonPreviewState()
    return state?.kind === "ready" ? state.payload : undefined
  }
  const jsonPreviewError = () => {
    const state = jsonPreviewState()
    return state?.kind === "invalid" ? state.error : undefined
  }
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
  const detachedDraft = createMemo(() => {
    const loaded = acceptedContent()
    return !!loaded && writable() && !isApiAuthorityCurrent(loaded.readerAuthority)
  })
  const showFileLocation = () => !target()?.attachment && !target()?.sourceAbsolutePath && fileLocation() !== fileTitle()
  const folderTarget = () => {
    if (detachedDraft()) return
    const file = target()
    return file?.directory === activeDirectory().trim() && !file.sourceAbsolutePath && !file.attachment && content() ? file : undefined
  }
  const identityOf = (file: FileEditorTarget | null) => file
    ? `${file.directory}\u0000${file.path}\u0000${file.sourceAbsolutePath ?? ""}` : ""
  const projectBinary = createMemo(() => content()?.type === "binary" && !target()?.sourceAbsolutePath)
  const officeSource = createMemo(() => {
    const file = content()
    const resource = contentTarget()
    if (!file || !resource || file.type !== "binary") return
    const format = classifyResource(resource.attachment?.filename ?? resource.path, file.mimeType).office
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
    const resource = contentTarget()
    if (file?.type !== "binary" || !resource ||
      classifyResource(resource.attachment?.filename ?? resource.path, file.mimeType).kind !== "zip") return undefined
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
  const decodeFailureEncoding = () => {
    const failure = loadFailure()?.error
    return failure instanceof FileDecodingError ? failure.encoding : content()?.decodeFailureEncoding
  }
  const originalDownloadOnly = () => !!decodeFailureEncoding() ||
    projectBinary() && content()?.encoding !== "base64" && !officeSource() && !zipSource() && !pdfSource() && !mediaKind() && !imageSource()
  const binarySizeLabel = createMemo(() => {
    const size = originalDownloadOnly() ? content()?.sizeBytes : undefined
    if (size === undefined) return undefined
    return new Intl.NumberFormat(localeTag(), { style: "unit", unit: "byte", unitDisplay: "long" }).format(size)
  })
  const originalDownloadFailure = () => {
    const failure = error()
    return originalDownloadOnly() && failure?.messageKey === "file.download_failed" ? failure : null
  }
  const downloadable = () => !!decodeFailureEncoding() || textContent() || content()?.encoding === "base64" || projectBinary() || !!officeSource()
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
  const previewFocusTarget = () =>
    markdownPreviewVisible()
      ? markdownPreview()
      : imageSource() || (previewVisible() && svgPreviewUrl())
        ? imagePreviewTrigger()
        : pdfSource()
          ? pdfNavigation()
          : previewVisible() && jsonPreviewPayload()
            ? jsonTreeContainer()
            : officeSource()
              ? officeStage()
              : previewVisible() && tableFormat()
                ? (readerFrame?.querySelector<HTMLElement>('.file-editor-table-preview [role="region"][tabindex]') ?? undefined)
                : zipSource()
                  ? (readerFrame?.querySelector<HTMLElement>('.zip-preview summary, .zip-preview button[aria-expanded], .zip-preview [tabindex="0"], .zip-preview button') ?? undefined)
                  : undefined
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
    const focusTarget =
      preview && preview === jsonTreeContainer()
        ? (preview.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"], [role="treeitem"], input') ?? undefined)
        : preview
    if (focusTarget && ownsRenderedPreview(focusTarget) && claimPreviewFocus(focusTarget, fileEditorRevealRevision())) {
      focusTarget.focus({ preventScroll: true })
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
  const lazyDomPreviewActive = () => Boolean((previewVisible() && tableFormat()) || zipSource())
  createEffect(() => {
    const revision = fileEditorRevealRevision()
    if (!lazyDomPreviewActive() || !resourceReady() || fileEditorReserved()) return
    if (previewRevealedRevision === revision) return
    if (previewFocusTarget()) {
      revealPreview.schedule()
      return
    }
    const frame = readerFrame
    if (!frame) return
    const observer = new MutationObserver(() => {
      if (previewRevealedRevision === revision) {
        observer.disconnect()
        return
      }
      if (previewFocusTarget()) {
        observer.disconnect()
        revealPreview.schedule()
      }
    })
    observer.observe(frame, { childList: true, subtree: true })
    onCleanup(() => observer.disconnect())
  })
  const isBusy = () => !resourceReady() || saving() || reloading()
  const activeEditor = () => props.active() && activeFileTabID() === props.tabID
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
    if (next) setMarkdownOutlineOpen(false)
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
    if (!resource || !downloadable() || isBusy() || fileEditorReserved() || downloading() || !commitCell()) return
    const authority = captureApiAuthority()
    const filename = linked ? linked.path.split("/").at(-1)! : fileTitle()
    await withDownload(async controller => {
      const current = () => downloadController === controller && ownsFileTarget(resource) && isApiAuthorityCurrent(authority) &&
        (!linked || linked.current())
      try {
        let blob: Blob
        if (linked) {
          blob = await readFileOriginal({ directory: resource.directory, path: linked.path }, authority, controller.signal)
        } else if (file && !decodeFailureEncoding() && file.encoding === "base64") {
          blob = new Blob([bytesToArrayBuffer(base64ToUint8(file.content))], { type: file.mimeType ?? "application/octet-stream" })
        } else if (file?.type === "text" && writable()) {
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

  function resetObservation(identity: string) {
    previewReadingPosition = undefined
    activeTargetIdentity = identity
  }

  const advanceLoadGeneration = () => ++loadGeneration

  onCleanup(() => {
    readerFrame?.removeEventListener("toggle", syncExpanded)
    if (readerFrame?.hasAttribute("data-artifact-workspace")) closeArtifactWorkspace(readerFrame)
    revealPreview.cancel()
    retireDownload()
  })

  const refs = {
    get outlineSearchInput() { return outlineSearchInput },
    set outlineSearchInput(value: typeof outlineSearchInput) { outlineSearchInput = value },
    get loadGeneration() { return loadGeneration },
    get activeTargetIdentity() { return activeTargetIdentity },
    get markdownOutlineTrigger() { return markdownOutlineTrigger },
    set markdownOutlineTrigger(value: typeof markdownOutlineTrigger) { markdownOutlineTrigger = value },
    get moreActionsTrigger() { return moreActionsTrigger },
    set moreActionsTrigger(value: typeof moreActionsTrigger) { moreActionsTrigger = value },
    get loadRetryButton() { return loadRetryButton },
    set loadRetryButton(value: typeof loadRetryButton) { loadRetryButton = value },
    get binaryDownloadButton() { return binaryDownloadButton },
    set binaryDownloadButton(value: typeof binaryDownloadButton) { binaryDownloadButton = value },
    get binaryDownloadFeedback() { return binaryDownloadFeedback },
    set binaryDownloadFeedback(value: typeof binaryDownloadFeedback) { binaryDownloadFeedback = value },
    get readerFrame() { return readerFrame },
    set readerFrame(value: typeof readerFrame) { readerFrame = value },
    get openPreviewFind() { return openPreviewFind },
    set openPreviewFind(value: typeof openPreviewFind) { openPreviewFind = value },
  }

  return {
    writable, pendingCell, draft, saving, previewVisible, acceptedContent, ownsFileTarget, identityOf,
    target, draftRevision, isBusy, editorNavigation, activeEditor, commitCell, detachedDraft, observationKey,
    loadedObservationKey, error, loadFailure, setAcceptedContent, setLoadedObservationKey, setError,
    textView, path, setTextView, bumpDraftRevision, setDraft, reloading, setReloading, contentTarget,
    previewableFile, setPendingDiskCheck, downloading, content, retireDownload, setOutlineOpen,
    setOutlineQuery, setSaving, setLoading, setLoadFailure, revealFocusOrigin, originalDownloadOnly,
    previewImages, htmlDependencies, setPreviewRevision, resourceReady, setPendingCell, loading, displayName,
    fileTitle, fileTitleLabel, pathClipboard, fileIdentityLabel, textContent, missingLinkedSection,
    switchTextView, outlineOpen, outlineQuery, setEditorNavigation, setSelectionInfo, fileLocation,
    fullFileLocation, showFileLocation, folderTarget, revealRenderedDocument, toggleDocumentOutline,
    jumpToDocumentSymbol, textNavigationTarget, runTextNavigation, findInFile, replaceInFile,
    handleGoToLineShortcut, documentSymbols, filteredDocumentSymbols, setPdfNavigation, tableFormat,
    projectBinary, officeSource, zipSource, binarySizeLabel, originalDownloadFailure, decodeFailureEncoding, downloadable, expanded,
    expandLabel, syncExpanded, htmlPage, mediaKind, mediaSource, mediaFailure, pdfSource, withDownload,
    downloadCurrentFile, previewRevision, markdownPreview, setMarkdownPreview, setImagePreviewTrigger,
    setJsonTreeContainer, setOfficeStage,
    markdownPreviewVisible, ownsRenderedPreview, claimPreviewFocus, jsonPreviewPayload, jsonPreviewError, svgPreviewUrl,
    storedHtmlPreview, markdownNavigation, setMarkdownNavigation, markdownOutlineOpen,
    setMarkdownOutlineOpen, markdownOutlineID, markdownSplitVisible, imageSource, pendingDiskCheck,
    readImage, setLastPane, lastPane, inPreview, selectionInfo, resetObservation, advanceLoadGeneration,
    refs,
  }
}
