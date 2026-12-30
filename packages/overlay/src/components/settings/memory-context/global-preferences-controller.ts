import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { estimateTokenCount } from "@opencorvus-ai/util/token-throughput"
import { GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH } from "@opencorvus-ai/transport-protocol"
import { preferenceNoteDraft } from "../../../utils/global-preference"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../../../services/api"
import { setUnsavedExitGuardState } from "../../../services/unsaved-exit-guard"
import {
  addGlobalUserMemoryNote, deleteGlobalUserMemoryNote, fetchGlobalUserMemory, isGlobalMemoryClearIntent,
  isGlobalMemoryDraftDirty, latestGlobalMemory, normalizeGlobalMemoryContent, organizeGlobalUserMemory,
  updateGlobalUserMemory, type GlobalUserMemoryDocument,
} from "../../../services/project-memory"
import { showAppDialog } from "../../../services/app-dialog"
import { t } from "../../../utils/i18n"

type GlobalDocumentState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
  | { status: "ready"; value: GlobalUserMemoryDocument }

interface RetainedGlobalEditDraft {
  authorityRevision: number
  baseRevision: number
  initial: string
  draft: string
}

interface RetainedGlobalNoteDraft {
  authorityRevision: number
  draft: string
}

const [retainedGlobalEdit, setRetainedGlobalEditRaw] = createSignal<RetainedGlobalEditDraft>()
const [retainedGlobalNote, setRetainedGlobalNoteRaw] = createSignal<RetainedGlobalNoteDraft>()

function syncGlobalPreferencesExitGuard(): void {
  const edit = retainedGlobalEdit()
  const note = retainedGlobalNote()
  const editDirty = edit !== undefined && isGlobalMemoryDraftDirty(edit.draft, edit.initial)
  const noteDirty = Boolean(note?.draft.trim())
  setUnsavedExitGuardState("settings:global-preferences", editDirty || noteDirty)
}

function setRetainedGlobalEdit(next: RetainedGlobalEditDraft | undefined): void {
  setRetainedGlobalEditRaw(next)
  syncGlobalPreferencesExitGuard()
}

function setRetainedGlobalNote(next: RetainedGlobalNoteDraft | undefined): void {
  setRetainedGlobalNoteRaw(next)
  syncGlobalPreferencesExitGuard()
}

onAuthChange(() => {
  setRetainedGlobalEditRaw(undefined)
  setRetainedGlobalNoteRaw(undefined)
  syncGlobalPreferencesExitGuard()
})

function parseCapacityExceeded(cause: unknown): { used: number; limit: number } | undefined {
  if (!(cause instanceof ApiError) || cause.status !== 400 || !cause.body || typeof cause.body !== "object") return
  const record = cause.body as { error?: Array<{ code?: unknown; message?: unknown }>; data?: { message?: unknown } }
  const issue = Array.isArray(record.error)
    ? record.error.find((entry) => entry?.code === "global_user_memory_capacity_exceeded")
    : undefined
  const message =
    typeof issue?.message === "string"
      ? issue.message
      : typeof record.data?.message === "string"
        ? record.data.message
        : undefined
  if (!message) return
  const match = /\((\d+)\s*>\s*(\d+)/.exec(message)
  if (!match) return
  const used = Number(match[1])
  const limit = Number(match[2])
  return Number.isFinite(used) && Number.isFinite(limit) ? { used, limit } : undefined
}

export function createGlobalMemoryDocument() {
  const [globalState, setGlobalState] = createSignal<GlobalDocumentState>({ status: "loading" })
  const [globalRefreshToken, setGlobalRefreshToken] = createSignal(0)
  const refreshGlobal = () => setGlobalRefreshToken((v) => v + 1)
  const globalValue = createMemo(() => {
    const state = globalState()
    return state.status === "ready" ? state.value : undefined
  })
  return { globalState, setGlobalState, globalValue, globalRefreshToken, refreshGlobal }
}

export function resolveGlobalMemoryDisplayedTokens(input: {
  editing: boolean
  dirty: boolean
  draft: string
  serverTokenCount: number | undefined
}): number {
  if (!input.editing || !input.dirty) return input.serverTokenCount ?? 0
  return estimateTokenCount(normalizeGlobalMemoryContent(input.draft))
}

export function createGlobalPreferencesController(props: {
  memory: ReturnType<typeof createGlobalMemoryDocument>
  number: (value: number) => string
}) {
  const { globalState, setGlobalState, globalValue, globalRefreshToken, refreshGlobal } = props.memory
  const number = props.number
  const [organizingGlobal, setOrganizingGlobal] = createSignal(false)
  const [globalOrganizeError, setGlobalOrganizeError] = createSignal<unknown>()
  const [editingGlobal, setEditingGlobal] = createSignal(false)
  const [globalEditInitial, setGlobalEditInitial] = createSignal("")
  const [globalEditDraft, setGlobalEditDraft] = createSignal("")
  const [globalEditBaseRevision, setGlobalEditBaseRevision] = createSignal(0)
  const [savingGlobalEdit, setSavingGlobalEdit] = createSignal(false)
  const [globalEditError, setGlobalEditError] = createSignal<unknown>()
  const globalEditDirty = createMemo(() => isGlobalMemoryDraftDirty(globalEditDraft(), globalEditInitial()))
  const clearingGlobalEdit = createMemo(() => isGlobalMemoryClearIntent(globalEditDraft(), globalEditInitial()))
  const displayedTokenCount = createMemo(() =>
    resolveGlobalMemoryDisplayedTokens({
      editing: editingGlobal(),
      dirty: globalEditDirty(),
      draft: globalEditDraft(),
      serverTokenCount: globalValue()?.tokenCount,
    }),
  )
  const draftOverBudget = createMemo(() => {
    const limit = globalValue()?.tokenLimit
    return Boolean(editingGlobal() && limit && displayedTokenCount() > limit)
  })
  const [globalNoteDraft, setGlobalNoteDraft] = createSignal("")
  const noteDraft = createMemo(() => preferenceNoteDraft(globalNoteDraft()))
  const noteLimitMessage = () => t("dialog.input_too_long", { max: number(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH) })
  function noteErrorMessage(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 400 && cause.body && typeof cause.body === "object") {
      const { error } = cause.body as { error?: { code?: string; message?: unknown }[] }
      const issue = Array.isArray(error) ? error[0] : undefined
      if (issue?.code === "too_big") return noteLimitMessage()
    }
    return t("memory.global_note_failed")
  }
  const [addingGlobalNote, setAddingGlobalNote] = createSignal(false)
  const [globalNoteError, setGlobalNoteError] = createSignal<unknown>()
  const [deletingGlobalNotes, setDeletingGlobalNotes] = createSignal<ReadonlySet<string>>(new Set())
  let disposed = false
  let editGlobalButtonRef: HTMLButtonElement | undefined
  let editGlobalFormRef: HTMLFormElement | undefined
  let editGlobalTextareaRef: HTMLTextAreaElement | undefined
  let noteFormRef: HTMLFormElement | undefined
  let noteInputRef: HTMLInputElement | undefined
  let noteListRef: HTMLDivElement | undefined
  onCleanup(() => {
    disposed = true
  })

  const globalFailure = createMemo(() => {
    const state = globalState()
    return state.status === "error" || state.status === "retrying" ? state : undefined
  })

  createEffect(() => {
    const authority = captureApiAuthority()
    const retained = untrack(retainedGlobalEdit)
    const restoreRetained = retained && retained.authorityRevision === authority.revision
    setGlobalState({ status: "loading" })
    if (restoreRetained) {
      setGlobalEditInitial(retained.initial)
      setGlobalEditDraft(retained.draft)
      setGlobalEditBaseRevision(retained.baseRevision)
      setEditingGlobal(true)
    } else {
      if (retained) setRetainedGlobalEdit(undefined)
      setGlobalEditInitial("")
      setGlobalEditDraft("")
      setGlobalEditBaseRevision(0)
      setEditingGlobal(false)
    }
    const retainedNote = untrack(retainedGlobalNote)
    if (retainedNote && retainedNote.authorityRevision === authority.revision) {
      setGlobalNoteDraft(retainedNote.draft)
    } else {
      if (retainedNote) setRetainedGlobalNote(undefined)
      setGlobalNoteDraft("")
    }
    setSavingGlobalEdit(false)
    setAddingGlobalNote(false)
    setOrganizingGlobal(false)
    setDeletingGlobalNotes(new Set<string>())
    setGlobalEditError(undefined)
    setGlobalNoteError(undefined)
    setGlobalOrganizeError(undefined)
  })

  function publishGlobal(document: GlobalUserMemoryDocument) {
    setGlobalState(previous => ({
      status: "ready",
      value: latestGlobalMemory(previous.status === "ready" ? previous.value : undefined, document),
    }))
  }

  // Load Global USER_MEMORY.MD
  createEffect(() => {
    globalRefreshToken()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const owns = () => !disposed && !controller.signal.aborted && isApiAuthorityCurrent(authority)
    setGlobalState((prev) =>
      prev.status === "ready"
        ? prev
        : prev.status === "error" || prev.status === "retrying"
          ? { status: "retrying", cause: prev.cause }
          : { status: "loading" },
    )
    void (async () => {
      try {
        const doc = await fetchGlobalUserMemory({ authority, signal: controller.signal })
        if (!owns()) return
        publishGlobal(doc)
      } catch (cause) {
        if (!owns()) return
        setGlobalState(previous => previous.status === "ready" ? previous : { status: "error", cause })
      }
    })()
  })

  async function handleOrganizeGlobal() {
    if (disposed || organizingGlobal() || savingGlobalEdit() || editingGlobal()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    setOrganizingGlobal(true)
    setGlobalOrganizeError(undefined)
    try {
      const response = await organizeGlobalUserMemory({ authority })
      if (!owns()) return
      publishGlobal(response.document)
    } catch (cause) {
      if (owns()) setGlobalOrganizeError(cause)
    } finally {
      if (owns()) setOrganizingGlobal(false)
    }
  }

  function beginEditGlobal() {
    const doc = globalValue()
    if (disposed || !doc) return
    const authority = captureApiAuthority()
    const retained = untrack(retainedGlobalEdit)
    const reuseRetained =
      retained !== undefined &&
      retained.authorityRevision === authority.revision &&
      isGlobalMemoryDraftDirty(retained.draft, retained.initial)
    const initial = reuseRetained ? retained.initial : doc.content
    const draft = reuseRetained ? retained.draft : doc.content
    setGlobalEditError(undefined)
    setGlobalEditInitial(initial)
    setGlobalEditDraft(draft)
    const baseRevision = reuseRetained ? retained.baseRevision : doc.revision
    setGlobalEditBaseRevision(baseRevision)
    setEditingGlobal(true)
    setRetainedGlobalEdit({
      authorityRevision: authority.revision,
      baseRevision,
      initial,
      draft,
    })
    queueMicrotask(() => {
      if (disposed || !isApiAuthorityCurrent(authority) || !editingGlobal() || !editGlobalTextareaRef?.isConnected) return
      if (document.activeElement === document.body || !editGlobalFormRef?.contains(document.activeElement)) {
        editGlobalTextareaRef.focus({ preventScroll: true })
      }
    })
  }

  let discardConfirmOpen = false

  function collapseEditGlobal() {
    if (disposed || savingGlobalEdit() || discardConfirmOpen) return
    if (globalEditDirty()) {
      const authority = captureApiAuthority()
      const owns = () => !disposed && isApiAuthorityCurrent(authority) && editingGlobal()
      const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
      discardConfirmOpen = true
      let confirmed = false
      void (async () => {
        try {
          const result = await showAppDialog({
            kind: "warning",
            title: t("mission_board.unsaved.title"),
            message: t("mission_board.unsaved.message"),
            cancel: true,
            cancelLabel: t("mission_board.unsaved.keep"),
            okLabel: t("mission_board.unsaved.discard"),
            okTone: "danger",
            openingGuard: owns,
            returnFocusTarget: () => {
              if (confirmed || !owns()) return null
              if (trigger?.isConnected && editGlobalFormRef?.contains(trigger)) return trigger
              return editGlobalTextareaRef?.isConnected ? editGlobalTextareaRef : null
            },
          })
          confirmed = result.confirmed && owns()
        } finally {
          discardConfirmOpen = false
        }
        if (confirmed && owns()) {
          closeGlobalEditor(true)
        }
      })()
      return
    }
    closeGlobalEditor(false)
  }

  function closeGlobalEditor(restoreToEditButton: boolean) {
    if (disposed || savingGlobalEdit()) return
    const restoreFocus = restoreToEditButton || Boolean(editGlobalFormRef?.contains(document.activeElement))
    setGlobalEditError(undefined)
    setRetainedGlobalEdit(undefined)
    setEditingGlobal(false)
    if (restoreFocus) {
      queueMicrotask(() => {
        if (!disposed && !editingGlobal() && editGlobalButtonRef?.isConnected) {
          editGlobalButtonRef.focus({ preventScroll: true })
        }
      })
    }
  }

  function cancelEditGlobal() {
    closeGlobalEditor(false)
  }

  async function handleSaveGlobalEdit(event?: Event) {
    event?.preventDefault()
    if (disposed || savingGlobalEdit() || !editingGlobal() || !globalEditDirty()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    const normalized = normalizeGlobalMemoryContent(globalEditDraft())
    if (clearingGlobalEdit()) {
      const confirmed = await showAppDialog({
        title: t("memory.global_clear_confirm_title"),
        message: t("memory.global_clear_confirm_message"),
        kind: "warning",
        cancel: true,
        okLabel: t("memory.global_clear_action"),
        okTone: "danger",
        openingGuard: owns,
      })
      if (!confirmed.confirmed || !owns() || !editingGlobal()) return
    }
    const ownedFocus = Boolean(editGlobalFormRef?.contains(document.activeElement))
    const canRestoreOwnedFocus = () => {
      if (!ownedFocus || disposed) return false
      const active = document.activeElement
      return (
        !active ||
        active === document.body ||
        active === document.documentElement ||
        Boolean(editGlobalFormRef?.contains(active))
      )
    }
    setSavingGlobalEdit(true)
    setGlobalEditError(undefined)
    let failed = false
    try {
      const response = await updateGlobalUserMemory(normalized, globalEditBaseRevision(), { authority })
      if (!owns()) return
      publishGlobal(response.document)
      setRetainedGlobalEdit(undefined)
      setEditingGlobal(false)
      if (canRestoreOwnedFocus()) {
        requestAnimationFrame(() => {
          if (!disposed && !editingGlobal() && editGlobalButtonRef?.isConnected && canRestoreOwnedFocus()) {
            editGlobalButtonRef.scrollIntoView({ block: "nearest", inline: "nearest" })
            editGlobalButtonRef.focus({ preventScroll: true })
          }
        })
      }
    } catch (cause) {
      failed = true
      if (owns()) setGlobalEditError(cause)
    } finally {
      if (owns()) setSavingGlobalEdit(false)
      if (failed && owns() && editingGlobal() && canRestoreOwnedFocus()) {
        requestAnimationFrame(() => {
          if (disposed || !editingGlobal() || !canRestoreOwnedFocus()) return
          if (editGlobalTextareaRef?.isConnected && !editGlobalTextareaRef.disabled) {
            editGlobalTextareaRef.focus({ preventScroll: true })
          }
          const alertEl = editGlobalFormRef?.querySelector<HTMLElement>('[role="alert"], .oc-feedback[data-tone="error"]')
          alertEl?.scrollIntoView({ block: "nearest", inline: "nearest" })
        })
      }
    }
  }

  async function handleAddGlobalNote(event?: Event) {
    event?.preventDefault()
    const { content, valid } = noteDraft()
    if (disposed || !valid || addingGlobalNote()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    const restoreFocus = Boolean(noteFormRef?.contains(document.activeElement))
    let added = false
    setAddingGlobalNote(true)
    setGlobalNoteError(undefined)
    try {
      const response = await addGlobalUserMemoryNote(content, { authority })
      if (!owns()) return
      if (globalNoteDraft().trim() === content) {
        setGlobalNoteDraft("")
        setRetainedGlobalNote(undefined)
      }
      publishGlobal(response.document)
      added = true
    } catch (cause) {
      if (owns()) setGlobalNoteError(cause)
    } finally {
      if (owns()) {
        setAddingGlobalNote(false)
        if (added && restoreFocus) {
          requestAnimationFrame(() => {
            if (disposed || !owns() || addingGlobalNote() || !noteInputRef?.isConnected || noteInputRef.disabled) return
            if (
              !document.activeElement ||
              document.activeElement === document.body ||
              noteFormRef?.contains(document.activeElement)
            ) {
              noteInputRef.focus({ preventScroll: true })
            }
          })
        }
      }
    }
  }

  async function handleDeleteGlobalNote(noteID: string) {
    if (disposed || deletingGlobalNotes().has(noteID)) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    const row = noteListRef?.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(noteID)}"]`)
    const restoreFocus = Boolean(row?.contains(document.activeElement))
    const existingNotes = globalValue()?.notes ?? []
    const deletedIndex = existingNotes.findIndex((item) => item.id === noteID)
    const preferredNextIDs =
      deletedIndex >= 0
        ? [
            ...existingNotes.slice(deletedIndex + 1).map((item) => item.id),
            ...existingNotes.slice(0, deletedIndex).reverse().map((item) => item.id),
          ]
        : []
    setDeletingGlobalNotes((prev) => new Set([...prev, noteID]))
    try {
      const response = await deleteGlobalUserMemoryNote(noteID, { authority })
      if (!owns()) return
      publishGlobal(response.document)
      if (restoreFocus) {
        requestAnimationFrame(() => {
          if (disposed || !owns()) return
          if (document.activeElement && document.activeElement !== document.body) return
          for (const candidateID of preferredNextIDs) {
            const button = noteListRef?.querySelector<HTMLButtonElement>(
              `[data-note-id="${CSS.escape(candidateID)}"] [data-ui="delete-global-note"]:not(:disabled)`,
            )
            if (button?.isConnected) {
              button.focus({ preventScroll: true })
              return
            }
          }
          if (noteInputRef?.isConnected && !noteInputRef.disabled) {
            noteInputRef.focus({ preventScroll: true })
          }
        })
      }
    } catch (cause) {
      if (owns()) setGlobalNoteError(cause)
    } finally {
      if (owns()) setDeletingGlobalNotes((prev) => {
        const next = new Set(prev)
        next.delete(noteID)
        return next
      })
    }
  }

  return {
    globalState, refreshGlobal, globalValue, number, organizingGlobal, globalOrganizeError,
    editingGlobal, globalEditInitial, globalEditDraft, setGlobalEditDraft, globalEditBaseRevision,
    savingGlobalEdit, globalEditError, setGlobalEditError, globalEditDirty, clearingGlobalEdit,
    displayedTokenCount, draftOverBudget, globalNoteDraft, setGlobalNoteDraft, noteDraft, noteLimitMessage,
    noteErrorMessage, addingGlobalNote, globalNoteError, setGlobalNoteError, deletingGlobalNotes, globalFailure,
    handleOrganizeGlobal, beginEditGlobal, collapseEditGlobal, cancelEditGlobal, handleSaveGlobalEdit,
    handleAddGlobalNote, handleDeleteGlobalNote, setRetainedGlobalEdit, setRetainedGlobalNote,
    parseCapacityExceeded,
    get editGlobalButtonRef() { return editGlobalButtonRef },
    set editGlobalButtonRef(value: typeof editGlobalButtonRef) { editGlobalButtonRef = value },
    get editGlobalFormRef() { return editGlobalFormRef },
    set editGlobalFormRef(value: typeof editGlobalFormRef) { editGlobalFormRef = value },
    get editGlobalTextareaRef() { return editGlobalTextareaRef },
    set editGlobalTextareaRef(value: typeof editGlobalTextareaRef) { editGlobalTextareaRef = value },
    get noteFormRef() { return noteFormRef },
    set noteFormRef(value: typeof noteFormRef) { noteFormRef = value },
    get noteInputRef() { return noteInputRef },
    set noteInputRef(value: typeof noteInputRef) { noteInputRef = value },
    get noteListRef() { return noteListRef },
    set noteListRef(value: typeof noteListRef) { noteListRef = value },
  }
}
