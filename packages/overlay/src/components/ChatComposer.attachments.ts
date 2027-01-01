import { createSignal, createMemo, createEffect, onCleanup, untrack } from "solid-js"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../services/diagnostics"
import { messageStore, setChatAttachments } from "../store/messages"
import { boardStore } from "../store/board"
import { createComposerUploadLifetime, type ComposerUploadToken } from "../services/composer-upload-lifetime"
import { ownsWorkspaceSelection, pickDirectory } from "../services/workspace"
import {
  canAcceptComposerAttachment, registerComposerAttachmentInput,
} from "../services/composer-attachment-acceptance"
import { resolveComposerAttachment, type StoredAttachmentInput } from "../services/attachment-reference"
import {
  captureComposerFile, uploadComposerBytes, uploadComposerDirectoryReference,
} from "../services/attachment-upload"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { fileEditorReserved } from "../services/file-workbench"
import { duplicateAttachmentLabel } from "./FilePart"
import {
  composerDraftAttachments,
  composerDraftsReady,
  normalizeComposerDraftKey,
  setComposerDraftAttachments,
} from "../services/composer-draft"
import { activeProjectDirectory } from "../services/project-directory"
import { composerAttachmentCapacity, composerAttachmentCounts } from "../services/composer-attachment-capacity"
import {
  COMPOSER_FILE_ATTACHMENT_LIMIT, COMPOSER_FOLDER_ATTACHMENT_LIMIT, DIRECTORY_REFERENCE_MIME,
} from "@opencorvus-ai/transport-protocol"
import { type ChatAttachment, sameAttachmentReferences, type ChatComposerProps } from "./ChatComposer.contract"
import { getHostTransport } from "../services/host-transport-runtime"
import {
  showComposerMessage,
  chooseAttachmentFilename,
  composerDialogErrorMessage,
  partitionDroppedAttachments,
} from "./ChatComposer.shared"
import type { createComposerCatalog } from "./ChatComposer.catalog"

export function createComposerAttachments(props: ChatComposerProps, catalog: ReturnType<typeof createComposerCatalog>) {
  const { composerEnabled, elements } = catalog

  // The message store is the single source for staged attachments. Every
  // manual file/folder/image add, remove and clear operation uses it.
  const attachments = () => messageStore.chatAttachments as ChatAttachment[]
  const attachmentDisplayLabel = (attachment: ChatAttachment, position: number) =>
    duplicateAttachmentLabel(attachments(), position) ?? attachment.filename
  const attachmentParts = createMemo(() => attachments().map((att, index) => ({
    type: "file" as const, ...att, displayLabel: attachmentDisplayLabel(att, index),
  })))
  const setAttachments = (
    next: ChatAttachment[] | ((prev: ChatAttachment[]) => ChatAttachment[]),
    removedIndex?: number,
  ) => {
    const nextValue =
      typeof next === "function" ? (next as (prev: ChatAttachment[]) => ChatAttachment[])(attachments()) : next
    if (!sameAttachmentReferences(nextValue, attachments())) {
      setComposerDraftAttachments(props.draftKey, nextValue, { removedIndex, previousCount: attachments().length })
    }
    setChatAttachments(nextValue)
  }
  // A receipt can hide its own unchanged chips immediately. Persisted edits are
  // reconciled only by the scoped draft transaction, never by clearing a live key.
  const clearStagedAttachmentsOnly = () => setChatAttachments([])
  const [dragover, setDragover] = createSignal(false)

  // Hydrate only the active owner's attachments. An unrelated page's transfer
  // must not replay the staged list as an authored edit.
  createEffect(() => {
    const key = normalizeComposerDraftKey(props.draftKey)
    composerDraftsReady()
    const persisted = composerDraftAttachments(key) as ChatAttachment[]
    untrack(() => {
      if (!sameAttachmentReferences(persisted, attachments())) setChatAttachments(persisted)
    })
  })

  const uploads = createComposerUploadLifetime()
  const uploadingCount = uploads.count
  onCleanup(uploads.dispose)

  const attachmentCounts = createMemo(() => composerAttachmentCounts(attachments()))

  createEffect(() => {
    if (composerEnabled()) onCleanup(registerComposerAttachmentInput(addAttachment))
  })

  // ── Attachment handling ──

  async function addAttachment(file: File | StoredAttachmentInput) {
    const authority = captureApiAuthority()
    if (fileEditorReserved()) return
    if (!canAcceptComposerAttachment()) return
    if (!file) return
    if (composerAttachmentCapacity(attachments(), "file") === 0) {
      showComposerMessage(
        "attachment-file-limit",
        t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
      return
    }
    const stored = "url" in file
    const filename = stored
      ? file.filename ?? t("screenshots.title")
      : chooseAttachmentFilename(file.name, file.type || "application/octet-stream")
    let token: ComposerUploadToken | undefined
    try {
      const originEpoch = boardStore.selectEpoch
      const capturedInput = stored ? file : captureComposerFile(file)
      const operation = props.resolveAttachmentDirectory(originEpoch, authority)
      token = uploads.register(operation, authority)
      const [captured, resolution] = await Promise.all([capturedInput, operation.promise])
      if (!uploads.isCurrent(token)) throw new DOMException("Attachment input superseded", "AbortError")
      const { directory } = resolution
      const reference = "url" in captured
        ? await resolveComposerAttachment(captured, directory, authority)
        : await uploadComposerBytes({ ...captured, filename, directory, authority })
      await uploads.waitForEarlierUploads(token)
      if (!uploads.isCurrent(token)) return
      if (composerAttachmentCapacity(attachments(), "file") === 0) {
        showComposerMessage(
          "attachment-file-limit",
          t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
          {
            title: t("chat.attachment_limit.title"),
            kind: "warning",
          },
        )
        return
      }
      setAttachments((prev) => [...prev, { ...reference, kind: "file" }])
    } catch (err) {
      if (!isApiAuthorityCurrent(authority)) return
      if (err instanceof DOMException && err.name === "AbortError") return
      if (token && (!uploads.has(token) || !ownsWorkspaceSelection(token.operation.selectionEpoch()))) return
      console.warn("[ChatComposer] attachment input failed for", filename, err)
      const isLocalReadFailure =
        err instanceof DOMException ||
        (err instanceof Error &&
          (err.name === "NotFoundError" || err.name === "NotReadableError" || err.name === "SecurityError"))
      showComposerMessage(
        "attachment-upload-failed",
        t(stored ? "chat.attach_stored_failed" : isLocalReadFailure ? "chat.attach_local_read_failed" : "chat.attach_upload_failed", {
          name: filename,
          error: composerDialogErrorMessage(err),
        }),
        {
          title: t(stored ? "common.error" : "chat.attach_upload_failed_title"),
          kind: "error",
          details: formatErrorDetails(err),
        },
      )
    } finally {
      if (token) uploads.finish(token)
    }
  }

  function removeAttachment(index: number, origin: HTMLButtonElement) {
    const restoreFocus = document.activeElement === origin
    const epoch = boardStore.selectEpoch
    const authority = captureApiAuthority()
    const draftKey = normalizeComposerDraftKey(props.draftKey)
    const strip = origin.closest(".chat-attachments")
    setAttachments((prev) => prev.filter((_, i) => i !== index), index)
    if (!restoreFocus) return
    queueMicrotask(() => {
      if (!isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== epoch ||
        normalizeComposerDraftKey(props.draftKey) !== draftKey) return
      if (document.activeElement !== origin && document.activeElement !== document.body) return
      const controls = strip?.isConnected
        ? strip.querySelectorAll<HTMLButtonElement>('[data-ui="chat-attachment-remove"]')
        : undefined
      const target = controls?.[Math.min(index, controls.length - 1)] ?? elements.textareaRef
      if (target?.isConnected && !target.disabled && target.getClientRects().length &&
        !target.closest("[inert], [hidden]")) target.focus({ preventScroll: true })
    })
  }

  const pickerTarget = () => JSON.stringify([
    normalizeComposerDraftKey(props.draftKey), boardStore.selectEpoch, captureApiAuthority().revision, activeProjectDirectory(),
  ])

  async function addFiles(files: readonly File[]): Promise<void> {
    const capacity = composerAttachmentCapacity(attachments(), "file")
    const accepted = files.slice(0, capacity)
    if (files.length > accepted.length) {
      showComposerMessage(
        "attachment-file-limit",
        t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
    }
    // Start every transient clipboard read before any Project activation or upload can suspend the batch.
    await Promise.all(accepted.map((file) => addAttachment(file)))
  }

  async function addFolder(): Promise<void> {
    const authority = captureApiAuthority()
    if (fileEditorReserved()) return
    if (composerAttachmentCapacity(attachments(), "folder") === 0) {
      showComposerMessage(
        "attachment-folder-limit",
        t("chat.attachment_limit.folders", { count: COMPOSER_FOLDER_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
      return
    }
    const target = pickerTarget()
    const pickerEpoch = boardStore.selectEpoch
    const pickerDirectory = activeProjectDirectory()
    let token: ComposerUploadToken | undefined
    try {
      const selectedPath = await pickDirectory(pickerDirectory || undefined)
      if (!selectedPath || pickerTarget() !== target || !ownsWorkspaceSelection(pickerEpoch) || !isApiAuthorityCurrent(authority)) return
      const operation = props.resolveAttachmentDirectory(pickerEpoch, authority)
      token = uploads.register(operation, authority)
      const { directory } = await operation.promise
      if (!uploads.isCurrent(token)) throw new DOMException("Directory attachment superseded", "AbortError")
      const reference = await uploadComposerDirectoryReference(selectedPath, directory, authority)
      await uploads.waitForEarlierUploads(token)
      if (!uploads.isCurrent(token)) return
      if (composerAttachmentCapacity(attachments(), "folder") === 0) {
        showComposerMessage(
          "attachment-folder-limit",
          t("chat.attachment_limit.folders", { count: COMPOSER_FOLDER_ATTACHMENT_LIMIT }),
          {
            title: t("chat.attachment_limit.title"),
            kind: "warning",
          },
        )
        return
      }
      setAttachments((prev) => [...prev, { ...reference, kind: "folder", mime: DIRECTORY_REFERENCE_MIME }])
    } catch (err) {
      if (!isApiAuthorityCurrent(authority)) return
      if (err instanceof DOMException && err.name === "AbortError") return
      if (token && (!uploads.has(token) || !ownsWorkspaceSelection(token.operation.selectionEpoch()))) return
      showComposerMessage(
        "attachment-folder-failed",
        t("chat.attach_folder_failed", { error: composerDialogErrorMessage(err) }),
        {
          title: t("chat.attach_upload_failed_title"),
          kind: "error",
          details: formatErrorDetails(err),
        },
      )
    } finally {
      if (token) uploads.finish(token)
    }
  }

  // ── Drag-and-drop ──

  function handleDragOver(e: DragEvent) {
    e.preventDefault()
    if (!canAcceptComposerAttachment()) {
      setDragover(false)
      return
    }
    setDragover(true)
  }

  function handleDragLeave(e: DragEvent) {
    if (!(elements.formRef as HTMLElement).contains(e.relatedTarget as Node)) {
      setDragover(false)
    }
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault()
    setDragover(false)
    if (!canAcceptComposerAttachment()) return
    const { files, directoryNames } = partitionDroppedAttachments(e.dataTransfer)
    if (directoryNames.length > 0) {
      const canPickFolder = getHostTransport().capabilities.nativeCommands["workspace.pickDir"]
      showComposerMessage(
        "attachment-folder-drop",
        t(canPickFolder ? "chat.attach_folder_drop_desktop" : "chat.attach_folder_drop_web", {
          names: directoryNames.join(", "),
        }),
        {
          title: t("chat.attach_folder_drop_title"),
          kind: "warning",
        },
      )
    }
    if (files.length > 0) {
      await addFiles(files)
    }
  }

  // ── Paste images ──

  async function handlePaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files
    if (!files || !files.length) return
    e.preventDefault()
    if (!canAcceptComposerAttachment()) return
    await addFiles(Array.from(files))
  }

  return {
    attachments, uploadingCount, setAttachments, clearStagedAttachmentsOnly, attachmentDisplayLabel, attachmentParts,
    dragover, attachmentCounts, removeAttachment, pickerTarget, addFiles, addFolder, handleDragOver, handleDragLeave, handleDrop,
    handlePaste,
  }
}
