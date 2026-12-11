import { createMemo, Show } from "solid-js"
import { workLedgerOutcomeStatus, type WorkLedgerItemRow, type WorkLedgerOutcomeStatus } from "../services/work-ledger"
import { t } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { StatusIndicator } from "./ui/StatusIndicator"

function outcomeLabel(status: WorkLedgerOutcomeStatus): string {
  return status === "blocked" ? t("mission.outcome.blocked") : t("mission.outcome.completed")
}

export function WorkOutcomeBadge(props: { item: WorkLedgerItemRow | null | undefined; compact?: boolean }) {
  const outcome = createMemo(() => (props.item ? workLedgerOutcomeStatus(props.item) : null))
  return (
    <Show when={outcome()}>
      {(status) => (
        <Badge
          class="work-outcome-badge"
          size="sm"
          tone={status() === "completed" ? "ok" : "warn"}
          title={outcomeLabel(status())}
          aria-label={outcomeLabel(status())}
        >
          <StatusIndicator status={status()} label={outcomeLabel(status())} aria-hidden="true" />
          <Show when={!props.compact}>
            <span>{outcomeLabel(status())}</span>
          </Show>
        </Badge>
      )}
    </Show>
  )
}
