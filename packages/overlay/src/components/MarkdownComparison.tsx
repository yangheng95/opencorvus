import { batch, createEffect, createSignal, onCleanup, Show } from "solid-js"
import { renderDocumentOutput, type MarkdownOutput } from "../services/markdown-render"
import { appStore } from "../store/app"
import { t } from "../utils/i18n"
import { interpolateReading, type ReadingAnchor } from "../utils/markdown-reading"
import type { ComparisonRange, TextComparison } from "../utils/text-comparison"
import { StaticTextPart } from "./TextPart"

// The output worker emits inert image ordinals, including for remote images.
// File snapshots identify the text, not the referenced images at that revision.
// Remove actions in an inert template before StaticTextPart mounts any nodes.
function readingBlock(block: Awaited<ReturnType<typeof renderDocumentOutput>>[number]) {
  const template = document.createElement("template")
  template.innerHTML = block.html
  const root = template.content
  for (const image of root.querySelectorAll("img")) {
    const label = document.createElement("span")
    label.dataset.documentImageAlt = image.alt
    label.className = "comparison-image-label"
    label.textContent = (image.alt || t("image_preview.title")) + " · " + t("review.image")
    const trigger = image.closest("button") ?? image
    trigger.replaceWith(label)
  }
  for (const el of root.querySelectorAll("script,style,iframe,object,embed,form,video,audio,source,link,.md-code-toolbar")) el.remove()
  for (const el of root.querySelectorAll("a,button")) el.replaceWith(...el.childNodes)
  for (const box of root.querySelectorAll("input")) box.disabled = true
  return { ...block, html: template.innerHTML }
}

function Version(props: { text: string; label: string; ready: (region?: HTMLElement) => void }) {
  const [frozenHtml, setBlocks] = createSignal<MarkdownOutput[]>([])
  const [pending, setPending] = createSignal(true)
  const [error, setError] = createSignal("")
  let region!: HTMLElement
  let revision = 0
  createEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setPending(true)
    setBlocks([])
    setError("")
    onCleanup(() => controller.abort())
    void renderDocumentOutput(props.text, ++revision, appStore.localeSeq, signal).then(blocks => {
      if (signal.aborted) return
      const reading = blocks.map(readingBlock)
      batch(() => { setBlocks(reading); setPending(false) })
    }).catch(reason => {
      if (!signal.aborted) batch(() => { setError(String(reason)); setPending(false) })
    })
  })
  return <section class="comparison-version md-content" ref={region} tabIndex={0} aria-label={props.label}>
    <StaticTextPart text={props.text} model={{ frozenHtml, pending, error }}
      onNavigationReady={navigation => props.ready(navigation ? region : undefined)} />
    <Show when={!props.text}><p class="empty-hint">{t("review.empty")}</p></Show>
  </section>
}

function measure(region: HTMLElement) {
  const origin = region.getBoundingClientRect().top - region.scrollTop
  const blocks = Array.from(region.querySelectorAll<HTMLElement>(":scope > [data-markdown-owner] > [data-source-line]"),
    node => ({ node, start: Number(node.dataset.sourceLine), end: Number(node.dataset.sourceEnd),
      top: node.getBoundingClientRect().top - origin }))
  const limit = Math.max(0, region.scrollHeight - region.clientHeight)
  const at = (line: number) => {
    let lo = 0, hi = blocks.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (blocks[mid].end < line) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return {
    limit,
    position: (line: number) => Math.min(limit, blocks[at(line)]?.top ?? limit),
    jump(range?: ComparisonRange) {
      for (const block of blocks) block.node.removeAttribute("data-review-current")
      if (!range) return
      const i = at(range.line)
      const first = blocks[i]
      region.scrollTop = first ? first.top - region.clientHeight / 4 : limit
      for (let j = i; j < blocks.length && blocks[j].start < range.line + range.count; j++)
        blocks[j].node.dataset.reviewCurrent = "changed"
      if (!first || !range.count || first.start >= range.line + range.count) {
        const anchor = first ?? blocks.at(-1)
        if (anchor) anchor.node.dataset.reviewCurrent = first ? "before" : "after"
      }
    },
  }
}

export function MarkdownComparison(props: { data: TextComparison; index: number; left: string; right: string }) {
  const [left, setLeft] = createSignal<HTMLElement>()
  const [right, setRight] = createSignal<HTMLElement>()
  createEffect(() => {
    const a = left(), b = right()
    if (!a || !b) return
    const controller = new AbortController()
    const options = { signal: controller.signal, passive: true }
    let source = measure(a), preview = measure(b)
    let points: ReadingAnchor[] = []
    function align() {
      source = measure(a)
      preview = measure(b)
      points = [{ source: 0, preview: 0 }]
      for (const part of props.data.parts ?? []) {
        const x = source.position(part.left.line), y = preview.position(part.right.line)
        const previous = points.at(-1)!
        if (x > previous.source && y > previous.preview && x < source.limit && y < preview.limit)
          points.push({ source: x, preview: y })
      }
      points.push({ source: source.limit, preview: preview.limit })
    }
    align()
    const observer = new ResizeObserver(align)
    for (const region of [a, b]) {
      observer.observe(region)
      if (region.firstElementChild) observer.observe(region.firstElementChild)
    }
    let driver: HTMLElement | undefined
    let frame = 0
    for (const region of [a, b]) {
      for (const event of ["wheel", "pointerdown", "touchstart", "keydown"])
        region.addEventListener(event, () => { driver = region }, options)
      region.addEventListener("scroll", () => {
        if (driver !== region || frame) return
        frame = requestAnimationFrame(() => {
          frame = 0
          if (driver !== region) return
          const other = region === a ? b : a
          other.scrollTop = interpolateReading(points, region === a ? "source" : "preview", region.scrollTop)
        })
      }, options)
    }
    createEffect(() => {
      driver = undefined
      const hunk = props.data.hunks[props.index]
      source.jump(hunk?.left)
      preview.jump(hunk?.right)
    })
    onCleanup(() => {
      controller.abort()
      cancelAnimationFrame(frame)
      observer.disconnect()
    })
  })
  return <div class="comparison-versions" data-ui="comparison-rendered">
    <Version text={props.data.before} label={props.left} ready={setLeft} />
    <Version text={props.data.after} label={props.right} ready={setRight} />
  </div>
}
