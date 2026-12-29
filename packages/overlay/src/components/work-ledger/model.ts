import type { Accessor } from "solid-js"
import type { WorkLedgerOrganization, WorkLedgerSort } from "@opencorvus-ai/transport-protocol"
import {
  workLedgerTaskCanStop,
  type WorkLedgerChatRow,
  type ConversationStopTarget,
  type WorkLedgerItemRow,
  type WorkLedgerMissionRow,
  type WorkLedgerMissionTaskRow,
  type WorkLedgerProjectRow,
  type WorkLedgerRow,
  type WorkLedgerTaskRow,
} from "../../services/work-ledger"
import type { AppDialogOpenOptions } from "../../services/app-dialog"
import type { MissionBoardCounts, MissionBoardLane } from "../../services/mission"
import { t } from "../../utils/i18n"
import {
  conversationExperienceDescription,
  conversationExperienceIcon,
  conversationExperienceLabel,
} from "../../services/conversation-experience"
import { projectLedgerDisplayName } from "../../utils/project-directory"
import type { DisambiguatedTitleParts } from "../../utils/task-display-title"
import type { IconName } from "../ui/Icon"
import type { SessionForkIsolation } from "../../services/session-fork"
import type { createProjectLedgerGroupCollapseState, ProjectLedgerGroupProps } from "../ProjectLedgerGroup"

export type WorkLedgerGroup = {
  renderKey: string
  directory: string
  latest: number
  project?: RenderWorkLedgerProjectRow
  items: RenderWorkLedgerTopLevelItemRow[]
}

type RenderKey = { renderKey: string }
type RenderWorkLedgerProjectRow = WorkLedgerProjectRow & RenderKey
type RenderWorkLedgerTaskRow = WorkLedgerTaskRow & RenderKey
type RenderWorkLedgerMissionTaskRow = WorkLedgerMissionTaskRow & RenderKey
type RenderWorkLedgerMissionRow = Omit<WorkLedgerMissionRow, "tasks"> &
  RenderKey & {
    tasks: RenderWorkLedgerMissionTaskRow[]
  }
type RenderWorkLedgerChatRow = WorkLedgerChatRow & RenderKey
export type RenderWorkLedgerTopLevelItemRow = RenderWorkLedgerMissionRow | RenderWorkLedgerTaskRow | RenderWorkLedgerChatRow
type RenderWorkLedgerRow = RenderWorkLedgerProjectRow | RenderWorkLedgerTopLevelItemRow

export interface WorkLedgerProps {
  onOpenConversations: () => void
  primarySurface: "conversation" | "mission-board" | "space"
  selectedTaskID?: string
  selectedSessionID?: string
  refreshToken?: number
  missionBoardRefreshToken: number
  onOpenMissionBoard: () => void | Promise<void>
  onOpenArtifactSpace: () => void | Promise<void>
  onSelectMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onSelectTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onSelectChat: (row: WorkLedgerChatRow) => void | Promise<void>
  onAbortMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onDownloadMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onRenameMission: (row: WorkLedgerMissionRow, presentation?: WorkLedgerRenamePresentation) => void | Promise<void>
  onArchiveMission: (
    row: WorkLedgerMissionRow,
    displayTitle?: string,
    returnFocusTarget?: () => HTMLElement | null,
  ) => boolean | void | Promise<boolean | void>
  onCancelTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onDownloadTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onRenameTask: (row: WorkLedgerTaskRow, presentation?: WorkLedgerRenamePresentation) => void | Promise<void>
  onArchiveTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onCreateGlobalChat: () => void | Promise<void>
  onCreateChat: (directory: string) => void | Promise<void>
  onOpenProjectDirectory?: (directory: string) => void | Promise<void>
  onRenameProject: NonNullable<ProjectLedgerGroupProps["onRenameProject"]>
  onPromoteProject: NonNullable<ProjectLedgerGroupProps["onPromoteProject"]>
  onStartMulticaImport: (directory: string) => void | Promise<void>
  onDeleteProject: NonNullable<ProjectLedgerGroupProps["onDeleteProject"]>
  onSelectProject: (directory: string) => void | Promise<void>
  onStopChat: (target: ConversationStopTarget) => void | Promise<void>
  onForkChat?: (row: WorkLedgerChatRow, isolation: SessionForkIsolation) => void | Promise<void>
  onRenameChat: (row: WorkLedgerChatRow, presentation?: WorkLedgerRenamePresentation) => void | Promise<void>
  onArchiveChat: (row: WorkLedgerChatRow) => void | Promise<void>
}

export type WorkLedgerRenamePresentation = Pick<AppDialogOpenOptions, "openingGuard" | "returnFocusTarget">

export interface WorkLedgerController {
  refs: {
    projectsScrollRef?: HTMLDivElement
    projectsHeading?: HTMLDivElement
    listRetryButton?: HTMLButtonElement
  }
  missionCounts: Accessor<MissionBoardCounts>
  busyMissionLanes: Accessor<MissionBoardLane[]>
  oneListGroups: WorkLedgerGroup[]
  loading: Accessor<boolean>
  error: Accessor<string>
  directoryCollapse: ReturnType<typeof createProjectLedgerGroupCollapseState>
  reload: () => Promise<void>
  pinnedProjects: Accessor<WorkLedgerGroup[]>
  unpinnedGroups: Accessor<WorkLedgerGroup[]>
  directoryHints: Accessor<ReadonlyMap<string, string>>
  recentGroup: Accessor<WorkLedgerGroup>
  conversationOrdinals: Accessor<ReadonlyMap<string, number>>
  itemDisplayTitleParts: Accessor<ReadonlyMap<string, DisambiguatedTitleParts>>
  selected: (row: WorkLedgerItemRow) => boolean
  canLocate: Accessor<boolean>
  finishLocate: () => void
  focusFirstExpandedProject: (group: WorkLedgerGroup) => void
  focusExpandedRow: (row: WorkLedgerItemRow, list: HTMLElement) => void
  locateCurrentWork: (origin: HTMLButtonElement) => void
  revealGroup: Accessor<WorkLedgerGroup | undefined>
  revealRow: (group: WorkLedgerGroup) => RenderWorkLedgerTopLevelItemRow | undefined
  selectRow: (row: WorkLedgerItemRow) => void
  createRowActions: (row: Accessor<WorkLedgerItemRow>, getMainButton: () => HTMLElement | undefined, closeMenu: () => void) => {
    busy: Accessor<boolean>
    canStop: Accessor<boolean>
    canFork: Accessor<boolean>
    stop: () => Promise<void>
    rename: () => Promise<void>
    download: () => Promise<void>
    fork: (isolation: SessionForkIsolation) => Promise<void>
    togglePin: () => Promise<void>
    archive: () => Promise<void>
  }
  startMulticaImportInCurrentDirectory: () => void
  startGlobalChat: () => void
  prepareStartFromScratch: () => void
  finishCreateMenuClose: () => void
  updateProjectPinned: (project: WorkLedgerProjectRow, pinned: boolean) => Promise<void>
  updateWorkLedgerOrganization: (next: WorkLedgerOrganization) => Promise<void>
  updateWorkLedgerSort: (next: WorkLedgerSort) => Promise<void>
}

export function ledgerRowKey(row: Pick<WorkLedgerRow, "kind" | "id">): string {
  return `${row.kind}:${row.id}`
}

function renderWorkLedgerRow(row: WorkLedgerRow): RenderWorkLedgerRow {
  const renderKey = ledgerRowKey(row)
  if (row.kind !== "mission") return { ...row, renderKey } as RenderWorkLedgerRow
  return {
    ...row,
    renderKey,
    tasks: row.tasks.map((task) => ({ ...task, renderKey: ledgerRowKey(task) })),
  }
}

export function rowTitle(row: WorkLedgerItemRow): string {
  return row.title || row.id
}

function rowDirectory(row: WorkLedgerRow): string {
  if (row.kind === "chat" && row.projectDirectory) return row.projectDirectory
  return row.directory || ""
}

export function projectDisplayName(group: { directory: string; project?: Pick<WorkLedgerProjectRow, "title"> }): string {
  return projectLedgerDisplayName({
    directory: group.directory,
    customName: group.project?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
}

export function workLedgerGroupItemCount(group: WorkLedgerGroup): number {
  return group.items.reduce((count, row) => count + 1 + (row.kind === "mission" ? row.tasks.length : 0), 0)
}

const WORK_LEDGER_PRIORITY_ORDER: Record<WorkLedgerTaskRow["priority"], number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
}

function ledgerItemPriority(row: RenderWorkLedgerTopLevelItemRow): number {
  if (row.kind === "chat") return WORK_LEDGER_PRIORITY_ORDER.normal
  if (row.kind === "task") return WORK_LEDGER_PRIORITY_ORDER[row.priority]
  if (row.tasks.length === 0) return WORK_LEDGER_PRIORITY_ORDER.normal
  return row.tasks.reduce(
    (priority, task) => Math.min(priority, WORK_LEDGER_PRIORITY_ORDER[task.priority]),
    WORK_LEDGER_PRIORITY_ORDER.low,
  )
}

function compareLedgerItems(
  a: RenderWorkLedgerTopLevelItemRow,
  b: RenderWorkLedgerTopLevelItemRow,
  sort: WorkLedgerSort,
): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (sort === "priority") {
    const priority = ledgerItemPriority(a) - ledgerItemPriority(b)
    if (priority !== 0) return priority
  }
  if (sort === "manual") {
    return a.created - b.created || ledgerRowKey(a).localeCompare(ledgerRowKey(b))
  }
  return b.updated - a.updated || ledgerRowKey(b).localeCompare(ledgerRowKey(a))
}

function groupPriority(group: WorkLedgerGroup): number {
  return group.items.reduce(
    (priority, row) => Math.min(priority, ledgerItemPriority(row)),
    WORK_LEDGER_PRIORITY_ORDER.low,
  )
}

function compareLedgerGroups(a: WorkLedgerGroup, b: WorkLedgerGroup, sort: WorkLedgerSort): number {
  const aPinned = a.project?.pinned === true
  const bPinned = b.project?.pinned === true
  if (aPinned !== bPinned) return aPinned ? -1 : 1
  if (sort === "priority") {
    const priority = groupPriority(a) - groupPriority(b)
    if (priority !== 0) return priority
  }
  if (sort === "manual") {
    const aCreated = a.project?.created ?? Math.min(...a.items.map((row) => row.created), Number.MAX_SAFE_INTEGER)
    const bCreated = b.project?.created ?? Math.min(...b.items.map((row) => row.created), Number.MAX_SAFE_INTEGER)
    return aCreated - bCreated || a.directory.localeCompare(b.directory)
  }
  return b.latest - a.latest || a.directory.localeCompare(b.directory)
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

export function kindDescription(row: WorkLedgerItemRow): string {
  if (row.kind === "mission") return t("work_ledger.kind_description.mission")
  if (row.kind === "chat") return conversationExperienceDescription(row.experience)
  return t("work_ledger.kind_description.task")
}

export function pendingInteractionCount(row: WorkLedgerItemRow): number {
  return row.kind === "chat" ? 0 : row.pendingInteractions
}

export function taskCancellationPending(row: WorkLedgerTaskRow): boolean {
  return row.cancellationStatus === "cancelling"
}

export function missionHasVisibleStoppableTask(row: WorkLedgerMissionRow): boolean {
  return row.tasks.some(workLedgerTaskCanStop)
}

export const isPinnedProjectGroup = (group: WorkLedgerGroup) => !!group.project?.pinned

export function groupLedgerRows(loadedRows: WorkLedgerRow[], sort: WorkLedgerSort) {
  const grouped = new Map<string, WorkLedgerGroup>()
  for (const sourceRow of loadedRows) {
    const row = renderWorkLedgerRow(sourceRow)
    const directory = rowDirectory(row)
    const group = grouped.get(directory) ?? {
      renderKey: `project:${directory}`,
      directory,
      latest: 0,
      items: [],
    }
    if (row.kind === "project") {
      group.project = row
    } else {
      group.items.push(row)
    }
    if (row.updated > group.latest) group.latest = row.updated
    grouped.set(directory, group)
  }
  const nextGroups = [...grouped.values()]
    .map((group) => ({
      ...group,
      items: [...group.items].sort((a, b) => compareLedgerItems(a, b, sort)),
    }))
    .sort((a, b) => compareLedgerGroups(a, b, sort))
  const oneListItems = nextGroups
    .filter((group) => !isPinnedProjectGroup(group))
    .flatMap((group) => group.items)
    .sort((a, b) => compareLedgerItems(a, b, sort))
  const oneListGroups: WorkLedgerGroup[] = oneListItems.length
    ? [{
        renderKey: "one-list",
        directory: "",
        latest: oneListItems.reduce((latest, row) => Math.max(latest, row.updated), 0),
        items: oneListItems,
      }]
    : []
  return { nextGroups, oneListGroups }
}
