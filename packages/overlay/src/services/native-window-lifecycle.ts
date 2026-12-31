import { formatErrorDetails, reportError } from "./diagnostics"
import { getTauriWindowHandle } from "./tauri-transport"
import { quitOverlayAfterConfirmation } from "./window"
import { hasUnsavedPageChanges } from "./unsaved-exit-guard"
import { hasUnsavedFileChanges } from "./file-workbench"
import { nativeConfirm } from "../utils/native"
import { t } from "../utils/i18n"

function reportNativeCloseError(error: unknown): void {
  reportError({
    id: "native-window:close",
    title: t("common.error"),
    message: error instanceof Error ? error.message : String(error),
    details: formatErrorDetails(error),
  })
}

let departure: Promise<void> | undefined

export function confirmOverlayWindowClose(target: "window" | "application" = "window"): Promise<void> {
  departure ??= requestDeparture(target).finally(() => { departure = undefined })
  return departure
}

async function requestDeparture(target: "window" | "application"): Promise<void> {
  const current = getTauriWindowHandle()
  if (target === "window" && current && current.label !== "main") {
    if (hasUnsavedPageChanges(hasUnsavedFileChanges()) && !await nativeConfirm(t("titlebar.close_window_unsaved"), {
      title: t("common.close"),
      okLabel: t("file_editor.discard"),
      cancelLabel: t("common.cancel"),
      kind: "warning",
    })) return
    await current.destroy()
    return
  }
  const confirmed = await nativeConfirm(t("titlebar.close_confirm_message"), {
    title: t("titlebar.close_confirm_title"),
    okLabel: t("titlebar.close_confirm_quit"),
    cancelLabel: t("common.cancel"),
    kind: "warning",
  })
  if (confirmed) await quitOverlayAfterConfirmation()
}

function observeNativeWindowClose(): void {
  void confirmOverlayWindowClose().catch(reportNativeCloseError)
}

/**
 * Route operating-system close requests (including Alt+F4 on a frameless
 * Windows/Linux window) through the same close action as the title bar.
 * Only the main window owns backend cleanup on window close. Browser and VS
 * Code hosts have no Tauri window handle.
 */
export async function installNativeWindowCloseLifecycle(): Promise<(() => void) | undefined> {
  const windowHandle = getTauriWindowHandle()
  if (typeof windowHandle?.onCloseRequested !== "function") return undefined
  return windowHandle.onCloseRequested((event) => {
    event.preventDefault()
    observeNativeWindowClose()
  })
}
