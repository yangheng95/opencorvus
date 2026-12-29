import type { PDFDocumentProxy } from "pdfjs-dist"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { VList, type VListHandle } from "virtua/solid"
import { thumbnailEdge } from "../utils/pdf-page-window"
import { localeTag, t } from "../utils/i18n"
import { paintPdfCanvas, type PdfPool } from "./PdfPage"
import { Button } from "./ui/Button"

export function PdfThumbnails(props: {
  pages: number[]
  document: PDFDocumentProxy
  current: number
  rotation: number
  pool: PdfPool
  select: (page: number) => void
}) {
  let list: VListHandle | undefined
  let navEl: HTMLElement | undefined
  createEffect(() => {
    const index = props.current - 1
    const frame = requestAnimationFrame(() => list?.scrollToIndex(index, { align: "nearest" }))
    onCleanup(() => cancelAnimationFrame(frame))
  })
  createEffect(() => {
    const nav = navEl
    if (!nav || typeof ResizeObserver === "undefined") return
    let lastHeight = nav.clientHeight
    let resizeFrame = 0
    const observer = new ResizeObserver(() => {
      if (!nav.isConnected) return
      const nextHeight = nav.clientHeight
      if (nextHeight === lastHeight) return
      lastHeight = nextHeight
      if (resizeFrame) cancelAnimationFrame(resizeFrame)
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0
        list?.scrollToIndex(props.current - 1, { align: "nearest" })
      })
    })
    observer.observe(nav)
    onCleanup(() => {
      observer.disconnect()
      if (resizeFrame) cancelAnimationFrame(resizeFrame)
    })
  })
  return <nav ref={(el) => { navEl = el }} class="pdf-thumbnails" data-ui="pdf-thumbnails" aria-label={t("pdf.thumbnails")}>
    <VList data={props.pages} itemSize={132} bufferSize={132} ref={handle => { list = handle }}>
      {number => {
        let image!: HTMLSpanElement
        const [failed, setFailed] = createSignal(false)
        createEffect(() => {
          const rotation = props.rotation
          let disposed = false, cancel: (() => void) | undefined
          setFailed(false)
          const fail = () => { if (!disposed) setFailed(true) }
          void props.document.getPage(number).then(page => {
            if (disposed) return
            const angle = (page.rotate + rotation) % 360
            const natural = page.getViewport({ scale: 1, rotation: angle })
            const viewport = page.getViewport({ scale: thumbnailEdge / Math.max(natural.width, natural.height), rotation: angle })
            cancel = paintPdfCanvas(props.pool, page, viewport, {
              ready: canvas => image.replaceChildren(canvas), error: fail,
            })
          }).catch(fail)
          onCleanup(() => { disposed = true; cancel?.() })
        })
        return <div class="pdf-thumbnail">
          <Button type="button" size="sm" variant="ghost" tone="neutral" data-ui="pdf-thumbnail"
            aria-current={props.current === number ? "page" : undefined} onClick={() => props.select(number)}>
            <span ref={image} aria-hidden="true" />
            <Show when={failed()}><span>{t("file_editor.load_failed")}</span></Show>
            {number.toLocaleString(localeTag())}
          </Button>
        </div>
      }}
    </VList>
  </nav>
}
