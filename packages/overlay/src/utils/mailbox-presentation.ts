import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"
import type { MailboxItem } from "../services/mailbox"
import { matchesSearchTerms } from "../services/text-search"
import type { LocalizedFeedback } from "./i18n"

const sourceKeys = new Map([
  ["host", "review.stream.step.runtime"],
  ["task-control", "mailbox.source.task_control"],
  ["task-control.activity-reconciliation", "mailbox.source.task_control"],
  ["task-scheduler", "mailbox.source.task_scheduler"],
  ["interaction.permission", "mailbox.source.permission"],
  ["interaction.question", "mailbox.source.question"],
  ["interaction.resolve", "mailbox.source.interaction"],
  ["session.bridge", "mailbox.source.session_bridge"],
])

type MailboxContent = Pick<MailboxItem, "sourceAgentID" | "body" | "taskTitle"> & {
  eventType?: string
  toolName?: string
}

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
      switch (item.sourceAgentID) {
        case "interaction.permission":
          return item.toolName
            ? { key: "mailbox.permission_requested_summary", vars: { tool: item.toolName } }
            : { key: "interaction.icon.permission" }
        case "interaction.question":
          return { key: "interaction.icon.question" }
        case "task-control.activity-reconciliation":
          return { key: "mailbox.activity_reconciliation_summary" }
      }
  }
  // Coordination and other notifications can carry free-form decisions and messages.
}

function formatMailboxDetailPreview(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  const plain = markdownPreviewText(trimmed).replace(/\s+/gu, " ").trim()
  return plain || trimmed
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
  if (
    item.eventType === "interaction.requested" &&
    item.sourceAgentID === "interaction.permission" &&
    item.toolName &&
    trimmed === `Permission requested: ${item.toolName}`
  ) {
    return undefined
  }
  return formatMailboxDetailPreview(trimmed)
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

export interface MailboxSearchContext {
  translate: (key: string, vars?: Record<string, string | number>) => string
  projectName?: string
}

export function matchesMailboxSearch(
  item: Pick<
    MailboxItem,
    | "subject"
    | "body"
    | "sourceAgentID"
    | "expertSquadID"
    | "taskTitle"
    | "taskDirectory"
    | "category"
    | "eventType"
    | "toolName"
  >,
  query: string,
  context: MailboxSearchContext,
): boolean {
  const trimmed = query.trim()
  if (!trimmed) return true
  const presented = mailboxPresentation(item)
  const localizedSummary =
    presented.kind === "system" && presented.summary
      ? context.translate(presented.summary.key, presented.summary.vars)
      : presented.body
  const localizedSource =
    presented.kind === "system" && presented.sourceKey
      ? context.translate(presented.sourceKey)
      : item.sourceAgentID
  const localizedDetail = presented.kind === "system" ? presented.detail : undefined
  const localizedCategory = context.translate(`mailbox.category.${item.category}`)
  return matchesSearchTerms(trimmed, [
    item.subject,
    item.body,
    item.sourceAgentID,
    item.expertSquadID,
    item.taskTitle,
    item.taskDirectory,
    item.taskDirectory.replaceAll("\\", "/"),
    item.category,
    localizedSummary,
    localizedSource,
    localizedDetail,
    localizedCategory,
    context.projectName,
  ])
}
