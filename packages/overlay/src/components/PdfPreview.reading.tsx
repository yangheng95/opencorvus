import { EventBus, FindState, PDFFindController, pdfjs } from "../utils/pdfjs-viewer"
import { previewSubscription } from "./interactive-artifact/preview-lifetime"
import type { DocumentSelectionController } from "./DocumentSelectionActions"
import { createSignal, createUniqueId, createMemo, createResource, createEffect, untrack, batch, onCleanup } from "solid-js"
import { formatDocumentFindCount } from "../utils/document-find"
import { localeTag, t } from "../utils/i18n"
import { pdfFitZoom, PDF_MIN_ZOOM, PDF_MAX_ZOOM } from "../utils/pdf-destination"
import { type ApiAuthority, captureApiAuthority, fetchResourceAsObjectUrl } from "../services/api"
import { type ArtifactPdfView, setArtifactPdfView } from "../store/conversation-ui"
import type { VirtualizerHandle } from "virtua/solid"
import { type PaintedPage, observePdfSelection } from "./PdfPage"
import { pdfRenderPool, pdfAnchor, pdfPageWindow } from "../utils/pdf-page-window"
import { computePdfFindRevealPlan } from "../utils/pdf-find-reveal"
import { hasRunningLayoutAnimation, createAnimationFrameScheduler } from "../utils/animation-frame"
import type { PdfOutlineNode } from "./PdfPreview.outline"

export function createPdfReading(props: {
  selection?: DocumentSelectionController
  url: string
  label: string
  filename?: string
  hideFilename?: boolean
  stateKey?: string
  class?: string
  onNavigationReady?: (element: HTMLDivElement) => void
}) {
  let navigationControls: HTMLDivElement | undefined
  let viewportHost: HTMLDivElement | undefined
  let resizeObserver: ResizeObserver | undefined
  let findInput: HTMLInputElement | undefined
  let passwordInput: HTMLInputElement | undefined
  let passwordControls: HTMLDivElement | undefined
  let outlineTrigger: HTMLButtonElement | undefined
  let outlineRegion: HTMLDivElement | undefined
  const [passwordChallenge, setPasswordChallenge] = createSignal<{
    updatePassword: (value: string) => void
    generation: number
    incorrect: boolean
    pending: boolean
  }>()
  const [passwordEmpty, setPasswordEmpty] = createSignal(false)
  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal("")
  const [findCaseSensitive, setFindCaseSensitive] = createSignal(false)
  const [findEntireWord, setFindEntireWord] = createSignal(false)
  const [findMatchDiacritics, setFindMatchDiacritics] = createSignal(false)
  const [findState, setFindState] = createSignal(FindState.FOUND)
  const [findCount, setFindCount] = createSignal({ current: 0, total: 0 })
  const [findError, setFindError] = createSignal<unknown>()
  const [findRevision, setFindRevision] = createSignal(0)
  const [findDocument, setFindDocument] = createSignal<{ controller: PDFFindController; events: EventBus }>()
  const findStatusID = createUniqueId()
  const outlineID = createUniqueId()
  const [outlineOpen, setOutlineOpen] = createSignal(false)
  const highlightID = `pdf-find-${createUniqueId().replace(/[^a-zA-Z0-9_-]/g, "")}`
  const selectedHighlightID = `${highlightID}-selected`
  let revealFindMatch = false
  let matchPage: number | undefined
  const [page, setPage] = createSignal(1)
  const [pageCount, setPageCount] = createSignal(0)
  const [pageDraft, setPageDraft] = createSignal<{ value: string; invalid: boolean }>()
  const pageErrorID = createUniqueId()
  const pageNumberFormat = createMemo(() => new Intl.NumberFormat(localeTag(), { useGrouping: false }))
  const totalPages = () => (pageCount() ? pageNumberFormat().format(pageCount()) : "…")
  const [zoomIntent, setZoomIntent] = createSignal<number | "page">(1)
  const [rotation, setRotation] = createSignal(0)
  const [viewportSize, setViewportSize] = createSignal(
    { width: 0, height: 0, fitHeight: 0 },
    {
      equals: (previous, next) =>
        previous.width === next.width && previous.height === next.height && previous.fitHeight === next.fitHeight,
    },
  )
  const [error, setError] = createSignal<unknown>()
  const [navigationError, setNavigationError] = createSignal<unknown>()
  const [currentDocument, setCurrentDocument] = createSignal<pdfjs.PDFDocumentProxy>()
  const [outline, { refetch: refetchOutline }] = createResource(
    currentDocument,
    async (document): Promise<PdfOutlineNode[] | null> => document.getOutline(),
  )
  createEffect(() => {
    currentDocument()
    setOutlineOpen(false)
  })
  const findStatus = () => {
    if (!findQuery()) return t("artifact.file.find_hint")
    if (findState() === FindState.PENDING) return t("artifact.file.find_pending")
    if (!findCount().total) return t("artifact.file.find_empty")
    const format = pageNumberFormat()
    const count = formatDocumentFindCount(findCount().current, findCount().total, (value) => format.format(value))
    return findState() === FindState.WRAPPED ? `${count} · ${t("artifact.file.find_wrapped")}` : count
  }
  const [currentPage] = createResource(
    () => {
      const document = currentDocument()
      return document && { document, page: page() }
    },
    (target) => target.document.getPage(target.page),
  )
  const pageViewport = createMemo(() => {
    if (currentPage.loading || currentPage.error) return undefined
    const pdfPage = currentPage()
    return pdfPage && viewportFor(pdfPage, 1)
  })
  const inlinePageHeight = createMemo(() => {
    const intent = zoomIntent()
    const natural = pageViewport()
    const width = viewportSize().width
    if (!natural || width <= 0 || (typeof intent === "number" && intent > 1)) return undefined
    // Allocate from fit-width geometry, independent of the height used by Fit page.
    return `${Math.ceil(viewportFor(currentPage()!, width / natural.width).height)}px`
  })
  const zoom = createMemo(() => {
    const intent = zoomIntent()
    if (intent !== "page") return intent
    const natural = pageViewport()
    const size = viewportSize()
    const availableHeight = size.fitHeight || size.height
    if (!natural || size.width <= 0 || availableHeight <= 0) return 1
    return pdfFitZoom({
      viewport: natural,
      availableWidth: size.width,
      availableHeight,
      fitScale: size.width / natural.width,
    })
  })
  const zoomLabel = createMemo(() =>
    new Intl.NumberFormat(localeTag(), {
      style: "percent",
      maximumFractionDigits: 0,
    }).format(zoom()),
  )
  const canPreviousPage = () => page() > 1
  const canNextPage = () => pageCount() > 0 && page() < pageCount()
  const canZoomOut = () => zoom() > PDF_MIN_ZOOM
  const canZoomIn = () => zoom() < PDF_MAX_ZOOM
  let sourceGeneration = 0
  let readingOwner: { id: string; authority: ApiAuthority } | undefined
  let findRestore: ArtifactPdfView["find"]
  let navigationSequence = 0
  let list: VirtualizerHandle | undefined
  let visibility: IntersectionObserver | undefined
  const frames = new Map<number, HTMLDivElement>()
  const visible = new Set<number>()
  const [windowPages, setWindowPages] = createSignal(new Set<number>())
  const mounted = new Map<number, PaintedPage>()
  const [paintRevision, invalidatePaint] = createSignal(0)
  const paintedText = createMemo(() => {
    paintRevision()
    return mounted.get(page())
  })
  const noText = createMemo(() => {
    const painted = paintedText()
    return painted && !painted.layer.textContentItemsStr.some((value) => value.trim())
  })
  const pool = pdfRenderPool()
  const [mode, setMode] = createSignal<"single" | "continuous">("single")
  const continuous = () => mode() === "continuous"
  const [thumbnails, setThumbnails] = createSignal(false)
  const pages = createMemo(() => Array.from({ length: pageCount() }, (_, index) => index + 1))
  const estimate = () => Math.max(1, Math.ceil(viewportSize().width * 1.3))
  let anchor = pdfAnchor(0, 0)
  let pending: { sequence: number; number: number; focus?: HTMLElement; range?: Range; save: boolean } | undefined

  function observePage(number: number, frame: HTMLDivElement) {
    frames.set(number, frame)
    visibility?.observe(frame)
    restoreReading.schedule()
    return () => {
      visibility?.unobserve(frame)
      if (frames.get(number) !== frame) return
      frames.delete(number)
      if (visible.delete(number)) setWindowPages(pdfPageWindow(visible, untrack(pageCount)))
    }
  }

  function publish(item: PaintedPage) {
    mounted.set(item.page, item)
    invalidatePaint((n) => n + 1)
    if (item.page === page() && navigationControls?.isConnected) props.onNavigationReady?.(navigationControls)
    restoreReading.schedule()
    return () => {
      if (mounted.get(item.page) !== item) return
      mounted.delete(item.page)
      if (document.activeElement === item.host && viewportHost?.contains(item.host)) {
        viewportHost.focus({ preventScroll: true })
      }
      // A comment owns a locked excerpt of this document across layout paints.
      // Navigation and changes of selection owner retire it.
      const controller = props.selection
      if (controller && !controller.commenting()) {
        const selection = controller.snapshot()?.selection
        if (selection?.kind === "pdf" && selection.pages.some((p) => p.page === item.page)) controller.clear()
      }
      if (pending?.range && item.host.contains(pending.range.startContainer)) pending.range = undefined
      invalidatePaint((n) => n + 1)
    }
  }

  createEffect(() => {
    const selection = props.selection
    if (currentDocument() && viewportHost && selection)
      observePdfSelection(viewportHost, selection, props.filename || props.label, mounted)
  })

  function readingBox() {
    const host = viewportHost
    if (!host?.clientWidth || !host.clientHeight || host.closest("[inert], [hidden]")) return
    const box = host.getBoundingClientRect()
    const style = getComputedStyle(host)
    return {
      left: box.left + host.clientLeft + parseFloat(style.paddingLeft),
      top: box.top + host.clientTop + parseFloat(style.paddingTop),
      width: viewportSize().width,
      height: viewportSize().height,
    }
  }

  // Virtualized pages can move the scroll offset as their sizes settle.
  // Measure movement from reader input so layout alone cannot pick a new page.
  let scrollOrigin: { left: number; top: number } | undefined
  function startScroll() {
    interruptNavigation()
    if (viewportHost) scrollOrigin ??= { top: viewportHost.scrollTop, left: viewportHost.scrollLeft }
  }

  function rememberReading(save: boolean) {
    if (!scrollOrigin || !viewportHost || pending) return
    const { scrollTop: top, scrollLeft: left } = viewportHost
    if (scrollOrigin.top === top && scrollOrigin.left === left) return
    const box = readingBox()
    if (!box || !currentDocument() || hasRunningLayoutAnimation(viewportHost)) return
    const atEnd = top > 0 && viewportHost.scrollHeight - viewportHost.clientHeight - top <= 1
    let best = 0
    let next = page()
    let position = anchor
    for (const [number, frame] of frames) {
      const rect = frame.getBoundingClientRect()
      const area =
        Math.max(0, Math.min(rect.right, box.left + box.width) - Math.max(rect.left, box.left)) *
        Math.max(0, Math.min(rect.bottom, box.top + box.height) - Math.max(rect.top, box.top))
      // Equal-sized pages may be mounted out of order by the virtual list.
      if (!area || area < best || (area === best && (atEnd ? number < next : number > next))) continue
      best = area
      next = number
      position = pdfAnchor((box.left - rect.left) / rect.width, (box.top - rect.top) / rect.height)
    }
    if (!best) return
    scrollOrigin = { top, left }
    const changed = page() !== next || anchor.x !== position.x || anchor.y !== position.y
    anchor = position
    setPage(next)
    if (save && changed) rememberView()
  }
  const scrollReading = createAnimationFrameScheduler(() => rememberReading(true))

  // Coarse positioning uses the measured virtual item offset. Once the actual
  // page is painted, refine against its current display geometry.
  const restoreReading = createAnimationFrameScheduler(() => {
    const target = pending,
      viewport = viewportHost,
      box = readingBox()
    if (!target || target.sequence !== navigationSequence || !viewport || !box || !currentDocument()) return
    if (hasRunningLayoutAnimation(viewport)) {
      restoreReading.schedule()
      return
    }
    const { number, range, focus } = target
    const item = mounted.get(number)
    if (!item) {
      if (continuous() && list) {
        viewport.scrollLeft = 0
        viewport.scrollTop = list.getItemOffset(number - 1)
      }
      return
    }
    const rect = item.frame.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    if (range && item.host.contains(range.startContainer)) {
      const match = range.getBoundingClientRect()
      const outer = viewport.closest<HTMLElement>(".msg-artifact-file__pdf-preview")
      const outerRect = outer?.getBoundingClientRect()
      const findBar = outer?.querySelector<HTMLElement>(".msg-artifact-file__find")
      const plan = computePdfFindRevealPlan({
        matchTop: match.top,
        matchBottom: match.bottom,
        matchLeft: match.left,
        innerRectTop: box.top,
        innerRectBottom: box.top + box.height,
        innerRectLeft: box.left,
        outerRectTop: outerRect?.top,
        outerRectBottom: outerRect?.bottom,
        outerScrollTop: outer?.scrollTop ?? 0,
        outerMaxScrollTop: outer ? Math.max(0, outer.scrollHeight - outer.clientHeight) : 0,
        stickyFindHeight: findBar?.getBoundingClientRect().height ?? 0,
      })
      if (outer && plan.outerScrollTopDelta !== 0) {
        outer.scrollTop += plan.outerScrollTopDelta
      }
      viewport.scrollLeft = Math.max(0, viewport.scrollLeft + plan.innerScrollLeftDelta)
      viewport.scrollTop = Math.max(0, viewport.scrollTop + plan.innerScrollTopDelta)
      anchor = pdfAnchor(
        (match.left - rect.left - 32) / rect.width,
        (match.top - rect.top - Math.max(8, Math.min(72, Math.floor(box.height / 3)))) / rect.height,
      )
    } else {
      viewport.scrollLeft += rect.left - box.left + anchor.x * rect.width
      const offset = anchor.y * rect.height
      // In a continuous list the next page cannot supply scroll space for this one.
      const withinPage = continuous() ? Math.min(offset, Math.max(0, rect.height - box.height)) : offset
      viewport.scrollTop += rect.top - box.top + withinPage
      const outer = viewport.closest<HTMLElement>(".msg-artifact-file__pdf-preview")
      if (outer && outer.scrollTop !== 0) {
        outer.scrollTop = 0
      }
    }
    if (focus && (document.activeElement === focus || (!focus.isConnected && document.activeElement === document.body)))
      item.host.focus({ preventScroll: true })
    pending = undefined
    if (target.save) rememberView()
  })

  function restorePosition(save = false, focus?: HTMLElement, range?: Range) {
    scrollOrigin = undefined
    pending = { sequence: navigationSequence, number: page(), save, focus, range }
    restoreReading.schedule()
  }

  function interruptNavigation() {
    navigationSequence++
    pending = undefined
    revealFindMatch = false
  }

  function changePage(number: number, position = pdfAnchor(0, 0), focus?: HTMLElement, finding = false) {
    navigationSequence++
    if (!finding) revealFindMatch = false
    setNavigationError(undefined)
    props.selection?.clear()
    anchor = position
    batch(() => {
      setPage(number)
      restorePosition(true, focus)
    })
    rememberView()
  }

  function updateLayout(change: () => void) {
    if (!currentDocument()) return
    rememberReading(false)
    interruptNavigation()
    setNavigationError(undefined)
    batch(() => {
      change()
      restorePosition(true)
    })
    rememberView()
  }

  function rotatePage() {
    updateLayout(() => {
      anchor = pdfAnchor(anchor.x, anchor.y, 90)
      setRotation((value) => (value + 90) % 360)
    })
  }

  function changeZoom(value: number | "page") {
    updateLayout(() => setZoomIntent(value))
  }

  const subscription = previewSubscription()
  onCleanup(subscription.retire)
  const [source] = createResource(
    () => ({
      url: props.url,
      signal: subscription.replace(),
      authority: props.url.startsWith("/") ? captureApiAuthority() : undefined,
    }),
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority, signal: source.signal }),
  )

  function rememberView() {
    untrack(() => {
      if (!readingOwner || !currentDocument() || !pageCount()) return
      setArtifactPdfView(
        readingOwner.id,
        {
          page: page(),
          mode: mode(),
          thumbnails: thumbnails(),
          anchor: { ...anchor },
          zoomIntent: zoomIntent(),
          rotation: rotation(),
          find: {
            open: findOpen(),
            query: findQuery(),
            caseSensitive: findCaseSensitive(),
            entireWord: findEntireWord(),
            matchDiacritics: findMatchDiacritics(),
            current: findCount().current > 0 ? findCount().current : undefined,
          },
        },
        readingOwner.authority,
      )
    })
  }

  function viewportFor(pdfPage: pdfjs.PDFPageProxy, scale: number) {
    return pdfPage.getViewport({ scale, rotation: (pdfPage.rotate + rotation()) % 360 })
  }

  return {
    passwordChallenge, setPasswordChallenge, passwordEmpty, setPasswordEmpty, findOpen, setFindOpen, findQuery,
    setFindQuery, findCaseSensitive, setFindCaseSensitive, findEntireWord, setFindEntireWord, findMatchDiacritics,
    setFindMatchDiacritics, setFindState, setFindCount, findError, setFindError, findRevision, setFindRevision,
    findDocument, setFindDocument, findStatusID, outlineID, outlineOpen, setOutlineOpen, highlightID,
    selectedHighlightID, page, setPage, pageCount, setPageCount, pageDraft, setPageDraft, pageErrorID,
    pageNumberFormat, totalPages, zoomIntent, setZoomIntent, rotation, setRotation, viewportSize, setViewportSize,
    error, setError, navigationError, setNavigationError, currentDocument, setCurrentDocument, outline,
    refetchOutline, findStatus, currentPage, inlinePageHeight, zoom, zoomLabel, canPreviousPage, canNextPage,
    canZoomOut, canZoomIn, frames, visible, windowPages, setWindowPages, mounted, paintRevision, paintedText, noText,
    pool, mode, setMode, continuous, thumbnails, setThumbnails, pages, estimate, observePage, publish, scrollReading,
    restoreReading, restorePosition, interruptNavigation, startScroll, changePage, updateLayout, rotatePage, changeZoom, source,
    rememberView, viewportFor,
    get navigationControls() { return navigationControls },
    set navigationControls(value: typeof navigationControls) { navigationControls = value },
    get viewportHost() { return viewportHost },
    set viewportHost(value: typeof viewportHost) { viewportHost = value },
    get resizeObserver() { return resizeObserver },
    set resizeObserver(value: typeof resizeObserver) { resizeObserver = value },
    get findInput() { return findInput },
    set findInput(value: typeof findInput) { findInput = value },
    get passwordInput() { return passwordInput },
    set passwordInput(value: typeof passwordInput) { passwordInput = value },
    get passwordControls() { return passwordControls },
    set passwordControls(value: typeof passwordControls) { passwordControls = value },
    get outlineTrigger() { return outlineTrigger },
    set outlineTrigger(value: typeof outlineTrigger) { outlineTrigger = value },
    get outlineRegion() { return outlineRegion },
    set outlineRegion(value: typeof outlineRegion) { outlineRegion = value },
    get revealFindMatch() { return revealFindMatch },
    set revealFindMatch(value: typeof revealFindMatch) { revealFindMatch = value },
    get matchPage() { return matchPage },
    set matchPage(value: typeof matchPage) { matchPage = value },
    get sourceGeneration() { return sourceGeneration },
    set sourceGeneration(value: typeof sourceGeneration) { sourceGeneration = value },
    get readingOwner() { return readingOwner },
    set readingOwner(value: typeof readingOwner) { readingOwner = value },
    get findRestore() { return findRestore },
    set findRestore(value: typeof findRestore) { findRestore = value },
    get navigationSequence() { return navigationSequence },
    set navigationSequence(value: typeof navigationSequence) { navigationSequence = value },
    get list() { return list },
    set list(value: typeof list) { list = value },
    get visibility() { return visibility },
    set visibility(value: typeof visibility) { visibility = value },
    get anchor() { return anchor },
    set anchor(value: typeof anchor) { anchor = value },
    get pending() { return pending },
    set pending(value: typeof pending) { pending = value },
  }
}
