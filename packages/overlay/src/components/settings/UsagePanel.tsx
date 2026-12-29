import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"

import type { UsagePeriod, UsageStatistics } from "@opencorvus-ai/sdk"

import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import {
  USAGE_PERIODS,
  UsagePeriodMismatchError,
  UsageServerVersionError,
  UsageTimeZoneMismatchError,
  invalidateDailyUsageReading,
  currentDailyUsageReading,
  loadUsageStatistics,
  userTimeZone,
} from "../../services/usage"
import { usageModelCSV } from "../../services/usage-export"
import { downloadBlob } from "../../services/file-download"
import { reportError } from "../../services/diagnostics"
import { useDisclosure } from "../../solid/disclosure"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { formatCostUSD, formatDetailedCostUSD, formatTokenCount, formatUsageSummaryCost } from "../../utils/format-usage"
import { formatNumber, localeTag, t, tc } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { SegmentedControl } from "../ui/SegmentedControl"
import { SettingsPanel } from "./layout"
import { BrandLogo } from "../BrandLogo"
import {
  exactNumber, UsageShare, dateRange, comparisonLabel, UsageActivityGrid, TokenComposition, OfficialSourceCard,
} from "./usage-charts"

function usageReadHelp(cause: unknown): string | undefined {
  if (cause instanceof UsageServerVersionError) return t("usage.server_restart_required")
  if (cause instanceof UsagePeriodMismatchError) return t("usage.period_mismatch")
  if (cause instanceof UsageTimeZoneMismatchError) return t("usage.time_zone_mismatch")
}

type UsageRead = {
  period: UsagePeriod
  timeZone: string
  authority: ApiAuthority
  controller?: AbortController
  cancelled?: boolean
  data?: UsageStatistics
  failure?: { cause: unknown }
}

export default function UsagePanel() {
  const [period, setPeriod] = createSignal<UsagePeriod>("year")
  const [revision, setRevision] = createSignal(0)
  const [read, setRead] = createSignal<UsageRead>()
  const [exporting, setExporting] = createSignal(false)
  const officialSourcesDisclosure = useDisclosure()
  const timeZone = userTimeZone()
  let mounted = true
  let exportGeneration = 0
  let activitySection: HTMLElement | undefined
  let refreshButton: HTMLButtonElement | undefined
  let retryTrigger: HTMLButtonElement | undefined
  createEffect(() => {
    captureApiAuthority()
    exportGeneration += 1
    setExporting(false)
  })
  onCleanup(() => {
    mounted = false
    retryTrigger = undefined
    exportGeneration += 1
  })

  const currentRead = createMemo(() => {
    const result = read()
    if (result?.period === period() && result.timeZone === timeZone && isApiAuthorityCurrent(result.authority)) return result
  })
  const data = () => period() === "day" ? currentDailyUsageReading(timeZone)?.stats : currentRead()?.data
  const loading = () => {
    const result = currentRead()
    return !result || !!result.controller
  }
  const failure = () => currentRead()?.failure
  const cancelled = () => currentRead()?.cancelled

  const refreshUsage = (retryButton?: HTMLButtonElement) => {
    if (loading()) return
    retryTrigger = document.activeElement === retryButton ? retryButton : undefined
    setRevision((value) => value + 1)
  }

  const cancelUsage = () => {
    const current = currentRead()
    if (!current?.controller) return
    const { controller, ...previous } = current
    controller.abort()
    retryTrigger = undefined
    setRead({ ...previous, cancelled: true })
  }

  createEffect(() => {
    const scope = { period: period(), timeZone, authority: captureApiAuthority() }
    revision()
    const previous = untrack(currentRead)
    const controller = new AbortController()
    const ownsRead = () => mounted && !controller.signal.aborted && isApiAuthorityCurrent(scope.authority)
    if (!previous) retryTrigger = undefined
    setRead({ ...scope, data: previous?.data, failure: previous?.failure, controller })
    loadUsageStatistics({ ...scope, signal: controller.signal })
      .then((result) => {
        if (!ownsRead()) return
        if (retryTrigger && document.activeElement === retryTrigger && refreshButton?.isConnected) {
          refreshButton.focus({ preventScroll: true })
        }
        retryTrigger = undefined
        setRead({ ...scope, data: scope.period === "day" ? undefined : result })
        // A multi-day report invalidates the separately owned daily reading.
        if (scope.period !== "day") invalidateDailyUsageReading()
      })
      .catch((cause) => {
        if (ownsRead()) setRead({ ...scope, data: previous?.data, failure: { cause } })
      })
    onCleanup(() => controller.abort())
  })

  const summary = createMemo(() => data()?.current.summary)
  const pricingCoverage = createMemo(() => summary()?.billing.percent)
  const peakBucket = createMemo(() => Math.max(0, ...(data()?.buckets ?? []).map((bucket) => bucket.tokens.total)))
  const visibleOfficialSources = createMemo(
    () => data()?.official.sources.filter((source) => source.status !== "unconfigured") ?? [],
  )

  return (
    <SettingsPanel class="usage-panel" data-ui="usage-panel">
      <section class="usage-hero">
        <div class="usage-hero__copy">
          <span class="usage-profile-mark" aria-hidden="true">
            <BrandLogo />
          </span>
          <h2>OpenCorvus</h2>
          <p title={t("usage.description")}>{t("usage.profile_scope")}</p>
        </div>
      </section>

      <Show when={failure()}>
        {(current) => (
          <Feedback
            tone="error"
            class="usage-error"
            title={t(data() ? "usage.refresh_failed" : "usage.load_failed")}
            details={formatErrorDetails(current().cause)}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-disabled={loading() || undefined}
                aria-busy={loading() || undefined}
                onClick={(event) => refreshUsage(event.currentTarget)}
              >
                {t(loading() ? "common.retrying" : "usage.retry")}
              </Button>
            }
          >
            <Show when={data()}><p>{t("usage.last_confirmed_report")}</p></Show>
            <Show when={usageReadHelp(current().cause)}>{(help) => <p>{help()}</p>}</Show>
          </Feedback>
        )}
      </Show>

      <Show when={data()}>
        {(resolved) => (
          <>
            <section class="usage-overview" aria-label={t("usage.summary_aria")}>
              <div class="usage-metrics">
                <div
                  class="usage-metric usage-metric--primary"
                  aria-live="polite"
                  title={exactNumber(resolved().current.summary.tokens.total)}
                >
                  <strong>{formatTokenCount(resolved().current.summary.tokens.total, localeTag())}</strong>
                  <span class="usage-metric__label">{t("usage.total_tokens")}</span>
                </div>
                <div class="usage-metric">
                  <strong>{formatTokenCount(peakBucket(), localeTag())}</strong>
                  <span class="usage-metric__label">{t("usage.peak_tokens")}</span>
                </div>
                <div
                  class="usage-metric"
                  title={formatUsageSummaryCost(resolved().current.summary, formatDetailedCostUSD, t("usage.coverage_unpriced"))}
                >
                  <strong
                    class={
                      resolved().current.summary.tokens.total > 0 &&
                      resolved().current.summary.billing &&
                      resolved().current.summary.billing.pricedTokens === 0
                        ? "usage-metric__value--status"
                        : undefined
                    }
                  >
                    {formatUsageSummaryCost(resolved().current.summary, formatCostUSD, t("usage.coverage_unpriced"))}
                  </strong>
                  <span class="usage-metric__label">{t("usage.cost")}</span>
                </div>
                <div class="usage-metric">
                  <strong>{exactNumber(resolved().current.summary.calls)}</strong>
                  <span class="usage-metric__label">{t("usage.calls")}</span>
                </div>
                <div class="usage-metric">
                  <strong>{pricingCoverage() === null ? "—" : <UsageShare value={pricingCoverage()!} />}</strong>
                  <span class="usage-metric__label">{t("usage.pricing_coverage")}</span>
                </div>
              </div>
            </section>
            <div class="usage-period-meta" title={t("usage.event_time_note")}>
              <span>{dateRange(resolved())}</span>
              <span>{resolved().timeZone}</span>
              <span>{comparisonLabel(resolved().comparison.tokensPercent)}</span>
              <Show when={loading() && !failure()}>
                <span role="status">{t("usage.refreshing_previous")}</span>
              </Show>
              <Show when={cancelled()}>
                <span role="status">{t(failure() ? "usage.read_cancelled" : "usage.refresh_cancelled")}</span>
              </Show>
            </div>
          </>
        )}
      </Show>

      <section class="usage-section usage-section--activity" ref={activitySection}>
        <header class="usage-section__head">
          <div>
            <h2>{t("usage.activity_title")}</h2>
            <p>{t("usage.trend_description")}</p>
          </div>
          <div class="usage-hero__controls">
            <SegmentedControl
              class="usage-period-control"
              value={period()}
              options={USAGE_PERIODS.map((value) => ({ value, label: t(`usage.period.${value}`) }))}
              ariaLabel={t("usage.period_aria")}
              size="sm"
              onChange={setPeriod}
            />
            <Button
              ref={refreshButton}
              type="button"
              variant="outline"
              size="icon"
              tone="neutral"
              data-ui="usage-refresh"
              aria-label={t(loading() ? "usage.cancel_read" : "usage.refresh")}
              title={t(loading() ? "usage.cancel_read" : "usage.refresh")}
              onClick={() => loading() ? cancelUsage() : refreshUsage()}
            >
              <Icon name={loading() ? "close" : "refresh"} />
            </Button>
          </div>
        </header>
        <Show when={data()}>
          {(resolved) => (
            <>
              <UsageActivityGrid data={resolved()} section={() => activitySection} />
              <Show when={resolved().current.summary.calls === 0}>
                <p class="usage-coverage-note">{t("usage.empty_body")}</p>
              </Show>
            </>
          )}
        </Show>
        <Show when={loading() && !data() && !failure()}>
          <div class="usage-loading" role="status">
            <Icon name="loading" class="is-spinning" />
            <span>{t("usage.loading")}</span>
          </div>
        </Show>
        <Show when={cancelled() && !data()}>
          <div class="usage-loading" role="status">{t("usage.read_cancelled")}</div>
        </Show>
      </section>

      <Show when={data()}>
        {(resolved) => (
          <>
            <Show when={resolved().current.summary.calls > 0}>
              <div class="usage-insights">
                <section class="usage-insight">
                  <header class="usage-section__head">
                    <div>
                      <h2>{t("usage.composition_title")}</h2>
                      <p>
                        {t("usage.average_per_call", {
                          value: formatTokenCount(resolved().current.summary.averageTokensPerCall, localeTag()),
                        })}
                      </p>
                    </div>
                  </header>
                  <TokenComposition data={resolved()} />
                  <dl class="usage-coverage-list">
                    <div>
                      <dt>
                        <span class="usage-dot usage-dot--priced" />
                        {t("usage.coverage_priced")}
                      </dt>
                      <dd>{exactNumber(resolved().current.summary.billing.pricedTokens)}</dd>
                    </div>
                    <div>
                      <dt>
                        <span class="usage-dot usage-dot--unpriced" />
                        {t("usage.coverage_unpriced")}
                      </dt>
                      <dd>{exactNumber(resolved().current.summary.billing.unpricedTokens)}</dd>
                    </div>
                    <div>
                      <dt>
                        <span class="usage-dot usage-dot--unknown" />
                        {t("usage.coverage_unknown")}
                      </dt>
                      <dd>{exactNumber(resolved().current.summary.billing.unknownTokens)}</dd>
                    </div>
                  </dl>
                </section>

                <section class="usage-insight">
                  <header class="usage-section__head">
                    <div>
                      <h2>{t("usage.providers_title")}</h2>
                      <p>{t("usage.providers_description")}</p>
                    </div>
                    <span class="usage-section__meta">{formatNumber(resolved().providers.length)}</span>
                  </header>
                  <div class="usage-provider-list">
                    <For each={resolved().providers}>
                      {(provider) => (
                        <div class="usage-provider-row">
                          <div class="usage-provider-row__identity">
                            <strong>{provider.providerID}</strong>
                            <span>{tc("usage.models_count", provider.modelCount)}</span>
                          </div>
                          <div class="usage-provider-row__measure">
                            <span>
                              {exactNumber(provider.summary.tokens.total)} {t("usage.table_tokens")}
                            </span>
                            <span>{formatUsageSummaryCost(provider.summary, formatDetailedCostUSD, t("usage.coverage_unpriced"))}</span>
                          </div>
                          <div class="usage-provider-row__bar" aria-hidden="true">
                            <span style={{ width: `${provider.share * 100}%` }} />
                          </div>
                        </div>
                      )}
                    </For>
                    <Show when={resolved().providers.length === 0}>
                      <div class="usage-list-empty">{t("usage.no_provider_data")}</div>
                    </Show>
                  </div>
                </section>
              </div>

              <p class="usage-coverage-note">{t("usage.coverage_note")}</p>
            </Show>

            <Show when={visibleOfficialSources().length > 0}>
              <Disclosure.Root
                class="usage-section usage-section--official"
                open={officialSourcesDisclosure.open()}
                onOpenChange={officialSourcesDisclosure.set}
              >
                <Disclosure.Trigger class="usage-section__head" indicatorPosition="end">
                  <div>
                    <h2>{t("usage.official_title")}</h2>
                    <p>{t("usage.official_description")}</p>
                  </div>
                  <span class="usage-section__meta">{t("usage.compare_only")}</span>
                </Disclosure.Trigger>
                <Disclosure.Content>
                  <div class="usage-official-grid">
                    <For each={visibleOfficialSources()}>{(source) => <OfficialSourceCard source={source} />}</For>
                  </div>
                  <p class="usage-official-rule">{t("usage.official_rule")}</p>
                </Disclosure.Content>
              </Disclosure.Root>
            </Show>
            <Show when={resolved().current.summary.calls > 0}>
              <section class="usage-section usage-section--models">
                <header class="usage-section__head">
                  <div>
                    <h2>{t("usage.models_title")}</h2>
                    <p>{t("usage.models_description")}</p>
                  </div>
                  <div class="usage-hero__controls">
                    <span class="usage-section__meta">{exactNumber(resolved().models.length)}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="usage-export-models"
                      title={t("usage.export_models_description")}
                      aria-disabled={exporting() || undefined}
                      aria-busy={exporting() || undefined}
                      onClick={() => {
                        if (exporting()) return
                        const authority = captureApiAuthority()
                        const file = usageModelCSV(resolved(), {
                          period: t("usage.period_aria"),
                          timeZone: t("usage.export_time_zone"),
                          start: t("usage.export_start"),
                          end: t("usage.export_end"),
                          provider: t("usage.export_provider"),
                          model: t("usage.table_model"),
                          calls: t("usage.table_calls"),
                          input: t("usage.export_input"),
                          output: t("usage.export_output"),
                          reasoning: t("usage.export_reasoning"),
                          cacheRead: t("usage.export_cache_read"),
                          cacheWrite: t("usage.export_cache_write"),
                          total: t("usage.table_tokens"),
                          costUSD: t("usage.export_cost"),
                          priced: t("usage.coverage_priced"),
                          unpriced: t("usage.coverage_unpriced"),
                          unknown: t("usage.export_unknown"),
                        })
                        const generation = ++exportGeneration
                        setExporting(true)
                        void downloadBlob(new Blob([file.text], { type: file.mime }), file.filename)
                          .catch((error) => {
                            if (!mounted || generation !== exportGeneration || !isApiAuthorityCurrent(authority)) return
                            reportError({
                              id: "usage-export-download",
                              title: t("common.error"),
                              message: formatErrorSummary(error),
                              details: formatErrorDetails(error),
                            })
                          })
                          .finally(() => {
                            if (mounted && generation === exportGeneration) setExporting(false)
                          })
                      }}
                    >
                      <Icon name="download" />
                      <span>{t("usage.export_models")}</span>
                    </Button>
                  </div>
                </header>
                <div class="usage-model-table-wrap">
                  <table class="usage-model-table">
                    <thead>
                      <tr>
                        <th>{t("usage.table_model")}</th>
                        <th>{t("usage.table_calls")}</th>
                        <th>{t("usage.table_tokens")}</th>
                        <th>{t("usage.table_cost")}</th>
                        <th>{t("usage.table_share")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={resolved().models}>
                        {(model) => (
                          <tr>
                            <td>
                              <strong>{model.modelID}</strong>
                              <span>{model.providerID}</span>
                            </td>
                            <td data-label={t("usage.table_calls")}>{exactNumber(model.summary.calls)}</td>
                            <td data-label={t("usage.table_tokens")}>{exactNumber(model.summary.tokens.total)}</td>
                            <td data-label={t("usage.table_cost")}>
                              {formatUsageSummaryCost(model.summary, formatDetailedCostUSD, t("usage.coverage_unpriced"))}
                            </td>
                            <td data-label={t("usage.table_share")}>
                              <UsageShare value={model.share * 100} />
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                  <Show when={resolved().models.length === 0}>
                    <div class="usage-list-empty">{t("usage.no_model_data")}</div>
                  </Show>
                </div>
              </section>
            </Show>
          </>
        )}
      </Show>
    </SettingsPanel>
  )
}
