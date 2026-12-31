import { Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { apiJson, isApiAuthorityCurrent } from "../services/api"
import { attachmentPreviewState, closeAttachmentPreview } from "../services/attachment-preview"
import { attachmentDownloadFilename, type StoredAttachmentReference } from "../services/attachment-reference"
import { closeImagePreview, imagePreviewState, openImagePreview } from "../services/image-preview"
import { boardStore } from "../store/board"
import { formatErrorDetails } from "../utils/error-details"
import { fileIconName } from "../utils/file-icon"
import { closeArtifactWorkspace } from "../utils/top-layer"
import { localeTag, t } from "../utils/i18n"
import { compactFileType, storedFilePresentation } from "./FilePart"
import { openStoredDocument } from "../services/file-workbench"
import { OriginalFileDownload } from "./OriginalFileDownload"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

export function AttachmentPreviewHost() {
  const [reference, setReference] = createSignal<StoredAttachmentReference>()
  const [error, setError] = createSignal<unknown>()
  const [loading, setLoading] = createSignal(false)
  const [attempt, setAttempt] = createSignal(0)
  let retryOrigin: HTMLButtonElement | undefined
  let closeButton: HTMLButtonElement | undefined
  const current = () => {
    const entry = attachmentPreviewState()
    return !!entry && isApiAuthorityCurrent(entry.authority) && boardStore.selectEpoch === entry.selection
  }
  const returnFocusTarget = () => current() ? attachmentPreviewState()!.resolveTrigger() : null
  createEffect(() => {
    if (attachmentPreviewState()?.open && !current()) closeAttachmentPreview()
  })
  createEffect(() => {
    attachmentPreviewState()
    retryOrigin = undefined
    setError(undefined)
  })
  createEffect(() => {
    const entry = attachmentPreviewState()
    attempt()
    const origin = retryOrigin
    retryOrigin = undefined
    setReference(undefined)
    setLoading(false)
    if (!entry?.open || !current()) return
    if (entry.reference) {
      setReference({ ...entry.reference, filename: entry.downloadFilename ?? entry.reference.filename })
      return
    }
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setLoading(true)
    void apiJson<StoredAttachmentReference>(`${entry.url}/reference`, {
      authority: entry.authority, signal: controller.signal,
    }).then((value) => {
      if (controller.signal.aborted) return
      const restoreFocus = origin && (document.activeElement === origin ||
        (!origin.isConnected && document.activeElement === document.body))
      setReference({ ...value, filename: entry.downloadFilename ?? value.filename })
      setError(undefined)
      if (restoreFocus && closeButton?.isConnected) closeButton.focus({ preventScroll: true })
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
  })
  const open = () => !!attachmentPreviewState()?.open && current()
  const label = () => {
    const entry = attachmentPreviewState()
    const name = typeof entry?.label === "function" ? entry.label() : entry?.label
    return (entry?.reference ? name : reference()?.filename ?? name) ?? ""
  }
  const presentation = createMemo(() => {
    const value = reference()
    return value && storedFilePresentation({ type: "file", ...value })
  })
  const opensInRightDock = () => {
    const mode = presentation()
    return mode === "document" || mode === "text" || mode === "content"
  }
  const downloadOnly = () => presentation() === "download"
  createEffect(() => {
    const entry = attachmentPreviewState()
    const file = reference()
    if (!entry || !file || !open() || !opensInRightDock()) return
    const isCurrent = () => entry === attachmentPreviewState() && current()
    untrack(() => {
      const commit = () => {
        // Only the accepted file navigation can release its originating modal.
        const workspace = entry.resolveTrigger()?.closest<HTMLElement>("[data-artifact-workspace]:popover-open")
        if (workspace) {
          workspace.dataset.artifactFocusHandoff = "file"
          closeArtifactWorkspace(workspace)
        }
        closeAttachmentPreview()
      }
      void openStoredDocument(file, entry.authority, { isCurrent, commit }, entry.label)
        .then(() => { if (isCurrent()) closeAttachmentPreview() })
        .catch((cause) => { if (isCurrent()) setError(cause) })
    })
  })
  createEffect(() => {
    const entry = attachmentPreviewState()
    if (!entry || !open() || !loading() || error()) return
    const trigger = entry.resolveTrigger()
    trigger?.setAttribute("aria-busy", "true")
    onCleanup(() => trigger?.removeAttribute("aria-busy"))
  })
  createEffect(() => {
    const value = reference()
    if (!open() || !value || presentation() !== "image") return
    const { resolveTrigger } = attachmentPreviewState()!
    openImagePreview({
      src: value.url, alt: label(), filename: value.filename,
      returnFocusTarget: () => attachmentPreviewState()?.resolveTrigger === resolveTrigger ? returnFocusTarget() : null,
    })
    const revision = untrack(imagePreviewState).revision
    createEffect(() => {
      if (imagePreviewState().revision !== revision) closeAttachmentPreview()
    })
    onCleanup(() => {
      if (untrack(imagePreviewState).revision === revision) closeImagePreview()
    })
  })
  return (
    <Dialog
      open={open() && (!!error() || (!!reference() && presentation() !== "image" && !opensInRightDock()))}
      wide={!downloadOnly()}
      class="attachment-preview-dialog"
      formClass="attachment-preview-dialog__frame"
      title={label()}
      returnFocusTarget={returnFocusTarget}
      onClose={closeAttachmentPreview}
      footer={<>
        <Button ref={closeButton} type="button" variant="outline" size="sm" tone="neutral" onClick={closeAttachmentPreview}>
          {t("common.close")}
        </Button>
        <Show when={downloadOnly() && reference()}>{(value) =>
          <OriginalFileDownload primary url={value().url} name={attachmentDownloadFilename(value())}
            displayLabel={label()} authority={attachmentPreviewState()?.authority} />
        }</Show>
      </>}
    >
      <div class="attachment-preview-dialog__body">
        <Show when={open()}>
          <Show when={!error()} fallback={
            <Feedback tone="error" details={formatErrorDetails(error())} actions={
              <Button type="button" variant="outline" size="sm" tone="neutral"
                aria-disabled={loading() || undefined} aria-busy={loading() || undefined}
                aria-label={`${t("file.retry_preview")}: ${label()}`}
                onClick={(event) => {
                  if (loading()) return
                  retryOrigin = event.currentTarget
                  setAttempt((value) => value + 1)
                }}>
                {t(loading() ? "common.retrying" : "file.retry_preview")}
              </Button>
            }>{t("file.load_failed", { name: label() })}</Feedback>
          }>
            <Show when={downloadOnly() && reference()}>
              {(value) => (
                <div class="attachment-original">
                  <span class="attachment-original__icon" aria-hidden="true">
                    <Icon name={fileIconName(value().filename, value().mime)} size="large" />
                  </span>
                  <div>
                    <div class="attachment-original__facts">
                      <span title={value().mime}>{compactFileType(value().filename, value().mime)}</span>
                      <span>{new Intl.NumberFormat(localeTag(), { style: "unit", unit: "byte", unitDisplay: "long" }).format(value().size)}</span>
                    </div>
                    <div class="attachment-original__hint">{t("file_editor.binary_download_hint")}</div>
                  </div>
                </div>
              )}
            </Show>
          </Show>
        </Show>
      </div>
    </Dialog>
  )
}
