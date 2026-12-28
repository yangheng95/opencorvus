import { createMemo, createUniqueId, For, Show } from "solid-js"
import { missionTaskCounts, type MissionRecord, type MissionTask } from "../services/mission-board"
import { missionSearchParts } from "../services/mission"
import { workLedgerProject } from "../services/work-ledger"
import { projectLedgerDisplayName } from "../utils/project-directory"
import { detailStamp, relativeTime } from "../utils/time"
import { localeTag, t } from "../utils/i18n"
import { taskActivityStatusLabel } from "../utils/status-labels"
import { Badge, type BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { missionCardDisplayTitle, missionCardSummaryLines } from "./mission-card-summary"
import { ContextMenu } from "./ui/ContextMenu"
import { Icon } from "./ui/Icon"
import { matchesSearchParts, splitSearchTerms } from "../services/text-search"
import { useNowTick } from "../services/clock"
import { Disclosure } from "./ui/Disclosure"
import type { ApiAuthority } from "../services/api"

const MISSION_TASK_PREVIEW_LIMIT = 3

export type { MissionTask }
export type MissionOpenTarget = Pick<MissionRecord, "sessionID" | "directory" | "productPillar">
export type SavedDraftReceipt = MissionOpenTarget & { title: string; authority: ApiAuthority }
export type ProjectOption = { value: string; label: string; parent?: string; distinctPath?: boolean }

function taskStatusTone(status: MissionTask["activityStatus"]): BadgeTone {
  return status === "running" ? "accent" : "muted"
}

export function missionDirectoryLabel(directory: string): string {
  return projectLedgerDisplayName({
    directory,
    customName: workLedgerProject(directory)?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
}

export { missionSearchParts }

export function MissionBoardCard(props: {
  mission: MissionRecord
  project: ProjectOption | undefined
  siblingTitles?: readonly string[]
  searchQuery: string
  searchResult: boolean
  dispatching: boolean
  deleting: boolean
  actionBusy: boolean
  onOpen: () => void
  onOpenTask: (task: MissionTask) => void
  onDispatch: () => void
  onEdit: () => void
  onDelete: (opener: HTMLButtonElement | undefined) => void
}) {
  let openButton: HTMLButtonElement | undefined
  const now = useNowTick()
  const openLabelID = createUniqueId()
  const titleID = createUniqueId()
  const editLabelID = createUniqueId()
  const startLabelID = createUniqueId()
  const projectNameID = createUniqueId()
  const projectParentID = createUniqueId()
  const projectLabelRefs = () => {
    const project = props.project
    if (!project) return ""
    return project.distinctPath ? ` ${projectNameID} ${projectParentID}` : ` ${projectNameID}`
  }
  const taskCounts = createMemo(() => missionTaskCounts(props.mission.tasks))
  const hasFailedTurn = createMemo(() =>
    Boolean(props.mission.latestTurnFailed) || taskCounts().failedTaskCount > 0,
  )
  const hasStoppedTurn = createMemo(() =>
    !hasFailedTurn() &&
    (Boolean(props.mission.latestTurnStopped) ||
      props.mission.tasks.some((task) => task.latestTurnStopped === true)),
  )
  const taskProgressLabel = createMemo(() =>
    t(props.mission.tasks.length === 1 ? "mission_board.task_progress_one" : "mission_board.task_progress", {
      inactive: taskCounts().completedIdleCount.toLocaleString(localeTag()),
      total: props.mission.tasks.length.toLocaleString(localeTag()),
    }),
  )
  const remainingTasks = createMemo(() => Math.max(0, props.mission.tasks.length - MISSION_TASK_PREVIEW_LIMIT))
  const taskPreview = createMemo(() => {
    const tasks = props.mission.tasks
    const terms = splitSearchTerms(props.searchQuery)
    if (terms.length === 0) return tasks.slice(0, MISSION_TASK_PREVIEW_LIMIT)
    const parentParts = missionSearchParts(props.mission, props.project?.label)
    const childTerms = [...new Set(terms)].filter((term) => !matchesSearchParts(term, parentParts))
    if (childTerms.length === 0) return tasks.slice(0, MISSION_TASK_PREVIEW_LIMIT)
    return tasks
      .map((task, index) => {
        const parts = [task.title, task.description]
        const matchCount = childTerms.filter((term) => matchesSearchParts(term, parts)).length
        return { task, index, matchCount }
      })
      .sort((left, right) => right.matchCount - left.matchCount || left.index - right.index)
      .slice(0, MISSION_TASK_PREVIEW_LIMIT)
      .map(({ task }) => task)
  })
  const duplicateTaskTitles = createMemo(() => {
    const counts = new Map<string, number>()
    for (const task of props.mission.tasks) {
      const key = task.title.trim()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return new Set(
      Array.from(counts.entries())
        .filter(([, count]) => count > 1)
        .map(([key]) => key),
    )
  })
  const taskDisplayTitle = (task: MissionTask) => {
    const key = task.title.trim()
    if (!duplicateTaskTitles().has(key)) return task.title
    const siblings = props.mission.tasks.filter((candidate) => candidate.title.trim() === key)
    const short4 = task.id.slice(-4)
    const suffix = siblings.filter((candidate) => candidate.id.slice(-4) === short4).length > 1
      ? task.id.slice(-8)
      : short4
    return `${task.title} (#${suffix})`
  }
  const blockedOutcome = createMemo(() => {
    const outcome = props.mission.outcome
    return outcome?.kind === "blocked" ? outcome : undefined
  })
  const summaryLines = createMemo(() => missionCardSummaryLines(props.mission, props.searchQuery))
  const displayTitle = createMemo(() =>
    missionCardDisplayTitle(props.mission.title, props.siblingTitles ?? []),
  )

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger
        as="article"
        class="mission-board-card"
        data-ui="mission-board-card"
        data-app-context-menu-trigger="true"
        data-lane={props.mission.boardLane}
        data-deleting={props.deleting ? "true" : undefined}
      >
        <Button
          type="button"
          variant="ghost"
          size="md"
          tone="neutral"
          class="mission-board-card__open"
          data-ui="mission-board-card-open"
          id={openLabelID}
          ref={(element) => { openButton = element }}
          title={props.mission.title}
          aria-label={t("mission_board.open_mission", { title: props.mission.title })}
          aria-labelledby={props.project ? `${openLabelID}${projectLabelRefs()}` : undefined}
          aria-keyshortcuts={props.searchResult ? "ArrowUp ArrowDown PageUp PageDown Escape" : undefined}
          aria-disabled={props.actionBusy || undefined}
          aria-busy={props.deleting || undefined}
          onClick={() => {
            if (!props.actionBusy) props.onOpen()
          }}
        >
          <strong id={titleID} class="mission-board-card__title">{displayTitle()}</strong>
          <span class="mission-board-card__project" title={props.mission.directory}>
            <Icon name="folder" size="compact" />
            <span id={projectNameID}>{props.project?.label}</span>
          </span>
          <Show when={props.project?.parent}>
            {(parent) => (
              <span id={projectParentID} class="mission-board-card__project-parent" title={props.mission.directory}>
                {parent()}
              </span>
            )}
          </Show>
          <Show when={summaryLines().primary}>
            {(summary) => <span class="mission-board-card__summary">{summary()}</span>}
          </Show>
          <Show when={summaryLines().matchedRequest}>
            {(requestText) => (
              <span class="mission-board-card__summary" data-ui="mission-board-card-matched-request">
                {requestText()}
              </span>
            )}
          </Show>
          <span class="mission-board-card__identity">
            <time datetime={new Date(props.mission.updated).toISOString()} title={detailStamp(props.mission.updated)}>
              {relativeTime(props.mission.updated, now())}
            </time>
          </span>
          <Show when={props.mission.tasks.length > 0}>
            <span class="mission-board-card__progress-copy">{taskProgressLabel()}</span>
            <progress
              class="mission-board-card__progress"
              max={props.mission.tasks.length}
              value={taskCounts().completedIdleCount}
              aria-label={taskProgressLabel()}
            />
            <Show when={taskCounts().running > 0}>
              <span class="mission-board-card__task-counts">
                <Badge size="sm" tone={taskStatusTone("running")}>
                  {t("mission_board.task_count.running", {
                    count: taskCounts().running.toLocaleString(localeTag()),
                  })}
                </Badge>
              </span>
            </Show>
          </Show>
          <Show when={props.mission.boardLane !== "running" && !taskCounts().running && hasFailedTurn()}>
            <Badge class="mission-board-card__attention" size="sm" tone="danger">{t("permissions.event.execution_failed")}</Badge>
          </Show>
          <Show when={props.mission.boardLane !== "running" && !taskCounts().running && hasStoppedTurn()}>
            <Badge class="mission-board-card__attention" size="sm" tone="warn">{t("card.cancelled_reason_title")}</Badge>
          </Show>
          <Show when={props.mission.pendingInteractions > 0}>
            <Badge class="mission-board-card__attention" size="sm" tone="warn">
              <Icon name="interaction-question" size="compact" />
              {t("mission_board.pending_interactions", {
                count: props.mission.pendingInteractions.toLocaleString(localeTag()),
              })}
            </Badge>
          </Show>
        </Button>
        <Show when={props.mission.tasks.length > 0}>
          <div class="mission-board-card__tasks" role="group" aria-label={t("mission_board.child_tasks")}>
            <span class="mission-board-card__tasks-label">{t("mission_board.child_tasks")}</span>
            <For each={taskPreview()}>
              {(task) => {
                const displayTitle = () => taskDisplayTitle(task)
                return (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  class="mission-board-card__task"
                  title={displayTitle()}
                  aria-label={t("mission_board.open_task", {
                    title: displayTitle(),
                    status: task.latestTurnFailed
                      ? t("permissions.event.execution_failed")
                      : task.latestTurnStopped
                        ? t("card.cancelled_reason_title")
                        : taskActivityStatusLabel(task.activityStatus),
                  })}
                  aria-disabled={props.actionBusy || undefined}
                  onClick={() => {
                    if (!props.actionBusy) props.onOpenTask(task)
                  }}
                >
                  <span class="mission-board-card__task-title">{displayTitle()}</span>
                  <span class="mission-board-card__task-meta">
                    <Show when={task.latestTurnFailed}>
                      <Badge size="sm" tone="danger">{t("permissions.event.execution_failed")}</Badge>
                    </Show>
                    <Show when={!task.latestTurnFailed && task.latestTurnStopped}>
                      <Badge size="sm" tone="warn">{t("card.cancelled_reason_title")}</Badge>
                    </Show>
                    <Show when={task.activityStatus === "running"}>
                      <Badge size="sm" tone={taskStatusTone(task.activityStatus)}>
                        {taskActivityStatusLabel(task.activityStatus)}
                      </Badge>
                    </Show>
                    <Icon name="chevron" size="compact" />
                  </span>
                </Button>
                )
              }}
            </For>
            <Show when={remainingTasks() > 0}>
              <Badge size="sm" tone="muted">
                {t("mission_board.more_tasks", { count: remainingTasks().toLocaleString(localeTag()) })}
              </Badge>
            </Show>
          </div>
        </Show>
        <Show when={blockedOutcome()}>
          {(outcome) => (
            <Disclosure.Root class="mission-board-card__blockers">
              <Disclosure.Trigger
                indicatorPosition="end"
                aria-label={t("mission_board.unmet_requirements_for", {
                  title: props.mission.title,
                  count: outcome().unresolvedCriteria.length.toLocaleString(localeTag()),
                })}
              >
                <span>
                  {t("mission_board.unmet_requirements", {
                    status: t("mission.outcome.blocked"),
                    count: outcome().unresolvedCriteria.length.toLocaleString(localeTag()),
                  })}
                </span>
              </Disclosure.Trigger>
              <Disclosure.Content>
                <ul>
                  <For each={outcome().unresolvedCriteria}>{(criterion) => <li>{criterion}</li>}</For>
                </ul>
              </Disclosure.Content>
            </Disclosure.Root>
          )}
        </Show>
        <Show when={props.mission.pendingPrompt}>
          <div class="mission-board-card__actions">
            <Badge size="sm" tone="muted">
              {t("mission_board.create.manual_draft")}
            </Badge>
            <div class="mission-board-card__draft-controls">
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-labelledby={`${editLabelID} ${titleID}${projectLabelRefs()}`}
                aria-disabled={props.actionBusy || undefined}
                onClick={() => {
                  if (!props.actionBusy) props.onEdit()
                }}
              >
                <Icon name="edit" size="compact" />
                <span id={editLabelID}>{t("mission_board.edit.action")}</span>
              </Button>
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="accent"
                data-ui="mission-board-dispatch"
                aria-labelledby={`${startLabelID} ${titleID}${projectLabelRefs()}`}
                aria-disabled={props.actionBusy || undefined}
                aria-busy={props.dispatching || undefined}
                onClick={() => {
                  if (!props.actionBusy) props.onDispatch()
                }}
              >
                <Icon name={props.dispatching ? "loading" : "send"} size="compact" />
                <span id={startLabelID}>
                  {props.dispatching ? t("mission_board.create.dispatching") : t("mission_board.create.dispatch")}
                </span>
              </Button>
            </div>
          </div>
        </Show>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="mission-board-card-menu" data-ui="mission-board-card-menu">
          <ContextMenu.Item
            class="mission-board-card-menu__delete"
            data-ui="mission-board-card-delete"
            disabled={props.actionBusy}
          onSelect={() => props.onDelete(openButton)}
          >
            <Icon name={props.deleting ? "loading" : "delete"} size="compact" />
            <span>{props.deleting ? t("mission_board.delete.deleting") : t("mission_board.delete.action")}</span>
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
