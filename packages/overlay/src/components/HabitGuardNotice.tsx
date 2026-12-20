import { openConfigDialog } from "../services/config-dialog-control"
import {
  habitGuardCategoryKey,
  habitGuardSourceKey,
  habitGuardVerdictTitle,
  type HabitGuardReview,
} from "../utils/habit-guard"
import { localeTag, t } from "../utils/i18n"
import { preciseStamp } from "../utils/time"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"

const verdictIcons = { intercepted: "refresh", advisory: "notifications", exhausted: "error-reason" } as const

export function HabitGuardNotice(props: { review: HabitGuardReview; compact?: boolean }) {
  const title = () => habitGuardVerdictTitle(props.review, t)
  const details = () => {
    const review = props.review
    const sources = review.habitSources.map((source) => t(habitGuardSourceKey(source)))
    return [
      { label: t("habit_guard.info.category"), value: review.category, mono: true },
      { label: t("habit_guard.info.sources"), value: new Intl.ListFormat(localeTag()).format(sources) },
      { label: t("habit_guard.info.model"), value: [review.providerID, review.modelID].filter(Boolean).join("/"), mono: true },
      { label: t("habit_guard.info.time"), value: preciseStamp(review.reviewedAt) },
    ]
  }

  return (
    <section
      class="habit-guard-notice"
      data-ui="habit-guard-notice"
      data-verdict={props.review.verdict}
      data-compact={props.compact ? "true" : undefined}
      aria-label={title()}
    >
      <div class="habit-guard-notice__header">
        <strong class="habit-guard-notice__title">
          <Icon name={verdictIcons[props.review.verdict]} />
          {title()}
        </strong>
        <Badge size="sm" tone={props.review.verdict === "exhausted" ? "warn" : "muted"}>
          {t(habitGuardCategoryKey(props.review.category))}
        </Badge>
        <div class="habit-guard-notice__actions">
          <RsiInfoIcon dataUi="habit-guard-info" label={t("habit_guard.info.label")} entries={details()} />
          <Button
            type="button"
            variant="ghost"
            tone="neutral"
            size="mini"
            data-ui="habit-guard-edit-habits"
            onClick={() => void openConfigDialog("personal-preferences")}
          >
            {t("habit_guard.edit")}
          </Button>
        </div>
      </div>
      <p>{props.review.summary}</p>
      <blockquote>{t("habit_guard.quote", { habit: props.review.violatedHabit })}</blockquote>
      <Disclosure.Root size="sm">
        <Disclosure.Trigger>{t("habit_guard.details")}</Disclosure.Trigger>
        <Disclosure.Content class="habit-guard-notice__details">
          <div>
            <strong>{t("habit_guard.evidence")}</strong>
            <p>{props.review.evidence}</p>
          </div>
          <div>
            <strong>{t("habit_guard.suggestion")}</strong>
            <p>{props.review.actionableFix}</p>
          </div>
        </Disclosure.Content>
      </Disclosure.Root>
    </section>
  )
}
