import { For, Show, createMemo, createSignal } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { localeTag, t } from "../../utils/i18n"
import { ArtifactFrame } from "./ArtifactFrame"
import { createInlineVegaView } from "./inline-vega-view"
import { SelectControl } from "../ui/SelectControl"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../../store/conversation-ui"

type DashboardPayload = Extract<InteractiveArtifactPayload, { renderer: "dashboard@1" }>
type DashboardViewPayload = DashboardPayload["views"][number]
type DashboardRow = DashboardPayload["data"][number]
type DashboardFilter = DashboardPayload["filters"][number]
type DashboardFilterOption = { id: string; label: string; value: DashboardRow[string] | undefined }

const MAX_DASHBOARD_WIDTH = 1_600

function DashboardView(props: { view: DashboardViewPayload; data: DashboardRow[]; stateKey: string }) {
  let host: HTMLDivElement | undefined
  const [error, setError] = createSignal("")
  createInlineVegaView({
    stateKey: props.stateKey,
    host: () => host,
    observed: () => host?.parentElement ?? undefined,
    source: () => props.view.spec,
    label: () => props.view.title,
    data: () => props.data,
    measure: () => {
      const container = host?.parentElement
      if (!host || !container) return { width: 0, height: 260 }
      const style = getComputedStyle(host)
      const width = Math.min(
        Math.floor(container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
        MAX_DASHBOARD_WIDTH,
      )
      return { width: width > 0 ? width : 0, height: 260 }
    },
    error: setError,
    ready: (element, ready) => {
      if (ready) element.dataset.ready = "true"
      else delete element.dataset.ready
    },
  })
  return (
    <section class="msg-artifact-dashboard__view" data-span={props.view.span} aria-label={props.view.title}>
      <h4>{props.view.title}</h4>
      <div class="msg-artifact-vega" ref={host} hidden={!!error()} />
      <Show when={error()}>{message => (
        <Feedback class="msg-artifact-render-error" tone="error" title={t("chat.artifacts.render_failed")} details={message()}>
          {t("chat.artifacts.render_failed_hint")}
        </Feedback>
      )}</Show>
    </section>
  )
}

function DashboardFilterControl(props: {
  filter: DashboardFilter
  selected: DashboardRow[string] | undefined
  onChange: (value: DashboardRow[string] | undefined) => void
}) {
  const options = createMemo<DashboardFilterOption[]>(() => {
    const numbers = new Intl.NumberFormat(localeTag(), { maximumSignificantDigits: 21 })
    return [
      { id: "all", label: t("artifact.dashboard.all"), value: undefined },
      ...props.filter.values.map((value, index) => ({
        id: String(index),
        label: t("artifact.dashboard.typed_value", {
          type: value === null ? t("artifact.dashboard.type_null")
            : typeof value === "string" ? t("artifact.dashboard.type_text")
              : typeof value === "number" ? t("artifact.dashboard.type_number")
                : t("artifact.dashboard.type_boolean"),
          value: value === "" ? t("artifact.dashboard.empty_text")
            : typeof value === "number" ? numbers.format(value) : JSON.stringify(value),
        }),
        value,
      })),
    ]
  })
  const selectedOption = createMemo(
    () => options().find((option) => Object.is(option.value, props.selected)) ?? options()[0]!,
  )

  return (
    <label>
      <span>{props.filter.label}</span>
      <SelectControl<DashboardFilterOption>
        class="msg-artifact-dashboard__filter-control"
        options={options()}
        value={selectedOption()}
        onChange={(option) => props.onChange(option?.value)}
        optionValue="id"
        optionTextValue="label"
        renderValue={(option) => option?.label ?? t("artifact.dashboard.all")}
        renderOptionLabel={(option) => option.label}
        triggerTitle={selectedOption().label}
        ariaLabel={props.filter.label}
        disallowEmptySelection
      />
    </label>
  )
}

export function DashboardArtifact(props: { payload: DashboardPayload; stateKey: string }) {
  const numbers = createMemo(() => new Intl.NumberFormat(localeTag(), { maximumSignificantDigits: 21 }))
  const percentages = createMemo(() => new Intl.NumberFormat(localeTag(), { style: "percent", maximumFractionDigits: 1 }))
  const [expanded, setExpanded] = createSignal(false)
  const filters = createMemo(() => ({ ...conversationArtifactDisplayState(props.stateKey)?.dashboardFilters }))
  const selectedFilter = (id: string) => Object.hasOwn(filters(), id) ? filters()[id] : undefined
  const setFilters = (dashboardFilters: Record<string, DashboardRow[string] | undefined>) =>
    setConversationArtifactDisplayState(props.stateKey, { dashboardFilters })
  const hasActiveFilters = createMemo(() =>
    props.payload.filters.some((filter) => selectedFilter(filter.id) !== undefined),
  )
  const filtered = createMemo(() =>
    props.payload.data.filter((row) =>
      props.payload.filters.every((filter) => {
        const selected = selectedFilter(filter.id)
        return selected === undefined || Object.is(row[filter.field], selected)
      }),
    ),
  )

  return (
    <ArtifactFrame
      payload={props.payload}
      title={props.payload.title}
      kind="Dashboard"
      elementRef={(frame) => frame.addEventListener("toggle", () => setExpanded(frame.matches(":popover-open")))}
    >
      <div
        class="msg-artifact-dashboard"
        style={expanded() || props.payload.presentation?.height === undefined ? undefined : {
          height: `${props.payload.presentation.height}px`, overflow: "auto",
        }}
      >
        <Show when={props.payload.metrics.length}>
          <Show when={props.payload.filters.length > 0 && hasActiveFilters()}>
            <p class="msg-artifact-dashboard__metrics-scope" role="note" data-ui="dashboard-metrics-scope">
              {t("artifact.dashboard.metrics_unfiltered_scope", {
                total: numbers().format(props.payload.data.length),
              })}
            </p>
          </Show>
          <div class="msg-artifact-dashboard__metrics">
            <For each={props.payload.metrics}>
              {(metric) => (
                <div class="msg-artifact-dashboard__metric" data-metric-id={metric.id}>
                  <span>{metric.label}</span>
                  <strong>
                    {typeof metric.value === "number" ? numbers().format(metric.value) : metric.value}
                    {metric.unit ? ` ${metric.unit}` : ""}
                  </strong>
                  <Show when={metric.delta !== undefined}>
                    <small data-direction={metric.delta! < 0 ? "down" : "up"}>
                      {metric.delta! > 0 ? "+" : ""}
                      {percentages().format(metric.delta!)}
                    </small>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.payload.filters.length}>
          <div class="msg-artifact-dashboard__filters">
            <For each={props.payload.filters}>
              {(filter) => (
                <DashboardFilterControl
                  filter={filter}
                  selected={selectedFilter(filter.id)}
                  onChange={(value) => setFilters({ ...filters(), [filter.id]: value })}
                />
              )}
            </For>
            <span role="status" aria-live="polite">
              {t("artifact.dashboard.rows", {
                visible: numbers().format(filtered().length),
                total: numbers().format(props.payload.data.length),
              })}
            </span>
            <Button variant="ghost" size="sm" tone="neutral" onClick={() => setFilters({})}>
              {t("artifact.dashboard.clear_filters")}
            </Button>
          </div>
        </Show>
        <Show when={filtered().length > 0} fallback={
          <Feedback tone="info" title={t("artifact.dashboard.empty")}>
            {t("artifact.dashboard.empty_hint")}
          </Feedback>
        }>
          <div class="msg-artifact-dashboard__views">
            <For each={props.payload.views}>{(view) => <DashboardView stateKey={JSON.stringify([props.stateKey, view.id])} view={view} data={filtered()} />}</For>
          </div>
        </Show>
      </div>
    </ArtifactFrame>
  )
}
