import { batch, createEffect, createMemo, createSignal, createUniqueId, on } from "solid-js"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { showAppDialog } from "../services/app-dialog"
import {
  committedFileWarning, createFileItem, fileEditorReserved, type FileContent, type FileEditorTarget,
} from "../services/file-workbench"
import { sameTableOwner, type TableOwner } from "../utils/delimited-text-edit"
import { activeDirectory } from "../services/workspace"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { classifyProjectPathInput, isWindowsPath, normalizeProjectFilePath } from "../utils/server-path"
import { compareText, type ComparisonHunk } from "../utils/text-comparison"
import {
  decideHunk, diskBaseForReview, migrateDecisions, restoreModeReview, ReviewConflict, type ComparisonMode,
  type DocumentReview, type ReviewSnapshot,
} from "../utils/document-review"
import { type FileEditorFailure, type FileComparison, type FileEditorPaneProps } from "./FileEditorPane.review"
import {
  sameFileResourceTarget, canEdit, readFileContent, isEditableFileSnapshot, isUnconfirmedSave,
  fileReadFailureKind,
} from "./FileEditorPane.io"
import type { createPreviewNavigation } from "./FileEditorPane.preview-navigation"

export type PersistencePreview = ReturnType<typeof createPreviewNavigation>

/** Choose the next pending hunk target after resolving decidedIndex, wrapping to earlier pending hunks. */
export function selectNextPendingReviewTarget<T extends { index: number }>(
  pending: readonly T[],
  decidedIndex: number,
): T | undefined {
  if (!pending.length) return undefined
  const ordered = [...pending].sort((a, b) => a.index - b.index)
  return ordered.find((item) => item.index >= decidedIndex) ?? ordered[0]
}

export function createDiskReview(
  props: FileEditorPaneProps,
  preview: PersistencePreview,
  leaveDialogOpen: () => boolean,
) {
  const {
    writable, pendingCell, draft, saving, previewVisible, acceptedContent, ownsFileTarget, identityOf, target,
    draftRevision, isBusy, editorNavigation, activeEditor, commitCell, detachedDraft, observationKey,
    loadedObservationKey, error, loadFailure, setAcceptedContent, setLoadedObservationKey, setError,
    bumpDraftRevision, setDraft,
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
  let adoptedComparisonGeneration: number | undefined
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
  const updateDraft = (next: string) => {
    if (fileEditorReserved()) return
    bumpDraftRevision(n => n + 1)
    setSavedDraftCopyPath(undefined)
    setDraft(next)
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
  const restoreReviewDecisionFocus = (focusedInsideDialog: boolean, decidedIndex: number) => {
    if (!focusedInsideDialog) return
    queueMicrotask(() => {
      const liveDialog = document.getElementById(comparisonDialogID)
      if (!liveDialog?.isConnected) return
      const active = liveDialog.ownerDocument.activeElement
      const activeDisabled =
        active instanceof HTMLButtonElement && (active.disabled || active.getAttribute("aria-disabled") === "true")
      if (active && active !== liveDialog.ownerDocument.body && !activeDisabled && liveDialog.contains(active)) return
      const hunkNodes = Array.from(liveDialog.querySelectorAll<HTMLElement>('[data-ui="review-hunk"]'))
      const pendingTargets = hunkNodes
        .map((node) => {
          const index = Number(node.dataset.reviewIndex)
          const primary =
            node.querySelector<HTMLButtonElement>('[data-ui="review-hunk-adopt-disk"]:not(:disabled)') ??
            node.querySelector<HTMLButtonElement>('[data-ui="review-hunk-accept"]:not(:disabled)')
          const secondary =
            node.querySelector<HTMLButtonElement>('[data-ui="review-hunk-keep-mine"]:not(:disabled)') ??
            node.querySelector<HTMLButtonElement>('[data-ui="review-hunk-reject"]:not(:disabled)')
          if (!Number.isFinite(index) || !primary || !secondary || primary.getClientRects().length === 0) return null
          return { index, button: primary }
        })
        .filter((entry): entry is { index: number; button: HTMLButtonElement } => entry !== null)
      const nextPending = selectNextPendingReviewTarget(pendingTargets, decidedIndex)
      if (nextPending) {
        nextPending.button.scrollIntoView({ block: "nearest" })
        nextPending.button.focus({ preventScroll: true })
        return
      }
      const completionSelectors = [
        '[data-ui="file-comparison-adopt-disk-base"]:not(:disabled)',
        '[data-ui="file-comparison-close"]:not(:disabled)',
        'button:not(:disabled)',
      ]
      for (const selector of completionSelectors) {
        const candidate = liveDialog.querySelector<HTMLElement>(selector)
        if (candidate?.isConnected && candidate.getClientRects().length > 0) {
          candidate.scrollIntoView({ block: "nearest" })
          candidate.focus({ preventScroll: true })
          return
        }
      }
      liveDialog.focus({ preventScroll: true })
    })
  }

  const decide = (prior: DocumentReview, hunk: ComparisonHunk, choice: "keep" | "replace") => {
    const current = snapshot()
    if (reviewUnavailable() || !current || prior !== review() || current.draftRevision !== draftRevision() ||
        current.data.after !== draft() || current.data.before !==
          (current.mode === "base-draft" ? savedBaseline()?.content : comparisonDiskContent()?.content)) {
      setReviewError("review.stale")
      return
    }
    try {
      const decidedIndex = Math.max(0, current.data.hunks.indexOf(hunk))
      const dialog = document.getElementById(comparisonDialogID)
      const focusedInsideDialog = Boolean(dialog && document.activeElement && dialog.contains(document.activeElement))
      const decision = decideHunk(prior, current, hunk, choice)
      setReviewError("")
      if (decision.kind === "keep") {
        setProgressByMode((existing) => ({
          ...existing,
          [current.mode]: { snapshot: current, kept: decision.kept },
        }))
        restoreReviewDecisionFocus(focusedInsideDialog, decidedIndex)
        return
      }
      batch(() => {
        updateDraft(decision.draft)
        const next = snapshot()
        setProgressByMode(next ? { [next.mode]: { snapshot: next, kept: migrateDecisions(prior, hunk, next) } } : {})
      })
      restoreReviewDecisionFocus(focusedInsideDialog, decidedIndex)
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

  function retireCopy() {
    draftCopyDialog?.abort()
    draftCopyDialog = undefined
    setSavedDraftCopyPath(undefined)
  }

  const refs = {
    get adoptedComparisonGeneration() { return adoptedComparisonGeneration },
    set adoptedComparisonGeneration(value: typeof adoptedComparisonGeneration) { adoptedComparisonGeneration = value },
  }

  return {
    savedBaseline, setSavedBaseline, getSavedSnapshot, savedDraftCopyPath, setSavedDraftCopyPath, comparison,
    comparisonMode, comparisonView, setComparisonView, reviewError, adopting, comparisonDialogID, dirty,
    formatWarning, saveStatus, ownsWritableProject, updateDraft, tableFile, tableOwner, editTable,
    comparisonReading, comparisonUnavailable, pendingDiskUpdate, currentErrorMessage, fileErrorDetails,
    needsDiskComparison, readFailureKind, comparisonDiskContent, comparisonOutdated, observeComparedDiskRevision,
    comparisonPair, snapshot, reviewUnavailable, documentDiff, changeMode, retireComparison, comparedDiskForBase,
    adoptComparedDiskBase, compareWithDisk, canSaveDraftCopy, saveDraftCopy, retireCopy, refs,
  }
}
