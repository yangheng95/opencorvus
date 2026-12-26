import { formatErrorDetails, formatErrorSummary } from "./error-details"
import { t } from "./i18n"

const MALFORMED_ZIP_ERROR_PATTERN =
  /end of central directory not found|file format is not recognized|invalid signature|unexpected eof|invalid zip|corrupt(?:ed)? zip|not a valid zip|unsupported zip/i

/**
 * Localize Expert Squad local import errors (R6-10), mapping raw archive parser
 * errors to actionable user copy while preserving the raw message in details.
 */
export function formatExpertSquadImportError(cause: unknown): { message: string; details?: string } {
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
