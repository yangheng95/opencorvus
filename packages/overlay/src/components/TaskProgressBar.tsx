// Embedded Goals progress section owned by Environment Information.
// Reads the canonical TaskBoard goal projection and does not keep a local copy.

import { For, Show, createSignal } from "solid-js"
import { boardStore } from "../store/board"
import { formatNumber, t } from "../utils/i18n"
import { goalCompactLabelForBoardGoal } from "../utils/goal-label"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"

export interface TaskProgressBarProps {
  onOpenGoals: () => void
  onOpenGoal: (deliverySliceID: string) => void
}

export function TaskProgressBar(props: TaskProgressBarProps) {
  const goals = () => boardStore.board?.goals ?? []
  const [folded, setFolded] = createSignal(false)

  return (
    <Show when={goals().length > 0}>
      <section
        class="task-progress project-runtime-goals-category"
        aria-label={t("task_scope.goals")}
        data-ui="project-runtime-category-goals"
        data-folded={String(folded())}
      >
        <div class="task-progress__header">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="task-progress__heading"
            data-ui="project-runtime-tool-goals"
            onClick={props.onOpenGoals}
          >
            <span class="project-runtime-section-title oc-section-heading">{t("task_scope.goals")}</span>
          </Button>
          <span class="task-progress__summary">{formatNumber(goals().length)}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-ui="task-progress-fold"
            aria-expanded={!folded()}
            aria-controls="projectRuntimeGoalsPills"
            title={folded() ? t("progress.expand_card") : t("progress.collapse_card")}
            aria-label={folded() ? t("progress.expand_card") : t("progress.collapse_card")}
            onClick={() => setFolded((value) => !value)}
          >
            <Icon name={folded() ? "chevron" : "chevron-down"} size="compact" />
          </Button>
        </div>
        <div class="task-progress__body">
          <div
            id="projectRuntimeGoalsPills"
            class="task-progress__pills project-runtime-bounded-list"
            data-runtime-list="goals"
          >
            <For each={goals()}>
              {(goal) => {
                const label = () => goalCompactLabelForBoardGoal(goal, goal.orderIndex)
                const title = () => t("progress.goal.title", { label: label(), title: goal.goalTitle })
                return (
                  <Button
                    type="button"
                    variant="ghost"
                    size="mini"
                    tone="neutral"
                    data-ui="task-progress-pill"
                    data-delivery-slice-id={goal.deliverySliceID}
                    title={title()}
                    aria-label={title()}
                    onClick={() => props.onOpenGoal(goal.deliverySliceID)}
                  >
                    <span class="task-progress__pill-icon" aria-hidden="true">
                      <Icon name="goals" size="compact" />
                    </span>
                    <span class="task-progress__pill-id">{label()}</span>
                    <span class="task-progress__pill-title">{goal.goalTitle}</span>
                  </Button>
                )
              }}
            </For>
          </div>
        </div>
      </section>
    </Show>
  )
}
