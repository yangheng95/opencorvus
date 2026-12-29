import { Feedback } from "../ui/Feedback"
import { type JSX } from "solid-js"
import { type ApiAuthority } from "../../services/api"
import {
  archiveCursorPrecedes, archiveDeletionChanged, loadArchivedWorkLedger, workLedgerProject,
  type WorkLedgerCursor, type WorkLedgerItemRow,
} from "../../services/work-ledger"
import { archiveRowKey } from "../../services/archive-row-key"
import { ArchiveStateUnconfirmedError } from "../../services/archive-state"
import { conversationExperienceIcon, conversationExperienceLabel } from "../../services/conversation-experience"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { formatErrorSummary } from "../../utils/error-details"
import { t } from "../../utils/i18n"
import { formatLocalizedSessionTitleParts, isPendingDefaultConversationTitle } from "../../utils/session-title"
import type { DisambiguatedTitleParts } from "../../utils/task-display-title"
import { projectLedgerDisplayName } from "../../utils/project-directory"
import { type IconName } from "../ui/Icon"

const ARCHIVE_PAGE_SIZE = 100
export const ARCHIVE_ROW_SELECTOR = "[data-archive-row-key]"
export const ARCHIVE_OPEN_ACTION_SELECTOR = 'button[data-archive-action="open"]:enabled'
export const ARCHIVE_CHANGE_SOURCES = new Set(["session.deleted", "task.updated", "task.archived", "task.deleted", "project.updated"])

export type ArchiveRead = "initial" | "append" | "refresh"
export type ArchiveReadPhase = ArchiveRead | "background"

export type ArchiveFailure = {
  operation: ArchiveRead | "restore" | "delete"
  cause: unknown
}

export type UnconfirmedDeletion = {
  row: WorkLedgerItemRow
  authority: ApiAuthority
  expectedArchivedAt: number
  requestID: string
  cause: unknown
}

export function archiveFailureSummary({ operation, cause }: ArchiveFailure): string {
  if (cause instanceof ArchiveStateUnconfirmedError) return t("archive.restore_unconfirmed")
  if (archiveDeletionChanged(cause)) return t("archive.delete_confirmation_changed")
  if (operation === "restore") return t("archive.restore_failed")
  if (operation === "delete") return t("archive.delete_failed")
  if (operation === "refresh") return t("archive.refresh_failed")
  return t("archive.load_failed")
}

export function ArchiveFailureFeedback(props: { failure: ArchiveFailure; actions?: JSX.Element }) {
  return (
    <Feedback tone="error" details={formatErrorDetails(props.failure.cause)} actions={props.actions}>
      {archiveFailureSummary(props.failure)}
    </Feedback>
  )
}

export function kindIcon(row: WorkLedgerItemRow): IconName {
  if (row.kind === "mission") return "mission"
  if (row.kind === "chat") return conversationExperienceIcon(row.experience)
  return "tasks"
}

export function kindLabel(row: WorkLedgerItemRow): string {
  if (row.kind === "mission") return t("work_ledger.kind.mission")
  if (row.kind === "chat") return conversationExperienceLabel(row.experience)
  return t("work_ledger.kind.task")
}

export function archiveProjectName(row: WorkLedgerItemRow): string {
  return projectLedgerDisplayName({
    directory: row.directory,
    customName: workLedgerProject(row.directory)?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
}

export function archiveProjectContext(row: WorkLedgerItemRow): string {
  const name = archiveProjectName(row)
  return row.directory
    ? t("archive.action_project_directory", { project: name, directory: row.directory })
    : name
}

export function archiveBaseDisplayTitleParts(row: WorkLedgerItemRow): DisambiguatedTitleParts {
  const raw = row.title || row.id
  if (row.kind === "chat") {
    return (
      formatLocalizedSessionTitleParts(raw, {
        experience: row.experience,
        pendingDefaultTitle: isPendingDefaultConversationTitle(row),
      }) ?? { base: raw, full: raw }
    )
  }
  return formatLocalizedSessionTitleParts(raw) ?? { base: raw, full: raw }
}

export function archiveBaseDisplayTitle(row: WorkLedgerItemRow): string {
  return archiveBaseDisplayTitleParts(row).full
}

function normalizeDisambiguatorToken(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  return trimmed.startsWith("(") && trimmed.endsWith(")") ? trimmed : `(${trimmed})`
}

export function archiveDisplayTitleParts(
  row: WorkLedgerItemRow,
  allRows?: readonly WorkLedgerItemRow[],
): DisambiguatedTitleParts {
  const parts = archiveBaseDisplayTitleParts(row)
  const serverDisambiguator = "disambiguator" in row && row.disambiguator
    ? normalizeDisambiguatorToken(row.disambiguator)
    : ""
  if (serverDisambiguator) {
    if (parts.suffix?.includes(serverDisambiguator) || parts.full.includes(serverDisambiguator)) {
      return parts
    }
    const suffix = parts.suffix ? `${parts.suffix} ${serverDisambiguator}` : serverDisambiguator
    return {
      base: parts.base,
      suffix,
      full: `${parts.full} ${serverDisambiguator}`,
    }
  }
  if (!allRows || allRows.length <= 1) return parts
  const normalized = parts.full.trim()
  const siblings = allRows.filter((candidate) => archiveBaseDisplayTitle(candidate).trim() === normalized)
  if (siblings.length <= 1) return parts
  const short4 = row.id.slice(-4)
  const idSuffix = siblings.filter((candidate) => candidate.id.slice(-4) === short4).length > 1
    ? row.id.slice(-8)
    : short4
  const suffix = parts.suffix ? `${parts.suffix} (#${idSuffix})` : `(#${idSuffix})`
  return {
    base: parts.base,
    suffix,
    full: `${parts.full} (#${idSuffix})`,
  }
}

export function archiveDisplayTitle(row: WorkLedgerItemRow, allRows?: readonly WorkLedgerItemRow[]): string {
  return archiveDisplayTitleParts(row, allRows).full
}

export function archiveActionText(
  key: "archive.open_item" | "archive.restore" | "archive.delete_permanently",
  row: WorkLedgerItemRow,
  allRows?: readonly WorkLedgerItemRow[],
): string {
  return t(key, { title: archiveDisplayTitle(row, allRows), project: archiveProjectContext(row) })
}

export function archivedAt(row: WorkLedgerItemRow): number {
  if (typeof row.archived !== "number") {
    throw new Error(`Archived ${row.kind} row is missing its archive timestamp: ${row.id}`)
  }
  return row.archived
}

export const reportArchiveError = (id: string, title: string, cause: unknown) => {
  reportError({
    id,
    title,
    message: formatErrorSummary(cause),
    details: formatErrorDetails(cause),
  })
}

export function createArchiveRows(
  ownsRequest: (generation: number, authority: ApiAuthority) => boolean,
  rows: () => WorkLedgerItemRow[],
  panel: () => HTMLElement | undefined,
  heading: () => HTMLElement | undefined,
) {
  const readPages = async (input: {
    cursor: WorkLedgerCursor | null
    retainedTail?: WorkLedgerItemRow
    search: string
    signal: AbortSignal
    generation: number
    authority: ApiAuthority
  }) => {
    let cursor = input.cursor
    const refreshed: WorkLedgerItemRow[] = []
    do {
      const page = await loadArchivedWorkLedger({
        search: input.search,
        limit: ARCHIVE_PAGE_SIZE,
        cursor,
        signal: input.signal,
        authority: input.authority,
      })
      if (!ownsRequest(input.generation, input.authority)) return
      refreshed.push(...page.rows)
      cursor = page.nextCursor
      const tail = input.retainedTail
      const beforeTail = cursor && tail && archiveCursorPrecedes(cursor, {
        pinned: tail.pinned, updated: tail.updated, rowKey: `${tail.kind}:${tail.id}`,
      })
      if (!beforeTail) return { rows: refreshed, nextCursor: cursor }
    } while (true)
  }

  const findArchiveRow = (rowKey: string) =>
    Array.from(panel()?.querySelectorAll<HTMLElement>(ARCHIVE_ROW_SELECTOR) ?? [])
      .find((element) => element.dataset.archiveRowKey === rowKey)

  const focusedArchiveAction = () => {
    const button = document.activeElement
    if (!(button instanceof HTMLButtonElement) || !panel()?.contains(button)) return
    const rowKey = button.closest<HTMLElement>(ARCHIVE_ROW_SELECTOR)?.dataset.archiveRowKey
    const action = button.dataset.archiveAction
    if (rowKey && action) return { button, rowKey, action }
  }

  const focusAfterAction = (
    rowKey: string,
    previousIndex: number,
    previousFocus: HTMLElement | null,
    committed: boolean,
    ownsAction: () => boolean,
    failureFocus?: () => HTMLElement | undefined,
  ) => {
    queueMicrotask(() => {
      if (!ownsAction()) return
      const active = document.activeElement
      if (active !== previousFocus && active !== document.body) return
      if (!committed) {
        const target = failureFocus?.() ?? previousFocus
        if (target?.isConnected) {
          target.focus({ preventScroll: true })
          return
        }
      }
      const currentRows = rows()
      const nextRow = currentRows[Math.min(previousIndex, Math.max(0, currentRows.length - 1))]
      const nextRowElement = findArchiveRow(nextRow ? archiveRowKey(nextRow) : rowKey)
      const nextAction = nextRowElement?.querySelector<HTMLElement>(
        '[data-archive-action="restore"]:not([disabled]), [data-archive-action="delete"]:not([disabled])',
      )
      const destination = nextAction ?? heading()
      if (destination?.isConnected) destination.focus({ preventScroll: true })
    })
  }

  return { readPages, findArchiveRow, focusedArchiveAction, focusAfterAction }
}
