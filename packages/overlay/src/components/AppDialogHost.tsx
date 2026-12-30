import { Show, createEffect, createSignal, on } from "solid-js"
import { dialogStore, setDialogStore } from "../store/dialog"
import { armAppDialogPointerGuard, dismissAppDialog, resolveAppDialogRole, settleAppDialog } from "../services/app-dialog"
import { t } from "../utils/i18n"
import { formatErrorSummary } from "../utils/error-details"
import { isFormSubmitShortcut } from "../utils/keyboard"
import { nativeOpen } from "../utils/native"
import { Dialog } from "./ui/Dialog"
import { Button } from "./ui/Button"
import { TextField } from "./ui/TextField"
import { SelectControl } from "./ui/SelectControl"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"

type AppDialogSelectOption = { value: string; label?: string }

export function AppDialogHost() {
  // Reported by the link action alone. Cleared whenever a new dialog opens, so
  // one dialog's failure never greets the next.
  const [linkError, setLinkError] = createSignal<{ cause: unknown }>()
  let linkAction = 0
  const inputError = () => {
    const app = dialogStore.app
    if (app.inputErrorKey === "dialog.input_required") return app.inputRequiredMessage || t(app.inputErrorKey)
    if (app.inputErrorKey) return t(app.inputErrorKey, { max: app.inputMaxLength })
    return app.inputError
  }
  const submitError = () => dialogStore.app.submitErrorKey ? t(dialogStore.app.submitErrorKey) : dialogStore.app.submitError
  const fieldSubmitError = () => (dialogStore.app.input === true ? submitError() : "")
  const bodySubmitError = () => (dialogStore.app.input === true ? "" : submitError())
  const [detailsOpen, setDetailsOpen] = createSignal(false)
  const [fieldErrorDetailsOpen, setFieldErrorDetailsOpen] = createSignal(false)
  createEffect(() => {
    dialogStore.app.epoch
    setLinkError(undefined)
    setDetailsOpen(false)
    setFieldErrorDetailsOpen(false)
  })

  let inputRef: HTMLInputElement | undefined
  let selectRef: HTMLButtonElement | undefined
  let cancelRef: HTMLButtonElement | undefined
  let confirmRef: HTMLButtonElement | undefined
  let dialogRef: HTMLElement | undefined

  const initialFocusTarget = () => dialogStore.app.input ? inputRef
    : dialogStore.app.select ? selectRef
      : dialogStore.app.cancel ? cancelRef : confirmRef
  const focusInitialChoice = () => {
    const target = initialFocusTarget()
    if (!target?.isConnected || target.disabled || !target.getClientRects().length) return false
    target.focus()
    if (target instanceof HTMLInputElement) target.select()
    return true
  }
  createEffect(on(() => [dialogStore.app.open, dialogStore.app.epoch] as const, ([open, epoch]) => {
    if (!open) return
    const syncFocus = () => {
      if (!dialogStore.app.open || dialogStore.app.epoch !== epoch || !dialogRef?.isConnected) return
      const active = document.activeElement
      if (active && dialogRef.contains(active) && initialFocusTarget() === active) return
      if (active && dialogRef.contains(active) && active !== dialogRef) return
      focusInitialChoice()
    }
    queueMicrotask(syncFocus)
    requestAnimationFrame(syncFocus)
  }))

  const selectOptions = () => (dialogStore.app.selectOptions || []) as AppDialogSelectOption[]
  const selectedOption = () => selectOptions().find((item) => item.value === dialogStore.app.selectValue) ?? null
  const setSelectOption = (option: AppDialogSelectOption | null) => {
    if (!option || dialogStore.app.submitting) return
    setDialogStore("app", "selectValue", option.value)
    setDialogStore("app", { submitErrorKey: undefined, submitError: "", submitErrorDetails: "" })
  }
  const hasBody = () => Boolean(dialogStore.app.message || dialogStore.app.details || bodySubmitError())
  const confirm = async () => {
    if (dialogStore.app.submitting) return
    const epoch = dialogStore.app.epoch
    const settled = await settleAppDialog(true, epoch)
    if (!settled && dialogStore.app.open && dialogStore.app.epoch === epoch && !dialogStore.app.submitting) {
      if (inputRef?.isConnected) inputRef.focus()
    }
  }

  return (
    <Dialog
      id="appDialog"
      role={resolveAppDialogRole(dialogStore.app)}
      ref={(element) => { dialogRef = element }}
      open={dialogStore.app.open}
      data-dialog-epoch={String(dialogStore.app.epoch)}
      title={<span id="appDialogTitle">{dialogStore.app.title || t("dialog.notice")}</span>}
      overlayClass="app-dialog-overlay"
      formClass="app-dialog-form"
      aria-describedby={hasBody() ? "appDialogBody" : undefined}
      aria-busy={dialogStore.app.submitting}
      returnFocusTarget={dialogStore.app.returnFocusTarget}
      onOpenAutoFocus={(event) => {
        if (focusInitialChoice()) event.preventDefault()
      }}
      onClose={(dialog) => {
        void dismissAppDialog(dialog)
      }}
      footer={
        <>
          <Show when={dialogStore.app.link}>
            {(link) => (
              <Button
                type="button"
                id="btnAppDialogLink"
                data-ui="app-dialog-link"
                variant="outline"
                size="md"
                tone="accent"
                aria-disabled={dialogStore.app.submitting || undefined}
                aria-busy={dialogStore.app.submitting || undefined}
                onClick={() => {
                  if (dialogStore.app.submitting) return
                  // Synchronous on purpose. The browser transport reaches
                  // window.open before its first await, so this call still
                  // holds the activation from this very click — which is the
                  // whole reason the dialog offers a button instead of the
                  // flow opening the URL by itself. Attaching .catch() does not
                  // change that: nativeOpen(url) is evaluated first.
                  const epoch = dialogStore.app.epoch
                  const origin = link()
                  const action = ++linkAction
                  setLinkError(undefined)
                  void nativeOpen(origin.url).catch((cause) => {
                    if (dialogStore.app.open && dialogStore.app.epoch === epoch &&
                        action === linkAction && dialogStore.app.link === origin) setLinkError({ cause })
                  })
                }}
              >
                {link().label}
              </Button>
            )}
          </Show>
          <Show when={dialogStore.app.cancel === true}>
            <Button
              type="button"
              id="btnAppDialogCancel"
              ref={(element) => { cancelRef = element }}
              variant="outline"
              size="md"
              tone="neutral"
              aria-disabled={(dialogStore.app.submitting && !dialogStore.app.cancelWhileSubmitting) || undefined}
              aria-busy={(dialogStore.app.submitting && !dialogStore.app.cancelWhileSubmitting) || undefined}
              onClick={(event: MouseEvent) => {
                if (dialogStore.app.submitting && !dialogStore.app.cancelWhileSubmitting) return
                armAppDialogPointerGuard(event)
                void settleAppDialog(false, dialogStore.app.epoch)
              }}
            >
              {dialogStore.app.cancelLabel || t("common.cancel")}
            </Button>
          </Show>
          <Button
            type="button"
            id="btnAppDialogOk"
            ref={(element) => { confirmRef = element }}
            variant="solid"
            size="md"
            tone={dialogStore.app.okTone || "accent"}
            aria-disabled={dialogStore.app.submitting || undefined}
            aria-busy={dialogStore.app.submitting || undefined}
            onClick={(event: MouseEvent) => {
              if (!dialogStore.app.submitting) {
                armAppDialogPointerGuard(event)
                void confirm()
              }
            }}
          >
            {dialogStore.app.submitting
              ? dialogStore.app.submittingLabel || t("common.saving")
              : dialogStore.app.okLabel || t("common.ok")}
          </Button>
        </>
      }
    >
      <Show when={hasBody()}>
        <div class="app-dialog-body" id="appDialogBody" data-kind={dialogStore.app.kind || undefined}>
          {dialogStore.app.message || ""}
          <Show when={dialogStore.app.details}>
            <Disclosure.Root open={detailsOpen()} onOpenChange={setDetailsOpen}>
              <Disclosure.Trigger indicatorPosition="end">{t("common.details")}</Disclosure.Trigger>
              <Disclosure.Content class="oc-feedback__diagnostic">{dialogStore.app.details}</Disclosure.Content>
            </Disclosure.Root>
          </Show>
          <Show when={bodySubmitError()}>
            <Feedback tone="error" details={dialogStore.app.submitErrorDetails}>
              {bodySubmitError()}
            </Feedback>
          </Show>
        </div>
      </Show>
      <Show when={linkError()}>
        <p class="app-dialog-link-error" data-ui="app-dialog-link-error" role="alert">
          {formatErrorSummary(linkError()?.cause)}
        </p>
      </Show>
      <TextField.Root
        as="label"
        classList={{ hidden: dialogStore.app.input !== true }}
        id="appDialogInputField"
        invalid={Boolean(inputError() || (dialogStore.app.input === true && submitError()))}
      >
        <TextField.Label id="appDialogInputLabel">
          {dialogStore.app.inputLabel || t("dialog.input")}
        </TextField.Label>
        <TextField.Input
          class="app-dialog-input"
          id="appDialogInput"
          aria-labelledby="appDialogInputLabel"
          type={dialogStore.app.inputType === "password" ? "password" : "text"}
          autocomplete="off"
          readOnly={dialogStore.app.submitting}
          aria-busy={dialogStore.app.submitting || undefined}
          placeholder={dialogStore.app.inputPlaceholder || ""}
          value={dialogStore.app.inputValue || ""}
          ref={(el) => {
            inputRef = el
          }}
          onInput={(event) => {
            if (dialogStore.app.submitting) return
            setDialogStore("app", "inputValue", event.currentTarget.value)
            if (inputError()) setDialogStore("app", { inputError: "", inputErrorKey: undefined })
            if (submitError()) setDialogStore("app", { submitErrorKey: undefined, submitError: "", submitErrorDetails: "" })
          }}
          onKeyDown={(event) => {
            if (!isFormSubmitShortcut(event, false)) return
            event.preventDefault()
            if (!dialogStore.app.submitting) void confirm()
          }}
        />
        <Show when={inputError() || fieldSubmitError()}>
          <TextField.ErrorMessage role="alert">
            {inputError() || fieldSubmitError()}
          </TextField.ErrorMessage>
        </Show>
        <Show when={!inputError() && fieldSubmitError() && dialogStore.app.submitErrorDetails}>
          <Disclosure.Root open={fieldErrorDetailsOpen()} onOpenChange={setFieldErrorDetailsOpen}>
            <Disclosure.Trigger indicatorPosition="end">{t("common.details")}</Disclosure.Trigger>
            <Disclosure.Content class="oc-feedback__diagnostic">{dialogStore.app.submitErrorDetails}</Disclosure.Content>
          </Disclosure.Root>
        </Show>
      </TextField.Root>
      <TextField.Root classList={{ hidden: dialogStore.app.select !== true }} id="appDialogSelectField">
        <TextField.Label id="appDialogSelectLabel">
          {dialogStore.app.selectLabel || t("dialog.input")}
        </TextField.Label>
        <SelectControl<AppDialogSelectOption>
          class="app-dialog-select"
          options={selectOptions()}
          value={selectedOption()}
          onChange={setSelectOption}
          optionValue="value"
          optionTextValue="label"
          disallowEmptySelection
          readOnly={dialogStore.app.submitting}
          ariaBusy={dialogStore.app.submitting}
          gutter={4}
          sameWidth
          triggerID="appDialogSelect"
          ariaLabelledBy="appDialogSelectLabel"
          triggerRef={(el) => {
            selectRef = el
          }}
          optionData={(option) => ({ "data-value": option.value })}
          renderValue={(option) => <span>{option?.label || option?.value || ""}</span>}
          renderOptionLabel={(option) => option.label || option.value}
        />
      </TextField.Root>
    </Dialog>
  )
}
