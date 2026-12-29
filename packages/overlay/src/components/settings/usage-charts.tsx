import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup } from "solid-js"
import type { OfficialUsageSource, UsageStatistics } from "@opencorvus-ai/sdk"
import { type KeyboardDelegate, createListState } from "@kobalte/core"
import {
  createUsageIntervalFormatter,
  formatDetailedCostUSD,
  targetUsageActivityBucketIndex,
} from "../../utils/format-usage"
import { formatNumber, formatPercent, localeTag, t } from "../../utils/i18n"
import { renderedListPageIndex, revealRenderedListRow } from "../../utils/rendered-list-navigation"
import { Icon } from "../ui/Icon"
import { ListboxItem, ListboxItemDescription, ListboxRoot } from "../ui/Listbox"
import { Tooltip } from "../ui/Tooltip"
import { createTooltipInputPriority } from "../ui/createTooltipInputPriority"
import { resolveUsageActivityTooltipPlacement } from "./usage-tooltip-placement"
import { selectUsageAxisTickIndices } from "./usage-axis-ticks"

const PERCENT_FRACTION_DIGITS = 1
const PERCENT_DISPLAY_STEP = 10 ** -PERCENT_FRACTION_DIGITS
const DAYS_PER_WEEK = 7

export function exactNumber(value: number): string {
  return formatNumber(value, { maximumFractionDigits: 0 })
}

function percent(value: number): string {
  return formatPercent(value, PERCENT_FRACTION_DIGITS)
}

export function UsageShare(props: { value: number }) {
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

export function dateRange(data: UsageStatistics): string {
  const formatter = new Intl.DateTimeFormat(localeTag(), {
    timeZone: data.timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
  })
  return formatter.formatRange(data.current.start, data.current.end - 1)
}

export function comparisonLabel(value: number | null): string {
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

export function UsageActivityGrid(props: { data: UsageStatistics; section: () => HTMLElement | undefined }) {
  let scrollElement: HTMLDivElement | undefined
  let timelineElement: HTMLDivElement | undefined
  let revealedRangeKey: string | undefined
  let revealFrame = 0
  const bucketElements = new Map<string, HTMLLIElement>()
  const { focusOnly, preferFocus, trackPointer } = createTooltipInputPriority()
  onCleanup(() => {
    if (revealFrame) cancelAnimationFrame(revealFrame)
  })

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
  const [visibleRange, setVisibleRange] = createSignal<{ first: number; last: number; scrollable: boolean } | null>(null)
  const measureVisibleRange = () => {
    const scroller = scrollElement
    const list = buckets()
    if (!scroller?.isConnected || list.length === 0) return
    const scrollable = scroller.scrollWidth > scroller.clientWidth + 1
    if (!scrollable) {
      setVisibleRange((prev) =>
        prev && !prev.scrollable && prev.first === 0 && prev.last === list.length - 1
          ? prev
          : { first: 0, last: list.length - 1, scrollable: false },
      )
      return
    }
    const viewport = scroller.getBoundingClientRect()
    let first = -1
    let last = -1
    for (let i = 0; i < list.length; i += 1) {
      const el = bucketElements.get(list[i]!.start.toString())
      if (!el) continue
      const rect = el.getBoundingClientRect()
      if (rect.left >= viewport.left - 1 && rect.right <= viewport.right + 1) {
        if (first === -1) first = i
        last = i
      }
    }
    if (first === -1 || last === -1) return
    setVisibleRange((prev) =>
      prev && prev.scrollable && prev.first === first && prev.last === last
        ? prev
        : { first, last, scrollable: true },
    )
  }

  const peak = createMemo(() => Math.max(0, ...buckets().map((bucket) => bucket.tokens.total)))
  const labels = createMemo(() => {
    const data = props.data
    const buckets = data.buckets
    if (buckets.length === 0) return []
    const range = visibleRange()
    if (isYear()) {
      const month = new Intl.DateTimeFormat(localeTag(), { month: "short", timeZone: data.timeZone })
      const seen = new Set<string>()
      const first = range?.scrollable ? range.first : 0
      const last = range?.scrollable ? range.last : buckets.length - 1
      return buckets.flatMap((bucket, index) => {
        const label = month.format(bucket.start)
        if (seen.has(label)) return []
        seen.add(label)
        if (range?.scrollable && (index < first || index > Math.max(first, last - 14))) return []
        return [{ index, label, align: "start" as const }]
      })
    }
    const maxTicks = range?.scrollable && scrollElement && scrollElement.clientWidth < 420 ? 3 : 4
    return selectUsageAxisTickIndices({
      total: buckets.length,
      firstVisible: range?.scrollable ? range.first : 0,
      lastVisible: range?.scrollable ? range.last : buckets.length - 1,
      maxTicks,
    }).map(({ index, align }) => ({
      index,
      align,
      label: bucketLabel(data, buckets[index]!.start),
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

  createEffect(() => {
    const data = props.data
    const first = data.buckets[0]
    const last = data.buckets.at(-1)
    if (!first || !last) return
    const key = `${data.period}:${first.start}:${last.end}`
    if (key === revealedRangeKey) return
    if (revealFrame) cancelAnimationFrame(revealFrame)
    revealFrame = requestAnimationFrame(() => {
      revealFrame = 0
      if (!scrollElement?.isConnected) return
      revealedRangeKey = key
      if (scrollElement.scrollWidth <= scrollElement.clientWidth) return
      const targetIndex = targetUsageActivityBucketIndex(data.buckets)
      if (targetIndex === null) return
      const targetBucket = data.buckets[targetIndex]
      const targetElement = targetBucket ? bucketElements.get(targetBucket.start.toString()) : undefined
      if (!targetElement) return
      const viewportRect = scrollElement.getBoundingClientRect()
      const bucketRect = targetElement.getBoundingClientRect()
      if (bucketRect.right > viewportRect.right || bucketRect.left < viewportRect.left) {
        const maxScroll = Math.max(0, scrollElement.scrollWidth - scrollElement.clientWidth)
        const targetScroll = bucketRect.right - viewportRect.right + scrollElement.scrollLeft + 16
        scrollElement.scrollLeft = Math.min(maxScroll, Math.max(0, targetScroll))
      }
      measureVisibleRange()
    })
  })

  createEffect(() => {
    const scroller = scrollElement
    props.data.buckets
    if (!scroller) return
    let scrollFrame = 0
    const scheduleMeasure = () => {
      if (scrollFrame) return
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0
        measureVisibleRange()
      })
    }
    scheduleMeasure()
    scroller.addEventListener("scroll", scheduleMeasure, { passive: true })
    let lastWidth = scroller.clientWidth
    let lastScrollWidth = scroller.scrollWidth
    let pinnedRight = scroller.scrollWidth <= scroller.clientWidth ||
      scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 4
    const trackRightEdge = () => {
      pinnedRight = scroller.scrollWidth <= scroller.clientWidth ||
        scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 4
    }
    scroller.addEventListener("scroll", trackRightEdge, { passive: true })
    let resizeFrame = 0
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!scroller.isConnected) return
            scheduleMeasure()
            const nextWidth = scroller.clientWidth
            const nextScrollWidth = scroller.scrollWidth
            if (nextWidth === lastWidth && nextScrollWidth === lastScrollWidth) return
            lastWidth = nextWidth
            lastScrollWidth = nextScrollWidth
            if (resizeFrame) cancelAnimationFrame(resizeFrame)
            resizeFrame = requestAnimationFrame(() => {
              resizeFrame = 0
              if (!scroller.isConnected) return
              const active = scroller.ownerDocument.activeElement
              if (active instanceof HTMLElement && scroller.contains(active)) {
                revealRenderedListRow(active, scroller)
                measureVisibleRange()
                return
              }
              if (pinnedRight && scroller.scrollWidth > scroller.clientWidth) {
                scroller.scrollLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
                measureVisibleRange()
              }
            })
          })
        : undefined
    observer?.observe(scroller)
    if (timelineElement) observer?.observe(timelineElement)
    onCleanup(() => {
      scroller.removeEventListener("scroll", trackRightEdge)
      scroller.removeEventListener("scroll", scheduleMeasure)
      observer?.disconnect()
      if (scrollFrame) cancelAnimationFrame(scrollFrame)
      if (resizeFrame) cancelAnimationFrame(resizeFrame)
    })
  })

  return (
    <div
      class="usage-activity"
      classList={{ "usage-activity--year": isYear() }}
      data-ui="usage-token-activity"
    >
      <div class="usage-activity__scroll" ref={scrollElement} onPointerMove={trackPointer} onPointerDown={trackPointer}>
        <div class="usage-activity__timeline" ref={timelineElement} style={{ "--usage-activity-columns": String(columnCount()) }}>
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
                  requestAnimationFrame(() => {
                    if (scrollElement?.isConnected && bucket.isConnected && bucket === scrollElement.ownerDocument.activeElement) {
                      revealRenderedListRow(bucket, scrollElement)
                      measureVisibleRange()
                    }
                  })
                })
              }
            }}
            renderItem={(item) => {
              const interval = createMemo(() => intervalLabel(item.rawValue))
              const gridRow = () => ((item.index + yearOffset()) % DAYS_PER_WEEK) + 1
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
                  placement={resolveUsageActivityTooltipPlacement({
                    isYear: isYear(),
                    gridRow: gridRow(),
                    columnIndex: item.index,
                    columnCount: columnCount(),
                  })}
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
                            "grid-row": String(gridRow()),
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
              {(item) => (
                <span data-align={item.align} style={{ "grid-column": String(column(item.index)) }}>
                  {item.label}
                </span>
              )}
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

export function TokenComposition(props: { data: UsageStatistics }) {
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
              <span class={`usage-composition__swatch usage-composition__swatch--${value.key}`} aria-hidden="true" />
              <span>{value.label}</span>
              <strong>{exactNumber(value.value)}</strong>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}

export function OfficialSourceCard(props: { source: OfficialUsageSource }) {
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
    return formatter.formatRange(period.start, period.end - 1)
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
          rel="noopener noreferrer"
        >
          {t("usage.official_docs")}
          <Icon name="channel-link" size="compact" />
        </a>
      </footer>
    </article>
  )
}
