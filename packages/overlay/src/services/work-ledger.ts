import {
  WorkLedgerArchiveList as WorkLedgerArchiveListSchema,
  WorkLedgerArchiveRow as WorkLedgerArchiveRowSchema,
  WorkLedgerList as WorkLedgerListSchema,
  type WorkLedgerArchiveList,
  type WorkLedgerChatRow,
  type WorkLedgerCursor,
  type WorkLedgerList,
  type WorkLedgerMissionRow,
  type WorkLedgerMissionTaskRow,
  type WorkLedgerProjectRow,
  type WorkLedgerRow,
  type WorkLedgerTaskRow,
} from "@opencorvus-ai/transport-protocol"
import { apiJson, ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { ArchiveStateUnconfirmedError } from "./archive-state"
import { createSignal } from "solid-js"
import { formatLocalizedSessionTitle, isPendingDefaultConversationTitle } from "../utils/session-title"
import { localeTag, t } from "../utils/i18n"
import { directoryScopedPath } from "./task-path"
import { isImplicitProjectDirectory, projectDirectoryKey } from "../utils/project-directory"
import { buildDisambiguatedTaskTitles, buildDisambiguatedTitleParts, type DisambiguatedTitleParts } from "../utils/task-display-title"
import type { BoardSource } from "../store/board.selection"

export const WORK_LEDGER_SEARCH_DELAY_MS = 150

export function normalizeWorkLedgerSearch(value: string): string {
  return value.trim()
}

export type ConversationStopTarget = Readonly<Pick<WorkLedgerChatRow, "sessionID" | "experience" | "directory"> & (
  | { stopKind: "foreground"; expectedInputMessageID: string }
  | { stopKind: "background"; expectedUpdatedAt: number }
)>

export function conversationStopTarget(row: WorkLedgerChatRow): ConversationStopTarget | undefined {
  if (row.archived !== undefined) return
  const { sessionID, directory, experience } = row
  if (row.status === "idle")
    return Object.freeze({ sessionID, directory, experience, stopKind: "background", expectedUpdatedAt: row.updated })
  if (row.status === "active" && row.inputMessageID)
    return Object.freeze({ sessionID, directory, experience, stopKind: "foreground", expectedInputMessageID: row.inputMessageID })
}

export function ownsConversationStop(target: ConversationStopTarget, row: WorkLedgerItemRow) {
  const next = row.kind === "chat" && conversationStopTarget(row)
  return !!next && next.sessionID === target.sessionID && next.directory === target.directory &&
    next.experience === target.experience && (target.stopKind === "foreground"
      ? next.stopKind === "foreground" && target.expectedInputMessageID === next.expectedInputMessageID
      : next.stopKind === "background" && target.expectedUpdatedAt === next.expectedUpdatedAt)
}

export type WorkLedgerItemRow = WorkLedgerMissionRow | WorkLedgerTaskRow | WorkLedgerChatRow
export type WorkLedgerKind = WorkLedgerItemRow["kind"]
export type WorkLedgerPresentationStatus = "active" | "inactive"
export type WorkLedgerChangeIdentity = {
  sourceType?: string
  titleChanged?: boolean
  archiveUpdated?: boolean
  sessionArchived?: boolean
  projectID?: string
  directory?: string
  sessionID?: string
  taskID?: string | null
  conversationExperience?: WorkLedgerChatRow["experience"]
  forkSourceSessionID?: string | null
}

export function workLedgerConversationTitle(
  row: Pick<WorkLedgerChatRow, "title" | "id"> &
    Partial<Pick<WorkLedgerChatRow, "experience" | "created" | "updated" | "lastSettledAt" | "fork">>,
  ordinal?: number,
): string {
  const title = row.title
    ? formatLocalizedSessionTitle(row.title, {
        experience: row.experience,
        pendingDefaultTitle: isPendingDefaultConversationTitle(row),
      })
    : row.id
  return ordinal === undefined ? title : t("work_ledger.conversation_duplicate_title", {
    index: new Intl.NumberFormat(localeTag()).format(ordinal),
    title,
  })
}

export function workLedgerConversationOrdinals(rows: readonly WorkLedgerRow[]): ReadonlyMap<string, number> {
  const conversations = new Map<string, WorkLedgerChatRow>()
  for (const row of rows) {
    if (row.kind === "chat") conversations.set(row.id, row)
  }

  const byTitle = new Map<string, WorkLedgerChatRow[]>()
  for (const row of conversations.values()) {
    const title = workLedgerConversationTitle(row)
    const group = byTitle.get(title) ?? []
    group.push(row)
    byTitle.set(title, group)
  }

  const ordinals = new Map<string, number>()
  for (const group of byTitle.values()) {
    if (group.length < 2) continue
    group.sort((left, right) => {
      const earlier = left.created - right.created
      return earlier || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    })
    group.forEach((row, index) => ordinals.set(row.id, index + 1))
  }
  return ordinals
}

export function workLedgerActionFailureText(action: string, error: unknown, title: string) {
  if (action === "archive" && error instanceof ArchiveStateUnconfirmedError) {
    return { title: t("archive.change_unconfirmed_title"), message: t("archive.check_after_unconfirmed", { title }) }
  }
  return {
    title: t("work_ledger.action_failed_title"),
    message: t("work_ledger.action_failed_message", { title }),
  }
}

// These publications refer to an existing root. Creation, lineage, title
// disambiguation and archival can change other rows in the same projection.
const sessionActivityEvents = new Set([
  "session.updated", "agent.execution.lifecycle", "message.updated",
  "permission.asked", "permission.replied", "permission.terminated",
  "question.asked", "question.replied", "question.rejected", "question.expired", "question.abandoned",
])

export function workLedgerRefreshScope(
  change: WorkLedgerChangeIdentity | undefined,
  selected: Pick<BoardSource, "kind" | "id"> | null,
  selectedForkSourceID?: string | null,
  knownProjects?: readonly Pick<WorkLedgerProjectRow, "id" | "directory">[],
): { selection: boolean; missionBoard: boolean; addedDirectory?: string; sessionID?: string } {
  if (change?.sourceType === "project.updated" && change.projectID && change.directory && !change.sessionID && !change.taskID) {
    const projects = knownProjects ?? workLedgerProjects()
    const key = projectDirectoryKey(change.directory)
    // A move retains the ID and a replacement can retain the path. Both need
    // the complete list to retire stale owners and update selection.
    if (projects.length && projects.every(row => row.id !== change.projectID && projectDirectoryKey(row.directory) !== key)) {
      return { selection: false, missionBoard: false, addedDirectory: change.directory }
    }
  }
  const sessionOnly = Boolean(change?.sessionID && !change.taskID)
  const sessionActivity = sessionOnly && change?.sourceType && sessionActivityEvents.has(change.sourceType) &&
    !change.titleChanged && !change.archiveUpdated && !change.sessionArchived && !change.forkSourceSessionID
  const matchesSelected =
    selected !== null &&
    selected.kind === "session" &&
    (selected.id === change?.sessionID ||
      Boolean(selectedForkSourceID && selectedForkSourceID === change?.sessionID) ||
      Boolean(change?.forkSourceSessionID && selected.id === change.forkSourceSessionID))
  return {
    // Task events can also change a selected Mission through a child Task;
    // source-session archive/restore events also change a selected fork's lineage pill (R6-06),
    // and fork archive/delete/restore events change the selected parent's forkCount (R11-04).
    selection: selected !== null && (!sessionOnly || matchesSelected),
    missionBoard: !sessionOnly || !change?.conversationExperience,
    ...(sessionActivity ? { sessionID: change.sessionID } : {}),
  }
}

export type {
  WorkLedgerArchiveList,
  WorkLedgerChatRow,
  WorkLedgerCursor,
  WorkLedgerList,
  WorkLedgerMissionRow,
  WorkLedgerMissionTaskRow,
  WorkLedgerProjectRow,
  WorkLedgerRow,
  WorkLedgerTaskRow,
}

const [runtimeProjection, setRuntimeProjection] = createSignal<{
  authorityRevision: number
  rows: Map<string, WorkLedgerRow>
}>()
const emptyRows = new Map<string, WorkLedgerRow>()
function currentRows() {
  const projection = runtimeProjection()
  return projection?.authorityRevision === captureApiAuthority().revision ? projection.rows : emptyRows
}

export function setWorkLedgerRuntimeRows(rows: readonly WorkLedgerRow[], authority = captureApiAuthority()): void {
  if (!isApiAuthorityCurrent(authority)) return
  const runtimeRows = new Map<string, WorkLedgerRow>()
  for (const row of rows) {
    runtimeRows.set(`${row.kind}:${row.id}`, row)
    if (row.kind === "mission") {
      for (const task of row.tasks) runtimeRows.set(`task:${task.id}`, task)
    }
  }
  setRuntimeProjection({ authorityRevision: authority.revision, rows: runtimeRows })
}

export function workLedgerActiveRows(): WorkLedgerRow[] {
  return [...currentRows().values()]
}

export function workLedgerProjects(): WorkLedgerProjectRow[] {
  return [...currentRows().values()].filter((row): row is WorkLedgerProjectRow => row.kind === "project")
}

export function promotedLauncherDirectory(
  directory: string,
  previous: readonly WorkLedgerProjectRow[],
  current: readonly WorkLedgerProjectRow[],
): string | undefined {
  if (!isImplicitProjectDirectory(directory)) return
  const key = projectDirectoryKey(directory)
  const source = previous.find(row => projectDirectoryKey(row.directory) === key)
  if (!source || current.some(row => projectDirectoryKey(row.directory) === key)) return
  return current.find(row => row.id === source.id && row.created === source.created)?.directory
}

/** Keep the first display spelling, including the active project's path when supplied first. */
export function distinctProjectDirectories(directories: readonly string[]): string[] {
  const byKey = new Map<string, string>()
  for (const directory of directories) {
    const key = projectDirectoryKey(directory)
    if (!byKey.has(key)) byKey.set(key, directory)
  }
  return [...byKey.values()]
}

export function workLedgerProjectDirectories(): string[] {
  return distinctProjectDirectories(workLedgerProjects().map((row) => row.directory)).sort((a, b) => a.localeCompare(b))
}

export function workLedgerProject(directory: string): WorkLedgerProjectRow | undefined {
  const key = projectDirectoryKey(directory)
  return [...currentRows().values()].find(
    (row): row is WorkLedgerProjectRow => row.kind === "project" && projectDirectoryKey(row.directory) === key,
  )
}

export function workLedgerSessionExecution(sessionID: string): WorkLedgerMissionRow | WorkLedgerChatRow | null {
  const id = sessionID.trim()
  if (!id) return null
  return (
    [...currentRows().values()].find(
      (row): row is WorkLedgerMissionRow | WorkLedgerChatRow =>
        (row.kind === "mission" || row.kind === "chat") && row.sessionID === id,
    ) ?? null
  )
}

export function workLedgerTaskExecution(taskID: string): WorkLedgerTaskRow | null {
  const id = taskID.trim()
  if (!id) return null
  return (currentRows().get(`task:${id}`) as WorkLedgerTaskRow | undefined) ?? null
}

export function workLedgerActiveItem(input: { taskID?: string; sessionID?: string }): WorkLedgerItemRow | null {
  if (input.taskID) return workLedgerTaskExecution(input.taskID)
  if (input.sessionID) return workLedgerSessionExecution(input.sessionID)
  return null
}

export function workLedgerDisambiguatedItemTitleParts(
  item: Pick<WorkLedgerItemRow, "kind" | "id" | "title">,
): DisambiguatedTitleParts {
  if (item.kind !== "task" && item.kind !== "mission") {
    return { base: item.title, full: item.title }
  }
  const peers: Array<{ id: string; title: string }> = []
  let seenSelf = false
  for (const row of currentRows().values()) {
    if (row.kind !== item.kind) continue
    if (row.id === item.id) seenSelf = true
    peers.push({ id: row.id, title: row.title })
  }
  if (!seenSelf) peers.push({ id: item.id, title: item.title })
  return buildDisambiguatedTitleParts(peers).get(item.id) ?? { base: item.title, full: item.title }
}

export function workLedgerDisambiguatedItemTitle(
  item: Pick<WorkLedgerItemRow, "kind" | "id" | "title">,
): string {
  return workLedgerDisambiguatedItemTitleParts(item).full
}

export function workLedgerPresentationStatus(row: WorkLedgerItemRow): WorkLedgerPresentationStatus {
  if (row.kind === "mission") {
    return row.interruptible || row.taskStats.running > 0 ? "active" : "inactive"
  }
  if (row.kind === "task") return row.activityStatus === "running" ? "active" : "inactive"
  if (row.status === "active") return "active"
  return "inactive"
}

export function workLedgerTaskCanStop(row: WorkLedgerTaskRow): boolean {
  return row.activityStatus === "running" || row.cancellationStatus === "cancelling"
}

export function workLedgerStopRevision(row: WorkLedgerItemRow): string | undefined {
  if (row.archived !== undefined || row.kind === "chat") return
  const active = row.kind === "mission"
    ? row.interruptible || row.taskStats.running > 0
    : workLedgerTaskCanStop(row)
  return active ? row.stopRevision : undefined
}

export function workLedgerArchiveLabel(row: WorkLedgerItemRow): string {
  if (row.kind === "mission") return t("mission.ledger.archive_title")
  if (row.kind === "chat") return t("coding_assistant.ledger.archive_title")
  return t(workLedgerTaskCanStop(row) ? "task.cancel_and_archive" : "task.archive_button_title")
}

export function workLedgerRenameLabel(row: WorkLedgerItemRow): string {
  if (row.kind === "mission") return t("work_ledger.action.rename_mission")
  if (row.kind === "chat") return t("work_ledger.action.rename_chat")
  return t("task.rename_button_title")
}

export type WorkLedgerOutcomeStatus = "completed" | "blocked"

export function workLedgerOutcomeStatus(row: WorkLedgerItemRow): WorkLedgerOutcomeStatus | null {
  if (row.kind === "mission") return row.outcome === "accepted" ? "completed" : row.outcome
  return null
}

export function workLedgerStatusVisible(status: WorkLedgerPresentationStatus | ""): boolean {
  return status !== ""
}

export function workLedgerPresentationLabel(row: WorkLedgerItemRow): string {
  const status = workLedgerPresentationStatus(row)
  return status === "active" ? t("task.status.running") : t("task.status.inactive")
}

export function retireWorkLedgerProjection(): void {
  setRuntimeProjection(undefined)
}

export type WorkLedgerListRefresh = { revision: number; addedDirectory?: string; sessionID?: string }

type WorkLedgerPageInput = {
  directory?: string
  search?: string
  limit?: number
  cursor?: WorkLedgerCursor | null
  signal?: AbortSignal
  authority?: ApiAuthority
}

function readWorkLedgerPage(path: "work-ledger" | "work-ledger/archive", input: WorkLedgerPageInput): Promise<unknown> {
  const params = new URLSearchParams()
  if (input.directory) params.set("directory", input.directory)
  const search = normalizeWorkLedgerSearch(input.search ?? "")
  if (search) params.set("search", search)
  if (typeof input.limit === "number") params.set("limit", String(input.limit))
  if (input.cursor) {
    params.set("cursorPinned", String(input.cursor.pinned))
    params.set("cursorUpdated", String(input.cursor.updated))
    params.set("cursorRowKey", input.cursor.rowKey)
  }
  const suffix = params.toString() ? `?${params.toString()}` : ""
  const { signal } = input
  return apiJson<unknown>(`${path}${suffix}`, { signal, authority: input.authority })
}

export async function loadWorkLedger(input: WorkLedgerPageInput = {}): Promise<WorkLedgerList> {
  return WorkLedgerListSchema.parse(await readWorkLedgerPage("work-ledger", input))
}

export class ArchiveCursorError extends Error {
  override readonly name = "ArchiveCursorError"
}

export function archiveCursorPrecedes(left: WorkLedgerCursor, right: WorkLedgerCursor): boolean {
  if (left.pinned !== right.pinned) return left.pinned
  if (left.updated !== right.updated) return left.updated > right.updated
  return left.rowKey > right.rowKey
}

export async function loadArchivedWorkLedger(input: WorkLedgerPageInput = {}): Promise<WorkLedgerArchiveList> {
  const page = WorkLedgerArchiveListSchema.parse(await readWorkLedgerPage("work-ledger/archive", input))
  if (input.cursor && page.nextCursor && !archiveCursorPrecedes(input.cursor, page.nextCursor))
    throw new ArchiveCursorError("Archive cursor did not advance")
  return page
}

type WorkLedgerSelectionTarget = {
  kind: "task" | "session"
  id: string
  directory: string
  authority: ApiAuthority
  signal?: AbortSignal
}

export async function loadWorkLedgerSelection(input: WorkLedgerSelectionTarget): Promise<WorkLedgerItemRow> {
  return WorkLedgerArchiveRowSchema.parse(await apiJson<unknown>(
    directoryScopedPath(`work-ledger/selection/${input.kind}/${encodeURIComponent(input.id)}`, input.directory),
    { authority: input.authority, signal: input.signal },
  ))
}

export async function refreshWorkLedgerSession(
  rows: readonly WorkLedgerRow[], sessionID: string, authority: ApiAuthority, signal: AbortSignal,
): Promise<WorkLedgerRow[] | undefined> {
  const owner = rows.find((row): row is WorkLedgerMissionRow | WorkLedgerChatRow =>
    (row.kind === "mission" || row.kind === "chat") && row.sessionID === sessionID)
  if (!owner) return
  let current: WorkLedgerItemRow
  try {
    current = await loadWorkLedgerSelection({ kind: "session", id: sessionID, directory: owner.directory, authority, signal })
  } catch (error) {
    // Deletion can race the activity event. Reconcile membership from the list.
    if (error instanceof ApiError && error.status === 404) return
    throw error
  }
  if (current.kind !== owner.kind || current.id !== owner.id || current.sessionID !== sessionID ||
    current.directory !== owner.directory || current.archived !== undefined || current.title !== owner.title) return
  return rows.map(row => row === owner ? current : row)
}

export class ArchiveDeletionTargetChangedError extends Error {
  override readonly name = "ArchiveDeletionTargetChangedError"

  constructor(cause?: unknown) {
    super("The original archive record is no longer available in the confirmed archive state.", { cause })
  }
}

export function archiveDeletionChanged(cause: unknown): boolean {
  return cause instanceof ArchiveDeletionTargetChangedError ||
    (cause instanceof ApiError && cause.status === 409 &&
      (cause.body as { name?: unknown } | null)?.name === "ArchiveTargetChangedError")
}

export async function requireCurrentArchiveDeletionTarget(
  row: WorkLedgerItemRow,
  { authority, signal }: { authority: ApiAuthority; signal?: AbortSignal },
): Promise<void> {
  const current = await loadWorkLedgerSelection({
    kind: row.kind === "task" ? "task" : "session",
    id: row.kind === "task" ? row.id : row.sessionID,
    directory: row.directory,
    authority,
    signal,
  }).catch((cause) => {
    if (cause instanceof ApiError && cause.status === 404) throw new ArchiveDeletionTargetChangedError(cause)
    throw cause
  })
  const sameOwner = current.kind === row.kind && current.id === row.id &&
    projectDirectoryKey(current.directory) === projectDirectoryKey(row.directory) &&
    (row.kind === "task" || (current.kind !== "task" && current.sessionID === row.sessionID)) &&
    (row.kind !== "mission" || (current.kind === "mission" && current.missionID === row.missionID)) &&
    (row.kind !== "chat" || (current.kind === "chat" && current.experience === row.experience))
  if (!sameOwner) throw new ArchiveDeletionTargetChangedError(
    new Error("The archive confirmation read returned a different Work Ledger identity."),
  )
  if (row.archived === undefined || current.archived !== row.archived) throw new ArchiveDeletionTargetChangedError()
}

export type WorkLedgerSelectionRead =
  | { kind: "current"; key: string; row: WorkLedgerItemRow }
  | { kind: "unavailable"; key: string; row: WorkLedgerItemRow | null; cause: unknown }

function isTemporarySelectionReadFailure(cause: unknown): boolean {
  if (cause instanceof ApiError) return cause.status >= 500 || cause.status === 408 || cause.status === 429
  return cause instanceof TypeError || (cause instanceof DOMException && cause.name === "TimeoutError")
}

export async function readWorkLedgerSelection(
  input: WorkLedgerSelectionTarget & { key: string },
  previous: WorkLedgerSelectionRead | undefined,
): Promise<WorkLedgerSelectionRead> {
  const { key } = input
  try {
    return { kind: "current", key, row: await loadWorkLedgerSelection(input) }
  } catch (cause) {
    const row = previous?.key === key && isTemporarySelectionReadFailure(cause) ? previous.row : null
    return { kind: "unavailable", key, row, cause }
  }
}

type WorkLedgerArchiveIdentity =
  | { kind: "task"; taskID: string }
  | { kind: "mission"; missionID: string; sessionID: string }

export async function verifyWorkLedgerArchiveState(
  input: WorkLedgerArchiveIdentity & { directory: string; authority: ApiAuthority; archived: boolean },
): Promise<void> {
  const row = await loadWorkLedgerSelection({
    kind: input.kind === "task" ? "task" : "session",
    id: input.kind === "task" ? input.taskID : input.sessionID,
    directory: input.directory,
    authority: input.authority,
  })
  const sameOwner = input.kind === "task"
    ? row.kind === "task" && row.id === input.taskID
    : row.kind === "mission" && row.missionID === input.missionID && row.sessionID === input.sessionID
  if (!sameOwner || projectDirectoryKey(row.directory) !== projectDirectoryKey(input.directory)) {
    throw new Error("The archive check returned a different Work Ledger identity.")
  }
  if ((row.archived !== undefined) !== input.archived) {
    throw new Error("The selected Work Ledger item has not reached the requested archive state.")
  }
}

export async function setWorkLedgerProjectPinned(input: { projectID: string; pinned: boolean; authority?: ApiAuthority }): Promise<void> {
  await apiJson(`work-ledger/project/${encodeURIComponent(input.projectID)}/pin`, {
    authority: input.authority,
    method: "PATCH",
    body: JSON.stringify({ pinned: input.pinned }),
    headers: { "Content-Type": "application/json" },
  })
}

export async function setWorkLedgerItemPinned(input: { row: WorkLedgerItemRow; pinned: boolean; authority?: ApiAuthority }): Promise<void> {
  const itemID = input.row.kind === "task" ? input.row.id : input.row.sessionID
  const path = directoryScopedPath(
    `work-ledger/item/${input.row.kind}/${encodeURIComponent(itemID)}/pin`,
    input.row.directory,
    "setWorkLedgerItemPinned",
  )
  await apiJson(path, {
    authority: input.authority,
    method: "PATCH",
    body: JSON.stringify({ pinned: input.pinned }),
    headers: { "Content-Type": "application/json" },
  })
}
