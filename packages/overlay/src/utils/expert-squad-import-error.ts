import { formatErrorDetails, formatErrorSummary } from "./error-details"
import { t } from "./i18n"

export class ExpertSquadInvalidArchiveError extends Error {
  readonly code = "empty_archive" as const

  constructor(detail: string) {
    super(detail)
    this.name = "ExpertSquadInvalidArchiveError"
  }
}

const MALFORMED_ZIP_ERROR_PATTERN =
  /end of central directory not found|file format is not recognized|invalid signature|unexpected eof|invalid zip|corrupt(?:ed)? zip|not a valid zip|unsupported zip/i

/**
 * Localize Expert Squad local import errors (R6-10, AR-05), mapping typed
 * empty/invalid archive errors and archive parser failures to actionable user
 * copy while preserving diagnostic details.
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
  return {
    message: summary,
    details: details && details !== summary ? details : undefined,
  }
}
