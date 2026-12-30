import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  createChart,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type UTCTimestamp,
} from "lightweight-charts"
import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { projectCandlestickSeries } from "@opencorvus-ai/util/candlestick-series"
import {
  BASE_CANDLE_MAX_BAR_SPACING,
  artifactCandlestickVolumeData,
  computeCandlestickFitLayout,
  computeCandlestickKeyboardRange,
  createArtifactCandlestickPresentation,
} from "../../services/artifact-candlestick"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { observeAppliedTheme, themeColor } from "../../services/theme"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { ArtifactFrame } from "./ArtifactFrame"
import { captureApiAuthority } from "../../services/api"
import { artifactCandlestickPosition, setArtifactCandlestickPosition } from "../../store/conversation-ui"
import { attachArtifactWheelZoomGuard } from "./wheel-zoom-guard"

type CandlestickPayload = Extract<InteractiveArtifactPayload, { renderer: "candlestick@1" }>

export function CandlestickArtifact(props: { payload: CandlestickPayload; stateKey: string }) {
  const projection = createMemo(() => projectCandlestickSeries(props.payload.series))
  const series = () => {
    const current = projection()
    return current.kind === "series" ? current.series : undefined
  }
  const projectionMessage = () => {
    const current = projection()
    if (current.kind === "series") return ""
    const numbers = new Intl.NumberFormat(localeTag())
    if (current.kind === "time-out-of-range") return t("artifact.candlestick.time_out_of_range", {
      row: numbers.format(current.row),
      time: numbers.format(current.time),
      maxTime: numbers.format(current.maxTime),
    })
    const presentation = createArtifactCandlestickPresentation(props.payload.series, localeTag())
    return t("artifact.candlestick.duplicate_time", {
      first: numbers.format(current.rows[0]),
      second: numbers.format(current.rows[1]),
      time: presentation.formatTime(current.time),
    })
  }
  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Candlestick">
      <Show when={series()} fallback={<div class="msg-artifact-state msg-tool-error" role="alert">{projectionMessage()}</div>}>
        {(points) => <CandlestickChart stateKey={props.stateKey} series={points()} height={props.payload.presentation?.height ?? 320} />}
      </Show>
    </ArtifactFrame>
  )
}

function CandlestickChart(props: { series: CandlestickPayload["series"]; height: number; stateKey: string }) {
  let container!: HTMLDivElement
  let readoutEl: HTMLDivElement | undefined
  const [compactPlotHeight, setCompactPlotHeight] = createSignal<number | undefined>(undefined)
  let currentChart: IChartApi | undefined
  let currentCandles: ISeriesApi<"Candlestick"> | undefined
  let currentVolume: ISeriesApi<"Histogram"> | undefined
  let fitted = true
  let gestureRange: { from: number; to: number } | undefined
  let gestureFrame: number | undefined
  function endGesture() {
    if (gestureFrame !== undefined) cancelAnimationFrame(gestureFrame)
    gestureFrame = undefined
    gestureRange = undefined
  }
  function watchGesture(range: { from: number; to: number } | null) {
    if (!fitted || !range) return
    gestureRange ??= range
    if (gestureFrame !== undefined) cancelAnimationFrame(gestureFrame)
    // Range notifications can arrive on the chart's next paint.
    gestureFrame = requestAnimationFrame(() => { gestureFrame = requestAnimationFrame(endGesture) })
  }
  let steppingKeyboard = false
  const fitData = () => {
    endGesture()
    fitted = true
    if (!currentChart) return
    const timeScale = currentChart.timeScale()
    const plotWidth = Math.max(1, timeScale.width() || container.clientWidth)
    const layout = computeCandlestickFitLayout({ plotWidth, barCount: props.series.length })
    timeScale.applyOptions({
      maxBarSpacing: layout.maxBarSpacing,
      fixLeftEdge: layout.fixEdges,
      fixRightEdge: layout.fixEdges,
    })
    if (layout.visibleRange) {
      timeScale.setVisibleLogicalRange(layout.visibleRange)
    } else {
      timeScale.fitContent()
    }
  }
  const presentation = createMemo(() => createArtifactCandlestickPresentation(props.series, localeTag()))
  const pointsByTime = createMemo(() => new Map(props.series.map((point) => [point.time, point])))
  const [crosshairTime, setCrosshairTime] = createSignal<number>()
  const currentPoint = () => crosshairTime() === undefined
    ? props.series.at(-1)!
    : pointsByTime().get(crosshairTime()!)!
  const stepRecord = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !props.series.length) return
    const currentIndex =
      crosshairTime() === undefined
        ? props.series.length - 1
        : props.series.findIndex((point) => point.time === crosshairTime())
    let nextIndex: number
    switch (event.key) {
      case "ArrowLeft":
        nextIndex = Math.max(0, (currentIndex < 0 ? props.series.length - 1 : currentIndex) - 1)
        break
      case "ArrowRight":
        nextIndex = Math.min(props.series.length - 1, (currentIndex < 0 ? 0 : currentIndex) + 1)
        break
      case "Home":
        nextIndex = 0
        break
      case "End":
        nextIndex = props.series.length - 1
        break
      case "Escape":
        if (crosshairTime() === undefined) return
        event.preventDefault()
        setCrosshairTime(undefined)
        currentChart?.clearCrosshairPosition()
        return
      default:
        return
    }
    event.preventDefault()
    const target = props.series[nextIndex]!
    if (currentChart && currentCandles) {
      steppingKeyboard = true
      try {
        const visibleRange = currentChart.timeScale().getVisibleLogicalRange()
        const nextRange = computeCandlestickKeyboardRange(visibleRange, nextIndex, props.series.length)
        if (nextRange) {
          watchGesture(visibleRange)
          currentChart.timeScale().setVisibleLogicalRange(nextRange)
        }
        currentChart.setCrosshairPosition(target.close, target.time as UTCTimestamp, currentCandles)
      } finally {
        steppingKeyboard = false
      }
    }
    setCrosshairTime(target.time)
  }
  createEffect(() => {
    const next = presentation()
    const volumeTitle = t("artifact.candlestick.volume")
    currentChart?.applyOptions({
      localization: { locale: next.locale, timeFormatter: (time) => next.formatTime(time as UTCTimestamp) },
    })
    currentCandles?.applyOptions({ priceFormat: next.priceFormat })
    currentVolume?.applyOptions({ title: volumeTitle })
  })

  onMount(() => {
    const owner = { id: props.stateKey, authority: captureApiAuthority() }
    const position = artifactCandlestickPosition(owner.id, owner.authority)
    const restoreCustomRange = position && !position.fitted ? position : undefined
    const stopWheelGuard = attachArtifactWheelZoomGuard(container)
    const theme = () => {
      // CSS means Cascading Style Sheets. The active theme is the only chart palette owner.
      const color = (token: `--${string}`) => themeColor(container, token)
      return {
        backgroundColor: color("--surface-inset"),
        textColor: color("--text-soft"),
        gridColor: color("--border"),
        scaleBorderColor: color("--border-strong"),
        upColor: color("--chart-candle-up"),
        downColor: color("--chart-candle-down"),
        upVolumeColor: color("--chart-volume-up"),
        downVolumeColor: color("--chart-volume-down"),
      }
    }
    const initial = theme()
    const initialPresentation = presentation()
    const chart = createChart(container, {
      width: Math.max(1, container.clientWidth),
      height: Math.max(1, container.clientHeight),
      localization: {
        locale: initialPresentation.locale,
        timeFormatter: (time) => initialPresentation.formatTime(time as UTCTimestamp),
      },
      layout: {
        background: { type: ColorType.Solid, color: initial.backgroundColor },
        textColor: initial.textColor,
        panes: { separatorColor: initial.gridColor, separatorHoverColor: initial.scaleBorderColor },
      },
      grid: {
        vertLines: { color: initial.gridColor },
        horzLines: { color: initial.gridColor },
      },
      rightPriceScale: {
        borderColor: initial.scaleBorderColor,
        scaleMargins: { top: 0.08, bottom: 0.08 },
        entireTextOnly: true,
      },
      timeScale: {
        borderColor: initial.scaleBorderColor,
        timeVisible: true,
        maxBarSpacing: BASE_CANDLE_MAX_BAR_SPACING,
        fixLeftEdge: true,
        fixRightEdge: true,
      },
    })
    const candles = chart.addSeries(CandlestickSeries, {
      priceFormat: initialPresentation.priceFormat,
      upColor: initial.upColor,
      downColor: initial.downColor,
      borderVisible: false,
      wickUpColor: initial.upColor,
      wickDownColor: initial.downColor,
    })
    currentChart = chart
    currentCandles = candles
    candles.setData(
      props.series.map((point) => ({
        time: point.time as UTCTimestamp,
        open: point.open,
        high: point.high,
        low: point.low,
        close: point.close,
      })) as CandlestickData<UTCTimestamp>[],
    )
    const readCrosshair = (event: MouseEventParams) => {
      if (steppingKeyboard) return
      const time = event.time
      setCrosshairTime(event.point && typeof time === "number" && event.seriesData.has(candles) && pointsByTime().has(time)
        ? time
        : undefined)
    }
    chart.subscribeCrosshairMove(readCrosshair)
    const volume = props.series.some((point) => point.volume !== undefined)
      ? chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, title: t("artifact.candlestick.volume") }, 1)
      : undefined
    if (volume) {
      currentVolume = volume
      candles.getPane().setStretchFactor(4)
      volume.getPane().setStretchFactor(1)
      volume.setData(
        artifactCandlestickVolumeData(props.series, { up: initial.upVolumeColor, down: initial.downVolumeColor }),
      )
    }
    const stopThemeObserver = observeAppliedTheme(() => {
      const next = theme()
      chart.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: next.backgroundColor },
          textColor: next.textColor,
          panes: { separatorColor: next.gridColor, separatorHoverColor: next.scaleBorderColor },
        },
        grid: {
          vertLines: { color: next.gridColor },
          horzLines: { color: next.gridColor },
        },
        rightPriceScale: { borderColor: next.scaleBorderColor },
        timeScale: { borderColor: next.scaleBorderColor },
      })
      candles.applyOptions({
        upColor: next.upColor,
        downColor: next.downColor,
        wickUpColor: next.upColor,
        wickDownColor: next.downColor,
      })
      volume?.setData(
        artifactCandlestickVolumeData(props.series, { up: next.upVolumeColor, down: next.downVolumeColor }),
      )
    })
    let initialViewPending = true
    fitted = !restoreCustomRange
    const scale = chart.timeScale()
    const startGesture = (event: Event) => {
      if (!fitted || initialViewPending || (event instanceof PointerEvent && !event.buttons)) return
      watchGesture(scale.getVisibleLogicalRange())
    }
    const onRange = (range: { from: number; to: number } | null) => {
      if (!gestureRange || !range || (range.from === gestureRange.from && range.to === gestureRange.to)) return
      fitted = false
      endGesture()
    }
    scale.subscribeVisibleLogicalRangeChange(onRange)
    const gestures = ["pointermove", "wheel", "touchmove"] as const
    for (const type of gestures) container.addEventListener(type, startGesture, { capture: true, passive: true })
    const resizeObserver = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width)
      const height = Math.floor(entry.contentRect.height)
      if (width <= 0 || height <= 0) return
      // Resize synchronously so timeScale width settles before fitContent computes barSpacing.
      endGesture()
      chart.resize(width, height, true)
      if (initialViewPending) {
        if (restoreCustomRange) {
          const plotWidth = Math.max(1, chart.timeScale().width() || width)
          const layout = computeCandlestickFitLayout({ plotWidth, barCount: props.series.length })
          const allowUnboundedEdges =
            !layout.fixEdges || restoreCustomRange.from < 0 || restoreCustomRange.to > props.series.length - 1
          chart.timeScale().applyOptions({
            maxBarSpacing: layout.maxBarSpacing,
            fixLeftEdge: !allowUnboundedEdges,
            fixRightEdge: !allowUnboundedEdges,
          })
          chart.timeScale().setVisibleLogicalRange(restoreCustomRange)
        } else {
          fitData()
        }
        initialViewPending = false
        container.dataset.ready = "true"
      } else if (fitted) {
        fitData()
      }
    })
    resizeObserver.observe(container)
    const compactInspectorBody = container.closest<HTMLElement>(
      ".artifact-space-inspector:not([data-expanded='true']) .artifact-space-inspector__body",
    )
    const syncCompactPlotHeight = () => {
      const inspector = container.closest<HTMLElement>(".artifact-space-inspector")
      if (!compactInspectorBody || !inspector || inspector.dataset.expanded === "true") {
        setCompactPlotHeight(undefined)
        return
      }
      const paneHeight = compactInspectorBody.clientHeight
      const readoutHeight = readoutEl?.getBoundingClientRect().height ?? 0
      const headerHeight =
        container.closest<HTMLElement>(".msg-artifact")?.querySelector<HTMLElement>(".msg-artifact__header")
          ?.getBoundingClientRect().height ?? 0
      if (paneHeight <= 0) return
      const uiScale = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1
      const maxPlot = Math.round(props.height * uiScale)
      const available = Math.floor(paneHeight - readoutHeight - headerHeight - 24)
      if (available < maxPlot) {
        setCompactPlotHeight(Math.max(180, available))
      } else {
        setCompactPlotHeight(undefined)
      }
    }
    syncCompactPlotHeight()
    const compactObserver = compactInspectorBody ? new ResizeObserver(syncCompactPlotHeight) : undefined
    if (compactObserver && compactInspectorBody) {
      compactObserver.observe(compactInspectorBody)
      if (readoutEl) compactObserver.observe(readoutEl)
    }
    onCleanup(() => {
      compactObserver?.disconnect()
      currentChart = undefined
      currentCandles = undefined
      currentVolume = undefined
      stopWheelGuard()
      stopThemeObserver()
      resizeObserver.disconnect()
      endGesture()
      scale.unsubscribeVisibleLogicalRangeChange(onRange)
      for (const type of gestures) container.removeEventListener(type, startGesture, true)
      chart.unsubscribeCrosshairMove(readCrosshair)
      try {
        const range = initialViewPending ? null : chart.timeScale().getVisibleLogicalRange()
        if (range) setArtifactCandlestickPosition(owner.id, { from: range.from, to: range.to, fitted }, owner.authority)
      } finally {
        chart.remove()
      }
    })
  })

  return (
    <>
      <div
        class="msg-artifact-candlestick__readout"
        aria-live="polite"
        ref={(element) => {
          readoutEl = element
        }}
      >
        <div class="msg-artifact-candlestick__record">
          <span>{t(crosshairTime() === undefined ? "artifact.candlestick.latest" : "artifact.candlestick.crosshair")}</span>
          <time dateTime={new Date(currentPoint().time * 1000).toISOString()}>{presentation().formatTime(currentPoint().time)}</time>
          <Button class="msg-artifact-candlestick__fit" variant="ghost" size="sm" tone="neutral" onClick={fitData}>
            {t("artifact.candlestick.fit_data")}
          </Button>
        </div>
        <dl class="msg-artifact-candlestick__values">
          <div><dt>{t("artifact.candlestick.open")}</dt><dd>{presentation().formatPrice(currentPoint().open)}</dd></div>
          <div><dt>{t("artifact.candlestick.high")}</dt><dd>{presentation().formatPrice(currentPoint().high)}</dd></div>
          <div><dt>{t("artifact.candlestick.low")}</dt><dd>{presentation().formatPrice(currentPoint().low)}</dd></div>
          <div><dt>{t("artifact.candlestick.close")}</dt><dd>{presentation().formatPrice(currentPoint().close)}</dd></div>
          <div><dt>{t("artifact.candlestick.volume")}</dt><dd>{currentPoint().volume === undefined
            ? t("artifact.candlestick.not_provided")
            : presentation().formatVolume(currentPoint().volume!)}</dd></div>
        </dl>
      </div>
      <div
        class="msg-artifact-chart"
        ref={container}
        data-chart="candlestick"
        role="region"
        tabIndex={0}
        aria-label={t("artifact.candlestick.crosshair")}
        onFocus={() => {
          if (readoutEl?.isConnected) {
            readoutEl.scrollIntoView({ block: "nearest", inline: "nearest" })
          }
        }}
        onKeyDown={stepRecord}
        style={{
          height:
            compactPlotHeight() !== undefined
              ? `${compactPlotHeight()}px`
              : `calc(${props.height}px * var(--ui-scale))`,
        }}
      />
    </>
  )
}
