import { formatErrorSummary } from "../utils/error-details"
import { appStore } from "../store/app"
import { formatErrorDetails } from "../services/diagnostics"
import { AppLog } from "../utils/log"
import { t } from "../utils/i18n"
import { ApiAuthorityChangedError } from "../services/api"
import { type OverlaySettingsField } from "@opencorvus-ai/transport-protocol"
import { saveSettings } from "../store/settings"

const BROWSER_RESIZE_OBSERVER_DELIVERY_MESSAGES = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
])

export function runtimeErrorMessage(error: unknown): string {
  return formatErrorSummary(error)
}

function isBrowserResizeObserverDeliveryError(error: unknown): boolean {
  return BROWSER_RESIZE_OBSERVER_DELIVERY_MESSAGES.has(runtimeErrorMessage(error))
}

export function reportOverlayRuntimeError(scope: string, error: unknown): void {
  if (!appStore.i18nReady) {
    console.error(`[${scope}]`, error)
    return
  }
  const details = formatErrorDetails(error)
  const message = runtimeErrorMessage(error)
  const diagnosticDetails = details ? `source: ${scope}\n\n${details}` : `source: ${scope}`
  if (isBrowserResizeObserverDeliveryError(error)) {
    AppLog.debug("runtime", scope, {
      message,
      details,
    })
    return
  }
  AppLog.error("runtime", scope, {
    message,
    details,
    diagnosticID: `runtime:${scope}`,
    title: t("common.error"),
    diagnosticMessage: message,
    diagnosticDetails,
  })
}

export function runMainAsync(scope: string, action: () => void | Promise<void>): Promise<void> {
  const report = (error: unknown) => {
    if (error instanceof ApiAuthorityChangedError) {
      AppLog.warn(scope, "Operation belongs to a previous connection", {
        phase: error.phase,
        expectedRevision: error.expectedRevision,
        currentRevision: error.currentRevision,
      })
      return
    }
    reportOverlayRuntimeError(scope, error)
  }
  try {
    return Promise.resolve(action()).catch((error) => {
      report(error)
    })
  } catch (error) {
    report(error)
    return Promise.resolve()
  }
}

export function runUserNavigation(scope: string, action: () => void | Promise<void>): Promise<void> {
  return runMainAsync(scope, async () => {
    try {
      await action()
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return
      throw error
    }
  })
}

export function persistMainSettings(scope: string, field: OverlaySettingsField): void {
  runMainAsync(scope, () => saveSettings({ fields: [field] }))
}
