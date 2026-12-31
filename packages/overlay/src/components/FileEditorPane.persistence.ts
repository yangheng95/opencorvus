import { sameConnectionIdentity } from "../services/api-state"
import { batch, createEffect, onCleanup, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { jsonArtifactTree } from "../services/json-artifact"
import { parseJupyterNotebook } from "../services/jupyter-notebook"
import {
  bumpFileWorkbenchRevision, clearBlockedFileNavigation, fileEditorAdmissionPhase,
  fileEditorReserved, observeFileEditorDiskChange,
} from "../services/file-workbench"
import { activeDirectory } from "../services/workspace"
import { projectDirectoryKey } from "../utils/project-directory"
import { type AcceptedFileContent, isReloadFailure, type FileEditorPaneProps } from "./FileEditorPane.review"
import {
  canEdit, textPreviewKind, readFileContent, isEditableFileSnapshot, fileReadFailureKind,
  type EditableFileSnapshot, writeFileContent, saveFailureMessageKey,
} from "./FileEditorPane.io"
import { createDiskReview, type PersistencePreview } from "./FileEditorPane.disk-review"

interface LeaveDecisions {
  leaveDialogOpen: () => boolean
  finishLeaveDecision: (allowed: boolean) => void
  decideBeforeNavigate: (dirty: () => boolean, reason: "reload") => Promise<number | null>
}

export function createFilePersistence(
  props: FileEditorPaneProps,
  preview: PersistencePreview,
  { leaveDialogOpen, finishLeaveDecision, decideBeforeNavigate }: LeaveDecisions,
) {
  const {
    writable, pendingCell, draft, saving, previewVisible, acceptedContent, ownsFileTarget, identityOf, target,
    draftRevision, isBusy, commitCell, detachedDraft, observationKey, loadedObservationKey, loadFailure,
    setAcceptedContent, setLoadedObservationKey, setError, textView, path, setTextView, bumpDraftRevision,
    setDraft, reloading, setReloading, contentTarget, previewableFile, setPendingDiskCheck, downloading, content,
    retireDownload, setOutlineOpen, setOutlineQuery, setSaving, setLoading, setLoadFailure, tabRevealRevision, revealFocusOrigin,
    originalDownloadOnly, previewImages, htmlDependencies, setPreviewRevision, advanceLoadGeneration,
    resetObservation,
  } = preview
  const { setSavedBaseline, setSavedDraftCopyPath, observeComparedDiskRevision, retireCopy, ...review } =
    createDiskReview(props, preview, leaveDialogOpen)
  const {
    comparison, dirty, pendingDiskUpdate, retireComparison, savedBaseline,
  } = review

  let primaryRead: AbortController | undefined
  let saveGeneration = 0
  let reloadGeneration = 0
  let observedAuthority: ApiAuthority | undefined
  let auxiliaryRead = new AbortController()

  const applyContent = (loaded: AcceptedFileContent | null, observed: string | null) => batch(() => {
    const next = loaded?.value ?? null
    if (next && textView() === null) {
      const previewName = loaded?.target.attachment?.filename ?? path()
      const previewKind = textPreviewKind(previewName, next.mimeType)
      const canPreviewStructured =
        previewKind === "json"
          ? (() => {
              try {
                jsonArtifactTree(previewName, next.content)
                return true
              } catch {
                return false
              }
            })()
          : previewKind === "notebook"
            ? (() => {
                try {
                  parseJupyterNotebook(previewName, next.content)
                  return true
                } catch {
                  return false
                }
              })()
            : true
      setTextView(
        canEdit(next) && previewKind && canPreviewStructured && !target()?.range &&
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
    setSavedBaseline(next && canEdit(next) ? {
      content: next.content, revision: next.revision, resourceID: next.resourceID, entryIdentity: next.entryIdentity,
    } : null)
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
    const revealRevision = tabRevealRevision()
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
      retireCopy()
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
          !revealRequested || tabRevealRevision() !== revealRevision || fileEditorReserved() ||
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
          entryIdentity: next.entryIdentity,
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
          if (disk.entryIdentity !== baseline.entryIdentity) {
            setSavedBaseline({ ...baseline, entryIdentity: disk.entryIdentity })
          }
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
        clearBlockedFileNavigation(props.tabID)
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
    retireCopy()
    primaryRead?.abort()
    auxiliaryRead.abort()
    advanceLoadGeneration()
    reloadGeneration += 1
    saveGeneration += 1
  })

  return { ...review, rebindDraft, save, reload }
}
