// ── Task-scope panel components ──
// Solid.js components for requirements, goals, and acceptance evidence.
// Data is read from boardStore (store/board.ts).

import { type JSX, createMemo, For, Match, Show, Switch } from "solid-js"
import { activeSessionID, activeTaskID, boardStore } from "../store/board"
import { retrySelectedTaskSelection, selectTask } from "../services/task"
import { workLedgerSessionExecution } from "../services/work-ledger"
import { localeTag, t } from "../utils/i18n"
import { restoreRightDockFocus } from "../utils/right-dock-focus"
import { verdictTone } from "../utils/verdict-tone"
import { GoalList } from "./GoalGroup"
import { RequirementsPanel } from "./RequirementsPanel"
import { SurfaceHeader } from "./ui/SurfaceHeader"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

// Pending-interaction rendering is delegated to the shared <InteractionCard>
// component, which is also used inline in the conversation timeline. The
// component owns its own busy / error state and dispatches replies through
// the per-id-mutex'd interaction-reply service — Board no longer needs to
// pipe callbacks down for this surface.

// ── Right Dock task scope panels ──
// Requirements and Goals are mounted as separate Right Dock
// panels. They share the boardStore projection; no panel owns its own copy of
// task-scope data.

type TaskScopePanelID = "requirements" | "goals"

interface TaskScopePanelShellProps {
  panelID: TaskScopePanelID
  badgeId?: string
  badgeText?: string
  badgeTone?: string
  badgeVariant?: "status" | "metric"
  children: JSX.Element
}

function selectedTaskScopeBoard() {
  const taskID = activeTaskID()
  const board = boardStore.board
  return taskID && board?.task?.id === taskID ? board : undefined
}

function TaskScopeReadFeedback(props: { panelID: TaskScopePanelID }) {
  const readFailure = () => {
    const failure = boardStore.taskSelectionError
    return failure?.taskID === activeTaskID() ? failure : undefined
  }
  const panelIcon = () => (props.panelID === "goals" ? "goals" : "spec")
  const panelTitle = () => t(props.panelID === "goals" ? "task_scope.goals" : "right_dock.tool.requirements")
  return (
    <Switch
      fallback={
        <div class="right-dock-panel-empty">
          <span class="right-dock-panel-empty__icon" aria-hidden="true">
            <Icon name={panelIcon()} size="medium" />
          </span>
          <strong>{panelTitle()}</strong>
          <p>{t("task_scope.unavailable")}</p>
        </div>
      }
    >
      <Match when={readFailure()}>
        {(failure) => (
          <div class="task-scope-panel__content">
            <Feedback
              tone="error"
              details={failure().details}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  disabled={boardStore.taskSwitching}
                  onClick={(event) => {
                    const button = event.currentTarget
                    const dock = button.closest<HTMLElement>("#rightDock")
                    if (dock && document.activeElement === button) restoreRightDockFocus(dock, button)
                    void retrySelectedTaskSelection().catch(() => undefined)
                  }}
                >
                  {t("common.retry")}
                </Button>
              }
            >
              {t("task_scope.load_failed")}
            </Feedback>
          </div>
        )}
      </Match>
      <Match when={boardStore.taskSwitching || boardStore.loading}>
        <div class="right-dock-panel-empty">
          <span class="right-dock-panel-empty__icon" aria-hidden="true">
            <Icon name="loading" size="medium" />
          </span>
          <strong>{panelTitle()}</strong>
          <p>{t("task_scope.loading")}</p>
        </div>
      </Match>
    </Switch>
  )
}

function activeMissionContext() {
  const source = boardStore.selectedSource
  if (source?.kind !== "session" || source.sessionKind !== "mission") return undefined
  const row = workLedgerSessionExecution(activeSessionID())
  if (row?.kind === "mission") return row
  return {
    title: "",
    tasks: [],
  }
}

function TaskScopePanelShell(props: TaskScopePanelShellProps) {
  const missionContext = createMemo(() => activeMissionContext())
  const badge = () => (
    <span
      id={props.badgeId}
      class="task-scope-panel__badge"
      data-tone={props.badgeTone || undefined}
      data-variant={props.badgeVariant || "status"}
    >
      {props.badgeText}
    </span>
  )

  return (
    <div class="task-scope-panel" data-task-scope-panel={props.panelID}>
      <Show when={activeTaskID() && props.badgeText}>
        <SurfaceHeader variant="panel" data-ui="task-scope-toolbar" title={badge()} />
      </Show>
      <div
        class="task-scope-panel__body right-dock-panel-body"
        data-right-dock-panel={props.panelID}
        data-active="true"
      >
        <div class="sections-stack task-scope-section-stack task-scope-panel__stack" data-ui="task-scope-section-stack">
          <Switch fallback={<TaskScopeReadFeedback panelID={props.panelID} />}>
            <Match when={!activeTaskID()}>
              <Show
                when={missionContext()}
                fallback={
                  <div class="right-dock-panel-empty">
                    <span class="right-dock-panel-empty__icon" aria-hidden="true">
                      <Icon name={props.panelID === "goals" ? "goals" : "spec"} size="medium" />
                    </span>
                    <strong>{t("task_scope.choose_task_title")}</strong>
                    <p>{t("task_scope.choose_task_body")}</p>
                    <p class="right-dock-panel-empty__hint">
                      {t("task_scope.continuous_goal_hint", { goalControl: t("continuous_goal.title") })}
                    </p>
                  </div>
                }
              >
                {(mission) => (
                  <div class="right-dock-panel-empty" data-ui="task-scope-mission-empty">
                    <span class="right-dock-panel-empty__icon" aria-hidden="true">
                      <Icon name={props.panelID === "goals" ? "goals" : "spec"} size="medium" />
                    </span>
                    <strong>{mission().title || t("task_scope.mission_no_tasks_title")}</strong>
                    <Show
                      when={mission().tasks.length > 0}
                      fallback={<p>{t("task_scope.mission_no_tasks_body")}</p>}
                    >
                      <p>{t("task_scope.mission_choose_child_body")}</p>
                      <div class="task-scope-mission-children" data-ui="task-scope-mission-children">
                        <For each={mission().tasks}>
                          {(task) => (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              tone="neutral"
                              data-ui="task-scope-mission-child"
                              onClick={() =>
                                void selectTask(task.id, {
                                  directory: task.directory,
                                  selectionEpoch: boardStore.selectEpoch,
                                })
                              }
                            >
                              {task.title || task.id}
                            </Button>
                          )}
                        </For>
                      </div>
                    </Show>
                    <p class="right-dock-panel-empty__hint">
                      {t("task_scope.continuous_goal_hint", { goalControl: t("continuous_goal.title") })}
                    </p>
                  </div>
                )}
              </Show>
            </Match>
            <Match when={selectedTaskScopeBoard()}>{props.children}</Match>
          </Switch>
        </div>
      </div>
    </div>
  )
}

function createTaskScopeProjection() {
  const board = selectedTaskScopeBoard

  const requirements = () => board()?.requirements
  const goals = () => board()?.goals || []

  return {
    requirements,
    goals,
  }
}

export function RequirementsBoardPanel() {
  const scope = createTaskScopeProjection()
  const badgeText = createMemo(() => {
    const rs = scope.requirements() ?? []
    if (rs.length > 0) {
      const passed = rs.filter((r) => r.acceptance?.accepted === true).length
      return `${passed.toLocaleString(localeTag())}/${rs.length.toLocaleString(localeTag())}`
    }
    return ""
  })
  const badgeTone = createMemo(() => {
    const rs = scope.requirements() ?? []
    if (rs.length === 0) return ""
    const passed = rs.filter((r) => r.acceptance?.accepted === true).length
    return verdictTone({ passed, failed: 0, total: rs.length })
  })

  return (
    <TaskScopePanelShell
      panelID="requirements"
      badgeId="requirementsBadge"
      badgeText={badgeText()}
      badgeTone={badgeTone()}
    >
      <div id="requirementsSection" class="task-scope-panel__content" data-task-scope-content="requirements">
        <RequirementsPanel requirements={scope.requirements()} />
      </div>
    </TaskScopePanelShell>
  )
}

export function GoalsBoardPanel() {
  const scope = createTaskScopeProjection()
  const badgeText = createMemo(() => {
    const goals = scope.goals()
    const passed = goals.filter((goal) => goal.acceptance.accepted).length
    return goals.length > 0 ? `${passed.toLocaleString(localeTag())}/${goals.length.toLocaleString(localeTag())}` : ""
  })
  const badgeTone = createMemo(() => {
    const goals = scope.goals()
    if (goals.length === 0) return ""
    const passed = goals.filter((goal) => goal.acceptance.accepted).length
    return verdictTone({ passed, failed: 0, total: goals.length })
  })

  return (
    <TaskScopePanelShell
      panelID="goals"
      badgeId="goalsBadge"
      badgeText={badgeText()}
      badgeTone={badgeTone()}
      badgeVariant="metric"
    >
      <div
        id="goalsSection"
        class="task-scope-panel__content task-scope-panel__content--goals"
        data-task-scope-content="goals"
      >
        <p class="task-scope-panel__description">
          {t("task_scope.goals_description", { goalControl: t("continuous_goal.title") })}
        </p>
        <Show
          when={scope.goals().length > 0}
          fallback={<p class="empty-hint empty-hint--card">{t("task_scope.goals_pending")}</p>}
        >
          <GoalList goals={scope.goals()} />
        </Show>
      </div>
    </TaskScopePanelShell>
  )
}
