import type { DocumentSelectionController } from "./DocumentSelectionActions"
import { Virtualizer, type VirtualizerHandle } from "virtua/solid"
import { PdfPage, observePdfSelection, type PaintedPage } from "./PdfPage"
import { PdfThumbnails } from "./PdfThumbnails"
import { pdfPageWindow, pdfRenderPool, pdfAnchor } from "../utils/pdf-page-window"
import * as pdfjs from "pdfjs-dist"
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url"
import { EventBus, FindState, PDFFindController, PDFLinkService } from "pdfjs-dist/web/pdf_viewer.mjs"
import { For, Show, batch, createEffect, createMemo, createResource, createSignal, createUniqueId, onCleanup, splitProps, untrack } from "solid-js"
import { captureApiAuthority, fetchResourceAsObjectUrl, type ApiAuthority } from "../services/api"
import { artifactPdfView, setArtifactPdfView, type ArtifactPdfView } from "../store/conversation-ui"
import { localeTag, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { createAnimationFrameScheduler, hasRunningLayoutAnimation } from "../utils/animation-frame"
import { externalUrl } from "../utils/external-url"
import { PDF_MIN_ZOOM, PDF_MAX_ZOOM, PdfDestinationError, pdfDestinationView, pdfFitZoom } from "../utils/pdf-destination"
import { pdfMatchRange } from "../utils/pdf-match-range"
import { Button, type ButtonProps } from "./ui/Button"
import { Checkbox } from "./ui/Checkbox"
import { Feedback } from "./ui/Feedback"
import { Icon, type IconName } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { TextField } from "./ui/TextField"
import { DocumentMatchButtons, handleDocumentFindKey } from "./DocumentFind"

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker

function PdfAction(props: Omit<ButtonProps, "variant" | "size" | "tone" | "children"> & { icon: IconName; label: string }) {
  const [local, action] = splitProps(props, ["icon", "label", "title"])
  return (
    <Button type="button" variant="ghost" size="icon" tone="neutral" {...action}
      aria-label={local.label}>
      <Icon name={local.icon} />
    </Button>
  )
}

type PdfOutlineNode = Awaited<ReturnType<pdfjs.PDFDocumentProxy["getOutline"]>>[number]

function PdfOutlineItems(props: { items: readonly PdfOutlineNode[]; onNavigate: (destination: string | unknown[]) => void }) {
  return <ol class="msg-artifact-file__outline-items"><For each={props.items}>{(item) => {
    const label = () => item.title.trim() ? item.title : t("artifact.file.outline_untitled")
    const destination = () => typeof item.dest === "string" || Array.isArray(item.dest) ? item.dest : undefined
    const href = () => { try { return item.url ? externalUrl(item.url).href : undefined } catch { return undefined } }
    return <li classList={{ "msg-artifact-file__outline-bold": item.bold, "msg-artifact-file__outline-italic": item.italic }}>
      <Show when={href()} fallback={
        <Show when={destination()} keyed fallback={<span>{label()}</span>}>{(target) =>
          <Button type="button" variant="ghost" size="sm" tone="neutral" class="msg-artifact-file__outline-link"
            onClick={() => props.onNavigate(target)}>{label()}</Button>
        }</Show>
      }>{(url) => <a class="msg-artifact-file__outline-link" href={url()}>{label()}</a>}</Show>
      <Show when={item.items.length}><PdfOutlineItems items={item.items} onNavigate={props.onNavigate} /></Show>
    </li>
  }}</For></ol>
}

export function PdfPreview(props: {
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
  const totalPages = () => pageCount() ? pageNumberFormat().format(pageCount()) : "…"
  const [zoomIntent, setZoomIntent] = createSignal<number | "page">(1)
  const [rotation, setRotation] = createSignal(0)
  const [viewportSize, setViewportSize] = createSignal({ width: 0, height: 0 }, {
    equals: (previous, next) => previous.width === next.width && previous.height === next.height,
  })
  const [error, setError] = createSignal<unknown>()
  const [navigationError, setNavigationError] = createSignal<unknown>()
  const [currentDocument, setCurrentDocument] = createSignal<pdfjs.PDFDocumentProxy>()
  const [outline, { refetch: refetchOutline }] = createResource(currentDocument,
    async (document): Promise<PdfOutlineNode[] | null> => document.getOutline())
  createEffect(() => { currentDocument(); setOutlineOpen(false) })
  const findStatus = () => {
    if (!findQuery()) return t("artifact.file.find_hint")
    if (findState() === FindState.PENDING) return t("artifact.file.find_pending")
    if (!findCount().total) return t("artifact.file.find_empty")
    const format = pageNumberFormat()
    const count = t("artifact.file.find_count", {
      current: format.format(findCount().current), total: format.format(findCount().total),
    })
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
    if (!natural || size.width <= 0 || size.height <= 0) return 1
    return pdfFitZoom({ viewport: natural, availableWidth: size.width, availableHeight: size.height,
      fitScale: size.width / natural.width })
  })
  const zoomLabel = createMemo(() => new Intl.NumberFormat(localeTag(), {
    style: "percent", maximumFractionDigits: 0,
  }).format(zoom()))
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
    return painted && !painted.layer.textContentItemsStr.some(value => value.trim())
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
    invalidatePaint(n => n + 1)
    if (item.page === page() && navigationControls?.isConnected) props.onNavigationReady?.(navigationControls)
    restoreReading.schedule()
    return () => {
      if (mounted.get(item.page) !== item) return
      mounted.delete(item.page)
      const selection = props.selection?.snapshot()?.selection
      if (selection?.kind === "pdf" && selection.pages.some(p => p.page === item.page)) props.selection?.clear()
      if (pending?.range && item.host.contains(pending.range.startContainer)) pending.range = undefined
      invalidatePaint(n => n + 1)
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
    return { left: box.left + host.clientLeft + parseFloat(style.paddingLeft),
      top: box.top + host.clientTop + parseFloat(style.paddingTop), width: viewportSize().width, height: viewportSize().height }
  }

  function rememberReading(save: boolean) {
    const box = readingBox()
    if (pending || !box || !currentDocument() || hasRunningLayoutAnimation(viewportHost!)) return
    let best = 0
    let next = page()
    let position = anchor
    for (const [number, frame] of frames) {
      const rect = frame.getBoundingClientRect()
      const area = Math.max(0, Math.min(rect.right, box.left + box.width) - Math.max(rect.left, box.left)) *
        Math.max(0, Math.min(rect.bottom, box.top + box.height) - Math.max(rect.top, box.top))
      if (area <= best) continue
      best = area
      next = number
      position = pdfAnchor((box.left - rect.left) / rect.width, (box.top - rect.top) / rect.height)
    }
    if (!best) return
    const changed = page() !== next || anchor.x !== position.x || anchor.y !== position.y
    anchor = position
    setPage(next)
    if (save && changed) rememberView()
  }
  const scrollReading = createAnimationFrameScheduler(() => rememberReading(true))

  // Coarse positioning uses the measured virtual item offset. Once the actual
  // page is painted, refine against its current display geometry.
  const restoreReading = createAnimationFrameScheduler(() => {
    const target = pending, viewport = viewportHost, box = readingBox()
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
      anchor = pdfAnchor((match.left - rect.left - 32) / rect.width, (match.top - rect.top - 72) / rect.height)
    }
    viewport.scrollLeft += rect.left - box.left + anchor.x * rect.width
    viewport.scrollTop += rect.top - box.top + anchor.y * rect.height
    if (focus && (document.activeElement === focus || (!focus.isConnected && document.activeElement === document.body)))
      item.host.focus({ preventScroll: true })
    pending = undefined
    if (target.save) rememberView()
  })

  function restorePosition(save = false, focus?: HTMLElement, range?: Range) {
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
      setRotation(value => (value + 90) % 360)
    })
  }

  function changeZoom(value: number | "page") {
    updateLayout(() => setZoomIntent(value))
  }

  const [source] = createResource(
    () => ({
      url: props.url,
      authority: props.url.startsWith("/") ? captureApiAuthority() : undefined,
    }),
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority }),
  )

  function rememberView() {
    untrack(() => {
      if (!readingOwner || !currentDocument() || !pageCount()) return
      setArtifactPdfView(readingOwner.id, {
        page: page(), mode: mode(), thumbnails: thumbnails(), anchor: { ...anchor }, zoomIntent: zoomIntent(), rotation: rotation(),
        find: { open: findOpen(), query: findQuery(), caseSensitive: findCaseSensitive(),
          entireWord: findEntireWord(), matchDiacritics: findMatchDiacritics() },
      }, readingOwner.authority)
    })
  }

  function viewportFor(pdfPage: pdfjs.PDFPageProxy, scale: number) {
    return pdfPage.getViewport({ scale, rotation: (pdfPage.rotate + rotation()) % 360 })
  }

  function openFind() {
    if (!currentDocument()) return
    setFindOpen(true)
    rememberView()
    queueMicrotask(() => { findInput?.focus(); findInput?.select() })
  }

  function find(value: string, again = false, previous = false, navigate = true) {
    setFindQuery(value)
    setFindError(undefined)
    if (navigate) {
      interruptNavigation()
      matchPage = undefined
      rememberView()
    }
    const target = findDocument()
    if (!target) return
    revealFindMatch = navigate && Boolean(value)
    target.events.dispatch("find", {
      source: target.controller, type: again ? "again" : "", query: value,
      caseSensitive: findCaseSensitive(), entireWord: findEntireWord(), highlightAll: true,
      findPrevious: previous, matchDiacritics: findMatchDiacritics(),
    })
  }

  function refreshFindOptions() {
    if (findQuery()) find(findQuery())
    else rememberView()
  }

  function closeFind() {
    findDocument()?.events.dispatch("findbarclose", { source: findDocument()?.controller })
    setFindOpen(false)
    setFindQuery("")
    setFindCount({ current: 0, total: 0 })
    setFindError(undefined)
    revealFindMatch = false
    rememberView()
    viewportHost?.focus({ preventScroll: true })
  }

  function submitPassword(event: SubmitEvent) {
    event.preventDefault()
    const challenge = passwordChallenge()
    if (!challenge || challenge.pending || challenge.generation !== sourceGeneration || !passwordInput) return
    const value = passwordInput.value
    passwordInput.value = ""
    if (!value) {
      setPasswordEmpty(true)
      passwordInput.focus()
      return
    }
    setPasswordEmpty(false)
    setPasswordChallenge({ ...challenge, incorrect: false, pending: true })
    challenge.updatePassword(value)
  }

  function bindPasswordControls(element: HTMLDivElement) {
    passwordControls = element
    const generation = sourceGeneration
    queueMicrotask(() => {
      if (generation === sourceGeneration && element.isConnected && passwordChallenge()) {
        props.onNavigationReady?.(element)
      }
    })
  }

  createEffect(() => {
    const loaded = currentDocument()
    const restore = loaded ? findRestore : undefined
    if (loaded) findRestore = undefined
    revealFindMatch = false
    setFindQuery(restore?.query ?? "")
    setFindOpen(restore?.open ?? false)
    setFindCaseSensitive(restore?.caseSensitive ?? false)
    setFindEntireWord(restore?.entireWord ?? false)
    setFindMatchDiacritics(restore?.matchDiacritics ?? false)
    setFindState(FindState.FOUND)
    setFindCount({ current: 0, total: 0 })
    setFindError(undefined)
    if (!loaded) return
    const events = new EventBus()
    const links = new PDFLinkService({ eventBus: events })
    links.setDocument(loaded)
    let active = true
    const owns = () => active && currentDocument() === loaded
    links.setViewer({
      get currentPageNumber() { return page() },
      set currentPageNumber(value: number) {
        if (!owns() || !revealFindMatch) return
        matchPage = value
        changePage(value, pdfAnchor(0, 0), undefined, true)
      },
    })
    const controller = new PDFFindController({ linkService: links, eventBus: events })
    controller.onIsPageVisible = (value: number) => continuous() ? visible.has(value) : value === page()
    const updateCount = (event: { matchesCount: { current: number; total: number } }) => {
      if (owns()) setFindCount(event.matchesCount)
    }
    const updateState = (event: { state: number; matchesCount: { current: number; total: number } }) => {
      if (!owns()) return
      setFindState(event.state)
      updateCount(event)
    }
    const updateMatches = () => { if (owns()) setFindRevision(value => value + 1) }
    events.on("updatefindmatchescount", updateCount)
    events.on("updatefindcontrolstate", updateState)
    events.on("updatetextlayermatches", updateMatches)
    controller.setDocument(loaded)
    setFindDocument({ controller, events })
    // Recompute through PDF.js without navigating, focusing or rewriting intent.
    if (restore?.query) untrack(() => find(restore.query, false, false, false))
    onCleanup(() => {
      active = false
      // PDF.js accepts null to reset/cancel the document; its generated type omits null.
      controller.setDocument(null!)
      events.off("updatefindmatchescount", updateCount)
      events.off("updatefindcontrolstate", updateState)
      events.off("updatetextlayermatches", updateMatches)
      setFindDocument(undefined)
    })
  })

  createEffect(() => {
    const target = findDocument()
    const query = findQuery()
    const opened = findOpen()
    paintRevision()
    findRevision()
    if (!target || !opened || !query || !target.controller.highlightMatches) return
    const all = new Highlight(), selected = new Highlight()
    try {
      const controller = target.controller
      for (const { page: number, layer } of mounted.values()) {
        const index = number - 1
        const matches = controller.pageMatches?.[index] as number[] | undefined
        const lengths = controller.pageMatchesLength?.[index] as number[] | undefined
        if (!matches?.length || !lengths) continue
        matches.forEach((start, item) => {
          const points = pdfMatchRange(layer.textContentItemsStr, start, lengths[item]!)
          const range = new Range()
          range.setStart(layer.textDivs[points.begin.item]!.firstChild!, points.begin.offset)
          range.setEnd(layer.textDivs[points.end.item]!.firstChild!, points.end.offset)
          if (controller.selected?.pageIdx !== index || controller.selected.matchIdx !== item) {
            all.add(range)
            return
          }
          selected.add(range)
          if (revealFindMatch && matchPage === number && number === page()) {
            revealFindMatch = false
            restorePosition(true, undefined, range)
          }
        })
      }
      CSS.highlights.set(highlightID, all)
      CSS.highlights.set(selectedHighlightID, selected)
    } catch (reason) {
      setFindError(() => reason)
    }
    onCleanup(() => {
      CSS.highlights.delete(highlightID)
      CSS.highlights.delete(selectedHighlightID)
    })
  })

  function submitPageDraft() {
    const draft = pageDraft()
    if (!draft) return
    const text = draft.value.trim()
    const value = Number(text)
    if (!/^[0-9]+$/.test(text) || value < 1 || value > pageCount()) {
      setPageDraft({ ...draft, invalid: true })
      return
    }
    setPageDraft(undefined)
    changePage(value)
  }

  function linkServiceFor(loaded: pdfjs.PDFDocumentProxy, focus: "reader" | "retain") {
    const service = new PDFLinkService({ eventBus: new EventBus() })
    service.setDocument(loaded)
    service.goToDestination = async (destination) => {
      const sequence = ++navigationSequence
      pending = undefined
      revealFindMatch = false
      setNavigationError(undefined)
      const generation = sourceGeneration
      const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const ownsNavigation = () => sequence === navigationSequence && generation === sourceGeneration && currentDocument() === loaded
      const navigation = new PDFLinkService({ eventBus: new EventBus() })
      let resolved = false
      // A resolver belongs to one click and one document, including its awaits.
      navigation.setDocument(loaded)
      navigation.setViewer({
        scrollPageIntoView({ pageNumber, destArray }: { pageNumber: number; destArray: readonly unknown[] }) {
          resolved = true
          void loaded.getPage(pageNumber).then((targetPage) => {
            if (!ownsNavigation() || !viewportHost) return
            const natural = viewportFor(targetPage, 1)
            const size = viewportSize()
            const fitScale = size.width / natural.width
            const currentPoint = pageNumber === page()
              ? natural.convertToPdfPoint(anchor.x * natural.width, anchor.y * natural.height) as [number, number]
              : undefined
            const view = pdfDestinationView({ destination: destArray, viewport: natural,
              availableWidth: size.width, availableHeight: size.height,
              fitScale, currentZoom: zoom(), currentPoint })
            const kind = (destArray[1] as { name: string }).name
            const coords = view.rect && natural.convertToViewportRectangle(view.rect)
            const position = coords ? pdfAnchor(Math.min(coords[0], coords[2]) / natural.width,
              Math.min(coords[1], coords[3]) / natural.height) : pdfAnchor(0, 0)
            batch(() => {
              setZoomIntent(kind === "Fit" || kind === "FitB" ? "page" : view.zoom)
              changePage(pageNumber, position, focus === "reader" ? origin : undefined)
            })
          }).catch((reason) => { if (ownsNavigation()) setNavigationError(() => reason) })
        },
      })
      try {
        await navigation.goToDestination(destination)
        if (ownsNavigation() && !resolved) {
          setNavigationError(new PdfDestinationError("PDF destination could not be resolved"))
        }
      } catch (reason) {
        if (ownsNavigation()) setNavigationError(() => reason)
      }
    }
    return service
  }

  function bindViewport(element: HTMLDivElement) {
    resizeObserver?.disconnect()
    visibility?.disconnect()
    viewportHost = element
    visibility = new IntersectionObserver(entries => {
      if (element !== viewportHost) return
      for (const { target, isIntersecting, intersectionRect } of entries) {
        const number = Number((target as HTMLElement).dataset.pdfPage)
        if (frames.get(number) !== target) continue
        if (isIntersecting && intersectionRect.height > 0) visible.add(number)
        else visible.delete(number)
      }
      setWindowPages(pdfPageWindow(visible, pageCount()))
      if (pending) restoreReading.schedule()
      else scrollReading.schedule()
    }, { root: element, threshold: [0, 0.001, 0.5, 1] })
    for (const frame of frames.values()) visibility.observe(frame)
    resizeObserver = new ResizeObserver(([entry]) => {
      if (entry.target !== viewportHost) return
      if (!pending) restorePosition()
      if (!entry.contentRect.width || !entry.contentRect.height) return
      setViewportSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) })
      restoreReading.schedule()
    })
    resizeObserver.observe(element)
  }

  onCleanup(() => {
    navigationSequence += 1
    resizeObserver?.disconnect()
    visibility?.disconnect()
    restoreReading.cancel()
    scrollReading.cancel()
  })

  createEffect(() => {
    const url = source.loading || source.error ? undefined : source()
    const stateKey = props.stateKey
    const owner = stateKey ? { id: stateKey, authority: captureApiAuthority() } : undefined
    const savedView = owner && untrack(() => {
      const view = artifactPdfView(owner.id, owner.authority)
      return view && { ...view, anchor: view.anchor && { ...view.anchor }, find: view.find && { ...view.find } }
    })
    readingOwner = owner
    findRestore = savedView?.find
    const generation = ++sourceGeneration
    navigationSequence += 1
    setNavigationError(undefined)
    pending = undefined
    anchor = savedView?.anchor ? { ...savedView.anchor } : pdfAnchor(0, 0)
    visible.clear()
    setWindowPages(new Set<number>())
    setMode(savedView?.mode ?? "single")
    setThumbnails(savedView?.thumbnails ?? false)
    restoreReading.cancel()
    scrollReading.cancel()
    setCurrentDocument(undefined)
    setPage(1)
    setPageCount(0)
    setPageDraft(undefined)
    setRotation(savedView?.rotation ?? 0)
    setZoomIntent(savedView?.zoomIntent ?? 1)
    setError(undefined)
    if (passwordInput) passwordInput.value = ""
    setPasswordChallenge(undefined)
    setPasswordEmpty(false)
    if (!url) return
    const loadingTask = pdfjs.getDocument(url)
    loadingTask.onPassword = (updatePassword: (value: string) => void, reason: number) => {
      if (generation !== sourceGeneration) return
      const ownsFocus = passwordControls?.contains(document.activeElement)
      setPasswordEmpty(false)
      setPasswordChallenge({ updatePassword, generation, pending: false,
        incorrect: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD })
      queueMicrotask(() => {
        if (generation === sourceGeneration && ownsFocus && passwordControls?.contains(document.activeElement)) {
          passwordInput?.focus()
        }
      })
    }
    let loadedDocument: pdfjs.PDFDocumentProxy | undefined
    void loadingTask.promise
      .then((loaded) => {
        if (generation !== sourceGeneration) {
          void loaded.destroy()
          return
        }
        loadedDocument = loaded
        setPasswordChallenge(undefined)
        batch(() => {
          setPageCount(loaded.numPages)
          setPage(Math.min(savedView?.page ?? 1, loaded.numPages))
          setCurrentDocument(loaded)
          restorePosition()
        })
      })
      .catch((reason: unknown) => {
        if (generation !== sourceGeneration || (reason instanceof Error && reason.name === "AbortException")) return
        setPasswordChallenge(undefined)
        setError(() => reason)
      })
    onCleanup(() => {
      if (generation === sourceGeneration) sourceGeneration += 1
      if (passwordInput) passwordInput.value = ""
      setPasswordChallenge(undefined)
      setCurrentDocument((current) => (current === loadedDocument ? undefined : current))
      void loadingTask.destroy()
    })
  })

  function renderPage(loaded: pdfjs.PDFDocumentProxy, number: number) {
    return <PdfPage document={loaded} number={number} pool={pool} active={!continuous() || windowPages().has(number)}
      size={viewportSize()} zoom={zoomIntent()} rotation={rotation()} continuous={continuous()} label={props.label}
      links={linkServiceFor(loaded, "reader")} observe={observePage} publish={publish} fail={reason => setError(() => reason)} />
  }

  return (
    <Show
      when={!source.error && !currentPage.error && !error()}
      fallback={
        <Feedback class="msg-artifact-render-error" tone="error" title={t("file_editor.load_failed")}
          details={formatErrorDetails(error() ?? currentPage.error ?? source.error) || undefined}>
          {t("file_editor.load_failed_hint")}
        </Feedback>
      }
    >
      <div class={["msg-artifact-file__pdf-preview", props.class].filter(Boolean).join(" ")}
        data-finding={findOpen() && findQuery() ? true : undefined}
        onKeyDown={(event) => handleDocumentFindKey(event, {
          input: findInput, opened: findOpen(), query: findQuery(), open: openFind, close: closeFind,
          step: (previous) => find(findQuery(), true, previous),
        })}>
        <style>{`
          ::highlight(${highlightID}) { background-color: var(--pdf-find-match); color: transparent; }
          ::highlight(${selectedHighlightID}) { background-color: var(--pdf-find-current); color: transparent; }
        `}</style>
        <Show when={passwordChallenge()}>
          {(challenge) => (
            <div class="msg-artifact-file__pdf-unlock" role="group" tabIndex={-1}
              aria-label={t("artifact.file.password_title")} ref={bindPasswordControls}>
              <form onSubmit={submitPassword} aria-busy={challenge().pending || undefined}>
                <h3>{t("artifact.file.password_title")}</h3>
                <TextField.Root as="label" invalid={passwordEmpty() || challenge().incorrect}>
                  <TextField.Label>{t("artifact.file.password_label")}</TextField.Label>
                  <TextField.Input ref={passwordInput} type="password" autocomplete="off"
                    readOnly={challenge().pending} onInput={() => setPasswordEmpty(false)} />
                  <TextField.Description>
                    {t("artifact.file.password_hint", { name: props.filename || props.label })}
                  </TextField.Description>
                  <Show when={passwordEmpty() || challenge().incorrect}>
                    <TextField.ErrorMessage role="alert">
                      {t(passwordEmpty() ? "artifact.file.password_empty" : "artifact.file.password_incorrect")}
                    </TextField.ErrorMessage>
                  </Show>
                </TextField.Root>
                <Button type="submit" variant="solid" size="sm" tone="accent" aria-disabled={challenge().pending || undefined}>
                  {t("artifact.file.password_open")}
                </Button>
                <span role="status" aria-live="polite">
                  {challenge().pending ? t("artifact.file.password_checking") : ""}
                </span>
              </form>
            </div>
          )}
        </Show>
        <Show when={!passwordChallenge()}>
        <div>
          <div class="msg-artifact-file__toolbar" ref={navigationControls}
            role={props.onNavigationReady ? "group" : undefined}
            aria-label={props.onNavigationReady ? t("file_editor.pdf_navigation") : undefined}
            tabIndex={props.onNavigationReady ? -1 : undefined}>
            <div class="msg-artifact-file__page-controls">
              <PdfAction icon="nav-back" label={t("artifact.file.previous")}
                aria-disabled={!canPreviousPage() || undefined}
                tabIndex={canPreviousPage() ? undefined : -1}
                onClick={() => {
                  if (canPreviousPage()) changePage(Math.max(1, page() - 1))
                }}
              />
              <TextField.Root class="msg-artifact-file__page-number" size="sm" invalid={pageDraft()?.invalid} disabled={!pageCount()}>
                <TextField.Input
                  type="text"
                  inputMode="numeric"
                  value={pageDraft()?.value ?? pageNumberFormat().format(page())}
                  aria-label={t("artifact.file.page_number", { total: totalPages() })}
                  aria-describedby={pageDraft()?.invalid ? pageErrorID : undefined}
                  disabled={!pageCount()}
                  onFocus={(event) => event.currentTarget.select()}
                  onInput={(event) => setPageDraft({ value: event.currentTarget.value, invalid: false })}
                  onBlur={() => setPageDraft(undefined)}
                  onKeyDown={(event) => {
                    if (event.isComposing || (event.key !== "Enter" && (event.key !== "Escape" || !pageDraft()))) return
                    event.preventDefault()
                    event.stopPropagation()
                    if (event.key === "Enter") submitPageDraft()
                    else setPageDraft(undefined)
                  }}
                />
              </TextField.Root>
              <span class="msg-artifact-file__page-total" aria-hidden="true">/ {totalPages()}</span>
              <PdfAction icon="nav-forward" label={t("artifact.file.next")}
                aria-disabled={!canNextPage() || undefined}
                tabIndex={canNextPage() ? undefined : -1}
                onClick={() => {
                  if (canNextPage()) changePage(Math.min(pageCount(), page() + 1))
                }}
              />
            </div>
            <div class="msg-artifact-file__page-controls">
              <Button type="button" size="sm" variant="ghost" tone="neutral"
                class="pdf-toolbar-toggle"
                data-active={thumbnails() ? "true" : undefined}
                data-ui="pdf-thumbnails-toggle" disabled={!pageCount()} aria-expanded={thumbnails()}
                title={t("pdf.thumbnails")}
                onClick={() => updateLayout(() => setThumbnails(v => !v))}>
                <Icon name="panel-left" size="compact" />
                <span>{t("pdf.thumbnails")}</span>
              </Button>
              <Button ref={outlineTrigger} type="button" variant="ghost" size="sm" tone="neutral"
                class="pdf-toolbar-toggle"
                data-active={outlineOpen() ? "true" : undefined}
                disabled={!pageCount()}
                aria-expanded={outlineOpen()} aria-controls={outlineID} onClick={() => setOutlineOpen(!outlineOpen())}>
                <Icon name="config-expert-squad-details" size="compact" />
                <span>{t("artifact.file.outline")}</span>
              </Button>
              <Button type="button" variant="ghost" size="icon" tone="neutral"
                class="pdf-toolbar-toggle"
                data-active={findOpen() ? "true" : undefined}
                disabled={!pageCount()}
                aria-expanded={findOpen()} aria-keyshortcuts="Control+f Meta+f"
                title={t("artifact.file.find")} aria-label={t("artifact.file.find")} onClick={openFind}>
                <Icon name="search" size="compact" />
              </Button>
            </div>
            <div class="msg-artifact-file__zoom-controls">
              <SegmentedControl<"single" | "continuous">
                size="sm"
                value={continuous() ? "continuous" : "single"}
                ariaLabel={t("pdf.continuous")}
                options={[
                  { value: "single", label: t("pdf.single"), disabled: !pageCount() },
                  { value: "continuous", label: t("pdf.continuous"), disabled: !pageCount() },
                ]}
                itemAttributes={(option) => ({
                  "data-ui": option.value === "single" ? "pdf-mode-single" : "pdf-mode-continuous",
                })}
                onChange={(next) => updateLayout(() => setMode(next))}
              />
              <SegmentedControl<"width" | "page" | "">
                size="sm"
                value={zoomIntent() === 1 ? "width" : zoomIntent() === "page" ? "page" : ""}
                ariaLabel={t("artifact.file.fit_width")}
                options={[
                  { value: "width", label: t("artifact.file.fit_width"), disabled: !pageCount() },
                  { value: "page", label: t("artifact.file.fit_page"), title: t("artifact.file.fit_page_keyboard_hint"), disabled: !pageCount() },
                ]}
                onChange={(next) => {
                  if (next === "width") changeZoom(1)
                  else if (next === "page") changeZoom("page")
                }}
              />
            </div>
            <div class="msg-artifact-file__zoom-controls">
              <PdfAction icon="minimize" label={t("artifact.file.zoom_out")}
                aria-disabled={!canZoomOut() || undefined}
                tabIndex={canZoomOut() ? undefined : -1}
                onClick={() => {
                  if (canZoomOut()) changeZoom(Math.max(PDF_MIN_ZOOM, zoom() - 0.25))
                }}
              />
              <span class="msg-artifact-file__zoom-level">{zoomLabel()}</span>
              <PdfAction icon="plus" label={t("artifact.file.zoom_in")}
                aria-disabled={!canZoomIn() || undefined}
                tabIndex={canZoomIn() ? undefined : -1}
                onClick={() => {
                  if (canZoomIn()) changeZoom(Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, zoom() + 0.25)))
                }}
              />
              <PdfAction icon="rotate-right" label={t("artifact.file.rotate_clockwise")} disabled={!pageCount()} onClick={rotatePage} />
            </div>
            <Show when={props.filename && !props.hideFilename}>
              <p class="msg-artifact-file__preview-filename">
                {t("artifact.file.preview_filename", { filename: props.filename! })}
              </p>
            </Show>
          </div>
          <Show when={outlineOpen()}>
            <div ref={outlineRegion} id={outlineID} class="msg-artifact-file__outline" role="navigation" tabIndex={-1}
              aria-label={t("artifact.file.outline_named", { name: props.label })}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.isComposing) return
                event.preventDefault()
                event.stopPropagation()
                setOutlineOpen(false)
                outlineTrigger?.focus({ preventScroll: true })
              }}>
              <Show when={!outline.error} fallback={<Feedback tone="error" details={formatErrorDetails(outline.error)} actions={
                <Button type="button" variant="outline" size="sm" tone="neutral" aria-disabled={outline.loading || undefined}
                  onClick={(event) => {
                    if (outline.loading) return
                    const origin = event.currentTarget, documentOwner = currentDocument()
                    void Promise.resolve(refetchOutline()).then(() => queueMicrotask(() => {
                      if (currentDocument() === documentOwner && outlineOpen() &&
                        (document.activeElement === origin || (!origin.isConnected && document.activeElement === document.body)))
                        outlineRegion?.focus({ preventScroll: true })
                    }), () => undefined)
                  }}>{t(outline.loading ? "common.retrying" : "common.retry")}</Button>
              }>{t("artifact.file.outline_failed")}</Feedback>}>
                <Show when={outline.state === "ready"} fallback={<div role="status">{t("common.loading")}</div>}>
                  <Show when={outline()?.length} fallback={<p role="status">{t("artifact.file.outline_empty")}</p>}>
                    <PdfOutlineItems items={outline()!} onNavigate={(destination) => {
                      const loaded = currentDocument()
                      if (loaded) void linkServiceFor(loaded, "retain").goToDestination(destination)
                    }} />
                  </Show>
                </Show>
              </Show>
            </div>
          </Show>
          <Show when={findOpen()}>
            <div class="msg-artifact-file__find" role="search" aria-label={t("artifact.file.find")}>
              <SearchField
                size="sm"
                clearable
                class="msg-artifact-file__find-input"
                inputRef={el => { findInput = el }}
                value={findQuery()}
                ariaLabel={t("artifact.file.find_query")}
                placeholder={t("artifact.file.find_query")}
                ariaDescribedBy={findStatusID}
                onValueChange={value => find(value)}
                onClear={() => find("")}
              />
              <Checkbox checked={findCaseSensitive()} onChange={value => {
                setFindCaseSensitive(value)
                refreshFindOptions()
              }}>{t("artifact.file.find_match_case")}</Checkbox>
              <Checkbox checked={findEntireWord()} onChange={value => {
                setFindEntireWord(value)
                refreshFindOptions()
              }}>{t("artifact.file.find_entire_word")}</Checkbox>
              <Checkbox checked={findMatchDiacritics()} onChange={value => {
                setFindMatchDiacritics(value)
                refreshFindOptions()
              }}>{t("artifact.file.find_match_diacritics")}</Checkbox>
              <div class="msg-artifact-file__find-actions">
                <span id={findStatusID} role="status" aria-live="polite">{findStatus()}</span>
                <DocumentMatchButtons disabled={!findQuery()} step={(previous) => find(findQuery(), true, previous)} />
                <PdfAction icon="close" label={t("artifact.file.find_close")} onClick={closeFind} />
              </div>
            </div>
          </Show>
          <Show when={findError()}>
            <Feedback tone="error" details={formatErrorDetails(findError())}>{t("artifact.file.find_failed")}</Feedback>
          </Show>
          <Show when={pageDraft()?.invalid}>
            <Feedback id={pageErrorID} tone="error">
              {t("artifact.file.page_number_error", { total: totalPages() })}
            </Feedback>
          </Show>
          <Show when={navigationError()}>
            <Feedback tone="error" details={formatErrorDetails(navigationError())}>
              {t("artifact.file.link_failed")}
            </Feedback>
          </Show>
        </div>
        <Show when={props.selection && noText()}>
          <div class="document-tools document-scan-status" role="status">{t("document.no_text")}</div>
        </Show>
        <span class="msg-artifact-file__page-status" role="status" aria-live="polite">
          {paintedText() ? "" : t("common.loading")}
        </span>
        <div class="pdf-reading-layout">
          <Show when={thumbnails() && currentDocument()} keyed>{loaded =>
            <PdfThumbnails document={loaded} pages={pages()} current={page()} select={changePage} pool={pool} rotation={rotation()} />
          }</Show>
          <div
            class="msg-artifact-pdf" data-mode={mode()}
            style={{ "--pdf-inline-page-height": continuous() ? undefined : inlinePageHeight() }}
            role={pageCount() ? "region" : undefined}
            tabIndex={pageCount() ? 0 : undefined}
            aria-label={pageCount() ? t("artifact.file.reading_region", {
              name: props.label,
              page: pageNumberFormat().format(page()),
              total: totalPages(),
            }) : undefined}
            aria-description={zoomIntent() === "page" ? t("artifact.file.fit_page_keyboard_hint") : undefined}
            aria-keyshortcuts={zoomIntent() === "page" ? "PageUp PageDown" : undefined}
            aria-busy={!paintedText() || undefined}
            onKeyDown={(event) => {
              if (zoomIntent() !== "page" || event.defaultPrevented || event.isComposing ||
                event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                (event.key !== "PageUp" && event.key !== "PageDown")) return
              if (event.target !== event.currentTarget &&
                !(event.target instanceof Node && paintedText()?.host.contains(event.target))) return
              event.preventDefault()
              event.stopPropagation()
              if (currentPage.loading || currentPage.error || !paintedText()) return
              const forward = event.key === "PageDown"
              if (forward ? !canNextPage() : !canPreviousPage()) return
              // The page (including its focused text host) is hidden during
              // paint. Keep keyboard ownership on the persistent reading region.
              if (event.target !== event.currentTarget) event.currentTarget.focus({ preventScroll: true })
              changePage(page() + (forward ? 1 : -1))
            }}
            onScroll={scrollReading.schedule} onWheel={interruptNavigation} onTouchStart={interruptNavigation}
            onPointerDown={interruptNavigation}
            ref={bindViewport}
          >
            <Show when={viewportSize().width > 0 && currentDocument()} keyed>{loaded =>
              <Show when={continuous()} fallback={<Show when={page()} keyed>{number => renderPage(loaded, number)}</Show>}>
                <Virtualizer data={pages()} itemSize={estimate()} bufferSize={estimate()}
                  keepMounted={Array.from(windowPages(), n => n - 1)} ref={handle => {
                    list = handle
                    if (handle) restoreReading.schedule()
                  }}>
                  {number => <div class="pdf-page-slot">{renderPage(loaded, number)}</div>}
                </Virtualizer>
              </Show>
            }</Show>
          </div>
        </div>
        </Show>
      </div>
    </Show>
  )
}
