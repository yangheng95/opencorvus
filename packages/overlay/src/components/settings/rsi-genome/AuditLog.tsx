import { For, Show } from "solid-js"
import { formatErrorDetails } from "../../../services/diagnostics"
import { type RsiAuditLogItem } from "../../../services/rsi-genome"
import { formatTimestamp } from "../rsi-control"
import { RsiInfoIcon } from "../RsiInfoIcon"
import RsiOperationDetails from "../RsiOperationDetails"
import { localeTag, t } from "../../../utils/i18n"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Feedback } from "../../ui/Feedback"
import { SettingsEmpty } from "../layout"
import { type GenomeModel } from "./controller"
import {
  moduleLabel,
  auditActionLabel,
  auditActorLabel,
  auditStatusLabel,
  auditEntryHeading,
  auditEntrySummary,
  shortSha,
} from "./presentation"

export function AuditLog(input: { model: GenomeModel }) {
  const {
    logsOpen,
    setLogsOpen,
    logActionFilter,
    setLogActionFilter,
    filteredLogs,
    beforeSeq,
    logsBusy,
    logError,
    expandedLogIds,
    setExpandedLogIds,
    usd,
    loadLogs,
  } = input.model
  let allFilterChipRef: HTMLButtonElement | undefined
  return (
    <Disclosure.Root
      variant="surface"
      size="sm"
      class="rsi-sub-disclosure"
      id="rsi-section-logs"
      open={logsOpen()}
      onOpenChange={setLogsOpen}
    >
      <Disclosure.Trigger indicatorPosition="end">
        <span>{t("rsi.history.advanced_logs")}</span>
      </Disclosure.Trigger>
      <Disclosure.Content class="rsi-sub-disclosure__body">
        <div class="rsi-chip-group" data-ui="rsi-logs-filter">
          <For
            each={
              [
                "all",
                "evolution_cycle",
                "skill_crystallize",
                "ablation_prune",
                "generation_commit",
                "daemon_maintenance",
                "policy_update",
                "asset_edit",
                "generation_promote",
                "generation_rollback",
                "circuit_breaker_rollback",
                "skill_action",
              ] as const
            }
          >
            {(actionOpt) => (
              <button
                ref={(element) => {
                  if (actionOpt === "all") allFilterChipRef = element
                }}
                type="button"
                class="rsi-filter-chip"
                data-active={logActionFilter() === actionOpt ? "true" : "false"}
                aria-pressed={logActionFilter() === actionOpt}
                onClick={() => setLogActionFilter(actionOpt)}
              >
                {actionOpt === "all" ? t("rsi.logs.filter.all") : auditActionLabel(actionOpt)}
              </button>
            )}
          </For>
        </div>

        <Show
          when={filteredLogs().length > 0}
          fallback={
            <Show when={!logsBusy()} fallback={<SettingsEmpty>{t("common.loading")}</SettingsEmpty>}>
              <Show when={!logError()}>
                <Show
                  when={(() => {
                    const active = logActionFilter()
                    return active === "all" ? undefined : active
                  })()}
                  fallback={<SettingsEmpty>{t("rsi.logs.empty")}</SettingsEmpty>}
                >
                  {(activeFilter) => (
                    <SettingsEmpty data-ui="rsi-logs-filtered-empty">
                      <span>{auditActionLabel(activeFilter())} · 0</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        data-ui="rsi-logs-filter-reset"
                        onClick={() => {
                          setLogActionFilter("all")
                          queueMicrotask(() => {
                            if (allFilterChipRef?.isConnected) {
                              allFilterChipRef.focus({ preventScroll: true })
                            }
                          })
                        }}
                      >
                        {t("mission_board.reset_filters")}
                      </Button>
                    </SettingsEmpty>
                  )}
                </Show>
              </Show>
            </Show>
          }
        >
          <div class="rsi-genome-card-list" data-ui="rsi-logs-list">
            <For each={filteredLogs()}>
              {(entry: RsiAuditLogItem) => {
                const detailsOpen = () => Boolean(expandedLogIds()[entry.id])
                const heading = () => auditEntryHeading(entry)
                return (
                  <article class="rsi-clean-item" data-log-action={entry.action}>
                    <div class="rsi-genome-item-head">
                      <div class="rsi-genome-item-title">
                        <strong>{heading()}</strong>
                      </div>
                      <div class="rsi-clean-item__meta">
                        <span class="rsi-genome-stat-meta">{formatTimestamp(entry.timeCreated)}</span>
                        <RsiInfoIcon
                          label={t("rsi.info.log_details")}
                          heading={heading()}
                          entries={[
                            {
                              label: t("rsi.info.sequence"),
                              value: `#${entry.seq.toLocaleString(localeTag())}`,
                              mono: true,
                            },
                            { label: t("rsi.info.action_type"), value: auditActionLabel(entry.action) },
                            { label: t("rsi.info.review_status"), value: auditStatusLabel(entry.status) },
                            { label: t("rsi.info.actor"), value: auditActorLabel(entry.actor) },
                            { label: t("rsi.info.operation_id"), value: entry.operationID ?? "", mono: true },
                            {
                              label: t("rsi.info.correlation_id"),
                              value: entry.correlationID ?? "",
                              mono: true,
                            },
                            ...(entry.modules.length > 0
                              ? [
                                  {
                                    label: t("rsi.info.modules"),
                                    value: entry.modules.map(moduleLabel).join(" · "),
                                  },
                                ]
                              : []),
                            ...(entry.previousCommitSha || entry.commitSha
                              ? [
                                  {
                                    label: t("rsi.info.commit_change"),
                                    value: entry.previousCommitSha
                                      ? `${shortSha(entry.previousCommitSha)} → ${shortSha(entry.commitSha ?? "")}`
                                      : shortSha(entry.commitSha ?? ""),
                                    mono: true,
                                  },
                                ]
                              : []),
                            ...(entry.costUsd > 0
                              ? [{ label: t("rsi.info.cost"), value: usd().format(entry.costUsd) }]
                              : []),
                          ]}
                        />
                      </div>
                    </div>

                    <p class="rsi-genome-item-summary">{auditEntrySummary(entry)}</p>

                    <div class="rsi-genome-item-actions">
                      <Show when={entry.operationID}>{(id) => <RsiOperationDetails id={id()} />}</Show>
                      <Show when={Object.keys(entry.details ?? {}).length > 0}>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          tone="neutral"
                          aria-expanded={detailsOpen()}
                          aria-controls={`rsi-audit-details-${entry.id}`}
                          onClick={() =>
                            setExpandedLogIds((prev) => ({
                              ...prev,
                              [entry.id]: !prev[entry.id],
                            }))
                          }
                        >
                          {detailsOpen() ? t("rsi.logs.hide_details") : t("rsi.logs.show_details")}
                        </Button>
                      </Show>
                    </div>

                    <Show when={detailsOpen()}>
                      <pre id={`rsi-audit-details-${entry.id}`} class="rsi-genome-code-block">{JSON.stringify(entry.details, null, 2)}</pre>
                    </Show>
                  </article>
                )
              }}
            </For>
          </div>
        </Show>

        <Show when={logError()}>
          {(cause) => (
            <Feedback
              tone="error"
              data-ui="rsi-logs-error"
              details={formatErrorDetails(cause())}
              actions={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  data-ui="rsi-logs-retry"
                  aria-disabled={logsBusy() || undefined}
                  aria-busy={logsBusy() || undefined}
                  onClick={() => {
                    if (!logsBusy()) void loadLogs(filteredLogs().length > 0 ? (beforeSeq() ?? undefined) : undefined)
                  }}
                >
                  {t(logsBusy() ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t("rsi.action_failed")}
            </Feedback>
          )}
        </Show>

        <Show when={beforeSeq()}>
          {(seq) => (
            <Button
              type="button"
              size="sm"
              variant="outline"
              tone="neutral"
              aria-disabled={logsBusy() || undefined}
              aria-busy={logsBusy() || undefined}
              onClick={() => {
                if (!logsBusy()) void loadLogs(seq())
              }}
            >
              {logsBusy() ? t("common.loading") : t("rsi.logs.older")}
            </Button>
          )}
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}
