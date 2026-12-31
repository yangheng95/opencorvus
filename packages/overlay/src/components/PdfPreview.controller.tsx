import { EventBus, FindState, PDFFindController, PDFLinkService, pdfjs } from "../utils/pdfjs-viewer"
import { pageNumber } from "./interactive-artifact/preview-lifetime"
import { reportError, formatErrorDetails } from "../services/diagnostics"
import { createEffect, untrack, batch, onCleanup } from "solid-js"
import { t } from "../utils/i18n"
import { captureApiAuthority } from "../services/api"
import { artifactPdfView } from "../store/conversation-ui"
import { PdfPage } from "./PdfPage"
import { pdfAnchor, pdfPageWindow } from "../utils/pdf-page-window"
import { pdfMatchRange } from "../utils/pdf-match-range"
import { createPdfLinks } from "./PdfPreview.links"
import "./PdfPreview.worker"
import { createPdfReading } from "./PdfPreview.reading"

export function createPdfPreview(props: Parameters<typeof createPdfReading>[0]) {
  const reading = createPdfReading(props)
  const {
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
    restoreReading, restorePosition, interruptNavigation, changePage, updateLayout, rotatePage, changeZoom, source,
    rememberView, viewportFor,
  } = reading

  function openFind() {
    if (!currentDocument()) return
    const generation = reading.sourceGeneration
    setFindOpen(true)
    rememberView()
    queueMicrotask(() => {
      if (generation !== reading.sourceGeneration || !findOpen() || !reading.findInput?.isConnected) return
      reading.findInput.focus()
      reading.findInput.select()
    })
  }

  function find(value: string, again = false, previous = false, navigate = true) {
    setFindQuery(value)
    setFindError(undefined)
    if (navigate) {
      interruptNavigation()
      reading.matchPage = undefined
      rememberView()
    }
    const target = findDocument()
    if (!target) return
    reading.revealFindMatch = navigate && Boolean(value)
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
    reading.revealFindMatch = false
    rememberView()
    reading.viewportHost?.focus({ preventScroll: true })
  }

  function submitPassword(event: SubmitEvent) {
    event.preventDefault()
    const challenge = passwordChallenge()
    if (!challenge || challenge.pending || challenge.generation !== reading.sourceGeneration || !reading.passwordInput) return
    const value = reading.passwordInput.value
    reading.passwordInput.value = ""
    if (!value) {
      setPasswordEmpty(true)
      reading.passwordInput.focus()
      return
    }
    setPasswordEmpty(false)
    setPasswordChallenge({ ...challenge, incorrect: false, pending: true })
    challenge.updatePassword(value)
  }

  function bindPasswordControls(element: HTMLDivElement) {
    reading.passwordControls = element
    const generation = reading.sourceGeneration
    queueMicrotask(() => {
      if (generation === reading.sourceGeneration && element.isConnected && passwordChallenge()) {
        props.onNavigationReady?.(element)
      }
    })
  }

  createEffect(() => {
    const loaded = currentDocument()
    const restore = loaded ? reading.findRestore : undefined
    if (loaded) reading.findRestore = undefined
    reading.revealFindMatch = false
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
        if (!owns() || !reading.revealFindMatch) return
        reading.matchPage = value
        changePage(value, pdfAnchor(0, 0), undefined, true)
      },
    })
    const controller = new PDFFindController({ linkService: links, eventBus: events })
    controller.onIsPageVisible = (value: number) => (continuous() ? visible.has(value) : value === page())
    let pendingRestoreCurrent = restore?.current && restore.current > 1 ? restore.current : 0
    const restoreMatchOffset = (count: { current: number; total: number }) => {
      if (!pendingRestoreCurrent || count.total <= 0) return
      const targetIndex = Math.min(pendingRestoreCurrent, count.total)
      if (count.current === targetIndex) {
        pendingRestoreCurrent = 0
        return
      }
      if (count.current > 0 && count.current < targetIndex) {
        const steps = targetIndex - count.current
        pendingRestoreCurrent = 0
        for (let i = 0; i < steps; i++) {
          events.dispatch("find", {
            type: "again",
            query: restore?.query ?? findQuery(),
            caseSensitive: findCaseSensitive(),
            entireWord: findEntireWord(),
            highlightAll: true,
            findPrevious: false,
            matchDiacritics: findMatchDiacritics(),
          })
        }
      }
    }
    const updateCount = (event: { matchesCount: { current: number; total: number } }) => {
      if (!owns()) return
      setFindCount(event.matchesCount)
      restoreMatchOffset(event.matchesCount)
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
          if (reading.revealFindMatch && reading.matchPage === number && number === page()) {
            reading.revealFindMatch = false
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

  const linkServiceFor = createPdfLinks({
    host: () => reading.viewportHost, anchor: () => reading.anchor, viewportFor, viewportSize, page, zoom, setZoomIntent,
    changePage, setNavigationError,
    begin(loaded) {
      const sequence = ++reading.navigationSequence
      reading.pending = undefined
      reading.revealFindMatch = false
      setNavigationError(undefined)
      const generation = reading.sourceGeneration
      return () =>
        sequence === reading.navigationSequence && generation === reading.sourceGeneration && currentDocument() === loaded
    },
  })

  function bindViewport(element: HTMLDivElement) {
    reading.resizeObserver?.disconnect()
    reading.visibility?.disconnect()
    reading.viewportHost = element
    reading.visibility = new IntersectionObserver(
      (entries) => {
        if (element !== reading.viewportHost) return
        for (const { target, isIntersecting, intersectionRect } of entries) {
          const number = Number((target as HTMLElement).dataset.pdfPage)
          if (frames.get(number) !== target) continue
          if (isIntersecting && intersectionRect.height > 0) visible.add(number)
          else visible.delete(number)
        }
        setWindowPages(pdfPageWindow(visible, pageCount()))
        if (reading.pending) restoreReading.schedule()
        else scrollReading.schedule()
      },
      { root: element, threshold: [0, 0.001, 0.5, 1] },
    )
    for (const frame of frames.values()) reading.visibility.observe(frame)
    const outer = element.closest<HTMLElement>(".msg-artifact-file__pdf-preview")
    const syncViewportSize = () => {
      if (element !== reading.viewportHost) return
      const style = getComputedStyle(element)
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      const width = Math.floor(Math.max(0, element.clientWidth - padX))
      const height = Math.floor(Math.max(0, element.clientHeight - padY))
      if (!width || !height) return
      let fitHeight = height
      if (outer && outer.clientHeight > 0) {
        const findBar = outer.querySelector<HTMLElement>(".msg-artifact-file__find")
        const stickyHeight = findBar ? findBar.getBoundingClientRect().height : 0
        const maxOuterVisible = Math.max(0, outer.clientHeight - stickyHeight - padY)
        if (maxOuterVisible > 0) {
          fitHeight = Math.min(height, Math.floor(maxOuterVisible))
        }
      }
      setViewportSize({ width, height, fitHeight })
      restoreReading.schedule()
    }
    reading.resizeObserver = new ResizeObserver((entries) => {
      if (!entries.some((entry) => entry.target === reading.viewportHost || entry.target === outer)) return
      if (!reading.pending) restorePosition()
      syncViewportSize()
    })
    reading.resizeObserver.observe(element)
    if (outer) reading.resizeObserver.observe(outer)
    syncViewportSize()
  }

  onCleanup(() => {
    reading.navigationSequence += 1
    reading.resizeObserver?.disconnect()
    reading.visibility?.disconnect()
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
    reading.readingOwner = owner
    reading.findRestore = savedView?.find
    const generation = ++reading.sourceGeneration
    reading.navigationSequence += 1
    setNavigationError(undefined)
    reading.pending = undefined
    reading.anchor = savedView?.anchor ? { ...savedView.anchor } : pdfAnchor(0, 0)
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
    if (reading.passwordInput) reading.passwordInput.value = ""
    setPasswordChallenge(undefined)
    setPasswordEmpty(false)
    if (!url) return
    const loadingTask = pdfjs.getDocument(url)
    loadingTask.onPassword = (updatePassword: (value: string) => void, reason: number) => {
      if (generation !== reading.sourceGeneration) return
      const ownsFocus = reading.passwordControls?.contains(document.activeElement)
      setPasswordEmpty(false)
      setPasswordChallenge({
        updatePassword,
        generation,
        pending: false,
        incorrect: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD,
      })
      queueMicrotask(() => {
        if (generation === reading.sourceGeneration && ownsFocus && reading.passwordControls?.contains(document.activeElement)) {
          reading.passwordInput?.focus()
        }
      })
    }
    let loadedDocument: pdfjs.PDFDocumentProxy | undefined
    void loadingTask.promise
      .then((loaded) => {
        if (generation !== reading.sourceGeneration) {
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
        if (generation !== reading.sourceGeneration || (reason instanceof Error && reason.name === "AbortException")) return
        setPasswordChallenge(undefined)
        setError(() => reason)
      })
    onCleanup(() => {
      if (generation === reading.sourceGeneration) reading.sourceGeneration += 1
      if (reading.passwordInput) reading.passwordInput.value = ""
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
    startScroll: reading.startScroll,
    bindViewport,
    viewportSize,
    renderPage,
    estimate,
    windowPages,
    restoreReading,
    get findInput() {
      return reading.findInput
    },
    set findInput(value: typeof reading.findInput) {
      reading.findInput = value
    },
    get passwordInput() {
      return reading.passwordInput
    },
    set passwordInput(value: typeof reading.passwordInput) {
      reading.passwordInput = value
    },
    get navigationControls() {
      return reading.navigationControls
    },
    set navigationControls(value: typeof reading.navigationControls) {
      reading.navigationControls = value
    },
    get outlineTrigger() {
      return reading.outlineTrigger
    },
    set outlineTrigger(value: typeof reading.outlineTrigger) {
      reading.outlineTrigger = value
    },
    get outlineRegion() {
      return reading.outlineRegion
    },
    set outlineRegion(value: typeof reading.outlineRegion) {
      reading.outlineRegion = value
    },
    get list() {
      return reading.list
    },
    set list(value: typeof reading.list) {
      reading.list = value
    },
  }
}
