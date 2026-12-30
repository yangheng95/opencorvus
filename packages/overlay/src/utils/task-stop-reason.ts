import { t } from "./i18n"

const CANONICAL_OPERATOR_STOP_REASON_KEYS: Readonly<Record<string, string>> = {
  "Operator stopped the active task from the composer": "task.stop_reason.composer_task",
  "Operator stopped the active Mission from the composer": "task.stop_reason.composer_mission",
  "Operator archived the Mission from Work Ledger": "task.stop_reason.ledger_mission_archived",
  "Operator cancelled the task from Work Ledger": "task.stop_reason.ledger_task_cancelled",
  "Operator archived the task from Work Ledger": "task.stop_reason.ledger_task_archived",
  "Operator stopped the active task chat request": "task.stop_reason.chat_request_task",
  "Operator stopped the active Mission chat request": "task.stop_reason.chat_request_mission",
}

export interface FormattedTaskStopReason {
  readonly summary: string
  readonly raw?: string
  readonly localized: boolean
}

/**
 * Single-source formatter mapping application-authored English operator stop
 * and archive reasons to the active UI locale while preserving non-canonical
 * custom or backend reasons verbatim.
 */
export function formatTaskStopReason(reason: string | undefined): FormattedTaskStopReason | undefined {
  const trimmed = reason?.trim()
  if (!trimmed) return undefined
  const key = CANONICAL_OPERATOR_STOP_REASON_KEYS[trimmed]
  if (!key) return { summary: trimmed, localized: false }
  const translated = t(key)
  return {
    summary: translated,
    raw: translated === trimmed ? undefined : trimmed,
    localized: true,
  }
}
