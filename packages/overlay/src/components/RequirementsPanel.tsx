/**
 * RequirementsPanel — structured requirements list from Requirements Agent output.
 *
 * Structured requirements or a neutral empty projection.
 */
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import type { TaskBoard } from "../store/board"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import {
  formatRequirementContextForChat,
  requirementDisplayCode,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import { goalCompactLabelForBoardGoal } from "../utils/goal-label"
import { t, tc } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"
import { ProgressiveList } from "./ui/ProgressiveList"
import { Feedback } from "./ui/Feedback"

type Requirement = NonNullable<TaskBoard["requirements"]>[number]

function requirementTypeLabel(type: Requirement["type"]): string {
  return t(`task_scope.requirement_type.${type}`)
}

function RequirementItem(props: {
  requirement: Requirement
  originalIndex: number
  disambiguateSet: boolean
  slices: ReadonlyMap<string, string>
}) {
  const cardKey = () => `req:${props.requirement.id}`
  const expanded = () => cardExpanded(cardKey(), false)
  const code = () =>
    requirementDisplayCode(props.requirement.id, props.originalIndex, { disambiguateSet: props.disambiguateSet })
  const references = createMemo(() =>
    props.requirement.claimingDeliverySliceRevisionIDs.flatMap((id) => {
      const label = props.slices.get(id)
      return label ? [label] : []
    }),
  )
  const [summaryTruncated, setSummaryTruncated] = createSignal(false)
  let summaryEl: HTMLSpanElement | undefined

  const syncSummaryTruncation = () => {
    if (!summaryEl) return
    setSummaryTruncated(summaryEl.scrollWidth > summaryEl.clientWidth + 1)
  }

  onMount(() => {
    syncSummaryTruncation()
    if (!summaryEl || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(syncSummaryTruncation)
    observer.observe(summaryEl)
    onCleanup(() => observer.disconnect())
  })

  return (
    <Disclosure.Root
      class="req-item task-scope-disclosure-item"
      data-requirement-id={props.requirement.id}
      animated
      size="md"
      defaultOpen={expanded()}
      onOpenChange={(open) => {
        setCardExpanded(cardKey(), open)
        if (open) syncSummaryTruncation()
      }}
    >
      <Disclosure.Trigger
        class="task-scope-disclosure-trigger req-item-summary"
        data-ui="requirement-header"
        indicatorPosition="end"
      >
        <span class="req-index" title={props.requirement.id}>
          {code()}
        </span>
        <span ref={summaryEl} class="req-summary">
          {props.requirement.description}
        </span>
      </Disclosure.Trigger>
      <Disclosure.Content class="task-scope-disclosure-content req-item-content">
        <div class="task-scope-disclosure-content-inner req-item-body">
          <Show when={summaryTruncated()}>
            <div class="req-desc">{props.requirement.description}</div>
          </Show>
          <div>
            <div class="gwg-field-label oc-section-heading">{t("goal.field.acceptance")}</div>
            <div class="gwg-field-text gwg-criteria">{props.requirement.acceptanceCriteria}</div>
          </div>
          <div>
            <div class="gwg-field-label oc-section-heading">{t("task_scope.non_goals")}</div>
            <div class="gwg-field-text gwg-criteria">{props.requirement.nonGoals}</div>
          </div>
          <Show when={references().length}>
            <div>
              <div class="gwg-field-label oc-section-heading">{tc("task_scope.requirement_slices", references().length)}</div>
              <div class="gwg-field-text gwg-criteria">{references().join("\n")}</div>
            </div>
          </Show>
          <div class="req-item-meta">
            <span class={`req-type req-type--${props.requirement.type}`}>
              {requirementTypeLabel(props.requirement.type)}
            </span>
            <Show when={props.requirement.priority === "advisory"}>
              <span class="req-priority">{t("task_scope.requirement_priority.advisory")}</span>
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              class="task-scope-quote-btn"
              data-ui="requirement-quote-chat"
              title={t("explorer.reference_in_chat")}
              onClick={() => {
                const formatted = formatRequirementContextForChat({
                  index: props.originalIndex,
                  requirement: props.requirement,
                  slices: references(),
                  disambiguateSet: props.disambiguateSet,
                })
                if (formatted) sendContextToChat(formatted)
              }}
            >
              <Icon name="quotation" size="compact" />
              <span>{t("task_scope.quote_in_chat")}</span>
            </Button>
          </div>
        </div>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}

export function RequirementsPanel(props: { requirements: Requirement[]; goals: TaskBoard["goals"] }) {
  const slices = createMemo(() =>
    new Map(props.goals.map((goal) => [
      goal.deliverySliceRevisionID,
      `${goalCompactLabelForBoardGoal(goal, goal.orderIndex)} ${goal.goalTitle}`,
    ])),
  )
  const disambiguateSet = createMemo(() => {
    const sets = new Set<string>()
    for (const item of props.requirements) {
      const sep = item.id.lastIndexOf(":")
      if (sep > 0) sets.add(item.id.slice(0, sep))
    }
    return sets.size > 1
  })
  return (
    <Show
      when={props.requirements.length > 0}
      fallback={
        <Feedback tone="neutral" title={t("task_scope.requirements_empty")}>
          {t("task_scope.requirements_empty_hint")}
        </Feedback>
      }
    >
      <ProgressiveList
        items={props.requirements}
        class="task-scope-disclosure-list"
        dataUi="requirements-progressive-list"
      >
        {(requirement, index) => (
          <RequirementItem
            requirement={requirement}
            slices={slices()}
            originalIndex={index() + 1}
            disambiguateSet={disambiguateSet()}
          />
        )}
      </ProgressiveList>
    </Show>
  )
}
