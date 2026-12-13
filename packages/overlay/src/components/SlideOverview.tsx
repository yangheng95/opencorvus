import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import type { PptxPresentation } from "@silurus/ooxml/pptx"
import { VList, type VListHandle } from "virtua/solid"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

const itemWidth = 116

export function SlideOverview(props: {
  model: PptxPresentation
  current: number
  total: number
  onSelect: (index: number) => void
}) {
  let list: VListHandle | undefined
  let strip!: HTMLElement
  const pages = createMemo(() => Array.from({ length: props.total }, (_, i) => i))
  const [width, setWidth] = createSignal(0)
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(strip)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    if (!width()) return
    const current = props.current
    const frame = requestAnimationFrame(() => list?.scrollToIndex(current, { align: "center" }))
    onCleanup(() => cancelAnimationFrame(frame))
  })
  return (
    <nav ref={strip} class="slide-overview" aria-label={t("artifact.presentation.overview")}>
      <VList horizontal data={pages()} itemSize={itemWidth} bufferSize={itemWidth} keepMounted={[props.current]}
        style={{ "max-width": props.total * itemWidth + "px", "overflow-y": "hidden" }}
        ref={(handle) => { list = handle }}>
        {(page) => {
          let canvas!: HTMLCanvasElement
          const [failed, setFailed] = createSignal(false)
          const number = () => (page + 1).toLocaleString(localeTag())
          const label = () => t("artifact.presentation.position", { current: number(), total: props.total.toLocaleString(localeTag()) })
          onMount(() => {
            let retired = false
            const frame = requestAnimationFrame(() => {
              void props.model.renderSlide(canvas, page, { width: itemWidth, dpr: 2, skipMediaControls: true })
                .catch(() => { if (!retired) setFailed(true) })
            })
            onCleanup(() => {
              retired = true
              cancelAnimationFrame(frame)
            })
          })
          return (
            <div class="slide-overview__item" style={{ width: itemWidth + "px" }}>
              <Button class="slide-overview__button" type="button" size="sm" variant="ghost" tone="neutral"
                aria-label={label()} title={failed() ? t("file.load_failed", { name: label() }) : label()}
                aria-current={props.current === page ? "page" : undefined} onClick={() => props.onSelect(page)}>
                <Show when={!failed()} fallback={<Icon name="file-image" />}>
                  <canvas ref={canvas} aria-hidden="true" />
                </Show>
                <span>{number()}</span>
              </Button>
            </div>
          )
        }}
      </VList>
    </nav>
  )
}
