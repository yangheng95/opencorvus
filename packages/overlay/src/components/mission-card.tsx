import { createMemo, createUniqueId, For, Show } from "solid-js"
import { buildDisambiguatedTitleParts, type DisambiguatedTitleParts } from "../utils/task-display-title"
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

export function MissionDraftButtons(props: {
  contextID: string
  focusKey?: (action: string) => string
  actionBusy: boolean
  dispatching: boolean
  onEdit: () => void
  onDispatch: () => void
}) {
  const editLabelID = createUniqueId()
  const startLabelID = createUniqueId()
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        tone="neutral"
        aria-labelledby={`${editLabelID} ${props.contextID}`}
        data-mission-focus={props.focusKey?.("edit")}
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
        data-mission-focus={props.focusKey?.("dispatch")}
        aria-labelledby={`${startLabelID} ${props.contextID}`}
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
    </>
  )
}

export function MissionBoardCard(props: {
  mission: MissionRecord
  displayTitle?: string
  displayTitleParts?: DisambiguatedTitleParts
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
  const focusKey = (action: string, taskID?: string) => JSON.stringify([props.mission.sessionID, action, taskID])
  const now = useNowTick()
  const openLabelID = createUniqueId()
  const titleID = createUniqueId()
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
  const taskTitlePartsMap = createMemo(() => buildDisambiguatedTitleParts(props.mission.tasks))
  const taskTitleParts = (task: MissionTask): DisambiguatedTitleParts =>
    taskTitlePartsMap().get(task.id) ?? { base: task.title || task.id, full: task.title || task.id }
  const taskPreview = createMemo(() => {
    const tasks = props.mission.tasks
    const terms = splitSearchTerms(props.searchQuery)
    if (terms.length === 0) return tasks.slice(0, MISSION_TASK_PREVIEW_LIMIT)
    const parentParts = [
      ...missionSearchParts(props.mission, props.project?.label),
      props.displayTitleParts?.full ?? props.displayTitle ?? props.mission.title,
    ]
    const childTerms = [...new Set(terms)].filter((term) => !matchesSearchParts(term, parentParts))
    if (childTerms.length === 0) return tasks.slice(0, MISSION_TASK_PREVIEW_LIMIT)
    return tasks
      .map((task, index) => {
        const parts = [task.id, task.title, taskTitleParts(task).full, task.description]
        const matchCount = childTerms.filter((term) => matchesSearchParts(term, parts)).length
        return { task, index, matchCount }
      })
      .sort((left, right) => right.matchCount - left.matchCount || left.index - right.index)
      .slice(0, MISSION_TASK_PREVIEW_LIMIT)
      .map(({ task }) => task)
  })
  const blockedOutcome = createMemo(() => {
    const outcome = props.mission.outcome
    return outcome?.kind === "blocked" ? outcome : undefined
  })
  const summaryLines = createMemo(() => missionCardSummaryLines(props.mission, props.searchQuery))
  const resolvedTitleParts = createMemo<DisambiguatedTitleParts>(() => {
    if (props.displayTitleParts) return props.displayTitleParts
    const full = props.displayTitle ?? props.mission.title
    if (full === props.mission.title) return { base: props.mission.title, full }
    const suffix = full.slice(props.mission.title.length).trim()
    return { base: props.mission.title, ...(suffix ? { suffix } : {}), full }
  })
  const resolvedTitle = createMemo(() => resolvedTitleParts().full)
  const displayTitleBase = createMemo(() =>
    missionCardDisplayTitle(resolvedTitleParts().base, props.siblingTitles ?? []),
  )
  const displayTitleSuffix = createMemo(() => resolvedTitleParts().suffix)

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
          data-mission-focus={focusKey("open")}
          id={openLabelID}
          ref={(element) => { openButton = element }}
          title={resolvedTitle()}
          aria-label={t("mission_board.open_mission", { title: resolvedTitle() })}
          aria-labelledby={props.project ? `${openLabelID}${projectLabelRefs()}` : undefined}
          aria-keyshortcuts={props.searchResult ? "ArrowUp ArrowDown PageUp PageDown Escape" : undefined}
          aria-disabled={props.actionBusy || undefined}
          aria-busy={props.deleting || undefined}
          onClick={() => {
            if (!props.actionBusy) props.onOpen()
          }}
        >
          <strong id={titleID} class="mission-board-card__title">
            <span class="mission-board-card__title-base">{displayTitleBase()}</span>
            <Show when={displayTitleSuffix()}>
              {(suffix) => (
                <>
                  {" "}
                  <span class="mission-board-card__title-suffix">{suffix()}</span>
                </>
              )}
            </Show>
          </strong>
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
                const parts = () => taskTitleParts(task)
                const displayTitle = () => parts().full
                const hasMeta = () =>
                  Boolean(
                    parts().suffix ||
                      task.latestTurnFailed ||
                      task.latestTurnStopped ||
                      task.activityStatus === "running",
                  )
                return (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  class="mission-board-card__task"
                  data-mission-focus={focusKey("task", task.id)}
                  data-has-meta={hasMeta() ? "true" : undefined}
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
                  <span class="mission-board-card__task-title">
                    <span class="mission-board-card__task-title-base">{parts().base}</span>
                    <Show when={parts().suffix}>
                      {(suffix) => (
                        <span class="mission-board-card__task-title-suffix mission-board-card__task-title-suffix--inline">
                          {" "}
                          {suffix()}
                        </span>
                      )}
                    </Show>
                  </span>
                  <span class="mission-board-card__task-meta">
                    <Show when={parts().suffix}>
                      {(suffix) => (
                        <span class="mission-board-card__task-title-suffix mission-board-card__task-title-suffix--meta">
                          {suffix()}
                        </span>
                      )}
                    </Show>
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
                data-mission-focus={focusKey("requirements")}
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
              <MissionDraftButtons
                contextID={titleID + projectLabelRefs()}
                focusKey={focusKey}
                actionBusy={props.actionBusy}
                dispatching={props.dispatching}
                onEdit={props.onEdit}
                onDispatch={props.onDispatch}
              />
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
