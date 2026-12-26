// ── App Dialog Service ──
// Store-backed imperative API for the shared app dialog host.
// Call `showAppDialog(options)` / `nativeMessage(message, opts)` from anywhere.

import { dialogStore, setDialogStore, type AppDialogOptions } from "../store/dialog"
import { occludeNativeSurfaces, revealNativeSurfaces } from "./native-surface-occlusion"
import { formatErrorDetails } from "../utils/error-details"

export type AppDialogOpenOptions = AppDialogOptions & {
  signal?: AbortSignal
  openingGuard?: () => boolean
  validateInput?: (value: string) => string | undefined
  onConfirm?: (value: string | null, signal?: AbortSignal) => Promise<void>
  confirmErrorSummary?: (error: unknown) => string
}

export type AppDialogResult = { confirmed: boolean; value: string | null }

let appDialogSeq = 0
type AppDialogCompletion = {
  epoch: number
  occlusionOwner: string
  resolve: (value: AppDialogResult) => void
  reject: (reason: unknown) => void
  validateInput?: AppDialogOpenOptions["validateInput"]
  onConfirm?: AppDialogOpenOptions["onConfirm"]
  confirmErrorSummary?: AppDialogOpenOptions["confirmErrorSummary"]
  pendingAbort?: AbortController
}
let activeDialog: AppDialogCompletion | null = null

let appDialogTransitionTail = Promise.resolve()

function runAppDialogTransition<T>(operation: () => Promise<T>): Promise<T> {
  const previous = appDialogTransitionTail
  let release: () => void = () => undefined
  appDialogTransitionTail = new Promise<void>((resolve) => {
    release = resolve
  })
  return previous.then(operation).finally(release)
}

function dialogUsesChoiceValue(options: AppDialogOptions): boolean {
  return options.select === true
}

function validatedChoiceValue(options: AppDialogOptions): string {
  if (!dialogUsesChoiceValue(options)) return typeof options.selectValue === "string" ? options.selectValue : ""
  const selectOptions = Array.isArray(options.selectOptions) ? options.selectOptions : []
  if (selectOptions.length === 0) {
    throw new Error(`showAppDialog ${options.kind || "select"} requires non-empty selectOptions`)
  }
  for (const option of selectOptions) {
    if (typeof option?.value !== "string" || option.value.length === 0) {
      throw new Error(`showAppDialog ${options.kind || "select"} received an option without a value`)
    }
  }
  const selectValue = typeof options.selectValue === "string" ? options.selectValue : ""
  if (!selectValue) {
    throw new Error(`showAppDialog ${options.kind || "select"} requires selectValue`)
  }
  if (!selectOptions.some((option) => option.value === selectValue)) {
    throw new Error(
      `showAppDialog ${options.kind || "select"} selectValue ${JSON.stringify(selectValue)} is not in selectOptions`,
    )
  }
  return selectValue
}

function openingAllowed(options: AppDialogOpenOptions): boolean {
  try {
    return !options.signal?.aborted && (options.openingGuard?.() ?? true)
  } catch {
    return false
  }
}

export function showAppDialog(options: AppDialogOpenOptions = {}): Promise<AppDialogResult> {
  const selectValue = validatedChoiceValue(options)
  const epoch = ++appDialogSeq
  const occlusionOwner = `app-dialog:${epoch}`
  let cancelOnAbort: (() => void) | undefined
  const result = new Promise<AppDialogResult>((resolve, reject) => {
    if (options.signal) {
      cancelOnAbort = () => { void finishAppDialog(false, epoch).catch(reject) }
      options.signal.addEventListener("abort", cancelOnAbort, { once: true })
    }
    void runAppDialogTransition(async () => {
      if (epoch !== appDialogSeq || !openingAllowed(options)) {
        resolve({ confirmed: false, value: null })
        return
      }
      await occludeNativeSurfaces(occlusionOwner)
      let committed = false
      try {
        if (epoch !== appDialogSeq || !openingAllowed(options)) {
          resolve({ confirmed: false, value: null })
          return
        }
        if (activeDialog) {
          const replaced = activeDialog
          activeDialog = null
          replaced.pendingAbort?.abort()
          setDialogStore("app", "open", false)
          try {
            await revealNativeSurfaces(replaced.occlusionOwner)
          } catch (error) {
            replaced.reject(error)
            throw error
          }
          replaced.resolve({ confirmed: false, value: null })
        }
        if (epoch !== appDialogSeq || !openingAllowed(options)) {
          resolve({ confirmed: false, value: null })
          return
        }
        const completion = {
          epoch,
          occlusionOwner,
          resolve,
          reject,
          validateInput: options.validateInput,
          onConfirm: options.onConfirm,
          confirmErrorSummary: options.confirmErrorSummary,
        }
        setDialogStore("app", {
          open: true,
          epoch,
          title: options.title || "",
          message: options.message || "",
          details: options.details || "",
          kind: options.kind || "",
          okLabel: options.okLabel || "",
          submittingLabel: options.submittingLabel,
          cancelWhileSubmitting: options.cancelWhileSubmitting === true,
          okTone: options.okTone || "accent",
          cancelLabel: options.cancelLabel || "",
          cancel: options.cancel === true,
          input: options.input === true,
          inputType: options.inputType || "text",
          inputLabel: options.inputLabel || "",
          inputPlaceholder: options.inputPlaceholder || "",
          inputValue: options.inputValue || "",
          inputRequired: options.inputRequired === true,
          inputRequiredMessage: options.inputRequiredMessage || "",
          inputMaxLength: options.inputMaxLength,
          inputError: "",
          inputErrorKey: undefined,
          submitErrorKey: undefined,
          returnFocusTarget: options.returnFocusTarget,
          submitting: false,
          submitError: "",
          submitErrorDetails: "",
          select: options.select === true,
          selectLabel: options.selectLabel || "",
          selectValue,
          selectOptions: options.selectOptions || [],
          // Listed explicitly like every other field: this write is the whole
          // state, so an omitted key is simply never delivered. Passing
          // `undefined` also clears a previous dialog's action rather than
          // letting it linger.
          link: options.link,
        })
        activeDialog = completion
        committed = true
      } finally {
        if (!committed) await revealNativeSurfaces(occlusionOwner)
      }
    }).catch(reject)
  })
  return result.finally(() => {
    if (cancelOnAbort) options.signal?.removeEventListener("abort", cancelOnAbort)
  })
}

export async function nativeMessage(
  message: string,
  options: {
    title?: string
    kind?: string
    okLabel?: string
    link?: AppDialogOptions["link"]
    details?: string
    openingGuard?: () => boolean
  } = {},
): Promise<AppDialogResult> {
  return showAppDialog({
    title: options.title,
    message,
    details: options.details,
    kind: options.kind,
    okLabel: options.okLabel,
    link: options.link,
    openingGuard: options.openingGuard,
  })
}

function ownsDialog(completion: AppDialogCompletion): boolean {
  return activeDialog === completion && dialogStore.app.open && dialogStore.app.epoch === completion.epoch
}

async function completeAppDialog(completion: AppDialogCompletion, confirmed: boolean, value: string | null): Promise<void> {
  if (!ownsDialog(completion)) return
  activeDialog = null
  if (!confirmed) completion.pendingAbort?.abort()
  setDialogStore("app", { open: false, submitting: false })
  try {
    await revealNativeSurfaces(completion.occlusionOwner)
  } catch (error) {
    completion.reject(error)
    return
  }
  completion.resolve({ confirmed, value })
}

async function finishAppDialog(confirmed: boolean, epoch: number): Promise<boolean> {
  const decision = await runAppDialogTransition(async () => {
    const completion = activeDialog
    if (!completion || completion.epoch !== epoch || !ownsDialog(completion)) {
      return { kind: "settled" } as const
    }
    if (dialogStore.app.submitting && (confirmed || !completion.pendingAbort)) {
      return { kind: "settled" } as const
    }
    const inputValue =
      typeof document !== "undefined"
        ? (document.getElementById("appDialogInput") as HTMLInputElement | null)?.value
        : undefined
    const value = dialogStore.app.input
      ? (inputValue ?? dialogStore.app.inputValue ?? "")
      : dialogStore.app.select
        ? dialogStore.app.selectValue
        : null
    if (confirmed && dialogStore.app.input) {
      const raw = String(value ?? "")
      const trimmed = raw.trim()
      if (dialogStore.app.inputRequired && !trimmed) {
        setDialogStore("app", { inputError: "", inputErrorKey: "dialog.input_required" })
        return { kind: "invalid" } as const
      }
      const maximum = dialogStore.app.inputMaxLength
      if (maximum !== undefined && trimmed.length > maximum) {
        setDialogStore("app", { inputError: "", inputErrorKey: "dialog.input_too_long" })
        return { kind: "invalid" } as const
      }
      const validationError = completion.validateInput?.(raw)
      if (validationError) {
        setDialogStore("app", { inputError: validationError, inputErrorKey: undefined })
        return { kind: "invalid" } as const
      }
    }
    if (confirmed && completion.onConfirm) {
      completion.pendingAbort = dialogStore.app.cancelWhileSubmitting ? new AbortController() : undefined
      setDialogStore("app", { submitting: true, submitErrorKey: undefined, submitError: "", submitErrorDetails: "" })
      return { kind: "submit", completion, value, signal: completion.pendingAbort?.signal } as const
    }
    await completeAppDialog(completion, confirmed, value)
    return { kind: "settled" } as const
  })
  if (decision.kind !== "submit") return decision.kind !== "invalid"
  try {
    await decision.completion.onConfirm!(decision.value, decision.signal)
  } catch (error) {
    return runAppDialogTransition(async () => {
      if (!ownsDialog(decision.completion)) return true
      decision.completion.pendingAbort = undefined
      const summary = decision.completion.confirmErrorSummary?.(error)
      setDialogStore("app", {
        submitting: false,
        submitError: summary ?? "",
        submitErrorKey: summary ? undefined : "dialog.submit_failed",
        submitErrorDetails: formatErrorDetails(error),
      })
      return false
    })
  }
  return runAppDialogTransition(async () => {
    if (!ownsDialog(decision.completion)) return true
    decision.completion.pendingAbort = undefined
    await completeAppDialog(decision.completion, true, decision.value)
    return true
  })
}

export function settleAppDialog(confirmed: boolean, epoch = dialogStore.app.epoch): Promise<boolean> {
  return finishAppDialog(confirmed, epoch)
}

export function dismissAppDialog(dialog?: HTMLElement): Promise<boolean> {
  const epoch = Number(dialog?.dataset.dialogEpoch || dialogStore.app.epoch)
  return finishAppDialog(false, epoch)
}
