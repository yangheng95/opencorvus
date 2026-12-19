import { onCleanup } from "solid-js"
import type { CodeEditorNavigation } from "./ui/CodeEditor"
import { interpolateReading, readingEcho, type ReadingAnchor, type ReadingSide } from "../utils/markdown-reading"

export function syncMarkdownScroll(editor: CodeEditorNavigation, preview: HTMLElement, initial: ReadingSide) {
  const scroller = editor.scroller
  const echo = readingEcho()
  let driver = initial, generation = 0, frame = 0
  let anchors: ReadingAnchor[] | undefined
  const controller = new AbortController()
  const options = { signal: controller.signal, passive: true }
  const owner = preview.querySelector<HTMLElement>(":scope > [data-markdown-owner]")!
  function measure() {
    const end = {
      source: scroller.scrollHeight - scroller.clientHeight,
      preview: preview.scrollHeight - preview.clientHeight,
    }
    if (end.source <= 0 || end.preview <= 0) return []
    const points = [{ source: 0, preview: 0 }]
    const origin = preview.getBoundingClientRect().top - preview.scrollTop
    for (const block of owner.querySelectorAll<HTMLElement>(":scope > [data-source-line]")) {
      const source = editor.lineTop(Number(block.dataset.sourceLine))
      const top = block.getBoundingClientRect().top - origin
      const prior = points.at(-1)!
      if (source >= end.source || top >= end.preview) break
      if (source > prior.source && top > prior.preview) points.push({ source, preview: top })
    }
    points.push(end)
    return points
  }
  function schedule() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!scroller.clientHeight || !preview.clientHeight || !owner.isConnected) return
      anchors ??= measure()
      if (anchors.length < 2) return
      const offset = driver === "preview" ? preview.scrollTop : editor.readScroll().offset
      const top = interpolateReading(anchors, driver, offset)
      const other = driver === "source" ? "preview" : "source"
      const target = other === "preview" ? preview : scroller
      if (Math.abs(target.scrollTop - top) <= 1) return
      if (other === "preview") preview.scrollTop = top
      else editor.setScroll(top)
      echo.expect(other, target.scrollTop, generation)
    })
  }
  function bind(node: HTMLElement, side: ReadingSide) {
    const takeOver = () => { driver = side; generation = echo.takeOver() }
    for (const event of ["wheel", "pointerdown", "touchstart", "keydown"])
      node.addEventListener(event, takeOver, options)
    node.addEventListener("scroll", () => {
      if (echo.consume(side, node.scrollTop)) return
      takeOver()
      schedule()
    }, options)
  }
  bind(scroller, "source")
  bind(preview, "preview")
  const refresh = () => { anchors = undefined; schedule() }
  const observer = new ResizeObserver(refresh)
  for (const element of [owner, preview, scroller, scroller.querySelector(".cm-content")])
    if (element) observer.observe(element)
  preview.addEventListener("load", refresh, { ...options, capture: true })
  document.fonts.addEventListener("loadingdone", refresh, options)
  onCleanup(() => {
    controller.abort()
    observer.disconnect()
    cancelAnimationFrame(frame)
  })
}
