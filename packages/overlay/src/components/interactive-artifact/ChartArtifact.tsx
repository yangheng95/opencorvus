import { Show, createSignal } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { ArtifactFrame } from "./ArtifactFrame"
import { createInlineVegaView } from "./inline-vega-view"
import { buildChartArtifactExports, type ChartVegaExporter } from "./chart-exports"
import { Feedback } from "../ui/Feedback"
import { t } from "../../utils/i18n"

type ChartPayload = Extract<InteractiveArtifactPayload, { renderer: "chart@1" }>

export function ChartArtifact(props: { payload: ChartPayload; stateKey: string }) {
  let host: HTMLDivElement | undefined
  const [error, setError] = createSignal("")
  const [exporter, setExporter] = createSignal<ChartVegaExporter>()
  createInlineVegaView({
    stateKey: props.stateKey,
    host: () => host,
    observed: () => host?.parentElement ?? undefined,
    source: () => props.payload.spec,
    label: () => props.payload.title,
    data: () => props.payload.data,
    actions: false,
    onViewChange: (view) => setExporter(view),
    measure: () => {
      const container = host?.parentElement
      if (!host || !container) return { width: 0, height: 0 }
      const style = getComputedStyle(host)
      const expanded = host.closest(".msg-artifact")?.matches(":popover-open")
      // Natural inline content must not feed its rendered height back into the
      // default plot size. The workspace has a real available-height boundary.
      const availableHeight = expanded ? container.clientHeight : props.payload.presentation?.height ?? parseFloat(style.minHeight)
      const width = Math.floor(container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
      const height = Math.floor(availableHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom))
      const plotHeight = !expanded && props.payload.presentation?.height !== undefined ? height : Math.max(180, height)
      return { width: width > 0 ? Math.max(120, width) : 0, height: height > 0 ? plotHeight : 0 }
    },
    error: setError,
  })
  return (
    <ArtifactFrame
      payload={props.payload}
      title={props.payload.title}
      kind="Chart"
      exportFiles={() => buildChartArtifactExports(props.payload, exporter())}
      copyText={() => JSON.stringify({ ...props.payload.spec, data: { values: props.payload.data } }, null, 2)}
    >
      <div
        class="msg-artifact-chart msg-artifact-vega msg-artifact-chart--vega"
        ref={host}
        hidden={!!error()}
        style={props.payload.presentation?.height === undefined ? undefined : {
          height: `${props.payload.presentation.height}px`, "min-height": "0", "max-height": "none",
        }}
      />
      <Show when={error()}>{message => (
        <Feedback class="msg-artifact-render-error" tone="error" title={t("chat.artifacts.render_failed")} details={message()}>
          {t("chat.artifacts.render_failed_hint")}
        </Feedback>
      )}</Show>
    </ArtifactFrame>
  )
}
