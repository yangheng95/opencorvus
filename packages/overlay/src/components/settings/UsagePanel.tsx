import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup, untrack } from "solid-js"

import type { OfficialUsageSource, UsagePeriod, UsageStatistics } from "@opencorvus-ai/sdk"
import type { KeyboardDelegate } from "@kobalte/core"
import { createListState } from "@kobalte/core"

import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { USAGE_PERIODS, UsagePeriodMismatchError, UsageServerVersionError, UsageTimeZoneMismatchError, loadUsageStatistics, userTimeZone } from "../../services/usage"
import { usageModelCSV } from "../../services/usage-export"
import { downloadBlob } from "../../services/file-download"
import { reportError } from "../../services/diagnostics"
import { useDisclosure } from "../../solid/disclosure"
import { formatErrorDetails } from "../../utils/error-details"
import { createUsageIntervalFormatter, formatCostUSD, formatDetailedCostUSD, formatTokenCount } from "../../utils/format-usage"
import { localeTag, t, tc } from "../../utils/i18n"
import { renderedListPageIndex, revealRenderedListRow } from "../../utils/rendered-list-navigation"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { ListboxItem, ListboxItemDescription, ListboxRoot } from "../ui/Listbox"
import { SegmentedControl } from "../ui/SegmentedControl"
import { Tooltip } from "../ui/Tooltip"
import { createTooltipInputPriority } from "../ui/createTooltipInputPriority"
import { SettingsPanel } from "./layout"
import { BrandLogo } from "../BrandLogo"

const PERCENT_FRACTION_DIGITS = 1
const PERCENT_DISPLAY_STEP = 10 ** -PERCENT_FRACTION_DIGITS
const DAYS_PER_WEEK = 7

function exactNumber(value: number): string {
  return new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 0 }).format(value)
}

function percent(value: number): string {
  return new Intl.NumberFormat(localeTag(), { maximumFractionDigits: PERCENT_FRACTION_DIGITS }).format(value) + "%"
}

function UsageShare(props: { value: number }) {
  const upperBound = 100 - PERCENT_DISPLAY_STEP
  const bound = () => {
    if (props.value > 0 && props.value < PERCENT_DISPLAY_STEP) {
      return { value: PERCENT_DISPLAY_STEP, sign: "<", label: "usage.share_below" }
    }
    if (props.value < 100 && props.value > upperBound) {
      return { value: upperBound, sign: ">", label: "usage.share_above" }
    }
  }
  return (
    <Show when={bound()} fallback={percent(props.value)}>
      {(limit) => {
        const value = () => percent(limit().value)
        return (
          <>
            <span aria-hidden="true">
              {limit().sign}{value()}
            </span>
            <span class="sr-only">{t(limit().label, { value: value() })}</span>
          </>
        )
      }}
    </Show>
  )
}

function dateRange(data: UsageStatistics): string {
  const formatter = new Intl.DateTimeFormat(localeTag(), {
    timeZone: data.timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
  })
  return formatter.formatRange(data.current.start, data.current.end - 1)
}

function comparisonLabel(value: number | null): string {
  if (value === null) return t("usage.comparison_new")
  if (value === 0) return t("usage.comparison_even")
  if (Math.abs(value) < PERCENT_DISPLAY_STEP) {
    const key = value > 0 ? "usage.comparison_increase_under" : "usage.comparison_decrease_under"
    return t(key, { value: percent(PERCENT_DISPLAY_STEP) })
  }
  const sign = value > 0 ? "+" : ""
  return t("usage.comparison_value", { value: `${sign}${percent(value)}` })
}

function bucketLabel(data: UsageStatistics, value: number): string {
  const options: Intl.DateTimeFormatOptions =
    data.grain === "hour"
      ? { hour: "2-digit", minute: "2-digit" }
      : data.grain === "month"
        ? { month: "short" }
        : { month: "short", day: "numeric" }
  return new Intl.DateTimeFormat(localeTag(), { ...options, timeZone: data.timeZone }).format(value)
}

function UsageBucketDetails(props: { tokens: number; interval: string }) {
  return (
    <Tooltip.Portal>
      <Tooltip.Content
        as={ListboxItemDescription}
        class="usage-activity__detail"
      >
        <strong>
          {exactNumber(props.tokens)} {t("usage.table_tokens")}
        </strong>
        <small>{props.interval}</small>
      </Tooltip.Content>
    </Tooltip.Portal>
  )
}

function UsageActivityGrid(props: { data: UsageStatistics; section: () => HTMLElement | undefined }) {
  let scrollElement: HTMLDivElement | undefined
  const bucketElements = new Map<string, HTMLLIElement>()
  const { focusOnly, preferFocus, trackPointer } = createTooltipInputPriority()

  const buckets = () => props.data.buckets
  const isYear = () => props.data.period === "year"
  const intervalFormatter = createMemo(() => createUsageIntervalFormatter(localeTag(), props.data.timeZone))
  const intervalLabel = (bucket: UsageStatistics["buckets"][number]) => intervalFormatter()(bucket.start, bucket.end)
  const bucketText = (interval: string, tokens: number) =>
    `${interval} · ${exactNumber(tokens)} ${t("usage.table_tokens")}`
  const listState = createListState({
    selectionMode: "single",
    selectionBehavior: "replace",
    disallowEmptySelection: () => buckets().length > 0,
    dataSource: buckets,
    getKey: () => (bucket: UsageStatistics["buckets"][number]) => bucket.start.toString(),
    getTextValue: () => (bucket) => bucketText(intervalLabel(bucket), bucket.tokens.total),
  })
  const keyInDirection = (key: string, axis: "horizontal" | "vertical", direction: -1 | 1) => {
    const current = bucketElements.get(key)?.getBoundingClientRect()
    if (!current) return undefined
    let nearest: { key: string; distance: number } | undefined
    for (const [candidateKey, element] of bucketElements) {
      const candidate = element.getBoundingClientRect()
      const aligned =
        axis === "horizontal"
          ? candidate.top < current.bottom && candidate.bottom > current.top
          : candidate.left < current.right && candidate.right > current.left
      const distance = (axis === "horizontal" ? candidate.left - current.left : candidate.top - current.top) * direction
      if (aligned && distance > 0 && (!nearest || distance < nearest.distance)) {
        nearest = { key: candidateKey, distance }
      }
    }
    return nearest?.key
  }
  const keyByPage = (key: string, direction: -1 | 1) => {
    const currentBuckets = buckets()
    const currentIndex = currentBuckets.findIndex((bucket) => bucket.start.toString() === key)
    if (currentIndex < 0 || !scrollElement) return undefined

    const bucketsPerColumn = isYear() ? DAYS_PER_WEEK : 1
    const row = currentBuckets.filter((_, index) => index % bucketsPerColumn === currentIndex % bucketsPerColumn)
    if (scrollElement.scrollWidth <= scrollElement.clientWidth) {
      return (direction === -1 ? row[0] : row.at(-1))?.start.toString()
    }

    const target = renderedListPageIndex(
      Math.floor(currentIndex / bucketsPerColumn),
      row.length,
      direction,
      scrollElement.getBoundingClientRect().width,
      (index) => {
        const bounds = bucketElements.get(row[index]!.start.toString())?.getBoundingClientRect()
        return bounds && { top: bounds.left, height: bounds.width }
      },
    )
    return target === undefined ? undefined : row[target]?.start.toString()
  }
  const keyboardDelegate: KeyboardDelegate = {
    getKeyAbove: (key) => keyInDirection(key, "vertical", -1),
    getKeyBelow: (key) => keyInDirection(key, "vertical", 1),
    getKeyLeftOf: (key) => keyInDirection(key, "horizontal", -1),
    getKeyRightOf: (key) => keyInDirection(key, "horizontal", 1),
    getKeyPageAbove: (key) => keyByPage(key, -1),
    getKeyPageBelow: (key) => keyByPage(key, 1),
    getFirstKey: () => buckets()[0]?.start.toString(),
    getLastKey: () => buckets().at(-1)?.start.toString(),
  }
  const peak = createMemo(() => Math.max(0, ...buckets().map((bucket) => bucket.tokens.total)))
  const labels = createMemo(() => {
    const data = props.data
    const buckets = data.buckets
    if (buckets.length === 0) return []
    if (isYear()) {
      const month = new Intl.DateTimeFormat(localeTag(), { month: "short", timeZone: data.timeZone })
      const seen = new Set<string>()
      return buckets.flatMap((bucket, index) => {
        const label = month.format(bucket.start)
        if (seen.has(label)) return []
        seen.add(label)
        return [{ index, label }]
      })
    }
    const last = buckets.length - 1
    return [...new Set([0, Math.round(last / 3), Math.round((last * 2) / 3), last])].map((index) => ({
      index,
      label: bucketLabel(data, buckets[index].start),
    }))
  })
  const level = (tokens: number) => {
    if (tokens === 0 || peak() === 0) return 0
    return Math.max(1, Math.ceil((tokens / peak()) * 4))
  }
  const yearOffset = createMemo(() => {
    const data = props.data
    if (!isYear() || data.buckets.length === 0) return 0
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: data.timeZone,
      weekday: "short",
    }).format(data.buckets[0].start)
    return ({ Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 } as Record<string, number>)[day] ?? 0
  })
  const yearColumn = (index: number) => Math.floor((index + yearOffset()) / DAYS_PER_WEEK) + 1
  const column = (index: number) => isYear() ? yearColumn(index) : index + 1
  const columnCount = () => Math.max(1, column(buckets().length - 1))

  return (
    <div
      class="usage-activity"
      classList={{ "usage-activity--year": isYear() }}
      data-ui="usage-token-activity"
    >
      <div class="usage-activity__scroll" ref={scrollElement} onPointerMove={trackPointer} onPointerDown={trackPointer}>
        <div class="usage-activity__timeline" style={{ "--usage-activity-columns": String(columnCount()) }}>
          <ListboxRoot<UsageStatistics["buckets"][number]>
            class="usage-activity__grid"
            density="default"
            aria-label={t("usage.chart_aria")}
            aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End PageUp PageDown"
            state={listState}
            selectOnFocus
            disallowEmptySelection={listState.selectionManager().disallowEmptySelection()}
            disallowTypeAhead
            autoFocus={false}
            shouldFocusWrap={false}
            scrollRef={() => scrollElement}
            keyboardDelegate={keyboardDelegate}
            onKeyDown={(event) => {
              if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
                preferFocus()
                // The listbox resolves focus after this callback, even when a boundary keeps the same bucket.
                queueMicrotask(() => {
                  if (!event.defaultPrevented || !scrollElement?.isConnected) return
                  const key = listState.selectionManager().focusedKey()
                  const bucket = key == null ? undefined : bucketElements.get(key)
                  if (!bucket || bucket !== scrollElement.ownerDocument.activeElement) return

                  const section = props.section()
                  const viewport = section?.closest<HTMLElement>(".config-content")
                  if (section && viewport) {
                    const bounds = bucket.getBoundingClientRect()
                    const visible = viewport.getBoundingClientRect()
                    if (
                      (bounds.top < visible.top || bounds.bottom > visible.bottom) &&
                      section.getBoundingClientRect().height <= viewport.clientHeight
                    ) {
                      revealRenderedListRow(section, viewport)
                    }
                  }
                  revealRenderedListRow(bucket, scrollElement)
                })
              }
            }}
            renderItem={(item) => {
              const interval = createMemo(() => intervalLabel(item.rawValue))
              const barRatio = () => {
                const max = peak()
                const total = item.rawValue.tokens.total
                if (max <= 0 || total <= 0) return 0
                return Math.max(0.08, total / max)
              }
              onCleanup(() => bucketElements.delete(item.key))
              return (
                <Tooltip.Root
                  triggerOnFocusOnly={focusOnly()}
                  openDelay={180}
                  closeDelay={80}
                  placement="top"
                  gutter={8}
                  fitViewport
                >
                  <Tooltip.Trigger
                    as={ListboxItem}
                    item={item}
                    ref={(element) => bucketElements.set(item.key, element)}
                    onPointerEnter={trackPointer}
                    class={`usage-activity__cell usage-activity__cell--${level(item.rawValue.tokens.total)}`}
                    style={
                      isYear()
                        ? {
                            "grid-row": String(((item.index + yearOffset()) % DAYS_PER_WEEK) + 1),
                            "grid-column": String(column(item.index)),
                          }
                        : {
                            "--usage-bar-ratio": String(barRatio()),
                          }
                    }
                  >
                    <Show when={!isYear()}>
                      <span class="usage-activity__bar" aria-hidden="true" />
                    </Show>
                    <span class="sr-only">{bucketText(interval(), item.rawValue.tokens.total)}</span>
                    <UsageBucketDetails tokens={item.rawValue.tokens.total} interval={interval()} />
                  </Tooltip.Trigger>
                </Tooltip.Root>
              )
            }}
          />
          <div class="usage-activity__labels" aria-hidden="true">
            <For each={labels()}>
              {(item) => <span style={{ "grid-column": String(column(item.index)) }}>{item.label}</span>}
            </For>
          </div>
        </div>
      </div>
      <Show when={isYear()}>
        <div class="usage-activity__legend" aria-hidden="true">
          <span>{t("usage.activity_less")}</span>
          <For each={[0, 1, 2, 3, 4]}>
            {(value) => <i class={`usage-activity__cell usage-activity__cell--${value}`} />}
          </For>
          <span>{t("usage.activity_more")}</span>
        </div>
      </Show>
    </div>
  )
}

function TokenComposition(props: { data: UsageStatistics }) {
  const values = createMemo(() => {
    const tokens = props.data.current.summary.tokens
    return [
      { key: "input", label: t("usage.token_input"), value: tokens.input },
      { key: "output", label: t("usage.token_output"), value: tokens.output },
      { key: "reasoning", label: t("usage.token_reasoning"), value: tokens.reasoning },
      { key: "cache", label: t("usage.token_cache"), value: tokens.cacheRead + tokens.cacheWrite },
    ]
  })
  const measured = createMemo(() =>
    Math.max(
      1,
      values().reduce((sum, value) => sum + value.value, 0),
    ),
  )
  return (
    <div class="usage-composition">
      <div class="usage-composition__rail" aria-hidden="true">
        <For each={values()}>
          {(value) => (
            <span
              class={`usage-composition__segment usage-composition__segment--${value.key}`}
              style={{ width: `${(value.value / measured()) * 100}%` }}
            />
          )}
        </For>
      </div>
      <div class="usage-composition__legend">
        <For each={values()}>
          {(value) => (
            <div class="usage-composition__item">
              <span class={`usage-composition__swatch usage-composition__swatch--${value.key}`} />
              <span>{value.label}</span>
              <strong>{exactNumber(value.value)}</strong>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}

function OfficialSourceCard(props: { source: OfficialUsageSource }) {
  const id = createUniqueId()
  const titleID = `${id}-title`
  const docsID = `${id}-docs`
  const source = () => props.source
  const copy = (field: "label" | "scope" | "freshness") => t(`usage.official_source.${source().id}.${field}`)
  const officialPeriod = () => {
    const period = source().period
    if (!period) return ""
    const formatter = new Intl.DateTimeFormat(localeTag(), {
      timeZone: "UTC",
      year: "numeric",
      month: "short",
      day: "numeric",
    })
    return `${formatter.format(period.start)} – ${formatter.format(period.end - 1)}`
  }
  return (
    <article class="usage-official-card" data-status={source().status}>
      <header>
        <div>
          <strong id={titleID}>{copy("label")}</strong>
          <span>{source().providerID}</span>
        </div>
        <span class="usage-official-card__status">{t(`usage.official_status.${source().status}`)}</span>
      </header>
      <p>{copy("scope")}</p>
      <Show when={source().periodAlignment}>
        <div class="usage-official-card__period">
          <span>{officialPeriod()}</span>
          <strong>{t(`usage.official_alignment.${source().periodAlignment}`)}</strong>
        </div>
      </Show>
      <Show when={source().tokens}>
        {(tokens) => (
          <dl class="usage-official-card__facts">
            <div>
              <dt>{t("usage.official_tokens")}</dt>
              <dd>{exactNumber(tokens().total)}</dd>
            </div>
            <div>
              <dt>{t("usage.official_calls")}</dt>
              <dd>{tokens().calls === null ? t("usage.not_reported") : exactNumber(tokens().calls!)}</dd>
            </div>
            <div>
              <dt>{t("usage.official_cost")}</dt>
              <dd>{source().costUSD === null ? t("usage.not_reported") : formatDetailedCostUSD(source().costUSD!)}</dd>
            </div>
          </dl>
        )}
      </Show>
      <Show when={source().credits}>
        {(credits) => (
          <dl class="usage-official-card__facts">
            <div>
              <dt>{t("usage.credits_purchased")}</dt>
              <dd>{formatDetailedCostUSD(credits().purchasedUSD)}</dd>
            </div>
            <div>
              <dt>{t("usage.credits_used")}</dt>
              <dd>{formatDetailedCostUSD(credits().usedUSD)}</dd>
            </div>
            <div>
              <dt>{t("usage.credits_remaining")}</dt>
              <dd>{formatDetailedCostUSD(credits().remainingUSD)}</dd>
            </div>
          </dl>
        )}
      </Show>
      <Show when={source().keyUsage}>
        {(keys) => (
          <dl class="usage-official-card__facts">
            <div>
              <dt>{t("usage.keys_total")}</dt>
              <dd>{exactNumber(keys().count)}</dd>
            </div>
            <div>
              <dt>{t("usage.keys_active")}</dt>
              <dd>{exactNumber(keys().activeCount)}</dd>
            </div>
            <div>
              <dt>{t("usage.keys_limited")}</dt>
              <dd>{exactNumber(keys().limitedCount)}</dd>
            </div>
            <div>
              <dt>{t("usage.keys_usage_lifetime")}</dt>
              <dd>{formatDetailedCostUSD(keys().usageUSD)}</dd>
            </div>
            <div>
              <dt>{t("usage.keys_usage_month")}</dt>
              <dd>{formatDetailedCostUSD(keys().usageMonthlyUSD)}</dd>
            </div>
            <div>
              <dt>{t("usage.keys_byok_month")}</dt>
              <dd>{formatDetailedCostUSD(keys().byokUsageMonthlyUSD)}</dd>
            </div>
          </dl>
        )}
      </Show>
      <Show when={source().reconciliation}>
        {(comparison) => (
          <div class="usage-official-card__reconciliation">
            <span>{t("usage.reconciliation_delta")}</span>
            <strong>
              {comparison().tokenDelta > 0 ? "+" : ""}
              {exactNumber(comparison().tokenDelta)} {t("usage.table_tokens")}
            </strong>
            <small>{t("usage.never_summed")}</small>
          </div>
        )}
      </Show>
      <Show when={source().message}>
        <span class="usage-official-card__message">{source().message}</span>
      </Show>
      <footer>
        <span>{copy("freshness")}</span>
        <a
          id={docsID}
          aria-labelledby={`${docsID} ${titleID}`}
          href={source().documentationURL}
          target="_blank"
          rel="noreferrer"
        >
          {t("usage.official_docs")}
          <Icon name="channel-link" size="compact" />
        </a>
      </footer>
    </article>
  )
}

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
  const officialSourcesDisclosure = useDisclosure()
  const timeZone = userTimeZone()
  let activitySection: HTMLElement | undefined
  let refreshButton: HTMLButtonElement | undefined
  let retryTrigger: HTMLButtonElement | undefined

  const currentRead = createMemo(() => {
    const result = read()
    if (result?.period === period() && result.timeZone === timeZone && isApiAuthorityCurrent(result.authority)) return result
  })
  const data = () => currentRead()?.data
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
    const ownsRead = () => !controller.signal.aborted && isApiAuthorityCurrent(scope.authority)
    if (!previous) retryTrigger = undefined
    setRead({ ...scope, data: previous?.data, failure: previous?.failure, controller })
    loadUsageStatistics({ ...scope, signal: controller.signal })
      .then((result) => {
        if (!ownsRead()) return
        if (retryTrigger && document.activeElement === retryTrigger) refreshButton?.focus({ preventScroll: true })
        retryTrigger = undefined
        setRead({ ...scope, data: result })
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
                <div class="usage-metric" title={formatDetailedCostUSD(resolved().current.summary.costUSD)}>
                  <strong>{formatCostUSD(resolved().current.summary.costUSD)}</strong>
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
                    <span class="usage-section__meta">{resolved().providers.length}</span>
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
                            <span>{formatDetailedCostUSD(provider.summary.costUSD)}</span>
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
                      title={t("usage.export_models_description")}
                      onClick={() => {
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
                        void downloadBlob(new Blob([file.text], { type: file.mime }), file.filename).catch((error) => {
                          reportError({
                            id: "usage-export-download",
                            title: t("common.error"),
                            message: error instanceof Error ? error.message : String(error),
                          })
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
                            <td>{exactNumber(model.summary.calls)}</td>
                            <td>{exactNumber(model.summary.tokens.total)}</td>
                            <td>{formatDetailedCostUSD(model.summary.costUSD)}</td>
                            <td>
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
