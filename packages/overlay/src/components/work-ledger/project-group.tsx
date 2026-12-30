import type { TooltipInputPriority } from "../ui/createTooltipInputPriority"
import { createMemo, Show } from "solid-js"
import {
  workLedgerPresentationStatus,
  type WorkLedgerItemRow,
  type WorkLedgerProjectRow,
} from "../../services/work-ledger"
import { isWorkLedgerRowUnread } from "../../services/work-ledger-unread"
import { activeProjectDirectory } from "../../services/project-directory"
import { t } from "../../utils/i18n"
import { isImplicitProjectDirectory, projectDirectoryKey, projectNameWithDirectoryHint } from "../../utils/project-directory"
import type { DisambiguatedTitleParts } from "../../utils/task-display-title"
import { ProgressiveList } from "../ui/ProgressiveList"
import { type createProjectLedgerGroupCollapseState, ProjectLedgerGroup } from "../ProjectLedgerGroup"
import {
  type WorkLedgerGroup,
  type RenderWorkLedgerTopLevelItemRow,
  type WorkLedgerProps,
  type WorkLedgerController,
  projectDisplayName,
  workLedgerGroupItemCount,
} from "./model"
import { type RowBindings, WorkLedgerRowView } from "./rows"

export function WorkLedgerProjectGroupView(props: {
  group: WorkLedgerGroup
  tooltipInput: TooltipInputPriority
  conversationOrdinal: (row: WorkLedgerItemRow) => number | undefined
  itemTitleParts?: (row: WorkLedgerItemRow) => DisambiguatedTitleParts | undefined
  dataUi?: string
  directoryHint?: string
  directoryHintFor?: (directory: string) => string | undefined
  directoryCollapse: ReturnType<typeof createProjectLedgerGroupCollapseState>
  selected: (row: WorkLedgerItemRow) => boolean
  onSelect: (row: WorkLedgerItemRow) => void
  rows: RowBindings
  focusExpandedRow: WorkLedgerController["focusExpandedRow"]
  onCreateChat: WorkLedgerProps["onCreateChat"]
  onOpenProjectDirectory: WorkLedgerProps["onOpenProjectDirectory"]
  onRenameProject: WorkLedgerProps["onRenameProject"]
  onPromoteProject: WorkLedgerProps["onPromoteProject"]
  onSetProjectPinned: (project: WorkLedgerProjectRow, pinned: boolean) => void | Promise<void>
  onDeleteProject: WorkLedgerProps["onDeleteProject"]
  onSelectProject: WorkLedgerProps["onSelectProject"]
  showProjectHeader?: boolean
  anonymousProjectHeader?: boolean
  revealItem?: RenderWorkLedgerTopLevelItemRow
  onRevealReady?: () => void
}) {
  const collapsed = () => props.directoryCollapse.isCollapsed(props.group.directory)
  const isActiveProject = () => {
    const active = activeProjectDirectory().trim()
    return Boolean(active && projectDirectoryKey(active) === projectDirectoryKey(props.group.directory))
  }
  const hasRunning = createMemo(() =>
    props.group.items.some(
      (row) =>
        workLedgerPresentationStatus(row) === "active" ||
        (row.kind === "mission" && row.tasks.some((task) => workLedgerPresentationStatus(task) === "active")),
    ),
  )
  const hasUnread = createMemo(() =>
    props.group.items.some(
      (row) =>
        isWorkLedgerRowUnread(row) ||
        (row.kind === "mission" && row.tasks.some((task) => isWorkLedgerRowUnread(task))),
    ),
  )
  const disclosureScope = () => {
    if (props.dataUi === "work-ledger-recents") return t("work_ledger.recents")
    if (props.showProjectHeader === false) return t("work_ledger.title_one_list")
    return projectNameWithDirectoryHint(projectDisplayName(props.group), props.directoryHint)
  }
  const renderRows = () => (
    <ProgressiveList
      items={props.group.items}
      initialVisibleCount={props.showProjectHeader === false ? 8 : 5}
      class="work-ledger-rows"
      disclosureScope={disclosureScope()}
      revealItem={props.revealItem}
      onRevealReady={props.onRevealReady}
      onExpansionFocus={props.focusExpandedRow}
    >
      {(row) => (
        <WorkLedgerRowView
          row={row}
          tooltipInput={props.tooltipInput}
          conversationOrdinal={props.conversationOrdinal(row)}
          itemTitleParts={props.itemTitleParts}
          selected={props.selected(row)}
          isSelected={props.selected}
          onSelect={props.onSelect}
          rows={props.rows}
          showProjectBadge={props.showProjectHeader === false}
          directoryHint={props.directoryHintFor?.(row.directory) ?? props.directoryHint}
        />
      )}
    </ProgressiveList>
  )
  return (
    <Show when={props.showProjectHeader !== false} fallback={<div class="work-ledger-one-list">{renderRows()}</div>}>
      <Show
        when={!isImplicitProjectDirectory(props.group.directory) || props.anonymousProjectHeader}
        fallback={
          <div class="work-ledger-implicit-project" data-project-directory={props.group.directory}>
            {renderRows()}
          </div>
        }
      >
        <ProjectLedgerGroup
          directory={props.group.directory}
          count={workLedgerGroupItemCount(props.group)}
          collapsed={collapsed()}
          active={isActiveProject()}
          hasRunning={hasRunning()}
          hasUnread={hasUnread()}
          onToggle={() => props.directoryCollapse.toggle(props.group.directory)}
          onSelectProject={props.onSelectProject}
          projectName={projectDisplayName(props.group)}
          directoryHint={props.directoryHint}
          tooltipInput={props.tooltipInput}
          onCreateChat={props.onCreateChat}
          onOpenProjectDirectory={props.onOpenProjectDirectory}
          onRenameProject={props.onRenameProject}
          onPromoteProject={isImplicitProjectDirectory(props.group.directory) ? props.onPromoteProject : undefined}
          pinned={props.group.project?.pinned}
          onPinnedChange={
            props.group.project ? (pinned) => props.onSetProjectPinned(props.group.project!, pinned) : undefined
          }
          onDeleteProject={props.onDeleteProject}
          dataUi={props.dataUi ?? "work-ledger-project-group"}
        >
          {renderRows()}
        </ProjectLedgerGroup>
      </Show>
    </Show>
  )
}
