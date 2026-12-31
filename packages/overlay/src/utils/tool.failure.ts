import stripAnsi from "strip-ansi"
import { localeTag, t } from "./i18n"
import { ToolFailureCause, renderToolFailureCause, toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import { record, toolPayloadText } from "./tool.values"

const FAILURE_SUMMARY_MAX_CHARS = 110
const OPAQUE_FAILURE_LINE = /^(?:at\s+\S+|[\[{]|stack:|traceback\b)/i
const REDUNDANT_ERROR_PREFIX = /^(?:(?:[A-Z][A-Za-z0-9_]*Error|Error):\s*)+/

export function summarizeFailureMessage(raw: string, errorName = ""): string | undefined {
  const cleaned = stripAnsi(raw)
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    const normalized = trimmed.replace(REDUNDANT_ERROR_PREFIX, "").replace(/\s+/g, " ").trim()
    if (!normalized || OPAQUE_FAILURE_LINE.test(normalized)) continue
    if (normalized.toLowerCase() === errorName.trim().toLowerCase()) continue
    const points = Array.from(normalized)
    if (points.length <= FAILURE_SUMMARY_MAX_CHARS) return normalized
    return `${points.slice(0, FAILURE_SUMMARY_MAX_CHARS - 1).join("").trimEnd()}…`
  }
  return undefined
}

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
    const worktreeNotGit = parsed.data.kind === "tool-execution" && parsed.data.name === "WorktreeNotGitError"
    const status = toolExecutionStatus({ status: "error", failure: parsed.data })
    if (status === "cancelled") {
      return {
        message: t("card.cancelled_reason_hint"),
        diagnostic: renderToolFailureCause(parsed.data),
        cancelled: true,
      }
    }
    if (status === "skipped") {
      if (parsed.data.kind === "tool-wave-preempted") {
        return {
          headline: t("tool.steering_skipped"),
          message: t("tool.steering_skipped_hint"),
          diagnostic: renderToolFailureCause(parsed.data),
          cancelled: false,
        }
      }
      return {
        headline: t("tool.repeat_call"),
        message: t("tool.repeat_skipped_hint"),
        diagnostic: renderToolFailureCause(parsed.data),
        cancelled: false,
      }
    }
    if (parsed.data.kind === "tool-execution" && parsed.data.name === "MissionStateRevisionConflictError") {
      return {
        headline: t("tool.mission_state_conflict"),
        message: t("tool.mission_state_conflict_hint"),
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
    const fileInvalidReason =
      parsed.data.kind === "tool-execution" && parsed.data.name === "FileInvalidPathError" && record(metadata)
        ? (metadata as Record<string, unknown>).reason
        : undefined
    const fileReadOnly = fileInvalidReason === "read_only"
    const fileManagedAttachment = fileInvalidReason === "managed_attachment"
    const script = parsed.data.kind === "tool-execution" && parsed.data.name === "RunScriptWorkerError" && record(metadata)
      ? metadata as Record<string, unknown> : undefined
    const scriptExit = script?.reason === "worker_exit" && typeof script.exitCode === "number" && Number.isInteger(script.exitCode)
    const scriptResult = script?.reason === "worker_result"
    const interruption = parsed.data.kind === "repeated-tool-call-hard-break" ? t("tool.repeat_stopped")
      : parsed.data.kind === "process-execution-interrupted" ? t("tool.execution_interrupted") : undefined
    const permissionDenied =
      parsed.data.name === "PermissionRejectedError" ||
      parsed.data.name === "RejectedError" ||
      parsed.data.kind === "permission-denied"
    const invalidArguments = parsed.data.classification === "tool-input-invalid"
    const streamInterrupted = parsed.data.classification === "llm-activity"
    const cleanedMessage = stripAnsi(parsed.data.message).trim()
    const unsettledWorkerFinal = /^Message\s+\S+\s+is not a physically settled worker final for Task\s+\S+/i.test(
      cleanedMessage,
    )
    const headline = missing
      ? t("tool.file_not_found")
      : fileReadOnly
        ? t("tool.file_read_only")
        : fileManagedAttachment
          ? t("tool.file_managed_attachment")
          : worktreeNotGit
        ? t("tool.worktree_not_git")
        : parsed.data.kind === "tool-execution" && parsed.data.name === "FileWriteConflictError"
        ? t("tool.file_write_conflict")
        : textDecoding
          ? t("tool.text_decoding_failed")
          : receiptSource
            ? t("tool.work_artifact_receipt_source")
            : unsettledWorkerFinal
              ? t("tool.agent_message_unsettled")
              : scriptExit
                ? t("tool.script_worker_exit", { code: new Intl.NumberFormat(localeTag()).format(script!.exitCode as number) })
                : scriptResult
                  ? t("tool.script_worker_result")
                  : interruption
                    ? interruption
                    : permissionDenied
                      ? t("tool.permission_denied")
                      : invalidArguments
                        ? t("tool.invalid_arguments")
                        : streamInterrupted
                          ? t("tool.stream_interrupted")
                          : undefined
    const summary = summarizeFailureMessage(parsed.data.message, parsed.data.name)
    const resolvedHeadline = headline ?? summary ?? t("tool.failure_summary")
    const genericFailure = !headline
    const permissionCustomReason = (() => {
      if (!permissionDenied || !cleanedMessage) return undefined
      const defaultSystemMessages = new Set([
        "The operator denied this Tool call.",
        "The permission request was cancelled.",
        "The permission request is no longer current.",
        "The Tool call was denied automatically.",
        "The user rejected permission to use this specific tool call.",
      ])
      if (defaultSystemMessages.has(cleanedMessage)) return undefined
      for (const prefix of [
        "The operator denied this Tool call: ",
        "The permission request was cancelled: ",
        "The permission request is no longer current: ",
      ]) {
        if (cleanedMessage.startsWith(prefix)) {
          const custom = cleanedMessage.slice(prefix.length).trim()
          return custom || undefined
        }
      }
      return cleanedMessage === resolvedHeadline ? undefined : cleanedMessage
    })()
    const bodyMessage = missing
      ? typeof path === "string" ? t("explorer.error.not_found", { path }) : resolvedHeadline
      : fileReadOnly
        ? typeof path === "string" ? t("tool.file_read_only_hint", { path }) : resolvedHeadline
        : fileManagedAttachment
          ? typeof path === "string" ? t("tool.file_managed_attachment_hint", { path }) : resolvedHeadline
          : worktreeNotGit
        ? t("tool.worktree_not_git_hint")
        : receiptSource
        ? t("tool.work_artifact_receipt_source_hint")
        : unsettledWorkerFinal
          ? t("tool.agent_message_unsettled_hint")
          : textDecoding
          ? t("tool.text_decoding_failed_hint")
          : scriptExit || scriptResult || interruption
            ? t("tool.failure_details_hint")
            : permissionDenied
              ? permissionCustomReason ?? t("tool.failure_details_hint")
              : genericFailure
                ? summary && cleanedMessage !== summary
                  ? cleanedMessage
                  : t("tool.failure_details_hint")
                : invalidArguments || streamInterrupted
                  ? summary && summary !== resolvedHeadline
                    ? cleanedMessage
                    : t("tool.failure_details_hint")
                  : cleanedMessage || t("tool.failure_details_hint")
    return {
      message: bodyMessage,
      headline: resolvedHeadline,
      diagnostic: renderToolFailureCause(parsed.data),
      cancelled: false,
    }
  }
  return { message: toolPayloadText(value), cancelled: false }
}
