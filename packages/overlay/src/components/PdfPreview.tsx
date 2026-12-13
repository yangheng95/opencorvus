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
import { TextField } from "./ui/TextField"

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker

function PdfAction(props: Omit<ButtonProps, "variant" | "size" | "tone" | "children"> & { icon: IconName; label: string }) {
  const [local, action] = splitProps(props, ["icon", "label", "title"])
  return (
    <Button type="button" variant="ghost" size="icon" tone="neutral" {...action}
      aria-label={local.label} title={local.title ?? local.label}>
      <Icon name={local.icon} />
    </Button>
  )
}

type PdfReadingPosition =
  | { kind: "scroll"; left: number; top: number }
  | { kind: "page"; left?: number; top?: number }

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
  url: string
  label: string
  filename?: string
  stateKey?: string
  class?: string
  onNavigationReady?: (element: HTMLDivElement) => void
}) {
  let canvas: HTMLCanvasElement | undefined
  let navigationControls: HTMLDivElement | undefined
  let pageHost: HTMLDivElement | undefined
  let textHost: HTMLDivElement | undefined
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
  const [paintedText, setPaintedText] = createSignal<{ layer: pdfjs.TextLayer; page: number }>()
  const [findDocument, setFindDocument] = createSignal<{ controller: PDFFindController; events: EventBus }>()
  const findStatusID = createUniqueId()
  const outlineID = createUniqueId()
  const [outlineOpen, setOutlineOpen] = createSignal(false)
  const highlightID = `pdf-find-${createUniqueId().replace(/[^a-zA-Z0-9_-]/g, "")}`
  const selectedHighlightID = `${highlightID}-selected`
  let revealFindMatch = false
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
  const [navigationRender, setNavigationRender] = createSignal(0)
  const canPreviousPage = () => page() > 1
  const canNextPage = () => pageCount() > 0 && page() < pageCount()
  const canZoomOut = () => zoom() > PDF_MIN_ZOOM
  const canZoomIn = () => zoom() < PDF_MAX_ZOOM
  let sourceGeneration = 0
  let readingOwner: { id: string; authority: ApiAuthority } | undefined
  let findRestore: ArtifactPdfView["find"]
  let navigationSequence = 0
  let pendingNavigation: {
    document: pdfjs.PDFDocumentProxy
    sequence: number
    pageNumber: number
    destination: readonly unknown[]
    currentZoom: number
    currentPoint?: [number, number]
    focus: "reader" | "retain"
    origin: HTMLElement | null
  } | undefined
  let readingPosition: PdfReadingPosition = { kind: "scroll", top: 0, left: 0 }
  let restorePending = false
  let renderedPage = 0
  let paintedSize: ReturnType<typeof viewportSize> | undefined
  const restoreReading = createAnimationFrameScheduler(() => {
    const viewport = viewportHost
    if (!restorePending || !viewport?.clientWidth || !viewport.clientHeight || viewport.closest("[inert], [hidden]")) return
    if (hasRunningLayoutAnimation(viewport)) {
      restoreReading.schedule()
      return
    }
    if (!currentDocument() || paintedSize !== viewportSize()) return
    if (readingPosition.kind === "page") {
      const frame = pageHost
      if (!frame) return
      const offset = pageOffset()
      const { left, top } = readingPosition
      viewport.scrollTop = top === undefined ? 0 : offset.top + top * frame.offsetHeight
      viewport.scrollLeft = left === undefined ? 0 : offset.left + left * frame.offsetWidth
    } else {
      viewport.scrollTop = readingPosition.top
      viewport.scrollLeft = readingPosition.left
    }
    restorePending = false
    rememberReading()
  })

  const rememberReading = () => {
    const viewport = viewportHost
    if (restorePending || !viewport?.clientWidth || !viewport.clientHeight ||
      viewport.closest("[inert], [hidden]") || hasRunningLayoutAnimation(viewport)) return
    readingPosition = { kind: "scroll", top: viewport.scrollTop, left: viewport.scrollLeft }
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
        page: page(), zoomIntent: zoomIntent(), rotation: rotation(),
        find: { open: findOpen(), query: findQuery(), caseSensitive: findCaseSensitive(),
          entireWord: findEntireWord(), matchDiacritics: findMatchDiacritics() },
      }, readingOwner.authority)
    })
  }

  function changePage(value: number) {
    navigationSequence += 1
    pendingNavigation = undefined
    setNavigationError(undefined)
    batch(() => {
      setPage(value)
      setNavigationRender(navigationSequence)
    })
    rememberView()
  }

  function viewportFor(pdfPage: pdfjs.PDFPageProxy, scale: number) {
    return pdfPage.getViewport({ scale, rotation: (pdfPage.rotate + rotation()) % 360 })
  }

  function rotatePage() {
    if (!currentDocument()) return
    navigationSequence += 1
    pendingNavigation = undefined
    setNavigationError(undefined)
    readingPosition = { kind: "scroll", left: 0, top: 0 }
    restorePending = true
    revealFindMatch = Boolean(findQuery())
    batch(() => {
      setRotation((value) => (value + 90) % 360)
      setNavigationRender(navigationSequence)
    })
    rememberView()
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
    if (navigate) rememberView()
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
        if (value !== page()) changePage(value)
      },
    })
    const controller = new PDFFindController({ linkService: links, eventBus: events })
    controller.onIsPageVisible = (value: number) => value === page()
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
    const painted = paintedText()
    const query = findQuery()
    const opened = findOpen()
    findRevision()
    if (!target || !painted || !opened || !query || !target.controller.highlightMatches) return
    const index = painted.page - 1
    try {
      const matches = target.controller.pageMatches?.[index] as number[] | undefined
      const lengths = target.controller.pageMatchesLength?.[index] as number[] | undefined
      if (!matches?.length || !lengths) return
      const { layer } = painted
      const ranges = matches.map((start, item) => {
        const points = pdfMatchRange(layer.textContentItemsStr, start, lengths[item]!)
        const range = new Range()
        range.setStart(layer.textDivs[points.begin.item]!.firstChild!, points.begin.offset)
        range.setEnd(layer.textDivs[points.end.item]!.firstChild!, points.end.offset)
        return range
      })
      const selected = target.controller.selected
      const range = selected?.pageIdx === index ? ranges[selected.matchIdx] : undefined
      CSS.highlights.set(highlightID, new Highlight(...ranges.filter(match => match !== range)))
      if (range) {
        CSS.highlights.set(selectedHighlightID, new Highlight(range))
        if (revealFindMatch && viewportHost) {
          const rect = range.getBoundingClientRect()
          const viewport = viewportHost.getBoundingClientRect()
          readingPosition = { kind: "scroll",
            top: Math.max(0, viewportHost.scrollTop + rect.top - viewport.top - 72),
            left: Math.max(0, viewportHost.scrollLeft + rect.left - viewport.left - 32) }
          restorePending = true
          revealFindMatch = false
          restoreReading.schedule()
        }
      }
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
    if (value !== page()) changePage(value)
  }

  function changeZoom(value: number | "page") {
    navigationSequence += 1
    pendingNavigation = undefined
    setNavigationError(undefined)
    const viewport = viewportHost
    const frame = pageHost
    if (value === "page") {
      readingPosition = { kind: "scroll", left: 0, top: 0 }
      restorePending = true
    } else if (value !== zoom() && readingPosition.kind === "scroll" && paintedSize && viewport && frame) {
      const offset = pageOffset()
      const left = viewport.scrollLeft - offset.left
      const top = viewport.scrollTop - offset.top
      readingPosition = {
        kind: "page",
        left: left > 0 ? left / frame.offsetWidth : undefined,
        top: top > 0 ? top / frame.offsetHeight : undefined,
      }
      restorePending = true
    }
    batch(() => {
      setZoomIntent(value)
      setNavigationRender(navigationSequence)
    })
    rememberView()
  }

  function pageOffset() {
    const frame = pageHost!.getBoundingClientRect()
    const viewport = viewportHost!.getBoundingClientRect()
    return {
      left: viewportHost!.scrollLeft + frame.left - viewport.left - viewportHost!.clientLeft,
      top: viewportHost!.scrollTop + frame.top - viewport.top - viewportHost!.clientTop,
    }
  }

  function linkServiceFor(loaded: pdfjs.PDFDocumentProxy, focus: "reader" | "retain") {
    const service = new PDFLinkService({ eventBus: new EventBus() })
    service.setDocument(loaded)
    service.goToDestination = async (destination) => {
      const sequence = ++navigationSequence
      pendingNavigation = undefined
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
            if (!ownsNavigation() || !viewportHost || !pageHost) return
            const natural = viewportFor(targetPage, 1)
            const size = viewportSize()
            const fitScale = size.width / natural.width
            const offset = pageOffset()
            const currentPoint = pageNumber === page()
              ? viewportFor(targetPage, fitScale * zoom()).convertToPdfPoint(
                Math.max(0, viewportHost.scrollLeft - offset.left),
                Math.max(0, viewportHost.scrollTop - offset.top),
              ) as [number, number]
              : undefined
            // Validate before changing the visible page; the paint recomputes
            // geometry if the pane width changes while navigation is pending.
            pdfDestinationView({ destination: destArray, viewport: natural,
              availableWidth: size.width, availableHeight: size.height,
              fitScale, currentZoom: zoom(), currentPoint })
            pendingNavigation = { document: loaded, sequence, pageNumber, destination: destArray, currentZoom: zoom(), currentPoint, focus, origin }
            setNavigationError(undefined)
            batch(() => {
              setPage(pageNumber)
              // Publish after resolution so same-page targets trigger their paint.
              setNavigationRender(sequence)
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
    viewportHost = element
    resizeObserver = new ResizeObserver(([entry]) => {
      if (entry.target !== viewportHost) return
      if (!entry.contentRect.width) {
        restorePending = true
        return
      }
      if (!entry.contentRect.height) restorePending = true
      setViewportSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) })
      restoreReading.schedule()
    })
    resizeObserver.observe(element)
  }

  onCleanup(() => {
    navigationSequence += 1
    resizeObserver?.disconnect()
    restoreReading.cancel()
  })

  createEffect(() => {
    const url = source.loading || source.error ? undefined : source()
    const stateKey = props.stateKey
    const owner = stateKey ? { id: stateKey, authority: captureApiAuthority() } : undefined
    const savedView = owner && untrack(() => {
      const view = artifactPdfView(owner.id, owner.authority)
      return view && { ...view, find: view.find && { ...view.find } }
    })
    readingOwner = owner
    findRestore = savedView?.find
    const generation = ++sourceGeneration
    navigationSequence += 1
    pendingNavigation = undefined
    setNavigationError(undefined)
    readingPosition = { kind: "scroll", top: 0, left: 0 }
    restorePending = false
    renderedPage = 0
    paintedSize = undefined
    setPaintedText(undefined)
    restoreReading.cancel()
    setCurrentDocument(undefined)
    setPage(1)
    setPageCount(0)
    setPageDraft(undefined)
    setRotation(savedView?.rotation ?? 0)
    if (owner) setZoomIntent(savedView?.zoomIntent ?? 1)
    setError(undefined)
    if (passwordInput) passwordInput.value = ""
    setPasswordChallenge(undefined)
    setPasswordEmpty(false)
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
    textHost?.replaceChildren()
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

  createEffect(() => {
    const loaded = currentDocument()
    const target = canvas
    const frame = pageHost
    const textTarget = textHost
    const pageNumber = page()
    const size = viewportSize()
    const pdfPage = currentPage.loading || currentPage.error ? undefined : currentPage()
    const zoomFactor = zoom()
    navigationRender()
    rotation()
    const linkLabel = t("artifact.file.open_document_link")
    const navigation = pendingNavigation && pendingNavigation.document === loaded && pendingNavigation.pageNumber === pageNumber
      ? pendingNavigation : undefined
    if (!loaded || !pdfPage || !target || !frame || !textTarget || pageCount() === 0 || size.width <= 0 || size.height <= 0) return
    paintedSize = undefined
    textTarget.replaceChildren()
    if (renderedPage !== pageNumber) {
      renderedPage = pageNumber
      readingPosition = { kind: "scroll", top: 0, left: 0 }
      restorePending = true
    }
    let renderTask: pdfjs.RenderTask | undefined
    let textLayer: pdfjs.TextLayer | undefined
    const annotationTarget = document.createElement("div")
    annotationTarget.className = "msg-artifact-pdf__annotations"
    let disposed = false
    const ownsRender = () => !disposed && currentDocument() === loaded && page() === pageNumber
    void (async () => {
      if (!ownsRender()) return
      const natural = viewportFor(pdfPage, 1)
      const contentWidth = size.width
      const destinationView = navigation && pdfDestinationView({
        destination: navigation.destination, viewport: natural, availableWidth: contentWidth,
        availableHeight: size.height, fitScale: contentWidth / natural.width,
        currentZoom: navigation.currentZoom, currentPoint: navigation.currentPoint,
      })
      if (navigation) {
        const kind = navigation.destination[1] as { name: string }
        setZoomIntent(kind.name === "Fit" || kind.name === "FitB" ? "page" : destinationView!.zoom)
      }
      if (destinationView && Math.abs(destinationView.zoom - zoomFactor) > 0.000001) {
        return
      }
      const displayScale = (contentWidth / natural.width) * zoomFactor
      const displayViewport = viewportFor(pdfPage, displayScale)
      const outputScale = Math.min(window.devicePixelRatio || 1, 2)
      const viewport = viewportFor(pdfPage, displayScale * outputScale)
      const context = target.getContext("2d")
      if (!context) throw new Error("PDF canvas context is unavailable")
      target.width = Math.ceil(viewport.width)
      target.height = Math.ceil(viewport.height)
      frame.style.width = target.style.width = `${Math.ceil(displayViewport.width)}px`
      frame.style.height = target.style.height = `${Math.ceil(displayViewport.height)}px`
      // PDF.js alternates canvas text measurements and span insertions.
      // Lay out the spans off-document to avoid flushing the conversation's
      // layout between runs. Keep the same focus host and the native text nodes.
      const textContent = document.createElement("div")
      textContent.className = "msg-artifact-pdf__text-layer"
      textContent.style.setProperty("--total-scale-factor", String(displayScale * pdfPage.userUnit))
      textLayer = new pdfjs.TextLayer({
        textContentSource: pdfPage.streamTextContent({ disableNormalization: true }),
        container: textContent,
        viewport: displayViewport,
      })
      renderTask = pdfPage.render({ canvas: target, canvasContext: context, viewport })
      const renderLinks = async () => {
        const annotations = await pdfPage.getAnnotations({ intent: "display" })
        if (!ownsRender()) return
        const links = annotations.flatMap((annotation) => {
          if (annotation.annotationType !== pdfjs.AnnotationType.LINK) return []
          if (annotation.url) {
            try { return [{ ...annotation, url: externalUrl(annotation.url).href }] }
            catch { return [] }
          }
          return typeof annotation.dest === "string" || Array.isArray(annotation.dest) ? [annotation] : []
        })
        const linkService = linkServiceFor(loaded, "reader")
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
      await Promise.all([renderTask.promise, textLayer.render(), renderLinks()])
      if (!ownsRender()) return
      textTarget.replaceChildren(textContent)
      frame.append(annotationTarget)
      paintedSize = size
      setPaintedText({ layer: textLayer, page: pageNumber })
      if (navigationControls?.isConnected) props.onNavigationReady?.(navigationControls)
      if (navigation && navigation === pendingNavigation && navigation.sequence === navigationSequence) {
        const origin = navigation.origin
        if (navigation.focus === "reader" && origin &&
          (document.activeElement === origin || (!origin.isConnected && document.activeElement === document.body))) {
          textTarget.focus({ preventScroll: true })
        }
        const rect = destinationView!.rect
        const offset = pageOffset()
        const coordinates = rect && displayViewport.convertToViewportRectangle(rect)
        readingPosition = coordinates ? {
          kind: "scroll",
          left: Math.max(0, offset.left + Math.min(coordinates[0], coordinates[2])),
          top: Math.max(0, offset.top + Math.min(coordinates[1], coordinates[3])),
        } : { kind: "scroll", top: 0, left: 0 }
        restorePending = true
        pendingNavigation = undefined
        rememberView()
      }
      restoreReading.schedule()
    })()
      .catch((reason: unknown) => {
        if (disposed || (reason instanceof Error && reason.name === "RenderingCancelledException")) return
        renderTask?.cancel()
        textLayer?.cancel()
        setError(() => reason)
      })
    onCleanup(() => {
      disposed = true
      renderTask?.cancel()
      textLayer?.cancel()
      annotationTarget.remove()
      setPaintedText(undefined)
      textTarget.replaceChildren()
    })
  })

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
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.isComposing) return
          if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
            event.preventDefault()
            event.stopPropagation()
            openFind()
          } else if (!event.altKey && (
            (event.key === "F3" && !event.ctrlKey && !event.metaKey) ||
            ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g")
          )) {
            event.preventDefault()
            event.stopPropagation()
            if (findQuery()) find(findQuery(), true, event.shiftKey)
            else openFind()
          } else if (event.key === "Escape" && findOpen()) {
            event.preventDefault()
            event.stopPropagation()
            closeFind()
          }
        }}>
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
              <Button ref={outlineTrigger} type="button" variant="outline" size="sm" tone={outlineOpen() ? "accent" : "neutral"} disabled={!pageCount()}
                aria-expanded={outlineOpen()} aria-controls={outlineID} onClick={() => setOutlineOpen(!outlineOpen())}>
                {t("artifact.file.outline")}
              </Button>
              <Button variant="outline" size="sm" tone={findOpen() ? "accent" : "neutral"} disabled={!pageCount()}
                aria-expanded={findOpen()} aria-keyshortcuts="Control+f Meta+f" onClick={openFind}>
                {t("artifact.file.find")}
              </Button>
            </div>
            <div class="msg-artifact-file__zoom-controls">
              <Button variant={zoomIntent() === 1 ? "solid" : "ghost"} size="sm" tone="neutral"
                aria-pressed={zoomIntent() === 1} onClick={() => changeZoom(1)}>
                {t("artifact.file.fit_width")}
              </Button>
              <Button variant={zoomIntent() === "page" ? "solid" : "ghost"} size="sm" tone="neutral" aria-pressed={zoomIntent() === "page"}
                title={t("artifact.file.fit_page_keyboard_hint")}
                onClick={() => changeZoom("page")}>
                {t("artifact.file.fit_page")}
              </Button>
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
            <Show when={props.filename}>
              {(filename) => (
                <p class="msg-artifact-file__preview-filename">
                  {t("artifact.file.preview_filename", { filename: filename() })}
                </p>
              )}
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
              <TextField.Root size="sm" variant="search" class="msg-artifact-file__find-input">
                <TextField.Input ref={findInput} value={findQuery()} aria-label={t("artifact.file.find_query")}
                  placeholder={t("artifact.file.find_query")} aria-describedby={findStatusID}
                  onInput={event => find(event.currentTarget.value)}
                  onKeyDown={event => {
                    if (event.isComposing || event.key !== "Enter") return
                    event.preventDefault()
                    event.stopPropagation()
                    find(findQuery(), true, event.shiftKey)
                  }} />
              </TextField.Root>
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
                <PdfAction icon="chevron-up" label={t("artifact.file.find_previous")} disabled={!findQuery()}
                  title={`${t("artifact.file.find_previous")} (Shift+F3, Ctrl/Cmd+Shift+G)`}
                  aria-keyshortcuts="Shift+F3 Control+Shift+g Meta+Shift+g"
                  onClick={() => find(findQuery(), true, true)} />
                <PdfAction icon="chevron-down" label={t("artifact.file.find_next")} disabled={!findQuery()}
                  title={`${t("artifact.file.find_next")} (F3, Ctrl/Cmd+G)`}
                  aria-keyshortcuts="F3 Control+g Meta+g"
                  onClick={() => find(findQuery(), true)} />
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
        <span class="msg-artifact-file__page-status" role="status" aria-live="polite">
          {paintedText() ? "" : t("common.loading")}
        </span>
        <div
          class="msg-artifact-pdf"
          style={{ "--pdf-inline-page-height": inlinePageHeight() }}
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
              !(event.target instanceof Node && textHost?.contains(event.target))) return
            event.preventDefault()
            event.stopPropagation()
            if (currentPage.loading || currentPage.error || paintedSize !== viewportSize()) return
            const forward = event.key === "PageDown"
            if (forward ? !canNextPage() : !canPreviousPage()) return
            // The page (including its focused text host) is hidden during
            // paint. Keep keyboard ownership on the persistent reading region.
            if (event.target !== event.currentTarget) event.currentTarget.focus({ preventScroll: true })
            changePage(page() + (forward ? 1 : -1))
          }}
          onScroll={rememberReading}
          ref={(element) => {
            bindViewport(element)
          }}
        >
          <div
            class="msg-artifact-pdf__page"
            aria-hidden={!paintedText() || undefined}
            ref={(element) => {
              pageHost = element
            }}
          >
            <canvas
              role="img"
              aria-label={props.label}
              ref={(element) => {
                canvas = element
              }}
            />
            <div
              class="msg-artifact-pdf__text-host"
              tabIndex={-1}
              aria-label={props.label}
              ref={(element) => {
                textHost = element
              }}
            />
          </div>
        </div>
        </Show>
      </div>
    </Show>
  )
}
