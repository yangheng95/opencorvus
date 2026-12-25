/**
 * GoalGroup — per-Slice expandable summary card for the sidebar.
 *
 * The right-side Goal panel stays Slice-scoped: title, objective,
 * acceptance, and independent activity/review facts. Step-by-step executor detail belongs in
 * the conversation timeline, not duplicated here as a second Executor pane.
 */
import { createMemo, createSignal, Show } from "solid-js"
import { formatNumber, t } from "../utils/i18n"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import { formatGoalContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { countAcceptanceStates, filterByAcceptance, type TaskAcceptanceFilter } from "../utils/task-scope-filter"
import { goalCompactLabelForBoardGoal } from "../utils/goal-label"
import { goalState, goalStateIconName } from "../utils/goal-state"
import { StaticTextPart } from "./TextPart"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Disclosure } from "./ui/Disclosure"
import { ProgressiveList } from "./ui/ProgressiveList"
import { SegmentedControl } from "./ui/SegmentedControl"

// ── Types ──

interface AcceptanceScorerLike {
  type?: string
  name?: string
  criteria?: string
  spec?: { kind?: string; cmd?: string; path?: string }
}

interface AcceptanceSpecLike {
  id?: string
  title?: string
  severity?: string
  scorers?: AcceptanceScorerLike[]
}

interface GoalProjection {
  goalID: string
  deliverySliceID: string
  deliverySliceRevisionID: string
  priorRevisionID?: string
  goalTitle: string
  orderIndex?: number
  /** Architect-authored 1–2 sentence execution directive for this goal.
   *  The real goal summary — acceptance_specs are the pass/fail contract,
   *  objective is the prose description a human reads first. */
  goalObjective?: string
  activity: {
    sessionIDs: string[]
    activeSessionIDs: string[]
    evidenceArtifactIDs: string[]
  }
  reviewAssociations: Array<{
    artifactID: string
    deliverySliceRevisionID: string
    judgment: "accepted" | "rejected" | "inconclusive"
  }>
  acceptance: { accepted: boolean }
  /** Typed acceptance specs from the backend (board.ts). */
  acceptanceSpecs?: AcceptanceSpecLike[]
  priority: "blocking" | "advisory"
}

/** Reduce an AcceptanceSpec[] to a single short human-readable line for the
 *  per-Slice panel preview and the Goal-edit textarea seed. We pick the first
 *  scorer's criteria/command so operators see the most actionable signal. */
function previewAcceptance(specs: AcceptanceSpecLike[] | undefined): string {
  if (!Array.isArray(specs) || specs.length === 0) return ""
  const first = specs[0]
  const scorer = first.scorers?.[0]
  if (!scorer) return first.title ?? ""
  if (scorer.type === "llm_judge" && scorer.criteria) return scorer.criteria
  if (scorer.type === "heuristic" && scorer.spec?.kind === "shell" && scorer.spec.cmd) return scorer.spec.cmd
  if (scorer.type === "heuristic" && scorer.spec?.kind === "script_ref" && scorer.spec.path) return scorer.spec.path
  return first.title ?? ""
}

interface GoalGroupProps {
  goal: GoalProjection
  defaultOpen?: boolean
}

// ── Main GoalGroup ──

export function GoalGroup(props: GoalGroupProps) {
  // Cards with exactly associated active Sessions default open; an explicit operator choice remains authoritative.
  // Key is namespaced with "gwg:" so it never collides with conversation-panel keys.
  const cardKey = () => `gwg:${props.goal.deliverySliceID}`
  const presentationStatus = () => goalState(props.goal)
  const defaultOpen = () => props.defaultOpen ?? props.goal.activity.activeSessionIDs.length > 0
  const expanded = () => cardExpanded(cardKey(), defaultOpen())
  const sliceLabel = () => goalCompactLabelForBoardGoal(props.goal, props.goal.orderIndex ?? 0)
  const acceptanceLabel = () =>
    props.goal.acceptance.accepted ? t("goal.fact.accepted") : t("goal.fact.unaccepted")

  return (
    <Disclosure.Root
      class="gwg task-scope-disclosure-item"
      data-delivery-slice-id={props.goal.deliverySliceID}
      data-goal-accepted={String(props.goal.acceptance.accepted)}
      data-presentation-status={presentationStatus()}
      animated
      size="md"
      defaultOpen={expanded()}
      onOpenChange={(open) => setCardExpanded(cardKey(), open)}
    >
      <Disclosure.Trigger class="task-scope-disclosure-trigger gwg-header" data-ui="gwg-header" indicatorPosition="end">
        <span class="gwg-status-icon" data-status={presentationStatus()}>
          <Icon name={goalStateIconName(presentationStatus())} size="compact" />
        </span>
        <Show when={sliceLabel()}>
          <span class="gwg-revision">{sliceLabel()}</span>
        </Show>
        <span class="gwg-title-row">
          <span class="gwg-title">{props.goal.goalTitle}</span>
        </span>
        <span class="gwg-header-meta">
          <span class="gwg-execution-state" data-status={presentationStatus()}>
            <span>{acceptanceLabel()}</span>
          </span>
          <Show when={props.goal.priority === "advisory"}>
            <span class="gwg-priority-badge">{t("task_scope.requirement_priority.advisory")}</span>
          </Show>
        </span>
      </Disclosure.Trigger>
      <Disclosure.Content class="task-scope-disclosure-content gwg-content">
        <div class="task-scope-disclosure-content-inner gwg-body">
          <Show when={props.goal.goalObjective}>
            <div class="gwg-objective">
              <div class="gwg-objective-label oc-section-heading">{t("goal.field.objective")}</div>
              <div class="gwg-objective-text">
                <StaticTextPart text={props.goal.goalObjective!} />
              </div>
            </div>
          </Show>
          <Show when={previewAcceptance(props.goal.acceptanceSpecs)}>
            <div class="gwg-done-definition">
              <div class="gwg-done-definition-label oc-section-heading">{t("goal.field.acceptance")}</div>
              <div class="gwg-done-definition-text">
                <StaticTextPart text={previewAcceptance(props.goal.acceptanceSpecs)} />
              </div>
            </div>
          </Show>
          <Show when={props.goal.activity.sessionIDs.length > 0 || props.goal.reviewAssociations.length > 0}>
            <div class="gwg-done-definition">
              <div class="gwg-done-definition-label oc-section-heading">{t("goal.field.facts")}</div>
              <div class="gwg-done-definition-text">
                {t("goal.fact.summary", {
                  sessions: props.goal.activity.sessionIDs.length,
                  evidence: props.goal.activity.evidenceArtifactIDs.length,
                  reviews: props.goal.reviewAssociations.length,
                })}
              </div>
            </div>
          </Show>
          <div class="gwg-actions">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              class="task-scope-quote-btn"
              data-ui="goal-quote-chat"
              title={t("explorer.reference_in_chat")}
              onClick={() => {
                const formatted = formatGoalContextForChat({
                  label: sliceLabel() || undefined,
                  title: props.goal.goalTitle,
                  objective: props.goal.goalObjective,
                  acceptanceSummary: previewAcceptance(props.goal.acceptanceSpecs) || undefined,
                  accepted: props.goal.acceptance.accepted,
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

/** Render a list of goal projections. */
export function GoalList(props: { goals: GoalProjection[] }) {
  const [statusFilter, setStatusFilter] = createSignal<TaskAcceptanceFilter>("all")
  const counts = createMemo(() => countAcceptanceStates(props.goals))
  const visibleGoals = createMemo(() => filterByAcceptance(props.goals, statusFilter()))

  return (
    <div class="gwg-list-shell">
      <Show when={props.goals.length > 0}>
        <div class="task-scope-filter-bar" data-ui="goals-status-filter">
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
      </Show>
      <Show
        when={visibleGoals().length > 0}
        fallback={<p class="empty-hint">{t("task_scope.filter.no_matches")}</p>}
      >
        <ProgressiveList items={visibleGoals()} class="task-scope-disclosure-list gwg-list" dataUi="goals-progressive-list">
          {(goal) => <GoalGroup goal={goal} />}
        </ProgressiveList>
      </Show>
    </div>
  )
}
