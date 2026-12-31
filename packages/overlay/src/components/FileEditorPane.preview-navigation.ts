import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { base64ToUint8 } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { attachmentDownloadFilename } from "../services/attachment-reference"
import { activeFileTabID, fileEditorReserved } from "../services/file-workbench"
import { downloadBlob } from "../services/file-download"
import { t } from "../utils/i18n"
import { closeArtifactWorkspace } from "../utils/top-layer"
import { bytesToArrayBuffer } from "../utils/binary"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { restoreFileDocumentPosition } from "../utils/file-reference"
import { type MarkdownRenderedHandler } from "./TextPart"
import type { MarkdownPreviewFindControls } from "./MarkdownPreviewFind"
import { type DocumentSymbol } from "../utils/document-symbols"
import { type FileEditorPaneProps } from "./FileEditorPane.review"
import { readFileOriginal } from "./FileEditorPane.io"
import type { createPreviewState } from "./FileEditorPane.preview-state"

export function createPreviewNavigation(props: FileEditorPaneProps, state: ReturnType<typeof createPreviewState>) {
  const {
    setDownloading, linkedSectionMiss, setLinkedSectionMiss, imagePreviewTrigger, pdfNavigation,
    jsonTreeContainer, officeStage,
    ...preview
  } = state
  const {
    ownsFileTarget, draft, saving, reloading, downloading, textView, setTextView, outlineOpen, setOutlineOpen,
    setOutlineQuery, editorNavigation, setError, draftRevision, commitCell, markdownPreview, markdownNavigation,
    markdownOutlineOpen, setMarkdownOutlineOpen, acceptedContent, content, loading, target, tabRevealRevision, revealFocusOrigin, fileTitle,
    textContent, previewableFile, tableFormat, markdownSplitVisible, previewVisible, markdownPreviewVisible,
    imageSource, pdfSource, mediaSource, jsonPreviewPayload, svgPreviewUrl, storedHtmlPreview, writable, identityOf, officeSource, zipSource,
    decodeFailureEncoding, originalDownloadFailure, downloadable,
  } = preview

  let outlineSearchInput: HTMLInputElement | undefined
  let loadGeneration = 0
  let activeTargetIdentity = ""
  let downloadController: AbortController | undefined
  let markdownOutlineTrigger: HTMLButtonElement | undefined
  let expandTrigger: HTMLButtonElement | undefined
  let moreActionsTrigger: HTMLButtonElement | undefined
  let loadRetryButton: HTMLButtonElement | undefined
  let binaryDownloadButton: HTMLButtonElement | undefined
  let binaryDownloadFeedback: HTMLDivElement | undefined
  // Zero is a passive mount. Only an explicit reveal requests preview focus.
  let previewRevealedRevision = 0
  let previewReadingPosition: { scrollTop: number; revealRevision: number; draftRevision: number } | undefined

  const resourceReady = () => !loading() && identityOf(target()) === activeTargetIdentity
  let readerFrame!: HTMLElement
  const [expanded, setExpanded] = createSignal(false)
  const expandLabel = () => t(expanded() ? "artifact.workspace.close_label" : "artifact.workspace.open_label", { title: fileTitle() })
  const syncExpanded = () => {
    const open = readerFrame.matches(":popover-open")
    setExpanded(open)
    if (!open) {
      closeArtifactWorkspace(readerFrame)
      requestAnimationFrame(() => {
        if (!readerFrame.isConnected) return
        const doc = readerFrame.ownerDocument
        const active = doc.activeElement
        const lostOrInside = !active || active === doc.body || active === doc.documentElement || readerFrame.contains(active)
        if (lostOrInside) {
          const trigger = expandTrigger?.isConnected
            ? expandTrigger
            : readerFrame.querySelector<HTMLElement>('[data-ui="file-editor-expand"]')
          if (trigger?.isConnected && !trigger.matches(':disabled, [aria-disabled="true"]')) {
            trigger.focus({ preventScroll: true })
          }
        }
      })
    }
  }
  const expandablePreview = () =>
    Boolean(officeSource() || pdfSource() || (previewVisible() && previewableFile() === "html") || storedHtmlPreview())
  createEffect(() => {
    if (expanded() && (!props.active() || !expandablePreview())) closeArtifactWorkspace(readerFrame)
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
                : previewVisible() && previewableFile() === "notebook"
                  ? (readerFrame?.querySelector<HTMLElement>('.msg-artifact-notebook[tabindex]') ?? undefined)
                  : zipSource()
                    ? (readerFrame?.querySelector<HTMLElement>('.zip-preview summary, .zip-preview button[aria-expanded], .zip-preview [tabindex="0"], .zip-preview button') ?? undefined)
                    : mediaSource()
                      ? (readerFrame?.querySelector<HTMLMediaElement>(".file-editor-media > [controls]") ?? undefined)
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
    const origin = revealFocusOrigin()
    const activeTabTrigger =
      active instanceof HTMLElement &&
      active.classList.contains("right-dock-tab") &&
      active.dataset.tab === props.tabID
    return (
      active === origin ||
      active === document.body ||
      active === preview ||
      (activeTabTrigger &&
        (!origin?.isConnected ||
          origin === active ||
          Boolean(origin.closest('.right-dock-tabs, [role="menu"], [data-ui="right-dock-overflow-menu"]'))))
    )
  }
  const revealPreview = createAnimationFrameScheduler(() => {
    if (previewVisible() && (target()?.markdownSection || target()?.documentPosition)) return
    const preview = previewFocusTarget()
    const focusTarget =
      preview && preview === jsonTreeContainer()
        ? (preview.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"], [role="treeitem"], input') ?? undefined)
        : preview
    if (focusTarget && ownsRenderedPreview(focusTarget) && claimPreviewFocus(focusTarget, tabRevealRevision())) {
      focusTarget.focus({ preventScroll: true })
    }
  })
  const revealRenderedDocument = createMemo<MarkdownRenderedHandler | undefined>(() => {
    const fragment = target()?.markdownSection
    const position = target()?.documentPosition
    const readingPosition = previewVisible() ? previewReadingPosition : undefined
    if (!fragment && !position && !readingPosition) return
    const revision = tabRevealRevision()
    return (revealSection) => {
      const preview = markdownPreview()
      if (!preview || revision !== tabRevealRevision() || !previewVisible() || !ownsRenderedPreview(preview)) return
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
  const reportMarkdownSectionNavigation = (result: "found" | "missing") => {
    setLinkedSectionMiss(result === "missing" ? { revision: tabRevealRevision(), text: draft() } : undefined)
  }
  const missingLinkedSection = () => {
    const miss = linkedSectionMiss()
    return miss?.revision === tabRevealRevision() && miss.text === draft()
  }
  createEffect(() => {
    if (!markdownPreviewVisible() || !markdownNavigation()) setMarkdownOutlineOpen(false)
  })
  createEffect(() => {
    tabRevealRevision()
    if (previewFocusTarget() && resourceReady() && !fileEditorReserved()) revealPreview.schedule()
    else revealPreview.cancel()
  })
  const lazyDomPreviewActive = () =>
    Boolean((previewVisible() && (tableFormat() || previewableFile() === "notebook")) || zipSource() || mediaSource())
  createEffect(() => {
    const revision = tabRevealRevision()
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
        previewReadingPosition = { scrollTop: preview.scrollTop, revealRevision: tabRevealRevision(), draftRevision: draftRevision() }
      }
    }
    setTextView(view)
    return true
  }

  const toggleDocumentOutline = () => {
    if (!textContent()) return
    if (markdownPreviewVisible() && markdownNavigation()?.sections.length) {
      const next = !markdownOutlineOpen()
      if (next) setOutlineOpen(false)
      setMarkdownOutlineOpen(next)
      return
    }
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
    if (previewableFile() === "markdown") {
      reportMarkdownSectionNavigation("found")
    }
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
    if (action === "find" || action === "replace") {
      previewFind?.close({ restoreFocus: false })
    }
    if (textView() === "preview" && !switchTextView("source")) return
    // Solid reveals the retained editor before its native panel claims focus.
    queueMicrotask(() => {
      if (
        generation === loadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority) &&
        editorNavigation() === navigation && !isBusy() && !fileEditorReserved()
      ) navigation[action]()
    })
  }
  let previewFind: MarkdownPreviewFindControls | undefined
  const [lastPane, setLastPane] = createSignal<"source" | "preview">("source")
  const inPreview = () => textView() === "preview" || (markdownSplitVisible() && lastPane() === "preview")
  const closePreviewFind = () => previewFind?.close({ restoreFocus: false })
  const closeSourceFind = () => editorNavigation()?.closeSearch()
  const findInFile = () => {
    if (markdownPreviewVisible() && inPreview() && previewFind) {
      closeSourceFind()
      previewFind.open()
    } else {
      runTextNavigation("find")
    }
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
    const filename = linked
      ? linked.path.split("/").at(-1)!
      : resource.attachment ? attachmentDownloadFilename(resource.attachment) : fileTitle()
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
    get expandTrigger() { return expandTrigger },
    set expandTrigger(value: typeof expandTrigger) { expandTrigger = value },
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
    get previewFind() { return previewFind },
    set previewFind(value: typeof previewFind) { previewFind = value },
  }

  return {
    ...preview,
    isBusy, activeEditor, retireDownload, resourceReady, missingLinkedSection, reportMarkdownSectionNavigation, switchTextView,
    revealRenderedDocument, toggleDocumentOutline, jumpToDocumentSymbol, textNavigationTarget, runTextNavigation,
    findInFile, replaceInFile, closePreviewFind, closeSourceFind, handleGoToLineShortcut, expandablePreview, expanded, expandLabel, syncExpanded, withDownload,
    downloadCurrentFile, previewFocusTarget, ownsRenderedPreview, claimPreviewFocus, setLastPane, lastPane, inPreview,
    resetObservation, advanceLoadGeneration, refs,
  }
}
