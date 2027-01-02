import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, untrack } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { showAppDialog } from "../services/app-dialog"
import {
  activeFileTabID, bumpFileWorkbenchRevision, uploadDroppedFiles, closeFileTab,
  fileEditorAdmissionPhase, fileEditorReserved, loadFileEntries, registerFileEditorBeforeNavigate,
  requestFileExplorerFolder, requestOpenFileDiskCheck, returnToFileDocument,
} from "../services/file-workbench"
import { isFileEditorNavigationBusy } from "../services/file-workbench/tab-admission"
import { createDocumentSelection, observeMarkdownSelection } from "./DocumentSelectionActions"
import { documentName } from "../utils/document-selection"
import type { DocumentOutputSource } from "../services/document-output"
import { createStreamingTextPartModel } from "./text-part-model"
import { syncMarkdownScroll } from "./markdown-scroll-sync"
import type { MarkdownCommand } from "../utils/markdown-edits"
import type { TaskMarker } from "../utils/markdown-source-map"
import { imageExtension, validateImageDimensions } from "@opencorvus-ai/util/document-image"
import { imageReferences, markdownImageTarget } from "../utils/markdown-image-target"
import { canApplyMarkdownWritingCommand } from "../utils/markdown-writing-guard"
import { resolveMarkdownPreviewActiveFragment, resolveMarkdownSectionHeading } from "../utils/markdown-preview-anchor"
export { canApplyMarkdownWritingCommand }
import { activeDirectory } from "../services/workspace"
import { formatErrorDetails, reportWarning } from "../services/diagnostics"
import { appStore } from "../store/app"
import { createVisibilityInterval } from "../utils/visibility-interval"
import { ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS } from "./FileExplorerPanel.contract"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { restoreRightDockFocus } from "../utils/right-dock-focus"
import { parentProjectPath, projectFileLocation, projectWebResource } from "../utils/server-path"
import {
  documentChatTarget, formatFileContextForChat, formatFileLineReference, resolveFileLineReferenceTarget, sendContextToChat,
  type RightDockChatContext,
} from "../services/right-dock-chat-bridge"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { dialogOpeningFocusTarget } from "./ui/Dialog"
import { setImageNotices, imageNotices, type FileEditorPaneProps } from "./FileEditorPane.review"
import { sameFileResourceTarget } from "./FileEditorPane.io"
import type { createFileDocumentPreview } from "./FileEditorPane.document-preview"
import type { createFilePersistence } from "./FileEditorPane.persistence"

export function markdownWritingMode(view: "source" | "split" | "preview" | null) {
  return view === "source" || view === "split"
}

export function createFileLeaveDecisions(preview: ReturnType<typeof createFileDocumentPreview>) {
  const { isBusy, resourceReady, saving, reloading, commitCell, target, draftRevision } = preview

  const [leaveDialogOpen, setLeaveDialogOpen] = createSignal(false)
  const [leaveSaving, setLeaveSaving] = createSignal(false)
  const [leavePrompt, setLeavePrompt] = createSignal<{ reason: "leave" | "reload"; path: string }>({
    reason: "leave",
    path: "",
  })
  let pendingLeaveDecision: Promise<number | null> | undefined
  let settleLeaveDecision: ((revision: number | null) => void) | undefined
  let leaveFocus: {
    element: HTMLElement
    targetIdentity: string
    authority: ReturnType<typeof captureApiAuthority>
  } | undefined
  let decisionRevision = 0
  const unsavedDialogID = createUniqueId()
  let keepEditingButton: HTMLButtonElement | undefined

  const finishLeaveDecision = (allowed: boolean, approvedRevision = decisionRevision) => {
    const settle = settleLeaveDecision
    settleLeaveDecision = undefined
    pendingLeaveDecision = undefined
    if (allowed) leaveFocus = undefined
    setLeaveDialogOpen(false)
    setLeaveSaving(false)
    settle?.(allowed ? approvedRevision : null)
  }

  const decideBeforeNavigate = (dirty: () => boolean, reason: "leave" | "reload" = "leave"): Promise<number | null> => {
    const isDirty = dirty()
    const blockedBusy =
      reason === "leave"
        ? isFileEditorNavigationBusy({
            saving: saving(),
            dirty: isDirty,
            resourceReady: resourceReady(),
            reloading: reloading(),
          })
        : isBusy()
    if (fileEditorReserved() || blockedBusy) return Promise.resolve(null)
    const file = target()
    if (!file || !isDirty) return Promise.resolve(draftRevision())
    if (!commitCell()) return Promise.resolve(null)
    if (pendingLeaveDecision) return pendingLeaveDecision
    decisionRevision = draftRevision()
    const focused = document.activeElement
    leaveFocus = focused instanceof HTMLElement
      ? { element: dialogOpeningFocusTarget(focused), targetIdentity: preview.refs.activeTargetIdentity, authority: captureApiAuthority() }
      : undefined
    setLeavePrompt({ reason, path: projectFileLocation(file) })
    setLeaveDialogOpen(true)
    pendingLeaveDecision = new Promise<number | null>((resolve) => {
      settleLeaveDecision = resolve
    })
    return pendingLeaveDecision
  }

  const saveAndLeave = async (save: () => Promise<boolean>) => {
    if (leaveSaving()) return
    const decision = pendingLeaveDecision
    setLeaveSaving(true)
    try {
      if (await save() && decision === pendingLeaveDecision) finishLeaveDecision(true, draftRevision())
    } finally {
      if (decision === pendingLeaveDecision) setLeaveSaving(false)
    }
  }

  onCleanup(() => {
    leaveFocus = undefined
    finishLeaveDecision(false)
  })

  const refs = {
    get leaveFocus() { return leaveFocus },
    set leaveFocus(value: typeof leaveFocus) { leaveFocus = value },
    get keepEditingButton() { return keepEditingButton },
    set keepEditingButton(value: typeof keepEditingButton) { keepEditingButton = value },
  }

  return {
    leaveDialogOpen, finishLeaveDecision, decideBeforeNavigate, leaveSaving, leavePrompt, unsavedDialogID,
    saveAndLeave, refs,
  }
}

export function createFileDraftActions(
  props: FileEditorPaneProps,
  preview: ReturnType<typeof createFileDocumentPreview>,
  persistence: ReturnType<typeof createFilePersistence>,
  leave: ReturnType<typeof createFileLeaveDecisions>,
) {
  const {
    textContent, detachedDraft, draft, draftRevision, isBusy, resourceReady, saving, reloading, previewImages, htmlDependencies, target,
    setPendingDiskCheck, acceptedContent, ownsFileTarget, pendingDiskCheck, downloading, setError,
    folderTarget, textView, markdownNavigation, previewableFile, previewRevision, fileTitle, readImage,
    setLastPane, markdownPreview, markdownPreviewVisible, markdownSplitVisible, editorNavigation, lastPane,
    writable, switchTextView, inPreview, selectionInfo, fileLocation, path, commitCell, fileIdentityLabel,
  } = preview
  const { dirty, save, savedBaseline, reload, comparison, updateDraft } = persistence
  const { leaveDialogOpen, decideBeforeNavigate } = leave

  const unregisterBeforeNavigate = registerFileEditorBeforeNavigate({
    confirmLeave: () => decideBeforeNavigate(dirty),
    isDirty: dirty,
    getSavedSnapshot: persistence.getSavedSnapshot,
    save,
    getDraftText: () => (textContent() && !detachedDraft() ? draft() : undefined),
    referenceInChat: () => void referenceFileInChat(),
    getRevision: () => draftRevision(),
    isBusy: () =>
      isFileEditorNavigationBusy({
        saving: saving(),
        dirty: dirty(),
        resourceReady: resourceReady(),
        reloading: reloading(),
      }),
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
  const activeProjectFile = () => {
    const loaded = acceptedContent()
    return props.active() && loaded &&
      !loaded.target.sourceAbsolutePath && !loaded.target.attachment &&
      ownsFileTarget(loaded.target) && isApiAuthorityCurrent(loaded.readerAuthority) ? loaded : undefined
  }
  const checkActiveFile = () => {
    const loaded = activeProjectFile()
    if (loaded) {
      requestOpenFileDiskCheck({
        directory: loaded.target.directory,
        path: loaded.target.path,
        resourceID: loaded.value.resourceID,
      })
    }
  }
  createEffect(on(props.active, checkActiveFile, { defer: true }))
  createEffect(on(textView, (view, previous) => {
    // The initial view is selected by the read itself. Later view changes
    // can expose a retained snapshot even if the host never blurred.
    if (view && previous) checkActiveFile()
  }, { defer: true }))
  createEffect(() => {
    const loaded = activeProjectFile()
    const entry = savedBaseline()?.entryIdentity
    if (!loaded || !entry || appStore.connectionStatus !== "online" || detachedDraft() ||
        comparison() || persistence.pendingDiskUpdate()) return
    // A host can keep the document visible and focused across external edits.
    // Stat only the selected path. Content and conflicts still come from reload.
    const { directory, path } = loaded.target
    const controller = new AbortController()
    let reading = false
    const poll = async () => {
      if (reading || isBusy() || fileEditorReserved()) return
      reading = true
      try {
        const [node] = await loadFileEntries([path], { directory, authority: loaded.readerAuthority }, controller.signal)
        if (controller.signal.aborted || activeProjectFile() !== loaded) return
        const missing = preview.error()?.messageKey === "file_editor.reload_missing"
        if (node ? missing || node.entryIdentity !== entry : !missing) checkActiveFile()
      } catch (cause) {
        if (!controller.signal.aborted && activeProjectFile() === loaded) {
          reportWarning({ title: t("file_editor.reload_failed"), details: formatErrorDetails(cause) })
        }
      } finally {
        reading = false
      }
    }
    const interval = createVisibilityInterval(poll, ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS)
    interval.start()
    onCleanup(() => {
      interval.dispose()
      controller.abort()
    })
  })
  createEffect(() => {
    if (!props.active()) return
    let blurredIntoIframe = false
    let frame: number | undefined
    const onReturn = () => {
      if (document.visibilityState !== "visible" || frame !== undefined) return
      // Returning to a browser tab can emit both visibilitychange and focus.
      frame = requestAnimationFrame(() => {
        frame = undefined
        if (document.visibilityState === "visible") checkActiveFile()
      })
    }
    const onWindowBlur = () => {
      blurredIntoIframe = document.activeElement instanceof HTMLIFrameElement
    }
    const onWindowFocus = () => {
      const fromIframe = blurredIntoIframe
      blurredIntoIframe = false
      if (!fromIframe) onReturn()
    }
    document.addEventListener("visibilitychange", onReturn)
    window.addEventListener("blur", onWindowBlur)
    window.addEventListener("focus", onWindowFocus)
    onCleanup(() => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      document.removeEventListener("visibilitychange", onReturn)
      window.removeEventListener("blur", onWindowBlur)
      window.removeEventListener("focus", onWindowFocus)
    })
  })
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
  onCleanup(unregisterBeforeNavigate)

  const closeCurrentFile = async (): Promise<void> => {
    if (isBusy() || fileEditorReserved()) return
    const file = target()
    const authority = captureApiAuthority()
    const generation = preview.refs.loadGeneration
    const origin = document.activeElement
    const dock = origin?.closest<HTMLElement>("#rightDock")
    try {
      const closed = props.onCloseTab ? await props.onCloseTab() : await closeFileTab(props.tabID)
      if (closed && origin && dock) {
        requestAnimationFrame(() => {
          if (dock.isConnected && isApiAuthorityCurrent(authority)) restoreRightDockFocus(dock, origin)
        })
      }
    } catch (cause) {
      if (generation === preview.refs.loadGeneration && isApiAuthorityCurrent(authority) && (!file || ownsFileTarget(file))) {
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

  function showContainingFolder(origin: HTMLElement, folderPath?: string): void {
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
      [props.tabID, loaded, draft(), textView(), markdownNavigation(), preview.tabRevealRevision()]
  })
  const markdownOutput = createMemo<DocumentOutputSource | undefined>(() => {
    const loaded = acceptedContent()
    if (!loaded || previewableFile() !== "markdown" || !props.active() || activeFileTabID() !== props.tabID ||
        !ownsFileTarget(loaded.target) || !isApiAuthorityCurrent(loaded.readerAuthority) ||
        isBusy() || fileEditorReserved() || leaveDialogOpen()) return
    const file = loaded.target
    const project = !file.attachment && !file.sourceAbsolutePath && file.directory === activeDirectory().trim()
    previewRevision()
    preview.tabRevealRevision()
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
  const canToggleMarkdownTask = () => {
    const loaded = acceptedContent()
    return !!loaded && props.active() && activeFileTabID() === props.tabID && writable() && previewableFile() === "markdown" &&
      !isBusy() && !comparison() && fileEditorAdmissionPhase() === "idle" && !leaveDialogOpen() &&
      loaded.target.directory === activeDirectory().trim() && ownsFileTarget(loaded.target) && isApiAuthorityCurrent(loaded.readerAuthority) &&
      loaded.value.resourceID === savedBaseline()?.resourceID && !!editorNavigation()
  }
  const canWriteMarkdown = () => canToggleMarkdownTask() && markdownWritingMode(textView())
  function applyWriting(command: MarkdownCommand | { kind: "check"; task: TaskMarker }, expected = draft()) {
    if (
      canApplyMarkdownWritingCommand({
        canMutate: canToggleMarkdownTask(),
        textView: textView(),
        commandKind: command.kind,
      }) &&
      draft() === expected
    ) {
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
    const loaded = acceptedContent()!
    const { readerAuthority: authority, target: file } = loaded
    const { directory } = file
    const generation = preview.refs.loadGeneration, revision = draftRevision(), baseline = savedBaseline()
    const editor = editorNavigation()!, cursor = editor.selectionKey()
    editor.focus()
    const controller = upload = new AbortController()
    const current = () => !controller.signal.aborted && upload === controller && loaded === acceptedContent() &&
      generation === preview.refs.loadGeneration && revision === draftRevision() && baseline === savedBaseline() &&
      canWriteMarkdown() && editor === editorNavigation() && cursor === editor.selectionKey() &&
      preview.refs.readerFrame.isConnected && !preview.refs.readerFrame.closest("[inert],[hidden]") &&
      (document.activeElement === document.body || preview.refs.readerFrame.contains(document.activeElement))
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
  const [activeMarkdownFragment, setActiveMarkdownFragment] = createSignal<string>()
  const [findMarkdownFragment, setFindMarkdownFragment] = createSignal<string>()
  const effectiveMarkdownFragment = createMemo(() => {
    const sections = markdownNavigation()?.sections ?? []
    if (sections.length === 0) return undefined
    return resolveMarkdownPreviewActiveFragment({
      findMatchFragment: findMarkdownFragment(),
      scrollFragment: activeMarkdownFragment(),
      availableFragments: sections.map((section) => section.fragment),
    })
  })
  const activeLineReference = createMemo(() => {
    const filePath = fileLocation() || path()
    const selected = resolveFileLineReferenceTarget({
      filePath,
      inPreview: inPreview(),
      previewSelection: markdownPreviewVisible() ? selection.snapshot()?.selection : undefined,
      sourceSelection: selectionInfo(),
    })
    if (selected || !inPreview() || !markdownPreviewVisible()) return selected
    const heading = resolveMarkdownSectionHeading(
      effectiveMarkdownFragment(),
      markdownNavigation()?.sections,
      preview.documentSymbols(),
    )
    if (!heading || !filePath) return
    const line = heading.line
    return { line, badge: `L${line}`, reference: formatFileLineReference({ path: filePath, line }) }
  })
  const currentLineRefBadge = createMemo(() => activeLineReference()?.badge ?? "")
  const currentLineReference = createMemo(() => activeLineReference()?.reference ?? "")
  const clipboard = createClipboardCopy({
    text: currentLineReference,
    label: () => t("file_editor.copy_ref_hint", { ref: currentLineReference() }),
    diagnosticID: "file-line-reference",
  })
  const lineCopy = {
    ...clipboard,
    activeMarkdownFragment,
    setActiveMarkdownFragment,
    findMarkdownFragment,
    setFindMarkdownFragment,
    effectiveMarkdownFragment,
  }

  async function revertDraft(opener: HTMLButtonElement): Promise<void> {
    if (!commitCell()) return
    const base = savedBaseline()
    const file = target()
    if (!base || !file || !dirty() || isBusy() || fileEditorReserved()) return
    const generation = preview.refs.loadGeneration
    const authority = captureApiAuthority()
    const pane = opener.closest<HTMLElement>(".file-editor-pane")
    const owns = () => generation === preview.refs.loadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)
    const ownsTargetAfterRevert = () => ownsFileTarget(file) && isApiAuthorityCurrent(authority)
    let reverted = false
    const resolveEditorFocus = (): HTMLElement | null => {
      if (!reverted) {
        if (!owns()) return null
        return opener.isConnected ? opener : null
      }
      if (!ownsTargetAfterRevert()) return null
      const isVisibleFocusable = (el: HTMLElement | null | undefined): el is HTMLElement =>
        Boolean(el?.isConnected && el.clientWidth > 0 && el.clientHeight > 0 && !el.closest("[inert], [hidden]"))
      if (inPreview()) {
        const visiblePreview = preview.previewFocusTarget()
        if (visiblePreview && preview.ownsRenderedPreview(visiblePreview)) return visiblePreview
      }
      const sourceContent = pane?.querySelector<HTMLElement>('.cm-content[contenteditable="true"]')
      if (isVisibleFocusable(sourceContent)) return sourceContent
      const fallbackPreview = preview.previewFocusTarget()
      if (fallbackPreview && preview.ownsRenderedPreview(fallbackPreview)) return fallbackPreview
      const headerButton = pane?.querySelector<HTMLElement>(".file-editor-header button:enabled")
      return isVisibleFocusable(headerButton) ? headerButton : null
    }
    await showAppDialog({
      title: t("file_editor.revert_title"),
      message: t("file_editor.revert_message", { path: fileIdentityLabel() }),
      cancel: true,
      okLabel: t("file_editor.revert"),
      openingGuard: owns,
      returnFocusTarget: resolveEditorFocus,
      onConfirm: async () => {
        if (!owns()) return
        const currentBase = savedBaseline()
        if (!currentBase) return
        reverted = true
        updateDraft(currentBase.content)
        let shouldCheckDisk = false
        setError((current) => {
          if (current?.messageKey === "file_editor.save_conflict" || current?.messageKey === "file_editor.reload_edited") {
            shouldCheckDisk = true
          }
          return null
        })
        if (shouldCheckDisk) {
          requestOpenFileDiskCheck({
            directory: file.directory,
            path: file.path,
            resourceID: currentBase.resourceID,
          })
        }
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

  const referenceLifetime = new AbortController()
  onCleanup(() => referenceLifetime.abort())

  async function referenceFileInChat(startLine?: number): Promise<void> {
    const file = target()
    if (!file || detachedDraft() || fileEditorReserved() || !commitCell()) return
    const destination = documentChatTarget()
    const path = file.sourceAbsolutePath ? fileTitle() : fileLocation()
    const projectFile = !file.attachment && !file.sourceAbsolutePath
    const loaded = acceptedContent()
    const missing = persistence.originalMissing()
    const send = (context: RightDockChatContext) => {
      selection.setError(sendContextToChat(context, destination) ? "" : "document.unavailable")
    }
    if (projectFile && loaded && textContent() && (dirty() || missing || persistence.pendingDiskUpdate())) {
      const revision = draftRevision()
      const current = () => !referenceLifetime.signal.aborted && !fileEditorReserved() &&
        ownsFileTarget(file) && isApiAuthorityCurrent(loaded.readerAuthority) &&
        file.directory === activeDirectory().trim() && documentChatTarget() === destination &&
        draftRevision() === revision && acceptedContent() === loaded && persistence.originalMissing() === missing
      const choice = await showAppDialog({
        title: t("file_editor.reference_in_chat"),
        message: t(missing ? "file_editor.reference_missing" : "file_editor.reference_changed", { path }),
        cancel: true,
        signal: referenceLifetime.signal,
        openingGuard: current,
        select: !missing,
        selectLabel: t("file_editor.reference_version"),
        selectValue: "editor",
        selectOptions: [
          { value: "editor", label: t("file_editor.reference_snapshot") },
          { value: "disk", label: t("file_editor.reference_disk") },
        ],
        okLabel: t(missing ? "file_editor.reference_snapshot" : "common.continue"),
      })
      if (!choice.confirmed) return
      if (!current()) {
        reportWarning({ title: t("file_editor.reference_stale") })
        return
      }
      if (missing || choice.value === "editor") {
        return send(new File([draft()], fileTitle(), { type: loaded.value.mimeType ?? "text/plain" }))
      }
      // Line numbers in the editor need not match the saved file.
      startLine = undefined
    }
    send(file.attachment ?? formatFileContextForChat({ path, projectFile, startLine }))
  }

  function addSelectionOrFileToChat(): void {
    if (detachedDraft() || !props.active() || fileEditorReserved()) return
    if (selection.snapshot()) return selection.send(selection.commenting())
    const file = target()
    const filePath = file?.attachment?.filename || (file?.sourceAbsolutePath ? fileTitle() : fileLocation())
    if (!filePath) return
    const projectFile = !!file && !file.attachment && !file.sourceAbsolutePath
    const info = selectionInfo()
    if (hasSourceSelection() && sourceTarget() !== documentChatTarget()) {
      selection.setError("document.stale")
      return
    }
    if (!hasSourceSelection() || !info) {
      void referenceFileInChat(inPreview() || (textContent() && info) ? activeLineReference()?.line : undefined)
      return
    }
    const context = formatFileContextForChat({
      path: filePath,
      projectFile,
      selectedText: info.selectedText,
      startLine: info.startLine,
      endLine: info.endLine,
    })
    selection.setError(sendContextToChat(context) ? "" : "document.unavailable")
  }

  const saveAndLeave = () => leave.saveAndLeave(save)

  return {
    returnToPreviousDocument, showContainingFolder, activeLineReference, currentLineRefBadge, currentLineReference, lineCopy,
    breadcrumbSegments, addSelectionOrFileToChat, previewActive, selection, markdownOutput, syncScroll,
    setSyncScroll, markdownModel, stats, sourceActive, uploading, writingError, setWritingError,
    canWriteMarkdown, applyWriting, checkTask, insertImages, projectNotices, setSourceTarget,
    hasTextSelection, closeCurrentFile, revertDraft, saveAndLeave,
  }
}
