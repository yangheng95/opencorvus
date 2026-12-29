/**
 * RequirementsPanel — structured requirements list from Requirements Agent output.
 *
 * Structured requirements or a neutral empty projection.
 */
import { createMemo, Show } from "solid-js"
import type { TaskBoard } from "../store/board"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import {
  formatRequirementContextForChat,
  requirementDisplayCode,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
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

function RequirementItem(props: { requirement: Requirement; originalIndex: number; disambiguateSet: boolean }) {
  const cardKey = () => `req:${props.requirement.id}`
  const expanded = () => cardExpanded(cardKey(), false)
  const code = () =>
    requirementDisplayCode(props.requirement.id, props.originalIndex, { disambiguateSet: props.disambiguateSet })
  const sliceCount = () => props.requirement.claimingDeliverySliceRevisionIDs.length

  return (
    <Disclosure.Root
      class="req-item task-scope-disclosure-item"
      data-requirement-id={props.requirement.id}
      animated
      size="md"
      defaultOpen={expanded()}
      onOpenChange={(open) => setCardExpanded(cardKey(), open)}
    >
      <Disclosure.Trigger
        class="task-scope-disclosure-trigger req-item-summary"
        data-ui="requirement-header"
        indicatorPosition="end"
      >
        <span class="req-index" title={props.requirement.id}>
          {code()}
        </span>
        <span class="req-summary">{props.requirement.description}</span>
      </Disclosure.Trigger>
      <Disclosure.Content class="task-scope-disclosure-content req-item-content">
        <div class="task-scope-disclosure-content-inner req-item-body">
          <div class="req-desc">{props.requirement.description}</div>
          <div class="req-item-meta">
            <span class={`req-type req-type--${props.requirement.type}`}>
              {requirementTypeLabel(props.requirement.type)}
            </span>
            <Show when={sliceCount() > 0}>
              <span class="task-scope-fact">{tc("task_scope.requirement_slices", sliceCount())}</span>
            </Show>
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
                  id: props.requirement.id,
                  description: props.requirement.description,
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

export function RequirementsPanel(props: { requirements: Requirement[] }) {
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
            originalIndex={index() + 1}
            disambiguateSet={disambiguateSet()}
          />
        )}
      </ProgressiveList>
    </Show>
  )
}
