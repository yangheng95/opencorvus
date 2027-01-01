import { ApiError } from "../services/api-request"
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

type StructuredIssue = { code?: unknown; path?: unknown; message?: unknown }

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

function localizeManifestIssueMessage(rawMessage: string, code: string | undefined, zh: boolean): string {
  if (!zh) return rawMessage
  if (/kebab-case/i.test(rawMessage)) return "必须使用 kebab-case 格式（小写字母、数字和连字符）"
  if (/semver/i.test(rawMessage)) return "必须符合 SemVer 版本号格式"
  if (/unrecognized key/i.test(rawMessage) || code === "unrecognized_keys") return "包含未识别字段"
  if (/invalid url/i.test(rawMessage)) return "URL 格式无效"
  if (/duplicate/i.test(rawMessage)) return "存在重复项"
  if (/received undefined|\brequired\b/i.test(rawMessage)) return "为必填项"
  if (/invalid enum|invalid option|expected one of/i.test(rawMessage) || code === "invalid_enum_value") {
    return "取值无效"
  }
  if (/too small|at least|>=1|must contain at least|cannot be empty|nonempty/i.test(rawMessage) || code === "too_small") {
    return "不能为空或低于最小长度"
  }
  if (/too big|at most|<=|exceeds/i.test(rawMessage) || code === "too_big") {
    return "超出允许长度或范围"
  }
  if (/invalid_type|expected\s+\w+,\s*received/i.test(rawMessage) || code === "invalid_type") {
    return "字段类型不正确"
  }
  return "字段格式无效（详见详细信息）"
}

function formatIssueSummary(issues: readonly StructuredIssue[]): string {
  const first = issues[0]!
  const pathText =
    Array.isArray(first.path) && first.path.length > 0
      ? first.path.map((segment) => String(segment)).join(".")
      : undefined
  const rawMessage = typeof first.message === "string" ? first.message.trim() : ""
  const code = typeof first.code === "string" ? first.code : undefined
  const zh = getLocale().toLowerCase().startsWith("zh")
  const localizedMessage = rawMessage ? localizeManifestIssueMessage(rawMessage, code, zh) : ""
  const primary =
    pathText && localizedMessage
      ? zh
        ? `${pathText} ${localizedMessage}`
        : `${pathText}: ${localizedMessage}`
      : localizedMessage || pathText || ""
  const extraCount = issues.length - 1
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
  if (
    cause instanceof ApiError &&
    cause.body &&
    typeof cause.body === "object" &&
    "name" in cause.body &&
    cause.body.name === "ExpertSquadPackageError"
  ) {
    return { message: t("expert_squad.error.package_rejected"), details: details || summary }
  }
  return {
    message: summary,
    details: details && details !== summary ? details : undefined,
  }
}
