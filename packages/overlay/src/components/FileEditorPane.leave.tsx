import { Show } from "solid-js"
import { isApiAuthorityCurrent } from "../services/api"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { isUnconfirmedSave } from "./FileEditorPane.io"
import type { FileEditorPaneController } from "./FileEditorPane.controller"

export function renderFileEditorLeave(controller: FileEditorPaneController) {
  const {
    editor: { detachedDraft },
    actions: {
      error,
      leaveDialogOpen,
      leaveSaving,
      leavePrompt,
      unsavedDialogID,
      fileErrorDetails,
      fileFeedbackAction,
      fileFeedbackMessage,
      finishLeaveDecision,
      saveAndLeave,
    },
    refs,
  } = controller
  return (
    <Dialog
      id={unsavedDialogID}
      class="file-editor-unsaved-dialog"
      open={leaveDialogOpen()}
      title={t("file_editor.unsaved")}
      backdropClose={false}
      onOpenAutoFocus={(event) => {
        const origin = document.activeElement
        event.preventDefault()
        queueMicrotask(() => {
          if (!leaveDialogOpen() || !refs.keepEditingButton?.isConnected) return
          const { activeElement, body } = refs.keepEditingButton.ownerDocument
          if (activeElement === origin || activeElement === body) refs.keepEditingButton.focus({ preventScroll: true })
        })
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        const intent = refs.leaveFocus
        refs.leaveFocus = undefined
        if (
          intent && intent.targetIdentity === refs.activeTargetIdentity && isApiAuthorityCurrent(intent.authority) &&
          intent.element.isConnected && intent.element.getClientRects().length > 0
        ) intent.element.focus({ preventScroll: true })
      }}
      onClose={() => {
        if (!leaveSaving()) finishLeaveDecision(false)
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            size="md"
            tone="neutral"
            data-ui="file-editor-leave-cancel"
            ref={refs.keepEditingButton}
            aria-disabled={leaveSaving() || undefined}
            onClick={() => { if (!leaveSaving()) finishLeaveDecision(false) }}
          >
            {t("file_editor.keep_editing")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="md"
            tone="danger"
            aria-disabled={leaveSaving() || undefined}
            data-ui="file-editor-discard"
            onClick={() => { if (!leaveSaving()) finishLeaveDecision(true) }}
          >
            {t(leavePrompt().reason === "reload" ? "file_editor.discard_reload" : "file_editor.discard")}
          </Button>
          <Button
            type="button"
            variant="solid"
            size="md"
            tone="accent"
            aria-disabled={leaveSaving() || undefined}
            aria-busy={leaveSaving() || undefined}
            disabled={detachedDraft()}
            data-ui="file-editor-save-and-leave"
            onClick={() => void saveAndLeave()}
          >
            {leaveSaving() ? t("common.saving") : t(leavePrompt().reason === "reload" ? "file_editor.save_reload" : "file_editor.save_continue")}
          </Button>
        </>
      }
    >
      <p>
        {t(leavePrompt().reason === "reload" ? "file_editor.reload_unsaved_message" : "file_editor.unsaved_message")}
      </p>
      <p class="file-editor-dialog-path">
        <bdi>{leavePrompt().path}</bdi>
      </p>
      <Show when={error()}>{(failure) =>
          <Feedback class="file-editor-compare-feedback" tone={isUnconfirmedSave(failure().messageKey) ? "warning" : "error"}
            details={fileErrorDetails(failure())} actions={fileFeedbackAction()}>
          {fileFeedbackMessage()}
        </Feedback>
      }
      </Show>
    </Dialog>
  )
}
