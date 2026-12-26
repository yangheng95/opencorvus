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
  | { kind: "system"; eventType: string; sourceKey?: string; body: string; summary?: LocalizedFeedback; detail?: string }

const MACHINE_TASK_SETTLED_RE = /^Task\s+\S+\s+settled\b/i

export function isMachineTaskSettlementBody(body: string): boolean {
  return MACHINE_TASK_SETTLED_RE.test(body.trim())
}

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

function systemDetail(item: MailboxContent, summary: LocalizedFeedback | undefined): string | undefined {
  if (!summary) return undefined
  const trimmed = item.body.trim()
  if (!trimmed) return undefined
  // Machine-generated English settlement strings duplicate the localized summary
  // with internal task/ingress IDs and should not be dumped verbatim in expanded view.
  if (item.eventType === "task.settled" && isMachineTaskSettlementBody(trimmed)) {
    return undefined
  }
  return trimmed
}

export function mailboxPresentation(item: MailboxContent): MailboxPresentation {
  const { eventType, body, sourceAgentID } = item
  if (!eventType || eventType === "mailbox.message") return { kind: "authored", body }
  const summary = systemSummary(item)
  return {
    kind: "system",
    eventType,
    body,
    sourceKey: sourceKeys.get(sourceAgentID),
    summary,
    detail: systemDetail(item, summary),
  }
}
