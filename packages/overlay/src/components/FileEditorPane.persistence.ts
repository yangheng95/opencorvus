import { sameConnectionIdentity } from "../services/api-state"
import { batch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, untrack } from "solid-js"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { jsonArtifactTree } from "../services/json-artifact"
import { showAppDialog } from "../services/app-dialog"
import {
  bumpFileWorkbenchRevision, committedFileWarning, createFileItem, fileEditorRevealRevision, fileEditorAdmissionPhase,
  fileEditorReserved, observeFileEditorDiskChange, type FileContent, type FileEditorTarget,
} from "../services/file-workbench"
import { sameTableOwner, type TableOwner } from "../utils/delimited-text-edit"
import { activeDirectory } from "../services/workspace"
import { projectDirectoryKey } from "../utils/project-directory"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { classifyProjectPathInput, isWindowsPath, normalizeProjectFilePath } from "../utils/server-path"
import { compareText, type ComparisonHunk } from "../utils/text-comparison"
import {
  decideHunk, diskBaseForReview, migrateDecisions, restoreModeReview, ReviewConflict, type ComparisonMode,
  type DocumentReview, type ReviewSnapshot,
} from "../utils/document-review"
import {
  type FileEditorFailure, type FileComparison, type AcceptedFileContent, isReloadFailure,
  type FileEditorPaneProps,
} from "./FileEditorPane.review"
import {
  sameFileResourceTarget, canEdit, textPreviewKind, readFileContent, isEditableFileSnapshot,
  isUnconfirmedSave, fileReadFailureKind, type EditableFileSnapshot, writeFileContent,
  saveFailureMessageKey,
} from "./FileEditorPane.io"
import type { createFileDocumentPreview } from "./FileEditorPane.document-preview"

interface LeaveDecisions {
  leaveDialogOpen: () => boolean
  finishLeaveDecision: (allowed: boolean) => void
  decideBeforeNavigate: (dirty: () => boolean, reason: "reload") => Promise<number | null>
}

export function createFilePersistence(
  props: FileEditorPaneProps,
  preview: ReturnType<typeof createFileDocumentPreview>,
  { leaveDialogOpen, finishLeaveDecision, decideBeforeNavigate }: LeaveDecisions,
) {
  const {
    writable, pendingCell, draft, saving, previewVisible, acceptedContent, ownsFileTarget, identityOf,
    target, draftRevision, isBusy, editorNavigation, activeEditor, commitCell, detachedDraft, observationKey,
    loadedObservationKey, error, loadFailure, setAcceptedContent, setLoadedObservationKey, setError,
    textView, path, setTextView, bumpDraftRevision, setDraft, reloading, setReloading, contentTarget,
    previewableFile, setPendingDiskCheck, downloading, content, retireDownload, setOutlineOpen,
    setOutlineQuery, setSaving, setLoading, setLoadFailure, revealFocusOrigin, originalDownloadOnly,
    previewImages, htmlDependencies, setPreviewRevision, advanceLoadGeneration, resetObservation,
  } = preview

  type Baseline = Pick<FileContent, "content" | "revision" | "resourceID" | "formatWarning">
  const [savedBaseline, setSavedBaseline] = createSignal<(Baseline & { committedDraftRevision?: number }) | null>(null)
  function getSavedSnapshot() {
    const saved = savedBaseline()
    if (saved?.committedDraftRevision === draftRevision() && saved.resourceID && saved.revision)
      return { resourceID: saved.resourceID, revision: saved.revision }
  }
  const [savedDraftCopyPath, setSavedDraftCopyPath] = createSignal<string>()
  const [comparison, setComparison] = createSignal<FileComparison | null>(null)
  const [comparisonMode, setComparisonMode] = createSignal<ComparisonMode>("disk-draft")
  const [comparisonView, setComparisonView] = createSignal<"source" | "rendered">("source")
  const [ignoreWhitespace, setIgnoreWhitespace] = createSignal(false)
  const [progressByMode, setProgressByMode] = createSignal<Partial<Record<ComparisonMode, DocumentReview>>>({})
  const [reviewError, setReviewError] = createSignal("")
  const [adopting, setAdopting] = createSignal(false)
  let primaryRead: AbortController | undefined
  let adoptedComparisonGeneration: number | undefined
  let saveGeneration = 0
  let reloadGeneration = 0
  let observedAuthority: ApiAuthority | undefined
  let auxiliaryRead = new AbortController()
  let draftCopyDialog: AbortController | undefined
  const comparisonDialogID = createUniqueId()
  const dirty = createMemo(() => writable() && (!!pendingCell() || draft() !== savedBaseline()?.content))
  const formatWarning = () => committedFileWarning(savedBaseline() ?? {})

  const saveStatus = () => {
    if (saving()) return t("common.saving")
    if (dirty()) return t(previewVisible() ? "file_editor.preview_draft_hint" : "file_editor.unsaved")
    return t("file_editor.no_unsaved_changes")
  }
  const ownsWritableProject = () => {
    const loaded = acceptedContent()
    return !!loaded && writable() && ownsFileTarget(loaded.target) && loaded.target.directory === activeDirectory().trim() &&
      isApiAuthorityCurrent(loaded.readerAuthority) && loaded.value.resourceID === savedBaseline()?.resourceID
  }
  const tableFile = () => JSON.stringify([props.tabID, identityOf(target()), savedBaseline()?.resourceID,
    acceptedContent()?.readerAuthority.revision])
  const tableOwner = (): TableOwner => ({ file: tableFile(), loadGeneration: preview.refs.loadGeneration, draftRevision: draftRevision() })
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
  const comparisonUnavailable = () => detachedDraft() || comparisonReading() || isBusy() || fileEditorReserved() || adopting()
  const pendingDiskUpdate = () => observationKey() !== null && observationKey() !== loadedObservationKey()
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
      read.generation !== preview.refs.loadGeneration || comparisonOutdated()) return
    if (comparisonMode() !== "base-draft" && (!isEditableFileSnapshot(disk) || disk.resourceID !== base.resourceID)) return
    return {
      session: read.controller, file: identityOf(read.target), authority: read.authority.revision,
      resourceID: base.resourceID, loadGeneration: preview.refs.loadGeneration, baselineRevision: base.revision, diskRevision: disk?.revision,
      draftRevision: draftRevision(), mode: comparisonMode(), data,
    }
  })
  const review = createMemo<DocumentReview | undefined>(() => {
    const current = snapshot()
    if (!current || current.mode === "base-disk") return
    return restoreModeReview(progressByMode()[current.mode], current)
  })
  createEffect(on(snapshot, () => {
    setReviewError("")
  }))
  const reviewUnavailable = () => comparisonUnavailable() || comparisonOutdated() || !props.active() ||
    !ownsWritableProject() || !editorNavigation() || !snapshot() || snapshot()!.loadGeneration !== preview.refs.loadGeneration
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
        setProgressByMode((existing) => ({
          ...existing,
          [current.mode]: { snapshot: current, kept: decision.kept },
        }))
        return
      }
      const dialog = document.getElementById(comparisonDialogID)
      const focusedInsideDialog = Boolean(dialog && document.activeElement && dialog.contains(document.activeElement))
      batch(() => {
        updateDraft(decision.draft)
        const next = snapshot()
        setProgressByMode(next ? { [next.mode]: { snapshot: next, kept: migrateDecisions(prior, hunk, next) } } : {})
      })
      if (focusedInsideDialog) {
        queueMicrotask(() => {
          const liveDialog = document.getElementById(comparisonDialogID)
          if (!liveDialog?.isConnected) return
          const active = liveDialog.ownerDocument.activeElement
          if (active && active !== liveDialog.ownerDocument.body && liveDialog.contains(active)) return
          const selectors = [
            '[data-ui="review-hunk-adopt-disk"]:not(:disabled)',
            '[data-ui="review-hunk-accept"]:not(:disabled)',
            '[data-ui="file-comparison-adopt-disk-base"]:not(:disabled)',
            '[data-ui="file-comparison-close"]:not(:disabled)',
            'button:not(:disabled)',
          ]
          for (const selector of selectors) {
            const candidate = liveDialog.querySelector<HTMLElement>(selector)
            if (candidate?.isConnected && candidate.getClientRects().length > 0) {
              candidate.focus({ preventScroll: true })
              return
            }
          }
          liveDialog.focus({ preventScroll: true })
        })
      }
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
  })
  const retireComparison = () => {
    comparison()?.controller.abort()
    setProgressByMode({})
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
    if (read.generation !== preview.refs.loadGeneration || !ownsFileTarget(read.target) ||
        !isApiAuthorityCurrent(read.authority) || reviewUnavailable() || current !== snapshot() ||
        disk !== comparedDiskForBase()) return
    batch(() => {
      setAcceptedContent({ value: disk, target: read.target, readerAuthority: read.authority })
      setSavedBaseline({ content: disk.content, revision: disk.revision, resourceID: disk.resourceID })
      setLoadedObservationKey(read.observationKey)
      // The adopted snapshot replaces the base that produced this conflict.
      if (needsDiskComparison()) setError(null)
      adoptedComparisonGeneration = read.generation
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
    const request = { target: file, authority, controller, observationKey: observationKey(), generation: preview.refs.loadGeneration }
    setComparison({ ...request, status: "loading" })
    const current = () => {
      const read = comparison()
      if (read?.status !== "loading" || read.controller !== controller || controller.signal.aborted ||
        request.generation !== preview.refs.loadGeneration || !ownsFileTarget(file) || !isApiAuthorityCurrent(authority)) return undefined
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
    return !detachedDraft() && dirty() && (
      key === "file_editor.reload_missing" || key === "file_editor.save_missing" ||
      key === "file_editor.save_conflict" || pendingDiskUpdate()
    )
  }

  async function saveDraftCopy(opener: HTMLButtonElement): Promise<void> {
    const file = target()
    if (!file || !canSaveDraftCopy() || isBusy() || fileEditorReserved() || draftCopyDialog || !commitCell()) return
    const authority = captureApiAuthority()
    const generation = preview.refs.loadGeneration
    const dialog = new AbortController()
    draftCopyDialog = dialog
    const owns = () => generation === preview.refs.loadGeneration && ownsFileTarget(file) && isApiAuthorityCurrent(authority)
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

  // A reader can only be replaced by a successful read of the same baseline.
  // Crossing an account boundary requires the operator to initiate this read.
  async function rebindDraft() {
    const loaded = acceptedContent()
    const baseline = savedBaseline()
    if (!loaded || !baseline || !detachedDraft() || reloading() || pendingCell()) return
    const file = loaded.target
    const authority = captureApiAuthority()
    const generation = preview.refs.loadGeneration
    const observed = observationKey()
    const controller = primaryRead = new AbortController()
    const owns = () => !controller.signal.aborted && generation === preview.refs.loadGeneration &&
      ownsFileTarget(file) && isApiAuthorityCurrent(authority)
    setReloading(true)
    try {
      const next = await readFileContent(file, authority, controller.signal)
      if (!owns()) return
      if (!isEditableFileSnapshot(next) || next.resourceID !== baseline.resourceID || next.revision !== baseline.revision) {
        setError({ messageKey: "file_editor.save_conflict" })
        return
      }
      batch(() => {
        setAcceptedContent({ value: next, target: file, readerAuthority: authority })
        setLoadedObservationKey(observed)
        setError(null)
      })
    } catch (cause) {
      if (owns()) setError({ messageKey: "file_editor.reload_failed", cause })
    } finally {
      if (primaryRead === controller) primaryRead = undefined
      if (owns()) setReloading(false)
    }
  }

  createEffect((previousRevealRevision: number) => {
    const file = contentTarget()
    const authority = captureApiAuthority()
    const observed = observationKey()
    const revealRevision = fileEditorRevealRevision()
    const revealRequested = revealRevision !== previousRevealRevision
    const admissionActive = fileEditorAdmissionPhase() !== "idle"
    untrack(() => {
      const identity = identityOf(file)
      if (identity === preview.refs.activeTargetIdentity && observedAuthority && isApiAuthorityCurrent(observedAuthority)) {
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
      const retainDraft = identity === preview.refs.activeTargetIdentity && dirty()
      if (identity !== preview.refs.activeTargetIdentity) {
        setTextView(null)
        setOutlineOpen(false)
        setOutlineQuery("")
      }
      resetObservation(identity)
      observedAuthority = authority
      primaryRead?.abort()
      auxiliaryRead.abort()
      auxiliaryRead = new AbortController()
      const generation = advanceLoadGeneration()
      saveGeneration += 1
      reloadGeneration += 1
      setSaving(false)
      setReloading(false)
      setLoading(false)
      finishLeaveDecision(false)
      if (retainDraft) {
        const loaded = acceptedContent()
        if (loaded && sameConnectionIdentity(loaded.readerAuthority)) void rebindDraft()
        return
      }
      applyContent(null, null)
      setLoadFailure(null)
      if (!file) return
      const focusOrigin = revealRequested ? revealFocusOrigin() : null
      setLoading(true)
      const controller = primaryRead = new AbortController()
      const current = () => !controller.signal.aborted && generation === preview.refs.loadGeneration &&
        ownsFileTarget(file) && isApiAuthorityCurrent(authority)
      void readFileContent(file, authority, controller.signal).then((next) => {
        if (current()) applyContent(next && { value: next, target: file, readerAuthority: authority }, observed)
      }, (cause) => {
        if (current()) setLoadFailure({ error: cause })
      }).finally(() => {
        if (primaryRead === controller) primaryRead = undefined
        if (!current()) return
        setLoading(false)
        const action = originalDownloadOnly() ? preview.refs.binaryDownloadButton : loadFailure() ? preview.refs.loadRetryButton : undefined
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
    if (detachedDraft()) return false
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
    const acceptSavedSnapshot = (next: EditableFileSnapshot, committed: boolean): boolean => {
      const ownsSubmittedDraft = draftRevision() === submittedRevision
      batch(() => {
        const acceptedRevision = bumpDraftRevision(n => n + 1)
        setSavedBaseline({
          content: next.content, revision: next.revision, resourceID: next.resourceID, formatWarning: next.formatWarning,
          committedDraftRevision: committed && ownsSubmittedDraft ? acceptedRevision : undefined,
        })
        setLoadedObservationKey(observed)
        if (ownsSubmittedDraft) setDraft(next.content)
      })
      if (isApiAuthorityCurrent(authority) && projectDirectoryKey(file.directory) === projectDirectoryKey(activeDirectory())) {
        bumpFileWorkbenchRevision()
      }
      return ownsSubmittedDraft
    }
    setSaving(true)
    setError(null)
    try {
      const next = await writeFileContent(file, submittedDraft, expectedRevision, authority)
      if (!owns()) return false
      if (!isEditableFileSnapshot(next)) throw new Error("File write did not return a complete editable snapshot")
      return acceptSavedSnapshot(next, true)
    } catch (cause) {
      if (!owns()) return false
      let messageKey = saveFailureMessageKey(cause)
      let observationCause: unknown
      if (messageKey === "file_editor.save_unconfirmed" && baseline?.resourceID) {
        try {
          const disk = await readFileContent(file, authority, auxiliaryRead.signal)
          if (!owns()) return false
          if (isEditableFileSnapshot(disk)) {
            if (disk.resourceID !== baseline.resourceID) messageKey = "file_editor.save_unconfirmed_resource_changed"
            else if (disk.content === submittedDraft) return acceptSavedSnapshot(disk, false)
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

  async function reload(reason: "explicit" | "disk-check" = "explicit", previewPaths?: readonly string[]): Promise<void> {
    const file = target()
    const checkingDisk = reason === "disk-check"
    if (checkingDisk && detachedDraft()) return
    if (!file || fileEditorReserved() || isBusy() || (checkingDisk && file.sourceAbsolutePath)) return
    const generation = ++reloadGeneration
    const authority = captureApiAuthority()
    const approvedRevision = checkingDisk ? draftRevision() : await decideBeforeNavigate(dirty, "reload")
    if (approvedRevision === null || approvedRevision !== draftRevision() || fileEditorReserved()) return
    if (generation !== reloadGeneration || !ownsFileTarget(file) || !isApiAuthorityCurrent(authority)) return
    const requestedDraftRevision = draftRevision()
    const observed = observationKey()
    setReloading(true)
    if (!checkingDisk) setError(null)
    try {
      const next = await readFileContent(file, authority, auxiliaryRead.signal)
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
      primaryRead?.abort()
      advanceLoadGeneration()
      applyContent(next && { value: next, target: file, readerAuthority: authority }, observed)
      if (!checkingDisk) {
        const restorePaneFocus = (remainingFrames: number) => {
          if (generation !== reloadGeneration || !ownsFileTarget(file) || !isApiAuthorityCurrent(authority)) return
          const active = document.activeElement
          if (active && active !== document.body && active.isConnected) return
          const pane =
            document.getElementById(`centerWorkbenchFile-${props.tabID}`) ?? preview.refs.readerFrame
          if (!pane?.isConnected || pane.closest('[hidden], [inert], [aria-hidden="true"]')) return
          const editor = pane.querySelector<HTMLElement>('.cm-content[contenteditable="true"], textarea:not([disabled])')
          if (editor?.isConnected && editor.getClientRects().length > 0) {
            editor.focus({ preventScroll: true })
            return
          }
          if (remainingFrames > 0) {
            requestAnimationFrame(() => restorePaneFocus(remainingFrames - 1))
            return
          }
          const fallback = pane.querySelector<HTMLElement>('[tabindex="0"]')
          if (fallback?.isConnected && fallback.getClientRects().length > 0) {
            fallback.focus({ preventScroll: true })
          }
        }
        requestAnimationFrame(() => restorePaneFocus(4))
      }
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

  onCleanup(() => {
    retireComparison()
    draftCopyDialog?.abort()
    primaryRead?.abort()
    auxiliaryRead.abort()
    advanceLoadGeneration()
    reloadGeneration += 1
    saveGeneration += 1
  })

  const refs = {
    get adoptedComparisonGeneration() { return adoptedComparisonGeneration },
    set adoptedComparisonGeneration(value: typeof adoptedComparisonGeneration) { adoptedComparisonGeneration = value },
  }

  return {
    needsDiskComparison, comparisonUnavailable, compareWithDisk, canSaveDraftCopy, saveDraftCopy,
    currentErrorMessage, savedDraftCopyPath, dirty, updateDraft, savedBaseline, ownsWritableProject,
    tableFile, tableOwner, editTable, comparison, comparisonMode, comparisonView, setComparisonView,
    reviewError, adopting, comparisonDialogID, comparisonReading, pendingDiskUpdate, comparisonDiskContent,
    comparisonOutdated, comparisonPair, snapshot, reviewUnavailable, documentDiff, changeMode,
    retireComparison, comparedDiskForBase, adoptComparedDiskBase, rebindDraft, saveStatus, fileErrorDetails,
    readFailureKind, save, getSavedSnapshot, reload, formatWarning, refs,
  }
}
