import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"
import type { MailboxItem, MailboxView } from "../services/mailbox"
import { matchesSearchTerms } from "../services/text-search"
import { parseProviderHttpErrorMessage } from "./assistant-error-display"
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
  | { kind: "authored"; body: string; preview: string }
  | { kind: "system"; eventType: string; sourceKey?: string; body: string; summary?: LocalizedFeedback; detail?: string }

const MACHINE_TASK_SETTLED_RE = /^Task\s+\S+\s+settled\b/i
const MACHINE_TASK_SETTLED_EMPTY_RE = /^Task settled without visible text output\.?$/i

export function isMachineTaskSettlementBody(body: string): boolean {
  const trimmed = body.trim()
  return MACHINE_TASK_SETTLED_RE.test(trimmed) || MACHINE_TASK_SETTLED_EMPTY_RE.test(trimmed)
}

function systemSummary(item: MailboxContent): LocalizedFeedback | undefined {
  switch (item.eventType) {
    case "task.settled":
      return { key: "mailbox.task_settled_summary", vars: { title: item.taskTitle } }
    case "task.infrastructure.failed":
      return { key: "common.error" }
    case "session.error": {
      const parsed = parseProviderHttpErrorMessage(item.body)
      if (parsed) {
        return { key: "card.provider_http_error", vars: { provider: parsed.provider, status: parsed.status } }
      }
      return { key: "common.error" }
    }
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
  if (!eventType || eventType === "mailbox.message") {
    return { kind: "authored", body, preview: formatMailboxDetailPreview(body) }
  }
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

const MAILBOX_CATEGORY_KEYS = [
  "mailbox.category.progress",
  "mailbox.category.notification",
  "mailbox.category.status",
] as const

const MAILBOX_SYSTEM_SUMMARY_KEYS = [
  "mailbox.task_settled_summary",
  "common.error",
  "card.provider_http_error",
  "mailbox.permission_requested_summary",
  "interaction.icon.permission",
  "interaction.icon.question",
  "mailbox.activity_reconciliation_summary",
] as const

export function mailboxEmptyStateKeys(view: MailboxView): {
  titleKey: "mailbox.empty.active" | "mailbox.empty.archived"
  bodyKey: "mailbox.empty.active.body" | "mailbox.empty.archived.body"
} {
  if (view === "archived") {
    return {
      titleKey: "mailbox.empty.archived",
      bodyKey: "mailbox.empty.archived.body",
    }
  }
  return {
    titleKey: "mailbox.empty.active",
    bodyKey: "mailbox.empty.active.body",
  }
}

export function formatMailboxToolbarSummary(input: {
  view: MailboxView
  selectedCount: number
  unreadCount: number
  archivedCount: number
  formatCount: (count: number) => string
  translate: (key: string, vars?: Record<string, string | number>) => string
}): string {
  if (input.selectedCount > 0) {
    return input.translate("mailbox.selected_count", { count: input.formatCount(input.selectedCount) })
  }
  if (input.view === "archived") {
    return input.translate("mailbox.archived_count", { count: input.formatCount(input.archivedCount) })
  }
  if (input.unreadCount > 0) {
    return input.translate("mailbox.inbox_unread_count", { count: input.formatCount(input.unreadCount) })
  }
  return input.translate("mailbox.inbox_caught_up")
}

function isAsciiTerm(term: string): boolean {
  return /^[\x20-\x7e]+$/.test(term)
}

function localizedVocabularyMatchesTerm(term: string, localizedPhrases: readonly string[]): boolean {
  const normalized = term.toLocaleLowerCase()
  if (!normalized) return false
  if (isAsciiTerm(normalized)) {
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const wordRe = new RegExp(`(^|[^a-z0-9_-])${escaped}($|[^a-z0-9_-])`, "i")
    return localizedPhrases.some((phrase) => wordRe.test(phrase))
  }
  return localizedPhrases.some((phrase) => phrase.toLocaleLowerCase().includes(normalized))
}

/**
 * Strip terms that match client-localized UI labels (source names, categories,
 * or system summaries) from the server-side raw substring query so `GET /mailbox`
 * never excludes rows whose visible localized text matches the user's search.
 */
export function resolveMailboxServerSearchQuery(
  query: string,
  translate: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const trimmed = query.trim()
  if (!trimmed) return ""
  const localizedPhrases = [
    ...[...sourceKeys.values()].map((key) => translate(key)),
    ...MAILBOX_CATEGORY_KEYS.map((key) => translate(key)),
    ...MAILBOX_SYSTEM_SUMMARY_KEYS.map((key) => translate(key, { title: "", tool: "" })),
  ]
    .map((value) => value.trim())
    .filter(Boolean)
  const terms = trimmed.split(/\s+/).filter(Boolean)
  const serverTerms = terms.filter((term) => !localizedVocabularyMatchesTerm(term, localizedPhrases))
  return serverTerms.join(" ")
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
