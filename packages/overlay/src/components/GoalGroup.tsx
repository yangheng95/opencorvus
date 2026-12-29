// Each disclosure shows the current delivery slice revision and its associated facts.
import { createMemo, Show } from "solid-js"
import { formatNumber, t, tc } from "../utils/i18n"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import type { TaskBoard } from "../store/board"
import { formatGoalContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { goalCompactLabelForBoardGoal } from "../utils/goal-label"
import { StaticTextPart } from "./TextPart"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Disclosure } from "./ui/Disclosure"
import { ProgressiveList } from "./ui/ProgressiveList"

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

function GoalGroup(props: { goal: GoalProjection }) {
  const cardKey = () => `gwg:${props.goal.deliverySliceID}`
  const activeCount = () => props.goal.activity.activeSessionIDs.length
  const sessionCount = () => props.goal.activity.sessionIDs.length
  const reviewCount = () => props.goal.reviewAssociations.length
  const evidenceCount = () => props.goal.activity.evidenceArtifactIDs.length
  const expanded = () => cardExpanded(cardKey(), activeCount() > 0)
  const sliceLabel = () => goalCompactLabelForBoardGoal(props.goal, props.goal.orderIndex)
  const criteria = createMemo(() => {
    const { acceptanceSpecs } = props.goal
    return acceptanceSpecs?.map(formatAcceptance).join("\n\n")
  })
  const headerFact = createMemo(() => {
    if (activeCount() > 0) return tc("goal.fact.active_sessions", activeCount())
    if (reviewCount() > 0) return tc("goal.fact.reviews", reviewCount())
    if (sessionCount() > 0) return tc("goal.fact.sessions", sessionCount())
  })

  return (
    <Disclosure.Root
      class="gwg task-scope-disclosure-item"
      data-delivery-slice-id={props.goal.deliverySliceID}
      animated
      size="md"
      defaultOpen={expanded()}
      onOpenChange={(open) => setCardExpanded(cardKey(), open)}
    >
      <Disclosure.Trigger class="task-scope-disclosure-trigger gwg-header" data-ui="gwg-header" indicatorPosition="end">
        <span class="gwg-revision">{sliceLabel()}</span>
        <span class="gwg-title" title={props.goal.goalTitle}>
          {props.goal.goalTitle}
        </span>
        <span class="gwg-header-meta">
          <Show when={headerFact()}>{(fact) => <span class="task-scope-fact">{fact()}</span>}</Show>
          <Show when={props.goal.priority === "advisory"}>
            <span class="gwg-priority-badge">{t("task_scope.requirement_priority.advisory")}</span>
          </Show>
        </span>
      </Disclosure.Trigger>
      <Disclosure.Content class="task-scope-disclosure-content gwg-content">
        <div class="task-scope-disclosure-content-inner gwg-body">
          <Show when={props.goal.goalObjective}>
            <div>
              <div class="gwg-field-label oc-section-heading">{t("goal.field.objective")}</div>
              <div class="gwg-field-text">
                <StaticTextPart text={props.goal.goalObjective!} />
              </div>
            </div>
          </Show>
          <Show when={criteria()}>
            <div>
              <div class="gwg-field-label oc-section-heading">{t("goal.field.acceptance")}</div>
              <div class="gwg-field-text gwg-criteria">
                {criteria()}
              </div>
            </div>
          </Show>
          <Show when={sessionCount() > 0 || evidenceCount() > 0 || reviewCount() > 0}>
            <div>
              <div class="gwg-field-label oc-section-heading">{t("goal.field.facts")}</div>
              <div class="gwg-field-text">
                {t("goal.fact.summary", {
                  sessions: tc("goal.fact.sessions", sessionCount()),
                  evidence: tc("goal.fact.evidence", evidenceCount()),
                  reviews: tc("goal.fact.reviews", reviewCount()),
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
                  label: sliceLabel(),
                  title: props.goal.goalTitle,
                  objective: props.goal.goalObjective,
                  acceptanceSummary: criteria(),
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

export function GoalList(props: { goals: GoalProjection[] }) {
  return (
    <ProgressiveList items={props.goals} class="task-scope-disclosure-list gwg-list" dataUi="goals-progressive-list">
      {(goal) => <GoalGroup goal={goal} />}
    </ProgressiveList>
  )
}
