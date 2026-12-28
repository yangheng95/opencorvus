/**
 * RequirementsPanel — structured requirements list from Requirements Agent output.
 *
 * Structured requirements or a neutral empty projection.
 */
import { createMemo, createSignal, Show } from "solid-js"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import {
  formatRequirementContextForChat,
  requirementDisplayCode,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import { countAcceptanceStates, filterByAcceptance, type TaskAcceptanceFilter } from "../utils/task-scope-filter"
import { formatNumber, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"
import { ProgressiveList } from "./ui/ProgressiveList"
import { SegmentedControl } from "./ui/SegmentedControl"
import { Feedback } from "./ui/Feedback"

interface Requirement {
  id: string
  description: string
  type: "explicit" | "inferred" | "system"
  priority: "blocking" | "advisory"
  acceptance: {
    accepted: boolean
    claimingDeliverySliceRevisionIDs: string[]
    acceptedDeliverySliceRevisionIDs: string[]
  }
}

interface RequirementsPanelProps {
  requirements: Requirement[] | undefined
}

function typeBadgeClass(type: string): string {
  switch (type) {
    case "explicit":
      return "req-type--explicit"
    case "inferred":
      return "req-type--inferred"
    case "system":
      return "req-type--system"
    default:
      return ""
  }
}

function requirementTypeLabel(type: Requirement["type"]): string {
  return t(`task_scope.requirement_type.${type}`)
}

function RequirementItem(props: { requirement: Requirement; originalIndex: number }) {
  const cardKey = () => `req:${props.requirement.id}`
  const expanded = () => cardExpanded(cardKey(), false)
  const code = () => requirementDisplayCode(props.requirement.id, props.originalIndex)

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
            <span class={`req-type ${typeBadgeClass(props.requirement.type)}`}>
              {requirementTypeLabel(props.requirement.type)}
            </span>
            <span
              class="req-status"
              data-req-status={props.requirement.acceptance.accepted ? "accepted" : "unaccepted"}
            >
              {t(
                props.requirement.acceptance.accepted
                  ? "task_scope.requirement_acceptance.accepted"
                  : "task_scope.requirement_acceptance.unaccepted",
              )}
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
                  id: props.requirement.id,
                  description: props.requirement.description,
                  accepted: props.requirement.acceptance.accepted,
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

export function RequirementsPanel(props: RequirementsPanelProps) {
  const [statusFilter, setStatusFilter] = createSignal<TaskAcceptanceFilter>("all")
  const allItems = createMemo(() => props.requirements ?? [])
  const hasData = () => allItems().length > 0
  const counts = createMemo(() => countAcceptanceStates(allItems()))
  const visibleItems = createMemo(() => {
    const items = allItems()
    const indexByRequirement = new Map<Requirement, number>()
    items.forEach((item, index) => indexByRequirement.set(item, index + 1))
    return filterByAcceptance(items, statusFilter()).map((requirement) => ({
      requirement,
      originalIndex: indexByRequirement.get(requirement) ?? 1,
    }))
  })

  return (
    <div class="req-panel">
      {/* Structured requirements list. */}
      <Show when={hasData()}>
        <div class="task-scope-filter-bar" data-ui="requirements-status-filter">
          <SegmentedControl<TaskAcceptanceFilter>
            size="sm"
            value={statusFilter()}
            ariaLabel={t("task_scope.filter_status_label")}
            options={[
              { value: "all", label: `${t("task_scope.filter.all")} ${formatNumber(counts().all)}` },
              { value: "pending", label: `${t("task_scope.filter.pending")} ${formatNumber(counts().pending)}` },
              { value: "accepted", label: `${t("task_scope.filter.accepted")} ${formatNumber(counts().accepted)}` },
            ]}
            onChange={setStatusFilter}
          />
        </div>
        <Show
          when={visibleItems().length > 0}
          fallback={<p class="empty-hint">{t("task_scope.filter.no_matches")}</p>}
        >
          <ProgressiveList
            items={visibleItems()}
            class="task-scope-disclosure-list req-list"
            dataUi="requirements-progressive-list"
          >
            {(entry) => <RequirementItem requirement={entry.requirement} originalIndex={entry.originalIndex} />}
          </ProgressiveList>
        </Show>
      </Show>

      <Show when={!hasData()}>
        <Feedback tone="neutral" title={t("task_scope.requirements_empty")}>
          {t("task_scope.requirements_empty_hint")}
        </Feedback>
      </Show>
    </div>
  )
}
