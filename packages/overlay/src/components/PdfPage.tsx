import * as pdfjs from "pdfjs-dist"
import type { PDFLinkService } from "pdfjs-dist/web/pdf_viewer.mjs"
import { createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { externalUrl } from "../utils/external-url"
import { pdfFitZoom } from "../utils/pdf-destination"
import { pdfRenderPool, retainPdfPage } from "../utils/pdf-page-window"
import { pdfSelection } from "../utils/document-selection"
import { t } from "../utils/i18n"
import { observeSelection, type DocumentSelectionController } from "./DocumentSelectionActions"

export type PdfPool = ReturnType<typeof pdfRenderPool>
type Viewport = ReturnType<pdfjs.PDFPageProxy["getViewport"]>
export type PaintedPage = {
  page: number
  frame: HTMLDivElement
  host: HTMLDivElement
  layer: pdfjs.TextLayer
  viewport: Viewport
}

export function observePdfSelection(region: HTMLElement, controller: DocumentSelectionController, name: string,
  mounted: ReadonlyMap<number, PaintedPage>) {
  observeSelection(region, region, controller, range => {
    const pages: { page: number; text: string }[] = []
    for (const { host, layer, page } of mounted.values()) {
      // Triple-click and multiline selections can end on the span or its parent.
      if (!range.intersectsNode(host) || !layer.textDivs.some(el => range.intersectsNode(el))) continue
      const part = range.cloneRange()
      if (!host.contains(part.startContainer)) part.setStart(host, 0)
      if (!host.contains(part.endContainer)) part.setEnd(host, host.childNodes.length)
      // PDF.js represents line endings with <br>, which Range.toString() skips.
      // Work on the clipped page only, leaving the live selection untouched.
      const fragment = part.cloneContents()
      for (const br of fragment.querySelectorAll("br")) br.replaceWith("\n")
      const text = fragment.textContent
      if (text.trim()) pages.push({ page, text })
    }
    if (!pages.length) return
    pages.sort((a, b) => a.page - b.page)
    try { return pdfSelection(name, pages) }
    catch { controller.setError("pdf.incomplete") }
  })
}

/** Canvas, text and annotations retire as a unit. Each paint owns a new
 * backing store so a late cancellation cannot clear its successor. */
export function paintPdfCanvas(pool: PdfPool, page: pdfjs.PDFPageProxy, viewport: Viewport,
  options: {
    continuousHeight?: number
    layers?: (signal: AbortSignal) => Promise<void>
    ready: (canvas: HTMLCanvasElement) => void
    error: (reason: unknown) => void
  }) {
  const releasePage = retainPdfPage(page)
  const controller = new AbortController()
  const { signal } = controller
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 0
  const main = !!options.layers
  const job = (async () => {
    const lease = await pool.acquire({ kind: main ? "main" : "thumbnail", width: viewport.width, height: viewport.height,
      continuousHeight: options.continuousHeight, ratio: main ? Math.min(window.devicePixelRatio || 1, 2) : 1, signal })
    let task: pdfjs.RenderTask | undefined
    try {
      signal.throwIfAborted()
      canvas.width = lease.width
      canvas.height = lease.height
      const transform = [lease.width / viewport.width, 0, 0, lease.height / viewport.height, 0, 0]
      task = page.render({ canvas, viewport, transform })
      signal.addEventListener("abort", () => task?.cancel(), { once: true })
      const results = await Promise.allSettled([task.promise, options.layers?.(signal)])
      const failure = results.find(result => result.status === "rejected")
      if (failure) throw failure.reason
      signal.throwIfAborted()
      options.ready(canvas)
    } catch (reason) {
      if (!signal.aborted) options.error(reason)
      controller.abort()
    } finally {
      lease.settle()
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))
      canvas.width = canvas.height = 0
      canvas.remove()
      lease.release()
    }
  })()
  void job.catch(reason => { if (!signal.aborted) options.error(reason) }).finally(releasePage)
  return () => controller.abort()
}

async function renderLinks(pdfPage: pdfjs.PDFPageProxy, displayViewport: Viewport, annotationTarget: HTMLDivElement,
  linkService: PDFLinkService, linkLabel: string, signal: AbortSignal) {
  const displayScale = displayViewport.scale
  const annotations = await pdfPage.getAnnotations({ intent: "display" })
  signal.throwIfAborted()
  const links = annotations.flatMap((annotation) => {
    if (annotation.annotationType !== pdfjs.AnnotationType.LINK) return []
    if (annotation.url) {
      try { return [{ ...annotation, url: externalUrl(annotation.url).href }] }
      catch { return [] }
    }
    return typeof annotation.dest === "string" || Array.isArray(annotation.dest) ? [annotation] : []
  })
  const annotationViewport = displayViewport.clone({ dontFlip: true })
  annotationTarget.style.setProperty("--total-scale-factor", String(displayScale * pdfPage.userUnit))
  const layer = new pdfjs.AnnotationLayer({
    div: annotationTarget, page: pdfPage, viewport: annotationViewport, linkService,
    accessibilityManager: null, annotationCanvasMap: null, annotationEditorUIManager: null,
    structTreeLayer: null, commentManager: null, annotationStorage: null,
  })
  await layer.render({ annotations: links, viewport: annotationViewport, div: annotationTarget,
    page: pdfPage, linkService, renderForms: false, enableScripting: false })
  for (const anchor of annotationTarget.querySelectorAll<HTMLAnchorElement>("[data-internal-link] > a")) {
    anchor.setAttribute("aria-label", anchor.title || linkLabel)
  }
}

export function PdfPage(props: {
  document: pdfjs.PDFDocumentProxy
  number: number
  pool: PdfPool
  active: boolean
  continuous: boolean
  size: { width: number; height: number }
  zoom: number | "page"
  rotation: number
  label: string
  links: PDFLinkService
  observe: (page: number, frame: HTMLDivElement) => () => void
  publish: (page: PaintedPage) => () => void
  fail: (reason: unknown) => void
}) {
  let frame!: HTMLDivElement
  const [dimensions, setDimensions] = createSignal<{ width: number; height: number }>()
  const active = createMemo(() => props.active)
  const estimatedWidth = () => props.size.width * (typeof props.zoom === "number" ? props.zoom : 1)
  const [ready, setReady] = createSignal(false)
  onMount(() => { onCleanup(props.observe(props.number, frame)) })
  createEffect(() => {
    const size = props.size
    if (!active() || !size.width || !size.height) return
    const number = props.number, rotation = props.rotation, zoom = props.zoom
    const loaded = props.document, continuous = props.continuous
    const label = props.label, linkLabel = t("artifact.file.open_document_link")
    let disposed = false
    let cancel: (() => void) | undefined
    let retire: (() => void) | undefined
    const fail = (reason: unknown) => { if (!disposed) props.fail(reason) }
    void loaded.getPage(number).then(page => {
      if (disposed) return
      const angle = (page.rotate + rotation) % 360
      const natural = page.getViewport({ scale: 1, rotation: angle })
      const fitScale = size.width / natural.width
      const factor = zoom === "page" ? pdfFitZoom({ viewport: natural, availableWidth: size.width,
        availableHeight: size.height, fitScale }) : zoom
      const viewport = page.getViewport({ scale: fitScale * factor, rotation: angle })
      const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height)
      setDimensions({ width, height })
      const host = document.createElement("div")
      host.className = "msg-artifact-pdf__text-host"
      host.tabIndex = -1
      host.dataset.documentSelectionRoot = ""
      host.setAttribute("aria-label", label)
      const text = document.createElement("div")
      text.className = "msg-artifact-pdf__text-layer"
      text.style.setProperty("--total-scale-factor", String(viewport.scale * page.userUnit))
      const annotations = document.createElement("div")
      annotations.className = "msg-artifact-pdf__annotations"
      let layer: pdfjs.TextLayer
      cancel = paintPdfCanvas(props.pool, page, viewport, {
        continuousHeight: continuous ? size.height : undefined, error: fail,
        async layers(signal) {
          layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent({ disableNormalization: true }),
            container: text, viewport })
          signal.addEventListener("abort", () => layer.cancel(), { once: true })
          const results = await Promise.allSettled([layer.render(), renderLinks(page, viewport, annotations, props.links, linkLabel, signal)])
          for (const result of results) if (result.status === "rejected") throw result.reason
        },
        ready(canvas) {
          canvas.style.width = width + "px"
          canvas.style.height = height + "px"
          canvas.setAttribute("role", "img")
          canvas.setAttribute("aria-label", label)
          host.append(text)
          frame.replaceChildren(canvas, host, annotations)
          setReady(true)
          retire = props.publish({ page: number, frame, host, layer, viewport })
        },
      })
    }).catch(fail)
    onCleanup(() => {
      disposed = true
      cancel?.()
      retire?.()
      setReady(false)
      frame.replaceChildren()
    })
  })
  return <div ref={frame} class="msg-artifact-pdf__page" data-pdf-page={props.number}
    aria-hidden={!ready() || undefined} style={{
      width: (dimensions()?.width ?? estimatedWidth()) + "px",
      height: (dimensions()?.height ?? Math.max(1, estimatedWidth() * 1.3)) + "px",
    }} />
}
