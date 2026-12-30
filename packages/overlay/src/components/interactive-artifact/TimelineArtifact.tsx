import { allowsMotion } from "../../utils/motion"
import { Timeline } from "vis-timeline"
import "vis-timeline/styles/vis-timeline-graph2d.css"
import { Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup, onMount } from "solid-js"
import {
  artifactTimelineData,
  computeFittedTimelineWindow,
  computeReadableTimelineAxis,
  computeRevealTimelineWindow,
  createArtifactTimelinePresentation,
  timelineAxisLabelClipped,
  timelineAxisMajorSampleLabel,
  timelineAxisSampleLabel,
} from "../../services/artifact-timeline"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { localeTag, t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { ArtifactFrame } from "./ArtifactFrame"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import { artifactTimelinePosition, setArtifactTimelinePosition } from "../../store/conversation-ui"

type TimelinePayload = Extract<InteractiveArtifactPayload, { renderer: "timeline@1" }>
type TimelineItem = TimelinePayload["items"][number]

function safeTextTemplate(item?: { id?: unknown; content?: unknown } | null): HTMLElement {
  const element = document.createElement("span")
  if (item?.id != null) element.dataset.timelineItemId = String(item.id)
  element.textContent = String(item?.content ?? "")
  return element
}

function timelineItemEnd(item: TimelineItem): string | undefined {
  return "end" in item ? item.end : undefined
}

export function TimelineArtifact(props: { payload: TimelinePayload; stateKey: string }) {
  let host: HTMLDivElement | undefined
  let detailElement: HTMLDivElement | undefined
  let timeline: Timeline | undefined
  let resizeObserver: ResizeObserver | undefined
  let scaleObserver: MutationObserver | undefined
  let readingOwner: { id: string; authority: ApiAuthority } | undefined
  let fitted = true
  let fitScope: "authored" | "all" = "all"
  let lastAxisKey = ""
  let pruneRaf = 0
  const pruneClippedAxisLabels = () => {
    if (!host) return
    const panels = host.querySelectorAll<HTMLElement>(".vis-panel.vis-top, .vis-panel.vis-bottom")
    for (const panel of panels) {
      const panelRect = panel.getBoundingClientRect()
      if (panelRect.width <= 0) continue
      const labels = panel.querySelectorAll<HTMLElement>(".vis-time-axis .vis-text")
      for (const label of labels) {
        const text = label.textContent?.trim()
        if (!text) {
          label.style.removeProperty("visibility")
          label.removeAttribute("aria-hidden")
          continue
        }
        const labelRect = label.getBoundingClientRect()
        let rect = labelRect
        if (typeof document.createRange === "function" && label.firstChild) {
          const range = document.createRange()
          range.selectNodeContents(label)
          const rangeRect = range.getBoundingClientRect()
          if (rangeRect.width > 0) rect = rangeRect
        }
        const clipBounds = {
          left: Math.max(panelRect.left, labelRect.left),
          right: Math.min(panelRect.right, labelRect.right),
        }
        const clipped = timelineAxisLabelClipped(rect, clipBounds, 1)
        if (clipped) {
          label.style.visibility = "hidden"
          label.setAttribute("aria-hidden", "true")
        } else {
          label.style.removeProperty("visibility")
          label.removeAttribute("aria-hidden")
        }
      }
    }
  }
  const schedulePruneClippedAxisLabels = () => {
    pruneClippedAxisLabels()
    if (pruneRaf) cancelAnimationFrame(pruneRaf)
    pruneRaf = requestAnimationFrame(() => {
      pruneRaf = 0
      pruneClippedAxisLabels()
    })
  }
  const measureAxisTickSpacing = (locale: string) => {
    const measureTier = (selector: string) => {
      const sampleEl = host?.querySelector<HTMLElement>(selector) ?? host
      const cs = sampleEl ? getComputedStyle(sampleEl) : undefined
      const fontSize = parseFloat(cs?.fontSize ?? "") || 12
      const font =
        cs?.font && cs.font.trim().length > 0
          ? cs.font
          : `${cs?.fontWeight || "400"} ${fontSize}px ${cs?.fontFamily || "sans-serif"}`
      const padX =
        sampleEl && sampleEl !== host
          ? (parseFloat(cs?.paddingLeft ?? "0") || 0) + (parseFloat(cs?.paddingRight ?? "0") || 0)
          : Math.ceil(fontSize * 0.75)
      const gap = Math.ceil(fontSize * 0.85)
      const canvas = document.createElement("canvas")
      const ctx = canvas.getContext("2d")
      if (ctx) ctx.font = font
      return {
        fontSize,
        padX,
        measure: (label: string) => {
          if (!label) return 0
          const textWidth = ctx ? ctx.measureText(label).width : label.length * fontSize * 0.65
          return Math.ceil(textWidth + padX + gap)
        },
      }
    }
    const minor = measureTier(".vis-time-axis .vis-text.vis-minor")
    const major = measureTier(".vis-time-axis .vis-text.vis-major")
    return {
      signature: `${locale}:${Math.round(minor.fontSize * 10)}:${Math.round(minor.padX)}:${Math.round(major.fontSize * 10)}:${Math.round(major.padX)}`,
      minTickFor: (scale: Parameters<typeof timelineAxisSampleLabel>[0]) =>
        minor.measure(timelineAxisSampleLabel(scale, locale)),
      minMajorTickFor: (scale: Parameters<typeof timelineAxisMajorSampleLabel>[0]) =>
        major.measure(timelineAxisMajorSampleLabel(scale, locale)),
    }
  }
  const applyReadableAxis = (startMs: number, endMs: number, centerWidth?: number) => {
    if (!timeline || !host) return
    const width = centerWidth ?? host.querySelector<HTMLElement>(".vis-panel.vis-center")?.getBoundingClientRect().width ?? 0
    if (width <= 0) return
    const measured = measureAxisTickSpacing(localeTag())
    const axis = computeReadableTimelineAxis(endMs - startMs, width, measured.minTickFor, measured.minMajorTickFor)
    const key = `${measured.signature}:${axis ? `${axis.scale}:${axis.step}` : "auto"}`
    if (key === lastAxisKey) return
    lastAxisKey = key
    timeline.setOptions({ timeAxis: axis })
  }
  const measuredWidths = new Map<string, number>()
  const keyboardHintID = createUniqueId()
  const [selectedID, setSelectedID] = createSignal<string>()
  const selected = createMemo(() => props.payload.items.find((item) => item.id === selectedID()))
  const selectedGroup = createMemo(() => props.payload.groups?.find((group) => group.id === selected()?.group))
  const navigableItems = createMemo(() =>
    props.payload.items
      .filter((item) => item.kind === "point" || item.kind === "range")
      .sort((left, right) => Date.parse(left.start) - Date.parse(right.start)),
  )
  const presentation = createMemo(() => createArtifactTimelinePresentation(localeTag()))
  const data = createMemo(() => artifactTimelineData(props.payload, t("artifact.timeline.ungrouped")))
  createEffect(() => {
    const { moment, format } = presentation()
    const { groups } = data()
    timeline?.setOptions({ moment, format })
    if (groups.length) timeline?.setGroups(groups)
    if (timeline && host) {
      const current = timeline.getWindow()
      applyReadableAxis(current.start.getTime(), current.end.getTime())
      timeline.redraw()
      schedulePruneClippedAxisLabels()
    }
  })
  const collectItemWidths = (): boolean => {
    if (!host) return false
    let changed = false
    for (const element of host.querySelectorAll<HTMLElement>(".vis-panel.vis-center .vis-item")) {
      const id = element.querySelector<HTMLElement>("[data-timeline-item-id]")?.dataset.timelineItemId
      if (!id) continue
      const rect = element.getBoundingClientRect()
      const content = element.querySelector<HTMLElement>(".vis-item-content")
      const contentRect = content?.getBoundingClientRect()
      const width = Math.ceil(Math.max(rect.width, contentRect ? contentRect.right - rect.left : 0))
      const previous = measuredWidths.get(id) ?? 0
      if (width > 0 && Math.abs(width - previous) >= 1) {
        measuredWidths.set(id, width)
        changed = true
      }
    }
    return changed
  }
  const authoredViewport = () => {
    const vp = props.payload.viewport
    if (!vp) return undefined
    const start = Date.parse(vp.start)
    const end = Date.parse(vp.end)
    return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : undefined
  }
  const fitAll = (animation: boolean, scope: "authored" | "all" = "all") => {
    if (!timeline || !host) return
    fitted = true
    fitScope = scope
    const viewport = scope === "authored" ? authoredViewport() : undefined
    collectItemWidths()
    const nonBackground = props.payload.items.filter((item) => item.kind !== "background")
    if (!viewport && nonBackground.some((item) => !measuredWidths.has(item.id))) {
      timeline.fit({ animation: false })
      collectItemWidths()
    }
    const centerWidth = host.querySelector<HTMLElement>(".vis-panel.vis-center")?.getBoundingClientRect().width ?? 0
    if (centerWidth <= 0) {
      if (!viewport) timeline.fit({ animation: animation && allowsMotion() })
      return
    }
    const solveWindow = () =>
      computeFittedTimelineWindow({
        canvasWidth: centerWidth,
        viewport,
        items: props.payload.items.map((item) => ({
          start: Date.parse(item.start),
          end: timelineItemEnd(item) ? Date.parse(timelineItemEnd(item)!) : undefined,
          kind: item.kind,
          pixelWidth: measuredWidths.get(item.id) ?? 0,
        })),
      })
    const windowRange = solveWindow()
    if (windowRange) {
      const animate = animation && allowsMotion()
      applyReadableAxis(windowRange.start, windowRange.end, centerWidth)
      timeline.setWindow(windowRange.start, windowRange.end, { animation: animate })
      if (!animate && collectItemWidths()) {
        const refined = solveWindow()
        if (refined && (refined.start !== windowRange.start || refined.end !== windowRange.end)) {
          applyReadableAxis(refined.start, refined.end, centerWidth)
          timeline.setWindow(refined.start, refined.end, { animation: false })
        }
      }
      schedulePruneClippedAxisLabels()
      return
    }
    if (!viewport) {
      timeline.fit({ animation: animation && allowsMotion() })
      schedulePruneClippedAxisLabels()
    }
  }
  const syncSelection = () => {
    const id = timeline?.getSelection()[0]
    setSelectedID(id == null ? undefined : String(id))
  }
  const revealItem = (id: string, preserveVisibleWindow: boolean) => {
    if (!timeline) return
    const item = navigableItems().find((candidate) => candidate.id === id)
    if (item) {
      collectItemWidths()
      const centerWidth = host?.querySelector<HTMLElement>(".vis-panel.vis-center")?.getBoundingClientRect().width ?? 0
      const windowRange = timeline.getWindow()
      const startMs = Date.parse(item.start)
      const endMs = timelineItemEnd(item) ? Date.parse(timelineItemEnd(item)!) : undefined
      if (centerWidth > 0 && Number.isFinite(startMs)) {
        const nextWindow = computeRevealTimelineWindow({
          currentStart: windowRange.start.getTime(),
          currentEnd: windowRange.end.getTime(),
          itemStart: startMs,
          itemEnd: endMs,
          kind: item.kind,
          pixelWidth: measuredWidths.get(id) ?? 0,
          canvasWidth: centerWidth,
          preserveVisibleWindow,
        })
        if (!nextWindow) return
        fitted = false
        applyReadableAxis(nextWindow.start, nextWindow.end, centerWidth)
        timeline.setWindow(nextWindow.start, nextWindow.end, { animation: allowsMotion() })
        return
      }
      if (preserveVisibleWindow) {
        const winStart = windowRange.start.getTime()
        const winEnd = windowRange.end.getTime()
        if (Number.isFinite(startMs) && startMs >= winStart && (endMs ?? startMs) <= winEnd) return
      }
    }
    // Always pan without zooming so point milestones (0 duration) never collapse
    // a multi-month overview into vis-timeline's 60s zoomMin window.
    timeline.focus(id, { animation: allowsMotion(), zoom: false })
  }
  const locateSelected = () => {
    const item = selected()
    if (item) revealItem(item.id, false)
  }
  const focusTimelineHost = () => {
    if (!host || !navigableItems().length) return
    if (host.ownerDocument.activeElement !== host) {
      host.focus({ preventScroll: true })
    }
  }
  const navigate = (event: KeyboardEvent) => {
    if (
      !timeline ||
      !(event.currentTarget instanceof HTMLElement) ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target) ||
      event.defaultPrevented ||
      isImeKeyboardEvent(event) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) return
    const items = navigableItems()
    if (!items.length) return
    const current = items.findIndex((item) => item.id === selectedID())
    let next: number
    switch (event.key) {
      case "ArrowLeft": next = current < 0 ? items.length - 1 : Math.max(0, current - 1); break
      case "ArrowRight": next = Math.min(items.length - 1, current + 1); break
      case "Home": next = 0; break
      case "End": next = items.length - 1; break
      default: return
    }
    event.preventDefault()
    const targetID = items[next]!.id
    timeline.setSelection([targetID])
    revealItem(targetID, true)
    syncSelection()
    window.requestAnimationFrame(() => {
      const detailHeading = detailElement?.querySelector<HTMLElement>("strong") ?? detailElement
      if (detailHeading?.isConnected) {
        detailHeading.scrollIntoView({ block: "nearest", inline: "nearest" })
      }
      const selectedMarker = host?.querySelector<HTMLElement>(".vis-item.vis-selected")
      if (selectedMarker?.isConnected) {
        const scrollPane = host?.closest<HTMLElement>(
          ".right-dock-artifact-activity, .artifact-space-inspector__body, .msg-artifact__body",
        )
        if (scrollPane) {
          const paneRect = scrollPane.getBoundingClientRect()
          const markerRect = selectedMarker.getBoundingClientRect()
          if (markerRect.top < paneRect.top || markerRect.bottom > paneRect.bottom) {
            selectedMarker.scrollIntoView({ block: "nearest", inline: "nearest" })
          }
        } else {
          selectedMarker.scrollIntoView({ block: "nearest", inline: "nearest" })
        }
      }
    })
  }

  onMount(() => {
    if (!host) return
    const owner = { id: props.stateKey, authority: captureApiAuthority() }
    const position = artifactTimelinePosition(owner.id, owner.authority)
    const restoreCustomWindow = position && !position.fitted ? position.window : undefined
    fitted = !restoreCustomWindow
    fitScope = position?.fitScope ?? (props.payload.viewport ? "authored" : "all")
    const viewport = restoreCustomWindow ?? (fitScope === "authored" ? props.payload.viewport : undefined)
    let lastCenterWidth = 0
    let lastHostHeight = 0
    const syncViewportHeight = () => {
      if (!timeline || !host) return
      const expanded = Boolean(host.closest("[data-artifact-workspace]:popover-open"))
      if (!expanded) {
        if (lastHostHeight !== 0) {
          lastHostHeight = 0
          timeline.setOptions({ minHeight: 280, maxHeight: 520 })
        }
        return
      }
      const cs = getComputedStyle(host)
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
      const available = Math.floor(host.clientHeight - padY)
      if (available > 120 && Math.abs(available - lastHostHeight) >= 2) {
        lastHostHeight = available
        timeline.setOptions({ minHeight: Math.min(200, available), maxHeight: available })
      }
    }
    const { items, groups } = data()
    const timestamps = props.payload.items.flatMap((item) => {
      const start = Date.parse(item.start)
      const rawEnd = timelineItemEnd(item)
      const end = rawEnd ? Date.parse(rawEnd) : start
      return [start, end].filter(Number.isFinite)
    })
    const authored = authoredViewport()
    if (authored) timestamps.push(authored.start, authored.end)
    const spanMs = timestamps.length > 1 ? Math.max(...timestamps) - Math.min(...timestamps) : 0
    const zoomMax = Math.max(315_576_000_000, Math.ceil(spanMs * 1.5))
    const options = {
      moment: presentation().moment,
      format: presentation().format,
      autoResize: false,
      editable: false,
      selectable: true,
      multiselect: false,
      moveable: true,
      zoomable: true,
      verticalScroll: true,
      zoomKey: "ctrlKey" as const,
      stack: true,
      showCurrentTime: false,
      // Dual axes and top-aligned items keep native focus stable across redraws.
      orientation: { axis: "both", item: "top" } as const,
      minHeight: 280,
      maxHeight: 520,
      margin: { item: 12, axis: 8 },
      template: safeTextTemplate,
      groupTemplate: safeTextTemplate,
      ...(viewport
        ? {
            start: viewport.start,
            end: viewport.end,
          }
        : {}),
      zoomMin: 60_000,
      zoomMax,
      onInitialDrawComplete: () => {
        if (!timeline) return
        syncViewportHeight()
        if (!restoreCustomWindow) fitAll(false, fitScope)
        const center = host?.querySelector<HTMLElement>(".vis-panel.vis-center")
        if (center) {
          lastCenterWidth = Math.round(center.getBoundingClientRect().width)
          resizeObserver?.observe(center)
        }
        if (position) {
          timeline.setSelection(position.selection)
          syncSelection()
        }
        readingOwner = owner
        schedulePruneClippedAxisLabels()
        if (host) host.dataset.ready = "true"
      },
    }
    timeline = groups.length ? new Timeline(host, items, groups, options) : new Timeline(host, items, options)
    // With resize polling disabled, a settled initial viewport still needs its
    // final layout pass before the library completes its first draw.
    timeline.on("rangechanged", (event: { byUser?: boolean; start?: Date; end?: Date }) => {
      if (event?.byUser) fitted = false
      if (event?.start instanceof Date && event?.end instanceof Date) {
        applyReadableAxis(event.start.getTime(), event.end.getTime())
      }
      timeline?.redraw()
      schedulePruneClippedAxisLabels()
    })
    resizeObserver = new ResizeObserver((entries) => {
      if (!timeline || !host) return
      const center = host.querySelector<HTMLElement>(".vis-panel.vis-center")
      if (entries.some((entry) => entry.target === host)) {
        syncViewportHeight()
        timeline.redraw()
        schedulePruneClippedAxisLabels()
      }
      if (!readingOwner || !center) return
      const centerWidth = Math.round(center.getBoundingClientRect().width)
      if (centerWidth > 0 && centerWidth !== lastCenterWidth) {
        lastCenterWidth = centerWidth
        if (fitted) fitAll(false, fitScope)
        else {
          const current = timeline.getWindow()
          applyReadableAxis(current.start.getTime(), current.end.getTime(), centerWidth)
          schedulePruneClippedAxisLabels()
        }
      }
    })
    resizeObserver.observe(host)
    scaleObserver = new MutationObserver(() => {
      if (!timeline || !host) return
      const current = timeline.getWindow()
      applyReadableAxis(current.start.getTime(), current.end.getTime())
      timeline.redraw()
      schedulePruneClippedAxisLabels()
    })
    scaleObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class", "data-scale", "lang"],
    })
    timeline.on("select", (event?: { event?: unknown }) => {
      syncSelection()
      if (event?.event) focusTimelineHost()
    })
  })

  onCleanup(() => {
    if (pruneRaf) {
      cancelAnimationFrame(pruneRaf)
      pruneRaf = 0
    }
    resizeObserver?.disconnect()
    scaleObserver?.disconnect()
    const mounted = timeline
    if (!mounted) return
    try {
      if (readingOwner) {
        const window = mounted.getWindow()
        setArtifactTimelinePosition(readingOwner.id, {
          window: { start: window.start.getTime(), end: window.end.getTime() },
          selection: mounted.getSelection().map(String),
          fitted,
          ...(fitted ? { fitScope } : {}),
        }, readingOwner.authority)
      }
    } finally {
      mounted.destroy()
      timeline = undefined
    }
  })

  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Timeline">
      <div>
        <div class="msg-artifact-timeline__toolbar">
          <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={() => fitAll(true)}>
            {t("artifact.timeline.fit")}
          </Button>
          <Button type="button" variant="ghost" size="sm" tone="neutral" disabled={!selected()} onClick={locateSelected}>
            {t("artifact.timeline.locate_selected")}
          </Button>
          <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={() => { fitted = false; timeline?.zoomIn(0.4, { animation: allowsMotion() }) }}>
            {t("artifact.timeline.zoom_in")}
          </Button>
          <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={() => { fitted = false; timeline?.zoomOut(0.4, { animation: allowsMotion() }) }}>
            {t("artifact.timeline.zoom_out")}
          </Button>
          <span>{t("artifact.timeline.time_zone", { zone: presentation().timeZone })}</span>
        </div>
        <Show when={navigableItems().length}>
          <p class="msg-artifact-timeline__hint" id={keyboardHintID}>{t("artifact.timeline.keyboard_hint")}</p>
        </Show>
      </div>
      <div
        class="msg-artifact-timeline"
        role={navigableItems().length ? "application" : "region"}
        aria-label={props.payload.title}
        aria-describedby={navigableItems().length ? keyboardHintID : undefined}
        tabIndex={navigableItems().length ? 0 : undefined}
        onPointerDown={focusTimelineHost}
        onKeyDown={navigate}
        ref={(element) => {
          host = element
        }}
      />
      <Show when={selected()}>
        {(item) => (
          <div
            class="msg-artifact-timeline__detail"
            role="status"
            ref={(element) => {
              detailElement = element
            }}
          >
            <strong>
              <Show when={selectedGroup()}>{(group) => <>{group().label} · </>}</Show>
              {item().content}
            </strong>
            <span>
              {presentation().formatDateTime(item().start)}
              {timelineItemEnd(item()) &&
                ` – ${presentation().formatDateTime(timelineItemEnd(item())!)}`}
            </span>
            <dl>
              <div><dt>{t("artifact.timeline.item_id")}</dt><dd>{item().id}</dd></div>
              <Show when={selectedGroup()}>
                {(group) => <div><dt>{t("artifact.timeline.group_id")}</dt><dd>{group().id}</dd></div>}
              </Show>
            </dl>
          </div>
        )}
      </Show>
    </ArtifactFrame>
  )
}
