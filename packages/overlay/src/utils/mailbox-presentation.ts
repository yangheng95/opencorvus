import type { MailboxItem } from "../services/mailbox"
import type { LocalizedFeedback } from "./i18n"

const sourceKeys = new Map([
  ["task-control", "mailbox.source.task_control"],
  ["task-control.activity-reconciliation", "mailbox.source.task_control"],
  ["task-scheduler", "mailbox.source.task_scheduler"],
  ["interaction.permission", "mailbox.source.permission"],
  ["interaction.question", "mailbox.source.question"],
  ["interaction.resolve", "mailbox.source.interaction"],
  ["session.bridge", "mailbox.source.session_bridge"],
])

type MailboxContent = Pick<MailboxItem, "sourceAgentID" | "body" | "taskTitle"> & { eventType?: string }

type MailboxPresentation =
  | { kind: "authored"; body: string }
  | { kind: "system"; eventType: string; sourceKey?: string; body: string; summary?: LocalizedFeedback }

function systemSummary(item: MailboxContent): LocalizedFeedback | undefined {
  switch (item.eventType) {
    case "task.settled":
      return { key: "mailbox.task_settled_summary", vars: { title: item.taskTitle } }
    case "task.infrastructure.failed":
      return { key: "common.error" }
    case "interaction.requested":
      // The mailbox projection carries the source, but no separate tool name.
      switch (item.sourceAgentID) {
        case "interaction.permission":
          return { key: "interaction.icon.permission" }
        case "interaction.question":
          return { key: "interaction.icon.question" }
        case "task-control.activity-reconciliation":
          return { key: "mailbox.activity_reconciliation_summary" }
      }
  }
  // Coordination and other notifications can carry free-form decisions and messages.
}

export function mailboxPresentation(item: MailboxContent): MailboxPresentation {
  const { eventType, body, sourceAgentID } = item
  if (!eventType || eventType === "mailbox.message") return { kind: "authored", body }
  return { kind: "system", eventType, body, sourceKey: sourceKeys.get(sourceAgentID), summary: systemSummary(item) }
}
