import { localeTag, t } from "./i18n"
import { ToolFailureCause, renderToolFailureCause, toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import { record, toolPayloadText } from "./tool.values"

export function nativeFailureText(name: string, code: unknown) {
  if (typeof code !== "string") return
  switch (`${name}/${code}`) {
    case "BrowserUseError/BROWSER_SESSION_NOT_FOUND":
      return { headline: t("tool.native.browser_missing"), message: t("tool.native.browser_missing_hint") }
    case "BrowserUseError/BROWSER_TAB_NOT_FOUND":
      return { headline: t("tool.native.tab_missing"), message: t("tool.native.tab_missing_hint") }
    case "ComputerUseError/COMPUTER_SESSION_NOT_FOUND":
      return { headline: t("tool.native.desktop_missing"), message: t("tool.native.desktop_missing_hint") }
    case "BrowserUseError/STALE_SNAPSHOT":
      return { headline: t("tool.native.page_changed"), message: t("tool.native.page_changed_hint") }
    case "ComputerUseError/STALE_OBSERVATION":
      return { headline: t("tool.native.target_changed"), message: t("tool.native.target_changed_hint") }
    case "ComputerUseError/COMPUTER_SESSION_IDENTITY_MISMATCH":
      return { headline: t("tool.native.wrong_session"), message: t("tool.native.wrong_session_hint") }
    case "BrowserUseError/BROWSER_HUMAN_TAKEOVER":
      return { headline: t("tool.native.takeover"), message: t("tool.native.takeover_hint") }
    case "ComputerUseError/COMPUTER_RUN_REVOKED":
    case "BrowserUseError/BROWSER_REQUEST_CANCELLED":
      return { headline: t("tool.native.stopped"), message: t("tool.native.stopped_hint") }
    case "BrowserUseError/BROWSER_OPERATION_TIMEOUT":
      return { headline: t("tool.native.timeout"), message: t("tool.native.timeout_hint") }
    case "ComputerUseError/COMPUTER_INPUT_OUT_OF_BOUNDS":
      return { headline: t("tool.native.input_bounds"), message: t("tool.native.input_bounds_hint") }
    case "ComputerUseError/COMPUTER_BACKGROUND_UNAVAILABLE":
      return { headline: t("tool.native.background"), message: t("tool.native.background_hint") }
    case "ComputerUseError/COMPUTER_OUTCOME_UNKNOWN":
      return { headline: t("tool.native.uncertain"), message: t("tool.native.uncertain_hint") }
    case "ComputerUseError/COMPUTER_TARGET_OCCLUDED":
      return { headline: t("tool.native.occluded"), message: t("tool.native.occluded_hint") }
    case "BrowserUseError/BROWSER_ATTACH_FAILED":
      return { headline: t("tool.native.attach"), message: t("tool.native.attach_hint") }
    case "BrowserUseError/BROWSER_DISABLED":
      return { headline: t("tool.native.browser_disabled"), message: t("tool.native.browser_disabled_hint") }
    case "ComputerUseError/COMPUTER_DISABLED":
      return { headline: t("tool.native.desktop_disabled"), message: t("tool.native.desktop_disabled_hint") }
  }
}

/** The summary and expanded body read the same canonical failure. */
export function toolFailurePresentation(value: unknown): {
  message: string
  headline?: string
  diagnostic?: string
  cancelled: boolean
} {
  if (value === undefined) return { message: "", cancelled: false }
  const parsed = ToolFailureCause.safeParse(value)
  if (parsed.success) {
    const missing = parsed.data.kind === "tool-execution" && parsed.data.name === "FileNotFoundError"
    const receiptSource = parsed.data.kind === "tool-execution" && parsed.data.name === "WorkArtifactReceiptSourceError"
    const textDecoding = parsed.data.kind === "tool-execution" && parsed.data.name === "TextDecodingError"
    const status = toolExecutionStatus({ status: "error", failure: parsed.data })
    if (status === "cancelled") {
      return {
        message: t("card.cancelled_reason_hint"),
        diagnostic: renderToolFailureCause(parsed.data),
        cancelled: true,
      }
    }
    if (status === "skipped") {
      return {
        headline: t("tool.repeat_call"),
        message: t("tool.repeat_skipped_hint"),
        diagnostic: renderToolFailureCause(parsed.data),
        cancelled: false,
      }
    }
    const metadata = parsed.data.data?.canonical_error_metadata
    if (parsed.data.kind === "tool-execution" && record(metadata)) {
      const text = nativeFailureText(parsed.data.name, (metadata as Record<string, unknown>).code)
      if (text) return { ...text, diagnostic: renderToolFailureCause(parsed.data), cancelled: false }
    }
    const path = record(metadata) ? (metadata as Record<string, unknown>).path : undefined
    const script = parsed.data.kind === "tool-execution" && parsed.data.name === "RunScriptWorkerError" && record(metadata)
      ? metadata as Record<string, unknown> : undefined
    const scriptExit = script?.reason === "worker_exit" && typeof script.exitCode === "number" && Number.isInteger(script.exitCode)
    const scriptResult = script?.reason === "worker_result"
    const interruption = parsed.data.kind === "repeated-tool-call-hard-break" ? t("tool.repeat_stopped")
      : parsed.data.kind === "process-execution-interrupted" ? t("tool.execution_interrupted") : undefined
    const headline = missing
      ? t("tool.file_not_found")
      : parsed.data.kind === "tool-execution" && parsed.data.name === "FileWriteConflictError"
        ? t("tool.file_write_conflict")
        : textDecoding
          ? t("tool.text_decoding_failed")
          : receiptSource
            ? t("tool.work_artifact_receipt_source")
            : scriptExit
              ? t("tool.script_worker_exit", { code: new Intl.NumberFormat(localeTag()).format(script!.exitCode as number) })
              : scriptResult ? t("tool.script_worker_result") : interruption
    const genericFailure = !headline
    return {
      message: missing
        ? typeof path === "string" ? t("explorer.error.not_found", { path }) : headline!
        : receiptSource ? t("tool.work_artifact_receipt_source_hint")
        : textDecoding ? t("tool.text_decoding_failed_hint")
        : genericFailure || scriptExit || scriptResult || interruption ? t("tool.failure_details_hint") : parsed.data.message,
      headline: headline ?? t("tool.failure_summary"),
      diagnostic: renderToolFailureCause(parsed.data),
      cancelled: false,
    }
  }
  return { message: toolPayloadText(value), cancelled: false }
}
