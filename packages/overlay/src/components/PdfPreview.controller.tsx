import { pageNumber, previewSubscription } from "./interactive-artifact/preview-lifetime"
import { reportError, formatErrorDetails } from "../services/diagnostics"
import type { DocumentSelectionController } from "./DocumentSelectionActions"
import {
  createSignal,
  createUniqueId,
  createMemo,
  createResource,
  createEffect,
  untrack,
  batch,
  onCleanup,
} from "solid-js"
import { FindState, PDFFindController, EventBus, PDFLinkService } from "pdfjs-dist/web/pdf_viewer.mjs"
import { localeTag, t } from "../utils/i18n"
import * as pdfjs from "pdfjs-dist"
import {
  pdfFitZoom,
  PDF_MIN_ZOOM,
  PDF_MAX_ZOOM,
  pdfDestinationView,
  PdfDestinationError,
} from "../utils/pdf-destination"
import { type ApiAuthority, captureApiAuthority, fetchResourceAsObjectUrl } from "../services/api"
import { type ArtifactPdfView, setArtifactPdfView, artifactPdfView } from "../store/conversation-ui"
import type { VirtualizerHandle } from "virtua/solid"
import { type PaintedPage, observePdfSelection, PdfPage } from "./PdfPage"
import { pdfRenderPool, pdfAnchor, pdfPageWindow } from "../utils/pdf-page-window"
import { hasRunningLayoutAnimation, createAnimationFrameScheduler } from "../utils/animation-frame"
import { pdfMatchRange } from "../utils/pdf-match-range"
import "./PdfPreview.worker"
import type { PdfOutlineNode } from "./PdfPreview.outline"

export function createPdfPreview(props: {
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
    { width: 0, height: 0 },
    {
      equals: (previous, next) => previous.width === next.width && previous.height === next.height,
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
    const count = t("artifact.file.find_count", {
      current: format.format(findCount().current),
      total: format.format(findCount().total),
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
    return pdfFitZoom({
      viewport: natural,
      availableWidth: size.width,
      availableHeight: size.height,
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
      const selection = props.selection?.snapshot()?.selection
      if (selection?.kind === "pdf" && selection.pages.some((p) => p.page === item.page)) props.selection?.clear()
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

  function rememberReading(save: boolean) {
    const box = readingBox()
    if (pending || !box || !currentDocument() || hasRunningLayoutAnimation(viewportHost!)) return
    let best = 0
    let next = page()
    let position = anchor
    for (const [number, frame] of frames) {
      const rect = frame.getBoundingClientRect()
      const area =
        Math.max(0, Math.min(rect.right, box.left + box.width) - Math.max(rect.left, box.left)) *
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
          },
        },
        readingOwner.authority,
      )
    })
  }

  function viewportFor(pdfPage: pdfjs.PDFPageProxy, scale: number) {
    return pdfPage.getViewport({ scale, rotation: (pdfPage.rotate + rotation()) % 360 })
  }

  function openFind() {
    if (!currentDocument()) return
    setFindOpen(true)
    rememberView()
    queueMicrotask(() => {
      findInput?.focus()
      findInput?.select()
    })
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
      source: target.controller,
      type: again ? "again" : "",
      query: value,
      caseSensitive: findCaseSensitive(),
      entireWord: findEntireWord(),
      highlightAll: true,
      findPrevious: previous,
      matchDiacritics: findMatchDiacritics(),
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
      get currentPageNumber() {
        return page()
      },
      set currentPageNumber(value: number) {
        if (!owns() || !revealFindMatch) return
        matchPage = value
        changePage(value, pdfAnchor(0, 0), undefined, true)
      },
    })
    const controller = new PDFFindController({ linkService: links, eventBus: events })
    controller.onIsPageVisible = (value: number) => (continuous() ? visible.has(value) : value === page())
    const updateCount = (event: { matchesCount: { current: number; total: number } }) => {
      if (owns()) setFindCount(event.matchesCount)
    }
    const updateState = (event: { state: number; matchesCount: { current: number; total: number } }) => {
      if (!owns()) return
      setFindState(event.state)
      updateCount(event)
    }
    const updateMatches = () => {
      if (owns()) setFindRevision((value) => value + 1)
    }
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
    const all = new Highlight(),
      selected = new Highlight()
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
    const value = pageNumber(draft.value, pageCount())
    if (value === undefined) {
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
      const ownsNavigation = () =>
        sequence === navigationSequence && generation === sourceGeneration && currentDocument() === loaded
      const navigation = new PDFLinkService({ eventBus: new EventBus() })
      let resolved = false
      // A resolver belongs to one click and one document, including its awaits.
      navigation.setDocument(loaded)
      navigation.setViewer({
        scrollPageIntoView({ pageNumber, destArray }: { pageNumber: number; destArray: readonly unknown[] }) {
          resolved = true
          void loaded
            .getPage(pageNumber)
            .then((targetPage) => {
              if (!ownsNavigation() || !viewportHost) return
              const natural = viewportFor(targetPage, 1)
              const size = viewportSize()
              const fitScale = size.width / natural.width
              const currentPoint =
                pageNumber === page()
                  ? (natural.convertToPdfPoint(anchor.x * natural.width, anchor.y * natural.height) as [number, number])
                  : undefined
              const view = pdfDestinationView({
                destination: destArray,
                viewport: natural,
                availableWidth: size.width,
                availableHeight: size.height,
                fitScale,
                currentZoom: zoom(),
                currentPoint,
              })
              const kind = (destArray[1] as { name: string }).name
              const coords = view.rect && natural.convertToViewportRectangle(view.rect)
              const position = coords
                ? pdfAnchor(
                    Math.min(coords[0], coords[2]) / natural.width,
                    Math.min(coords[1], coords[3]) / natural.height,
                  )
                : pdfAnchor(0, 0)
              batch(() => {
                setZoomIntent(kind === "Fit" || kind === "FitB" ? "page" : view.zoom)
                changePage(pageNumber, position, focus === "reader" ? origin : undefined)
              })
            })
            .catch((reason) => {
              if (ownsNavigation()) setNavigationError(() => reason)
            })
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
    visibility = new IntersectionObserver(
      (entries) => {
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
      },
      { root: element, threshold: [0, 0.001, 0.5, 1] },
    )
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
    const savedView =
      owner &&
      untrack(() => {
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
      setPasswordChallenge({
        updatePassword,
        generation,
        pending: false,
        incorrect: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD,
      })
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
          void loaded.destroy().catch(reportRetirement)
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
      void loadingTask.destroy().catch(reportRetirement)
    })
  })

  function reportRetirement(error: unknown) {
    reportError({ id: "pdf-retirement", title: t("artifact.file.cleanup_failed"), message: formatErrorDetails(error) })
  }

  function renderPage(loaded: pdfjs.PDFDocumentProxy, number: number) {
    return (
      <PdfPage
        document={loaded}
        number={number}
        pool={pool}
        active={!continuous() || windowPages().has(number)}
        size={viewportSize()}
        zoom={zoomIntent()}
        rotation={rotation()}
        continuous={continuous()}
        label={props.label}
        links={linkServiceFor(loaded, "reader")}
        observe={observePage}
        publish={publish}
        fail={(reason) => setError(() => reason)}
      />
    )
  }
  return {
    source,
    currentPage,
    error,
    props,
    findOpen,
    findQuery,
    openFind,
    closeFind,
    find,
    highlightID,
    selectedHighlightID,
    passwordChallenge,
    bindPasswordControls,
    submitPassword,
    passwordEmpty,
    setPasswordEmpty,
    canPreviousPage,
    changePage,
    page,
    pageDraft,
    pageCount,
    pageNumberFormat,
    totalPages,
    pageErrorID,
    setPageDraft,
    submitPageDraft,
    canNextPage,
    thumbnails,
    updateLayout,
    setThumbnails,
    outlineOpen,
    outlineID,
    setOutlineOpen,
    continuous,
    setMode,
    zoomIntent,
    changeZoom,
    canZoomOut,
    zoom,
    zoomLabel,
    canZoomIn,
    rotatePage,
    outline,
    currentDocument,
    refetchOutline,
    linkServiceFor,
    findStatusID,
    findCaseSensitive,
    setFindCaseSensitive,
    refreshFindOptions,
    findEntireWord,
    setFindEntireWord,
    findMatchDiacritics,
    setFindMatchDiacritics,
    findStatus,
    findError,
    navigationError,
    noText,
    paintedText,
    pages,
    pool,
    rotation,
    mode,
    inlinePageHeight,
    scrollReading,
    interruptNavigation,
    bindViewport,
    viewportSize,
    renderPage,
    estimate,
    windowPages,
    restoreReading,
    get findInput() {
      return findInput
    },
    set findInput(value: typeof findInput) {
      findInput = value
    },
    get passwordInput() {
      return passwordInput
    },
    set passwordInput(value: typeof passwordInput) {
      passwordInput = value
    },
    get navigationControls() {
      return navigationControls
    },
    set navigationControls(value: typeof navigationControls) {
      navigationControls = value
    },
    get outlineTrigger() {
      return outlineTrigger
    },
    set outlineTrigger(value: typeof outlineTrigger) {
      outlineTrigger = value
    },
    get outlineRegion() {
      return outlineRegion
    },
    set outlineRegion(value: typeof outlineRegion) {
      outlineRegion = value
    },
    get list() {
      return list
    },
    set list(value: typeof list) {
      list = value
    },
  }
}
