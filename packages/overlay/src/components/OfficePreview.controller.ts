import { reportError } from "../services/diagnostics"
import { computeDocumentSelectionBottomInset, selectionPages, spreadsheetSelection } from "../utils/document-selection"
import type { DocumentSelectionController } from "./DocumentSelectionActions"
import { createEffect, createSignal, createUniqueId, onCleanup, untrack } from "solid-js"
import { externalUrl } from "../utils/external-url"
import { nativeOpen } from "../utils/native"
import type { DocxDocument, DocxScrollViewer } from "@silurus/ooxml/docx"
import type { PptxPresentation, PptxViewer } from "@silurus/ooxml/pptx"
import type { XlsxViewer } from "@silurus/ooxml/xlsx"
import type { ApiAuthority } from "../services/api"
import { officeReadingPosition, setOfficeReadingPosition, type OfficeFit } from "../store/conversation-ui"
import { formatErrorDetails } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import type { OfficeFormat } from "../utils/office-file"
import { ensureXlsxStylesheetForPreview } from "../services/xlsx-ooxml-compat"
import { readSelectedCell } from "./SpreadsheetCellBar"
import { computeOfficeStageRevealScrollTop, isCompactOfficeFindHeight } from "../utils/workbench-layout-contracts"

type Viewer = Omit<DocxScrollViewer, "load"> | Omit<PptxViewer, "load"> | XlsxViewer

function syncXlsxNavButtons(container: HTMLElement | undefined) {
  if (!container) return
  const tabStrip = container.querySelector<HTMLElement>(".xlsx-tab-strip")
  const hasScrollBounds = Boolean(tabStrip && tabStrip.clientWidth > 0)
  const atStart = hasScrollBounds && tabStrip ? tabStrip.scrollLeft <= 0.5 : undefined
  const atEnd =
    hasScrollBounds && tabStrip ? tabStrip.scrollLeft + tabStrip.clientWidth >= tabStrip.scrollWidth - 1 : undefined
  const buttons: Partial<Record<"prev" | "next", HTMLButtonElement>> = {}
  for (const button of container.querySelectorAll<HTMLButtonElement>("button")) {
    let role = button.dataset.ocXlsxNav
    if (!role) {
      const explicit = button.dataset.xlsxTabNav
      if (explicit === "prev" || explicit === "next") {
        role = explicit
        button.dataset.ocXlsxNav = role
      } else {
        const label = (button.getAttribute("aria-label") ?? "").trim().toLowerCase()
        if (label === "scroll tabs left") {
          role = "prev"
          button.dataset.ocXlsxNav = role
        } else if (label === "scroll tabs right") {
          role = "next"
          button.dataset.ocXlsxNav = role
        }
      }
    }
    if (role === "prev" || role === "next") {
      buttons[role] = button
      const nextLabel = t(role === "prev" ? "artifact.office.scroll_tabs_left" : "artifact.office.scroll_tabs_right")
      const nextTitle = t(
        role === "prev" ? "artifact.office.scroll_tabs_left_hint" : "artifact.office.scroll_tabs_right_hint",
      )
      if (button.getAttribute("aria-label") !== nextLabel) button.setAttribute("aria-label", nextLabel)
      if (button.getAttribute("title") !== nextTitle) button.setAttribute("title", nextTitle)
    }
  }
  const applyBoundary = (role: "prev" | "next") => {
    const button = buttons[role]
    if (!button) return
    const bound = role === "prev" ? atStart : atEnd
    const disabled = bound ?? button.style.pointerEvents === "none"
    if (disabled && button.ownerDocument.activeElement === button) {
      const sibling = role === "prev" ? buttons.next : buttons.prev
      const siblingBound = role === "prev" ? atEnd : atStart
      const siblingEnabled = sibling && !(siblingBound ?? sibling.style.pointerEvents === "none")
      const fallback =
        (siblingEnabled ? sibling : undefined) ??
        tabStrip?.querySelector<HTMLButtonElement>("button:not(:disabled)") ??
        undefined
      fallback?.focus({ preventScroll: true })
    }
    if (button.disabled !== disabled) button.disabled = disabled
    if (disabled) {
      if (button.getAttribute("aria-disabled") !== "true") button.setAttribute("aria-disabled", "true")
      if (button.tabIndex !== -1) button.tabIndex = -1
    } else {
      if (button.hasAttribute("aria-disabled")) button.removeAttribute("aria-disabled")
      if (button.tabIndex !== 0) button.tabIndex = 0
    }
  }
  applyBoundary("prev")
  applyBoundary("next")
}

export function createOfficePreview(props: {
  name: string
  selection: DocumentSelectionController
  source: { format: OfficeFormat; key: string; authority: ApiAuthority; read: (signal: AbortSignal) => Promise<Blob> }
}) {
  let host!: HTMLDivElement
  let root: HTMLElement | undefined
  let search: HTMLInputElement | undefined
  let viewer: Viewer | undefined
  const [rootElement, setRootElement] = createSignal<HTMLElement>()
  const [compactFind, setCompactFind] = createSignal(false)
  const [sheetMount, setSheetMount] = createSignal<HTMLElement>()
  createEffect(() => {
    const mount = sheetMount()
    if (!mount) return
    localeTag()
    syncXlsxNavButtons(mount)
  })
  createEffect(() => {
    const mount = sheetMount()
    if (!mount) return
    const sync = () => {
      if (sheetMount() === mount) syncXlsxNavButtons(mount)
    }
    const observer = new MutationObserver(sync)
    observer.observe(mount, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] })
    const onScroll = () => sync()
    mount.addEventListener("scroll", onScroll, { capture: true, passive: true })
    const resizeObserver = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(sync)
    resizeObserver?.observe(mount)
    const raf = requestAnimationFrame(sync)
    onCleanup(() => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      mount.removeEventListener("scroll", onScroll, { capture: true })
      resizeObserver?.disconnect()
    })
  })
  let searchRevision = 0
  let fittingSheet = false
  const [fit, setFit] = createSignal<OfficeFit>()
  const [notes, setNotes] = createSignal("")
  const [presentation, setPresentation] = createSignal<PptxPresentation>()
  const [word, setWord] = createSignal<DocxDocument>()
  const [outline, setOutline] = createSignal(false)
  const [layout, setLayout] = createSignal(0)
  const [linkError, setLinkError] = createSignal("")
  let outlineButton: HTMLButtonElement | undefined
  const [overview, setOverview] = createSignal(true)
  const [cell, setCell] = createSignal<ReturnType<typeof readSelectedCell>>()
  const deck = () => props.source.format === "pptx"
  const [attempt, retry] = createSignal(0)
  const [ready, setReady] = createSignal(false)
  const [error, setError] = createSignal<unknown>()
  const [partial, setPartial] = createSignal(false)
  const pageErrorID = createUniqueId()
  const [pageDraft, setPageDraft] = createSignal<{ value: string; invalid: boolean }>()
  const [index, setIndex] = createSignal(0)
  const [total, setTotal] = createSignal(0)
  const [scale, setScale] = createSignal(1)
  const [finding, setFinding] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [result, setResult] = createSignal<{ current: number; total: number }>()
  const [findFailed, setFindFailed] = createSignal(false)
  const percent = () => new Intl.NumberFormat(localeTag(), { style: "percent" }).format(scale())

  const revealStage = () => {
    window.requestAnimationFrame(() => {
      if (!root?.isConnected || !host?.isConnected) return
      const containerRect = root.getBoundingClientRect()
      const stageRect = host.getBoundingClientRect()
      const nextTop = computeOfficeStageRevealScrollTop({
        scrollTop: root.scrollTop,
        clientHeight: root.clientHeight,
        stageTop: stageRect.top,
        stageBottom: stageRect.bottom,
        containerTop: containerRect.top,
        containerBottom: containerRect.bottom,
      })
      if (nextTop !== null) {
        root.scrollTop = nextTop
      }
    })
  }

  createEffect(() => {
    const el = rootElement()
    if (!el || !finding()) {
      setCompactFind(false)
      return
    }
    const measure = () => setCompactFind(isCompactOfficeFindHeight(el.clientHeight))
    measure()
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure)
    observer?.observe(el)
    onCleanup(() => observer?.disconnect())
  })

  createEffect(() => {
    index()
    attempt()
    scale()
    props.source
    error()
    props.selection.clear()
    onCleanup(() => props.selection.clear())
  })

  const fitView = async (active: Viewer) => {
    const mode = fit()
    if (!mode || viewer !== active || !host.clientWidth || !host.clientHeight) return
    if ("sheetIndex" in active) {
      // The sheet viewer reports both Ctrl+wheel and synchronous fits through onScaleChange.
      fittingSheet = true
      try {
        active.fitWidth()
        if (mode === "auto" && active.getScale() < 0.5) active.setScale(0.5)
      } finally {
        fittingSheet = false
      }
    } else if ("goToSlide" in active) {
      if (mode === "page") await active.fitPage()
      else await active.fitWidth()
    } else {
      const page = index()
      await active.fitWidth()
      if (viewer === active && fit() === mode && page > 0 && page < active.pageCount) active.scrollToPage(page)
    }
  }

  createEffect(() => {
    const source = props.source
    setPageDraft(undefined)
    attempt()
    const controller = new AbortController()
    const { signal } = controller
    const mount = document.createElement("div")
    mount.className = "office-preview__viewport"
    let observer: ResizeObserver | undefined
    setFit(undefined)
    let model: DocxDocument | undefined
    let linkSequence = 0
    const invalidateLayout = () => {
      if (!signal.aborted) setLayout((n) => n + 1)
    }
    setLinkError("")
    setOutline(false)
    host.replaceChildren(mount)
    setReady(false)
    setError(undefined)
    setPartial(false)
    setCell(undefined)
    const fail = (cause: unknown) => {
      if (!signal.aborted) setError(cause)
    }
    // A page can be shorter than the viewport. At the document end the
    // viewer can still report a sliver of the preceding page as topmost.
    let scrollHost: HTMLElement | undefined
    const visible = (page: number, count: number) => {
      if (signal.aborted) return
      const atEnd =
        scrollHost &&
        scrollHost.scrollTop > 0 &&
        scrollHost.scrollHeight - scrollHost.clientHeight - scrollHost.scrollTop <= 1
      setIndex(atEnd && count ? count - 1 : page)
      setTotal(count)
      if (viewer && "getNotes" in viewer) setNotes(viewer.getNotes(page)?.trim() ?? "")
    }
    if (source.format === "docx") {
      mount.addEventListener(
        "scroll",
        (event) => {
          if (!viewer || !("topVisiblePage" in viewer) || !(event.target instanceof HTMLElement)) return
          scrollHost = event.target
          visible(viewer.topVisiblePage, viewer.pageCount)
        },
        { capture: true, signal },
      )
    }
    const viewerBottomInset = () => {
      const root = host.closest<HTMLElement>(".office-preview") ?? host
      const containerBottom = root.getBoundingClientRect().bottom
      const occludedTops: number[] = []
      const recordTop = (el: Element | null | undefined) => {
        if (!(el instanceof HTMLElement) || !el.isConnected) return
        const rect = el.getBoundingClientRect()
        if (rect.height > 0 && rect.width > 0) occludedTops.push(rect.top)
      }
      if (source.format === "xlsx") {
        const tabNav = host.querySelector<HTMLElement>("[data-xlsx-tab-nav]")
        recordTop(tabNav?.parentElement?.parentElement ?? tabNav)
      }
      for (const sibling of root.querySelectorAll<HTMLElement>(":scope > .slide-overview, :scope > .office-preview__notes")) {
        recordTop(sibling)
      }
      return computeDocumentSelectionBottomInset({
        containerBottom,
        occludedTops,
        minInset: source.format === "xlsx" ? 32 : 0,
      })
    }
    const captureSelection = () => {
      const active = viewer
      if (signal.aborted || !active || !ready()) return
      if ("sheetIndex" in active) {
        const context = active.getSelectionContext({ maxCells: 100, maxTextCharacters: 8000 })
        const selected =
          context?.kind === "range" && context.sheetIndex === active.sheetIndex && context.selection.areas.length
            ? spreadsheetSelection(props.name, context)
            : undefined
        setCell(selected ? readSelectedCell(selected) : undefined)
        props.selection.capture(selected, host, selected ? { bottomInset: viewerBottomInset() } : undefined)
        return
      }
      const context = active.getSelectionContext({ maxTextCharacters: 8000, maxRunLocators: 256 })
      if (context?.kind !== "text" || !context.text.trim()) return props.selection.capture(undefined, host)
      const pages = selectionPages("pageIndexes" in context ? context.pageIndexes : context.slideIndexes)
      if ("slideIndex" in active && !pages.includes(active.slideIndex + 1))
        return props.selection.capture(undefined, host)
      props.selection.capture(
        pages.length
          ? {
              name: props.name,
              pages,
              text: context.text,
              truncated: context.truncated,
              kind: "pageIndexes" in context ? "docx" : "pptx",
            }
          : undefined,
        host,
        pages.length ? { bottomInset: viewerBottomInset() } : undefined,
      )
    }
    const common = {
      onSelectionContextChange: () => untrack(captureSelection),
      enableHyperlinks: false,
      onError: fail,
      onPartFailure: () => {
        if (!signal.aborted) setPartial(true)
      },
      onScaleChange: (value: number) => {
        if (signal.aborted) return
        if (source.format === "docx") invalidateLayout()
        if (ready() && source.format === "xlsx" && !fittingSheet) setFit(undefined)
        setScale(value)
      },
    }
    const scroll = {
      ...common,
      enableTextSelection: true,
      refitOnResize: false,
      paddingLeft: 12,
      paddingRight: 12,
      gap: 14,
    }
    async function load() {
      const format = source.format
      const [buffer, reader] = await Promise.all([
        source.read(signal).then((blob) => blob.arrayBuffer()),
        format === "docx"
          ? import("@silurus/ooxml/docx")
          : format === "pptx"
            ? import("@silurus/ooxml/pptx")
            : import("@silurus/ooxml/xlsx"),
      ])
      signal.throwIfAborted()
      let active: Viewer
      if ("PptxViewer" in reader) {
        // The slide viewer borrows the same presentation used by the overview.
        const documentModel = await reader.PptxPresentation.load(buffer)
        if (signal.aborted) {
          documentModel.destroy()
          return
        }
        setPresentation(documentModel)
        if (documentModel.partFailures.length) setPartial(true)
        const canvas = document.createElement("canvas")
        mount.append(canvas)
        active = reader.PptxViewer.fromPresentation(canvas, documentModel, {
          ...common,
          enableTextSelection: true,
          onSlideChange: visible,
        })
        viewer = active
      } else if ("DocxScrollViewer" in reader) {
        const documentModel = await reader.DocxDocument.load(buffer, {
          mode: "main",
          onLayoutComplete: invalidateLayout,
          onLayoutPartial: invalidateLayout,
        })
        if (signal.aborted) {
          documentModel.destroy()
          return
        }
        model = documentModel
        if (model.partFailures.length) setPartial(true)
        active = reader.DocxScrollViewer.fromDocument(mount, model, {
          ...scroll,
          onVisiblePageChange: visible,
          enableHyperlinks: true,
          onHyperlinkClick: async (target) => {
            if (signal.aborted || viewer !== active || !ready()) return
            const sequence = ++linkSequence
            const owns = () => !signal.aborted && sequence === linkSequence && viewer === active
            setLinkError("")
            try {
              if (target.kind === "internal") {
                await documentModel.waitUntilLayoutComplete()
                if (!owns()) return
                const page = documentModel.getBookmarkPage(target.ref)
                if (page === undefined || !Number.isInteger(page) || page < 0 || page >= documentModel.pageCount) {
                  setLinkError("docx.bookmark")
                  return
                }
                if ("scrollToPage" in active) {
                  props.selection.clear()
                  active.scrollToPage(page)
                  setIndex(page)
                }
                return
              }
              const url = externalUrl(target.url)
              if (!(await nativeOpen(url.href)) && owns()) setLinkError("artifact.file.link_failed")
            } catch {
              if (owns()) setLinkError(target.kind === "internal" ? "docx.bookmark" : "artifact.file.link_failed")
            }
          },
        })
        viewer = active
        setWord(model)
      } else {
        active = new reader.XlsxViewer(mount, {
          ...common,
          showZoomSlider: false,
          onSheetChange: (sheet, count) => {
            if (signal.aborted) return
            setCell(undefined)
            visible(sheet, count)
            if (ready() && viewer) void fitView(viewer).catch(fail)
          },
          minCols: 1,
          minRows: 1,
          marginCols: 0,
          marginRows: 0,
        })
        viewer = active
        const previewBuffer = await ensureXlsxStylesheetForPreview(buffer)
        signal.throwIfAborted()
        await active.load(previewBuffer)
        if (signal.aborted || viewer !== active) return
        setSheetMount(mount)
      }
      signal.throwIfAborted()
      const saved = officeReadingPosition(source.key, source.authority)
      const zoom = saved?.zoom ?? (format === "pptx" ? "page" : format === "xlsx" ? "auto" : "width")
      if ("sheetIndex" in active) {
        if (saved && saved.index < active.sheetCount) await active.goToSheet(saved.index)
        visible(active.sheetIndex, active.sheetCount)
      } else {
        if (saved?.index) await active.waitUntilLayoutComplete()
        signal.throwIfAborted()
        if ("pageCount" in active) {
          visible(saved && saved.index < active.pageCount ? saved.index : active.topVisiblePage, active.pageCount)
        } else {
          await active.goToSlide(saved && saved.index < active.slideCount ? saved.index : 0)
          visible(active.slideIndex, active.slideCount)
        }
      }
      signal.throwIfAborted()
      if (typeof zoom === "number") {
        await active.setScale(zoom)
        if (!signal.aborted && saved && "scrollToPage" in active && saved.index < active.pageCount)
          active.scrollToPage(saved.index)
      } else {
        setFit(zoom)
        await fitView(active)
      }
      signal.throwIfAborted()
      if ("sheetIndex" in active && saved?.offset) await active.setViewportOffset(saved.offset)
      signal.throwIfAborted()
      let width = mount.clientWidth
      let height = mount.clientHeight
      observer = new ResizeObserver(() => {
        const changed = width !== mount.clientWidth || (fit() === "page" && height !== mount.clientHeight)
        width = mount.clientWidth
        height = mount.clientHeight
        if (changed) void fitView(active).catch(fail)
      })
      observer.observe(mount)
      setScale(active.getScale())
      setReady(true)
      if ("sheetIndex" in active && active.selectionState) captureSelection()
    }
    void load().catch(fail)
    onCleanup(() => {
      controller.abort()
      setSheetMount(undefined)
      observer?.disconnect()
      searchRevision++
      const active = viewer
      viewer = undefined
      const documentModel = presentation()
      const cleanup = (release: () => void) => {
        try {
          release()
        } catch (error) {
          reportError({
            id: "office-retirement",
            title: t("artifact.file.cleanup_failed"),
            message: formatErrorDetails(error),
          })
        }
      }
      cleanup(() => {
        if (!active || !ready()) return
        const position =
          "sheetIndex" in active ? { index: active.sheetIndex, offset: active.getViewportOffset() } : { index: index() }
        setOfficeReadingPosition(source.key, { ...position, zoom: fit() ?? active.getScale() }, source.authority)
      })
      setWord(undefined)
      setPresentation(undefined)
      cleanup(() => active?.destroy())
      cleanup(() => model?.destroy())
      cleanup(() => documentModel?.destroy())
      mount.remove()
    })
  })

  const move = (page: number) => {
    if (!viewer || !Number.isInteger(page) || page < 0 || page >= total()) return
    if (page !== index()) props.selection.clear()
    if ("scrollToPage" in viewer) {
      viewer.scrollToPage(page)
      setIndex(page)
    } else if ("goToSlide" in viewer) {
      const active = viewer
      void active.goToSlide(page).catch((cause) => {
        if (viewer === active) setError(cause)
      })
    }
  }
  const zoom = async (operation: "zoomIn" | "zoomOut" | "width" | "page") => {
    const active = viewer
    if (!active) return
    try {
      if (operation === "width" || operation === "page") {
        setFit(operation)
        await fitView(active)
      } else {
        setFit(undefined)
        await active[operation]()
      }
    } catch (cause) {
      if (viewer === active) setError(cause)
    }
  }
  const openSearch = () => {
    setFinding(true)
    queueMicrotask(() => {
      if (!search?.isConnected) return
      search.focus()
      search.select()
    })
  }
  const closeSearch = () => {
    setFinding(false)
    setQuery("")
    if (host?.isConnected) host.focus({ preventScroll: true })
  }
  createEffect(() => {
    const value = query().trim()
    const revision = ++searchRevision
    setResult(undefined)
    setFindFailed(false)
    if (!ready() || !viewer) return
    const active = viewer
    active.clearFind()
    if (!value) return
    const timer = setTimeout(() => {
      void active
        .findText(value)
        .then(async (matches) => {
          if (revision !== searchRevision) return
          const first = matches.length ? await active.findNext() : null
          if (revision !== searchRevision) return
          if (first && "page" in first.location) setIndex(first.location.page)
          setResult({ current: first ? first.matchIndex + 1 : 0, total: matches.length })
          if (first) revealStage()
        })
        .catch(() => {
          if (revision === searchRevision) setFindFailed(true)
        })
    }, 180)
    onCleanup(() => clearTimeout(timer))
  })
  const nextMatch = async (previous: boolean) => {
    if (!viewer || !result()?.total) return
    const revision = searchRevision
    try {
      const match = await (previous ? viewer.findPrev() : viewer.findNext())
      if (match && revision === searchRevision) {
        if ("page" in match.location) setIndex(match.location.page)
        setResult((r) => r && { ...r, current: match.matchIndex + 1 })
        revealStage()
      }
    } catch {
      if (revision === searchRevision) setFindFailed(true)
    }
  }

  return {
    fit, notes, presentation, word, outline, setOutline, layout, linkError, setLinkError, overview,
    setOverview, cell, deck, retry, ready, error, partial, pageErrorID, pageDraft, setPageDraft, index, total,
    finding, compactFind, query, setQuery, result, findFailed, percent, move, zoom, openSearch, closeSearch, nextMatch,
    get root() { return root },
    set root(value: typeof root) {
      root = value
      setRootElement(value)
    },
    get host() { return host },
    set host(value: typeof host) { host = value },
    get search() { return search },
    set search(value: typeof search) { search = value },
    get outlineButton() { return outlineButton },
    set outlineButton(value: typeof outlineButton) { outlineButton = value },
  }
}
