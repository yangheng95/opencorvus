import { formatErrorDetails, formatErrorSummary } from "./error-details"
import { getLocale, localeTag, t } from "./i18n"

export class ExpertSquadInvalidArchiveError extends Error {
  readonly code = "empty_archive" as const

  constructor(detail: string) {
    super(detail)
    this.name = "ExpertSquadInvalidArchiveError"
  }
}

const MALFORMED_ZIP_ERROR_PATTERN =
  /end of central directory not found|file format is not recognized|invalid signature|unexpected eof|invalid zip|corrupt(?:ed)? zip|not a valid zip|unsupported zip/i

type StructuredIssue = { path?: unknown; message?: unknown }

function extractStructuredIssues(input: unknown): StructuredIssue[] {
  if (Array.isArray(input)) {
    return input.filter(
      (item): item is StructuredIssue =>
        Boolean(item && typeof item === "object" && typeof (item as StructuredIssue).message === "string"),
    )
  }
  if (typeof input === "string") {
    const trimmed = input.trim()
    const jsonStart = trimmed.search(/[[{]/)
    if (jsonStart >= 0) {
      try {
        return extractStructuredIssues(JSON.parse(trimmed.slice(jsonStart)))
      } catch {
        return []
      }
    }
    return []
  }
  if (!input || typeof input !== "object") return []
  const record = input as Record<string, unknown>
  for (const key of ["error", "issues", "errors"]) {
    const found = extractStructuredIssues(record[key])
    if (found.length > 0) return found
  }
  if (record.data && typeof record.data === "object") {
    const nested = extractStructuredIssues(record.data)
    if (nested.length > 0) return nested
  }
  if (typeof record.body === "string" || (record.body && typeof record.body === "object")) {
    const fromBody = extractStructuredIssues(record.body)
    if (fromBody.length > 0) return fromBody
  }
  return []
}

function formatIssueSummary(issues: readonly StructuredIssue[]): string {
  const first = issues[0]!
  const pathText =
    Array.isArray(first.path) && first.path.length > 0
      ? first.path.map((segment) => String(segment)).join(".")
      : undefined
  const rawMessage = typeof first.message === "string" ? first.message.trim() : ""
  const primary = pathText && rawMessage ? `${pathText}: ${rawMessage}` : rawMessage || pathText || ""
  const extraCount = issues.length - 1
  const zh = getLocale().toLowerCase().startsWith("zh")
  const prefix = zh ? "专家团清单校验失败" : "Invalid squad manifest"
  if (!primary) return prefix
  if (extraCount > 0) {
    const countText = extraCount.toLocaleString(localeTag())
    return zh
      ? `${prefix}：${primary}（另有 ${countText} 项问题，见详细信息）`
      : `${prefix}: ${primary} (+${countText} more in Details)`
  }
  return zh ? `${prefix}：${primary}` : `${prefix}: ${primary}`
}

/**
 * Localize Expert Squad local import errors (R6-10, AR-05, CE-05), mapping
 * typed empty/invalid archives and structured manifest schema rejections to
 * concise actionable copy while preserving full diagnostic details.
 */
export function formatExpertSquadImportError(cause: unknown): { message: string; details?: string } {
  if (cause instanceof ExpertSquadInvalidArchiveError) {
    return {
      message: t("expert_squad.error.invalid_zip"),
      details: cause.message || undefined,
    }
  }
  const summary = formatErrorSummary(cause)
  const details = formatErrorDetails(cause)
  if (MALFORMED_ZIP_ERROR_PATTERN.test(summary) || (details && MALFORMED_ZIP_ERROR_PATTERN.test(details))) {
    return {
      message: t("expert_squad.error.invalid_zip"),
      details: details || summary,
    }
  }
  const issues =
    extractStructuredIssues(cause).length > 0
      ? extractStructuredIssues(cause)
      : extractStructuredIssues(summary).length > 0
        ? extractStructuredIssues(summary)
        : extractStructuredIssues(details)
  if (issues.length > 0) {
    return {
      message: formatIssueSummary(issues),
      details: details || summary,
    }
  }
  return {
    message: summary,
    details: details && details !== summary ? details : undefined,
  }
}
