import { t } from "./i18n"

const TASK_SETTLED_BODY_PATTERN = /^Task\s+(tsk_\S+)\s+settled\s+ingress\s+(art_\S+)$/
const PERMISSION_REQUESTED_BODY_PATTERN = /^Permission requested:\s+(.+)$/
const TASK_STOP_INAPPLICABLE_BODY_PATTERN = /^(.+?)\s+is inapplicable under Task\s+(tsk_\S+)\s+stop\s+(pev_\S+)$/
const EXTERNAL_ACTIVITY_RECONCILIATION_BODY = "External activity outcome requires operator reconciliation"

const MAILBOX_SOURCE_LABEL_KEYS: Record<string, string> = {
  "task-control": "mailbox.source.task_control",
  "task-control.activity-reconciliation": "mailbox.source.task_control",
  "task-scheduler": "mailbox.source.task_scheduler",
  "interaction.permission": "mailbox.source.permission",
  "interaction.question": "mailbox.source.question",
  "interaction.resolve": "mailbox.source.interaction",
  "session.bridge": "mailbox.source.session_bridge",
}

export function localizedMailboxSource(sourceAgentID: string): string {
  const key = MAILBOX_SOURCE_LABEL_KEYS[sourceAgentID.trim()]
  return key ? t(key) : sourceAgentID
}

export function localizedMailboxBody(
  body: string,
  taskTitle: string,
): { summary: string; hasTechnicalDetail: boolean } {
  const trimmed = body.trim()
  const settledMatch = TASK_SETTLED_BODY_PATTERN.exec(trimmed)
  if (settledMatch) {
    return {
      summary: t("mailbox.task_settled_summary", { title: taskTitle.trim() || settledMatch[1]! }),
      hasTechnicalDetail: true,
    }
  }
  const permissionMatch = PERMISSION_REQUESTED_BODY_PATTERN.exec(trimmed)
  if (permissionMatch) {
    return {
      summary: t("mailbox.permission_requested_summary", { tool: permissionMatch[1]!.trim() }),
      hasTechnicalDetail: true,
    }
  }
  const stopMatch = TASK_STOP_INAPPLICABLE_BODY_PATTERN.exec(trimmed)
  if (stopMatch) {
    return {
      summary: t("mailbox.task_stopped_activation_summary", { title: taskTitle.trim() || stopMatch[2]! }),
      hasTechnicalDetail: true,
    }
  }
  if (trimmed === EXTERNAL_ACTIVITY_RECONCILIATION_BODY) {
    return {
      summary: t("mailbox.activity_reconciliation_summary"),
      hasTechnicalDetail: true,
    }
  }
  return { summary: body, hasTechnicalDetail: false }
}
