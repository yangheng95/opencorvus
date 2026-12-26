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
import { archiveFallbackForkSearchQuery, formatLocalizedSessionTitle } from "../../utils/session-title"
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
    implicitProjectName: t("work_ledger.implicit_project"),
  })
}

export function archiveProjectContext(row: WorkLedgerItemRow): string {
  const name = archiveProjectName(row)
  return row.directory
    ? t("archive.action_project_directory", { project: name, directory: row.directory })
    : name
}

export function archiveDisplayTitle(row: Pick<WorkLedgerItemRow, "id" | "title">): string {
  return formatLocalizedSessionTitle(row.title || row.id)
}

export function archiveActionText(key: "archive.open_item" | "archive.restore" | "archive.delete_permanently", row: WorkLedgerItemRow): string {
  return t(key, { title: archiveDisplayTitle(row), project: archiveProjectContext(row) })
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
      if (!beforeTail) {
        const fallbackSearch = input.cursor === null ? archiveFallbackForkSearchQuery(input.search) : undefined
        if (fallbackSearch) {
          const extra = await loadArchivedWorkLedger({
            search: fallbackSearch,
            limit: ARCHIVE_PAGE_SIZE,
            cursor: null,
            signal: input.signal,
            authority: input.authority,
          })
          if (!ownsRequest(input.generation, input.authority)) return
          const seen = new Set(refreshed.map(archiveRowKey))
          const needle = input.search.trim().toLowerCase()
          for (const row of extra.rows) {
            const key = archiveRowKey(row)
            if (seen.has(key)) continue
            if (!archiveDisplayTitle(row).toLowerCase().includes(needle)) continue
            seen.add(key)
            refreshed.push(row)
          }
          refreshed.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
        }
        return { rows: refreshed, nextCursor: cursor }
      }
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
