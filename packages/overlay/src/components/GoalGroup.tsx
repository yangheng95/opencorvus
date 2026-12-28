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
import type { TaskBoard } from "../store/board"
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

type GoalProjection = TaskBoard["goals"][number]
type AcceptanceSpec = NonNullable<GoalProjection["acceptanceSpecs"]>[number]

function formatScorer(scorer: AcceptanceSpec["scorers"][number]): string {
  const label = `${scorer.name} [${scorer.type}]`
  switch (scorer.type) {
    case "llm_judge": {
      const inputs = scorer.inputs?.length ? ` [${scorer.inputs.join(", ")}]` : ""
      const levels = scorer.rubric?.map((level) =>
        `    ${level.passes ? "✓" : "✗"} ${formatNumber(level.score)} · ${level.label} — ${level.anchor}`,
      )
      return [`${label} — ${scorer.criteria}${inputs}`, ...(levels ?? [])].join("\n")
    }
    case "heuristic": {
      const check = scorer.spec
      const command = check.kind === "shell"
        ? `${check.cmd}${check.cwd ? ` (cwd=${check.cwd})` : ""}`
        : `${check.path}${check.args?.length ? ` (args=${JSON.stringify(check.args)})` : ""}`
      const exitCode = scorer.expect?.exit_code
      return `${label} · ${check.kind} — ${command}${exitCode === undefined ? "" : ` → exit_code=${exitCode}`}`
    }
    case "contract_audit":
      return `${label} — ${scorer.spec.contract_ids.join(", ")} → ${scorer.expect.status}`
    case "prebuilt":
      return label
  }
}

function formatAcceptance(spec: AcceptanceSpec, index: number): string {
  const source = spec.source ? ` · ${spec.source.kind}/${spec.source.id}` : ""
  const lines = [`${formatNumber(index + 1)}. ${spec.title} [${spec.id} · ${spec.severity}${source}]`]
  if (spec.scenario) {
    const { given, when, then } = spec.scenario
    lines.push([given, when, then].map((steps) => steps.join(" · ")).join(" → "))
  }
  for (const scorer of spec.scorers) lines.push(`  • ${formatScorer(scorer)}`)
  return lines.join("\n")
}

interface GoalGroupProps {
  goal: GoalProjection
  defaultOpen?: boolean
}

// ── Main GoalGroup ──

function GoalGroup(props: GoalGroupProps) {
  // Cards with exactly associated active Sessions default open; an explicit operator choice remains authoritative.
  // Key is namespaced with "gwg:" so it never collides with conversation-panel keys.
  const cardKey = () => `gwg:${props.goal.deliverySliceID}`
  const presentationStatus = () => goalState(props.goal)
  const defaultOpen = () => props.defaultOpen ?? props.goal.activity.activeSessionIDs.length > 0
  const expanded = () => cardExpanded(cardKey(), defaultOpen())
  const sliceLabel = () => goalCompactLabelForBoardGoal(props.goal, props.goal.orderIndex ?? 0)
  const acceptance = createMemo(() => props.goal.acceptanceSpecs?.map(formatAcceptance).join("\n\n"))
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
          <Show when={acceptance()}>
            <div class="gwg-done-definition">
              <div class="gwg-done-definition-label oc-section-heading">{t("goal.field.acceptance")}</div>
              <div class="gwg-done-definition-text" style={{ "white-space": "pre-wrap", "overflow-wrap": "anywhere" }}>
                {acceptance()}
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
                  acceptanceSummary: acceptance(),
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
