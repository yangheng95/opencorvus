import { localeTag, t } from "./i18n"

const PROVIDER_HTTP_ERROR_PATTERN = /^Provider\s+([^\s:]+)\s+returned\s+HTTP\s+(\d{3})(?::\s*([\s\S]*))?$/

/** Read the canonical error diagnostic; original text remains available for copy and details. */
export function assistantFailureDisplay(reason: string, details?: string): { titleKey?: string; reason: string } {
  if (!details) return { reason }
  let error: unknown
  try {
    error = JSON.parse(details)
  } catch {
    return { reason }
  }
  if (!error || typeof error !== "object" || !("name" in error)) return { reason }
  if (!("data" in error) || !error.data || typeof error.data !== "object") return { reason }
  const data = error.data
  if (!("message" in data) || typeof data.message !== "string") return { reason }
  if (error.name === "APIError") {
    const match = PROVIDER_HTTP_ERROR_PATTERN.exec(data.message.trim())
    if (match) {
      const provider = match[1]!
      const status = match[2]!
      const detail = (match[3] ?? "").trim()
      return {
        reason: detail
          ? t("card.provider_http_error_with_detail", { provider, status, detail })
          : t("card.provider_http_error", { provider, status }),
      }
    }
    return { reason }
  }
  if (error.name === "ProcessExecutionInterruptedError") {
    return { titleKey: "card.response_interrupted_title", reason: t("card.response_interrupted_reason") }
  }
  if (error.name !== "CompactionSummaryInvalidError" || !("reason" in data)) return { reason }
  const key = data.reason === "not_smaller" ? "card.compaction_not_smaller_reason"
    : data.reason === "incomplete" ? "card.compaction_incomplete_reason" : undefined
  if (!key) return { reason }

  const source = "sourceTokens" in data ? data.sourceTokens : undefined
  const summary = "summaryTokens" in data ? data.summaryTokens : undefined
  const number = new Intl.NumberFormat(localeTag())
  const comparison = typeof source === "number" && Number.isFinite(source) && source >= 0 &&
    typeof summary === "number" && Number.isFinite(summary) && summary >= 0
    ? t("card.compaction_token_comparison", { source: number.format(source), summary: number.format(summary) }) : ""
  return {
    titleKey: "card.compaction_not_applied_title",
    reason: [t(key), comparison].filter(Boolean).join("\n"),
  }
}
