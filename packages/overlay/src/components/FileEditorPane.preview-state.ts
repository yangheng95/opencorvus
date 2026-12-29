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
import { parseJupyterNotebook } from "../services/jupyter-notebook"
import {
  createDocumentReads, shareResourceRead, type SharedResourceRead,
} from "../services/shared-resource-read"
import {
  currentFileDocumentEntry, fileEditorDiskChangeRevision, fileEditorReveal, fileEditorReserved,
  fileTargetForTab, type FileContent, type FileEditorTarget,
} from "../services/file-workbench"
import { classifyResource } from "../utils/resource-classification"
import { activeDirectory } from "../services/workspace"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import {
  decodeMarkdownFilePath, isAbsoluteServerPath, isWindowsPath, normalizeProjectFilePath,
  pathWithForwardSeparators, projectFileLocation, resolveDocumentFilePath,
} from "../utils/server-path"
import { currentConversationFileChangeSource } from "../utils/file-change-summary"
import { toolFileChangesFromState } from "../utils/tool-file-changes"
import { relativePathFrom } from "../utils/tool"
import type { MarkdownImageReader } from "./MarkdownDocumentImages"
import { bytesToArrayBuffer } from "../utils/binary"
import { type MarkdownNavigation } from "./TextPart"
import type { CodeEditorNavigation, CodeEditorSelectionInfo } from "./ui/CodeEditor"
import {
  createDocumentSymbols, filterDocumentSymbols, type DocumentSymbol,
} from "../utils/document-symbols"
import { createClipboardCopy } from "./ui/clipboard-copy"
import {
  type FileEditorFailure, type AcceptedFileContent, type FileEditorPaneProps,
} from "./FileEditorPane.review"
import {
  sameFileResourceTarget, canEdit, textPreviewKind, readFileContent, binaryMediaKind, readFileOriginal, FileDecodingError,
  isEditableFileSnapshot,
} from "./FileEditorPane.io"

export function createPreviewState(props: FileEditorPaneProps) {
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
  const [editorNavigation, setEditorNavigation] = createSignal<CodeEditorNavigation>()
  const [selectionInfo, setSelectionInfo] = createSignal<CodeEditorSelectionInfo | undefined>()
  const [error, setError] = createSignal<FileEditorFailure | null>(null)
  const [loadFailure, setLoadFailure] = createSignal<{ error: unknown } | null>(null)
  const [draftRevision, bumpDraftRevision] = createSignal(0)
  const [pendingCell, setPendingCell] = createSignal<() => boolean>()
  const commitCell = () => pendingCell()?.() ?? true
  const [markdownPreview, setMarkdownPreview] = createSignal<HTMLElement>()
  const [markdownNavigation, setMarkdownNavigation] = createSignal<MarkdownNavigation>()
  const [markdownOutlineOpen, setMarkdownOutlineOpen] = createSignal(false)
  const markdownOutlineID = createUniqueId()
  const [linkedSectionMiss, setLinkedSectionMiss] = createSignal<{ revision: number; text: string }>()
  const [imagePreviewTrigger, setImagePreviewTrigger] = createSignal<HTMLButtonElement>()
  const [pdfNavigation, setPdfNavigation] = createSignal<HTMLDivElement>()
  const [jsonTreeContainer, setJsonTreeContainer] = createSignal<HTMLDivElement>()
  const [officeStage, setOfficeStage] = createSignal<HTMLDivElement>()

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
  // Bind explicit reveal revisions strictly to this tab so opening another file
  // in a split pane never re-reveals or steals focus back to an existing pane.
  const tabRevealRevision = createMemo((previous: number) => {
    const reveal = fileEditorReveal()
    if (reveal.revision === 0) return 0
    if (reveal.tabID === null || reveal.tabID === props.tabID) return reveal.revision
    return previous
  }, 0)
  const revealFocusOrigin = createMemo(() => {
    tabRevealRevision()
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
  const textFilePath = createMemo(() => {
    const loaded = acceptedContent()
    const file = target()
    if (!loaded || !file || !sameFileResourceTarget(file, loaded.target) || !textContent()) return undefined
    return file.attachment?.filename ?? file.path
  })
  const previewableFile = createMemo(() => {
    const name = textFilePath()
    if (name !== undefined) return textPreviewKind(name, content()?.mimeType)
  })
  const tableFormat = () => {
    const kind = previewableFile()
    return kind === "csv" || kind === "tsv" ? kind : undefined
  }
  const markdownSplitVisible = () => previewableFile() === "markdown" && textView() === "split"
  const previewVisible = () => Boolean(previewableFile() && (textView() === "preview" || markdownSplitVisible()))
  const markdownPreviewVisible = () =>
    previewableFile() === "markdown" && (textView() === "preview" || textView() === "split")
  const documentSymbols = createDocumentSymbols(() => {
    const name = textFilePath()
    if (name !== undefined) return { content: draft(), path: name }
  })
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
        return { target: file, authority: loaded.readerAuthority, resourceID: loaded.value.resourceID, active: props.active() }
      }
      if (previous?.target === file && previewableFile() !== "html") return
    }
    if (!previous || previous.target.sourceAbsolutePath || previous.target.attachment ||
        !isApiAuthorityCurrent(previous.authority)) return
    const entry = currentFileDocumentEntry(previous.target, props.tabID)
    if (entry) return { ...previous, target: entry, active: false }
    // When navigating Back to an ancestor HTML entry while its source is reloading,
    // keep the preview tree mounted on that ancestor so its suspended live frame survives.
    for (let ancestor = previous.target.previousDocument; ancestor; ancestor = ancestor.previousDocument) {
      if (ancestor.directory !== file.directory) break
      if (
        ancestor === file ||
        (ancestor.historyID !== undefined && ancestor.historyID === file.historyID) ||
        sameFileResourceTarget(ancestor, file)
      ) {
        return { ...previous, target: file, active: false }
      }
    }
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
    tabRevealRevision()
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
  const notebookPreviewState = createMemo<
    | { kind: "ready"; payload: ReturnType<typeof parseJupyterNotebook> }
    | { kind: "invalid"; error: string }
    | undefined
  >(() => {
    const loaded = acceptedContent()
    const file = target()
    if (!loaded || !file || !sameFileResourceTarget(file, loaded.target)) return undefined
    if (previewableFile() !== "notebook" || !previewVisible()) return undefined
    try {
      return { kind: "ready", payload: parseJupyterNotebook(fileTitleLabel(), draft()) }
    } catch (cause) {
      return { kind: "invalid", error: formatErrorDetails(cause) }
    }
  })
  const notebookPreviewPayload = () => {
    const state = notebookPreviewState()
    return state?.kind === "ready" ? state.payload : undefined
  }
  const notebookPreviewError = () => {
    const state = notebookPreviewState()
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

  return {
    ownsFileTarget, draft, setDraft, htmlDependencies, previewRevision, setPreviewRevision, saving, setSaving,
    reloading, setReloading, downloading, setDownloading, textView, setTextView, outlineOpen, setOutlineOpen,
    outlineQuery, setOutlineQuery, editorNavigation, setEditorNavigation, selectionInfo, setSelectionInfo, error,
    setError, loadFailure, setLoadFailure, draftRevision, bumpDraftRevision, pendingCell, setPendingCell,
    commitCell, markdownPreview, setMarkdownPreview, markdownNavigation, setMarkdownNavigation,
    markdownOutlineOpen, setMarkdownOutlineOpen, markdownOutlineID, linkedSectionMiss, setLinkedSectionMiss,
    imagePreviewTrigger, setImagePreviewTrigger, pdfNavigation, setPdfNavigation, jsonTreeContainer,
    setJsonTreeContainer, officeStage, setOfficeStage, contentTarget, acceptedContent, setAcceptedContent,
    content, loadedObservationKey, setLoadedObservationKey, observationKey, loading, setLoading, target,
    pendingDiskCheck, setPendingDiskCheck, tabRevealRevision, revealFocusOrigin, path, displayName, fileTitle, fileTitleLabel,
    fileLocation, fullFileLocation, pathClipboard, fileIdentityLabel, textContent, previewableFile, tableFormat,
    markdownSplitVisible, previewVisible, markdownPreviewVisible, documentSymbols, filteredDocumentSymbols,
    htmlPage, readImage, previewImages, imageSource, mediaKind, mediaSource, mediaFailure, pdfSource,
    jsonPreviewPayload, jsonPreviewError, notebookPreviewPayload, notebookPreviewError, svgPreviewUrl, storedHtmlPreview, writable, detachedDraft,
    showFileLocation, folderTarget, identityOf, projectBinary, officeSource, zipSource, decodeFailureEncoding,
    originalDownloadOnly, binarySizeLabel, originalDownloadFailure, downloadable,
  }
}
