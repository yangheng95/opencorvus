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
import {
  computeOfficeStageRevealScrollTop,
  computeScrollContainerRevealTop,
  isCompactOfficeFindHeight,
} from "../utils/workbench-layout-contracts"
import { selectActiveDocxHeadingIndex, type DocxHeading } from "../utils/docx-outline"

const DOCX_FIND_HIGHLIGHT_COLORS = {
  match: "rgba(255, 214, 0, 0.42)",
  active: "rgba(255, 140, 0, 0.55)",
} as const
const DOCX_ACTIVE_HIGHLIGHT_BG = "rgba(255,140,0,0.55)"

function isActiveDocxHighlightColor(value: string): boolean {
  const normalized = value.replace(/\s+/g, "").toLowerCase()
  return normalized === DOCX_ACTIVE_HIGHLIGHT_BG || normalized.startsWith("rgba(255,140,0,")
}

type Viewer = Omit<DocxScrollViewer, "load"> | Omit<PptxViewer, "load"> | XlsxViewer

function syncXlsxControls(container: HTMLElement | undefined) {
  if (!container) return
  for (const region of container.querySelectorAll<HTMLElement>("[data-xlsx-viewport-input], [data-xlsx-sheet-list]")) {
    const label = t(region.hasAttribute("data-xlsx-sheet-list") ? "artifact.office.sheet_list" : "artifact.office.sheet_viewport")
    if (region.getAttribute("aria-label") !== label) region.setAttribute("aria-label", label)
  }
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
    syncXlsxControls(mount)
  })
  createEffect(() => {
    const mount = sheetMount()
    if (!mount) return
    const sync = () => {
      if (sheetMount() === mount) syncXlsxControls(mount)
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
  let navigationRevision = 0
  let revealFrame = 0
  let headingSyncFrame = 0
  let docxScrollHost: HTMLElement | undefined
  let pinnedHeading: { index: number; scrollTop: number } | undefined
  let fittingSheet = false
  const [fit, setFit] = createSignal<OfficeFit>()
  const [notes, setNotes] = createSignal("")
  const [presentation, setPresentation] = createSignal<PptxPresentation>()
  const [word, setWord] = createSignal<DocxDocument>()
  const [commentIndex, setCommentIndex] = createSignal(0)
  const comment = () => word()?.comments[commentIndex()]
  const commentLabel = (position: number, count: number) => t("docx.comment", {
    current: (position + 1).toLocaleString(localeTag()),
    total: count.toLocaleString(localeTag()),
  })
  createEffect(() => {
    const comments = word()?.comments
    if (!comments?.length) return
    // The reader recreates visible markers when pages mount or change scale.
    const labels = new Map(comments.map((entry, i) => [entry.id, commentLabel(i, comments.length)]))
    const sync = () => {
      for (const marker of host.querySelectorAll<HTMLElement>("[data-ooxml-comment-marker]")) {
        const label = labels.get(marker.dataset.ooxmlCommentId ?? "")
        if (label && marker.getAttribute("aria-label") !== label) marker.setAttribute("aria-label", label)
      }
    }
    const observer = new MutationObserver(sync)
    observer.observe(host, { childList: true, subtree: true })
    sync()
    onCleanup(() => observer.disconnect())
  })
  const locateComment = async (position: number) => {
    const active = viewer
    const target = word()?.comments[position]
    if (!active || !("scrollToPage" in active) || !target) return
    setLinkError("")
    setCommentIndex(position)
    props.selection.clear()
    const located = await active.goToComment(target.id, { behavior: "auto" }).catch(() => false)
    if (!located && viewer === active && commentIndex() === position) setLinkError("docx.comment_missing")
  }
  const [outline, setOutline] = createSignal(false)
  const [outlineHeadings, setOutlineHeadings] = createSignal<readonly DocxHeading[]>([])
  const [activeHeadingIndex, setActiveHeadingIndex] = createSignal<number | undefined>()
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

  const findDocxScrollContainer = (): HTMLElement | undefined => {
    if (docxScrollHost?.isConnected && docxScrollHost.scrollHeight > docxScrollHost.clientHeight + 1) {
      return docxScrollHost
    }
    if (!host?.isConnected) return undefined
    for (const candidate of host.querySelectorAll<HTMLElement>("*")) {
      if (candidate.scrollHeight <= candidate.clientHeight + 1 || candidate.clientHeight <= 0) continue
      const overflowY = window.getComputedStyle(candidate).overflowY
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
        docxScrollHost = candidate
        return candidate
      }
    }
    const viewport = host.querySelector<HTMLElement>(".office-preview__viewport") ?? undefined
    if (viewport && viewport.scrollHeight > viewport.clientHeight + 1) {
      docxScrollHost = viewport
      return viewport
    }
    return docxScrollHost?.isConnected ? docxScrollHost : viewport
  }

  const unionRects = (
    elements: Iterable<HTMLElement>,
  ): { top: number; bottom: number; left: number; right: number } | undefined => {
    let top = Infinity
    let bottom = -Infinity
    let left = Infinity
    let right = -Infinity
    for (const el of elements) {
      const rect = el.getBoundingClientRect()
      if (rect.height <= 0 || rect.width <= 0) continue
      if (rect.top < top) top = rect.top
      if (rect.bottom > bottom) bottom = rect.bottom
      if (rect.left < left) left = rect.left
      if (rect.right > right) right = rect.right
    }
    return Number.isFinite(top) && Number.isFinite(bottom) ? { top, bottom, left, right } : undefined
  }

  const findActiveDocxHighlightBounds = (
    page: number,
  ): { top: number; bottom: number; left: number; right: number } | undefined => {
    if (!host?.isConnected) return undefined
    const pageSurface = host.querySelector<HTMLElement>(
      `[data-ooxml-selection-surface="docx"][data-page-index="${page}"]`,
    )
    const scope = pageSurface?.parentElement ?? host
    const matched: HTMLElement[] = []
    for (const el of scope.querySelectorAll<HTMLElement>("div")) {
      const inlineBg = el.style.backgroundColor || el.style.background
      if (inlineBg && isActiveDocxHighlightColor(inlineBg)) {
        matched.push(el)
        continue
      }
      if (el.style.pointerEvents === "none" && el.style.position === "absolute") {
        const computed = window.getComputedStyle(el).backgroundColor
        if (computed && isActiveDocxHighlightColor(computed)) matched.push(el)
      }
    }
    return unionRects(matched)
  }

  const findDocxHeadingBounds = (heading: DocxHeading): { top: number; bottom: number } | undefined => {
    if (!host?.isConnected || heading.page === undefined) return undefined
    const pageSurface = host.querySelector<HTMLElement>(
      `[data-ooxml-selection-surface="docx"][data-page-index="${heading.page}"]`,
    )
    if (!pageSurface) return undefined
    const byPath = pageSurface.querySelectorAll<HTMLElement>(
      `[data-ooxml-selection-run="docx"][data-source-story="body"][data-source-story-instance="body"][data-source-path="[${heading.index}]"]`,
    )
    if (byPath.length > 0) return unionRects(byPath)
    if (heading.paragraphId) {
      const byId = pageSurface.querySelectorAll<HTMLElement>(
        `[data-ooxml-selection-run="docx"][data-paragraph-id="${CSS.escape(heading.paragraphId)}"]`,
      )
      if (byId.length > 0) return unionRects(byId)
    }
    return undefined
  }

  const syncActiveHeading = () => {
    const headings = outlineHeadings()
    if (!headings.length || props.source.format !== "docx") {
      setActiveHeadingIndex(undefined)
      return
    }
    const container = findDocxScrollContainer()
    if (pinnedHeading && container && Math.abs(container.scrollTop - pinnedHeading.scrollTop) <= 4) {
      setActiveHeadingIndex(pinnedHeading.index)
      return
    }
    pinnedHeading = undefined
    const visibleHeadings: Array<{ index: number; topOffsetPx: number }> = []
    if (container) {
      const containerRect = container.getBoundingClientRect()
      for (const heading of headings) {
        if (heading.ambiguous || heading.page === undefined) continue
        const bounds = findDocxHeadingBounds(heading)
        if (bounds) {
          visibleHeadings.push({ index: heading.index, topOffsetPx: bounds.top - containerRect.top })
        }
      }
    }
    setActiveHeadingIndex(
      selectActiveDocxHeadingIndex({
        headings,
        currentPage: index(),
        visibleHeadings,
      }),
    )
  }

  const scheduleActiveHeadingSync = () => {
    if (headingSyncFrame) window.cancelAnimationFrame(headingSyncFrame)
    headingSyncFrame = window.requestAnimationFrame(() => {
      headingSyncFrame = 0
      syncActiveHeading()
    })
  }

  const revealDocxMatch = (page: number, revision: number) => {
    if (props.source.format !== "docx") return
    if (revealFrame) window.cancelAnimationFrame(revealFrame)
    let remaining = 14
    const step = () => {
      revealFrame = 0
      if (revision !== searchRevision || !host?.isConnected) return
      const container = findDocxScrollContainer()
      const bounds = findActiveDocxHighlightBounds(page)
      if (container && bounds) {
        const containerRect = container.getBoundingClientRect()
        const nextTop = computeScrollContainerRevealTop({
          scrollTop: container.scrollTop,
          clientHeight: container.clientHeight,
          scrollHeight: container.scrollHeight,
          targetTop: bounds.top,
          targetBottom: bounds.bottom,
          containerTop: containerRect.top,
          containerBottom: containerRect.bottom,
          padding: 48,
          mode: "nearest",
        })
        if (nextTop !== null) {
          pinnedHeading = undefined
          container.scrollTop = nextTop
        }
        if (container.scrollWidth > container.clientWidth + 1) {
          const padX = 32
          const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth)
          if (bounds.left < containerRect.left + padX) {
            container.scrollLeft = Math.max(0, container.scrollLeft + (bounds.left - containerRect.left) - padX)
          } else if (bounds.right > containerRect.right - padX) {
            container.scrollLeft = Math.min(maxLeft, container.scrollLeft + (bounds.right - containerRect.right) + padX)
          }
        }
        return
      }
      if (--remaining > 0) {
        revealFrame = window.requestAnimationFrame(step)
      }
    }
    revealFrame = window.requestAnimationFrame(step)
  }

  createEffect(() => {
    outlineHeadings()
    index()
    layout()
    scheduleActiveHeadingSync()
  })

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
    setOutlineHeadings([])
    setActiveHeadingIndex(undefined)
    docxScrollHost = undefined
    pinnedHeading = undefined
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
          docxScrollHost = event.target
          visible(viewer.topVisiblePage, viewer.pageCount)
          scheduleActiveHeadingSync()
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
        const rangeContext =
          context?.kind === "range" && context.sheetIndex === active.sheetIndex && context.selection.areas.length
            ? context
            : undefined
        const selected = rangeContext ? spreadsheetSelection(props.name, rangeContext) : undefined
        setCell(selected ? readSelectedCell(selected) : undefined)
        const getSpreadsheetSelectionRect = () => {
          if (!rangeContext || signal.aborted || active.sheetIndex !== rangeContext.sheetIndex) return undefined
          const canvas = host.querySelector("canvas")
          if (!canvas) return undefined
          const canvasRect = canvas.getBoundingClientRect()
          if (canvasRect.height <= 0) return undefined
          const selectionState = active.selectionState ?? rangeContext.selection
          const endpoints = selectionState.areas.flatMap((area) => {
            switch (area.kind) {
              case "cells":
                return [
                  { row: area.top, col: area.left },
                  { row: area.bottom, col: area.right },
                ]
              case "rows":
                return [
                  { row: area.firstRow, col: selectionState.activeCell.col },
                  { row: area.lastRow, col: selectionState.activeCell.col },
                ]
              case "columns":
                return [
                  { row: selectionState.activeCell.row, col: area.firstColumn },
                  { row: selectionState.activeCell.row, col: area.lastColumn },
                ]
              case "sheet":
                return [selectionState.activeCell]
            }
          })
          let minTop = Infinity
          let maxBottom = -Infinity
          for (const endpoint of endpoints) {
            const rect = active.getCellViewportRect(endpoint)
            if (!rect) continue
            minTop = Math.min(minTop, canvasRect.top + rect.y)
            maxBottom = Math.max(maxBottom, canvasRect.top + rect.y + rect.height)
          }
          if (!Number.isFinite(minTop) || !Number.isFinite(maxBottom)) return undefined
          return { top: minTop, bottom: maxBottom }
        }
        props.selection.capture(
          selected,
          host,
          selected ? { bottomInset: viewerBottomInset(), getSelectionRect: getSpreadsheetSelectionRect } : undefined,
        )
        return
      }
      const context = active.getSelectionContext({ maxTextCharacters: 8000, maxRunLocators: 256 })
      if (context?.kind === "comment" && context.format === "docx") {
        const position = word()?.comments.findIndex((item) => item.id === context.commentId)
        if (position !== undefined && position >= 0) setCommentIndex(position)
      }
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
          comments: { cards: false, markers: true, includeResolved: true },
          findHighlightColors: DOCX_FIND_HIGHLIGHT_COLORS,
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
        if (changed) {
          const rev = searchRevision
          void fitView(active)
            .then(() => {
              if (rev === searchRevision && result()?.current && "scrollToPage" in active) {
                revealDocxMatch(index(), rev)
              }
            })
            .catch(fail)
        }
      })
      observer.observe(mount)
      setScale(active.getScale())
      setReady(true)
      if ("sheetIndex" in active && active.selectionState) captureSelection()
    }
    void load().catch(fail)
    onCleanup(() => {
      controller.abort()
      if (revealFrame) {
        window.cancelAnimationFrame(revealFrame)
        revealFrame = 0
      }
      if (headingSyncFrame) {
        window.cancelAnimationFrame(headingSyncFrame)
        headingSyncFrame = 0
      }
      docxScrollHost = undefined
      pinnedHeading = undefined
      setSheetMount(undefined)
      observer?.disconnect()
      searchRevision++
      navigationRevision++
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
      setCommentIndex(0)
      setPresentation(undefined)
      cleanup(() => active?.destroy())
      cleanup(() => model?.destroy())
      cleanup(() => documentModel?.destroy())
      mount.remove()
    })
  })

  const move = (page: number) => {
    if (!viewer || !Number.isInteger(page) || page < 0 || page >= total()) return
    navigationRevision++
    pinnedHeading = undefined
    if (page !== index()) props.selection.clear()
    if ("scrollToPage" in viewer) {
      viewer.scrollToPage(page)
      setIndex(page)
      scheduleActiveHeadingSync()
    } else if ("goToSlide" in viewer) {
      const active = viewer
      void active.goToSlide(page).catch((cause) => {
        if (viewer === active) setError(cause)
      })
    }
  }

  const selectOutlineHeading = (heading: DocxHeading) => {
    if (!viewer || !("scrollToPage" in viewer) || heading.ambiguous || heading.page === undefined) return
    const targetPage = heading.page
    if (!Number.isInteger(targetPage) || targetPage < 0 || targetPage >= total()) return
    const navRev = ++navigationRevision
    if (revealFrame) {
      window.cancelAnimationFrame(revealFrame)
      revealFrame = 0
    }
    if (targetPage !== index()) props.selection.clear()
    setActiveHeadingIndex(heading.index)
    viewer.scrollToPage(targetPage)
    setIndex(targetPage)
    let remaining = 14
    const step = () => {
      revealFrame = 0
      if (navRev !== navigationRevision || !host?.isConnected) return
      const container = findDocxScrollContainer()
      const bounds = findDocxHeadingBounds(heading)
      if (container && bounds) {
        const containerRect = container.getBoundingClientRect()
        const nextTop = computeScrollContainerRevealTop({
          scrollTop: container.scrollTop,
          clientHeight: container.clientHeight,
          scrollHeight: container.scrollHeight,
          targetTop: bounds.top,
          targetBottom: bounds.bottom,
          containerTop: containerRect.top,
          containerBottom: containerRect.bottom,
          padding: 20,
          mode: "start",
        })
        if (nextTop !== null) {
          container.scrollTop = nextTop
        }
        pinnedHeading = { index: heading.index, scrollTop: container.scrollTop }
        setActiveHeadingIndex(heading.index)
        return
      }
      if (--remaining > 0) {
        revealFrame = window.requestAnimationFrame(step)
      }
    }
    revealFrame = window.requestAnimationFrame(step)
  }
  let activeSpreadsheetMatchRef: { ref: string; revision: number } | undefined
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
      const saved = activeSpreadsheetMatchRef
      if (saved && saved.revision === searchRevision && viewer === active) {
        const scrollToCell = (active as { scrollToCell?: (ref: string, opts?: { align?: string }) => unknown }).scrollToCell
        if (typeof scrollToCell === "function") {
          window.requestAnimationFrame(() => {
            if (viewer === active && activeSpreadsheetMatchRef?.revision === searchRevision) {
              void scrollToCell.call(active, saved.ref, { align: "nearest" })
            }
          })
        }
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
  let commentMatches: number[] = []
  createEffect(() => {
    const value = query().trim()
    commentMatches = []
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
          const needle = value.toLowerCase()
          commentMatches = word()?.comments.flatMap((item, i) =>
            item.text.toLowerCase().includes(needle) ? [i] : [],
          ) ?? []
          const first = matches.length ? await active.findNext() : null
          if (revision !== searchRevision) return
          if (first && "page" in first.location) setIndex(first.location.page)
          activeSpreadsheetMatchRef =
            first && "ref" in first.location && typeof (first.location as { ref?: unknown }).ref === "string"
              ? { ref: (first.location as { ref: string }).ref, revision }
              : undefined
          const total = matches.length + commentMatches.length
          setResult({ current: first ? first.matchIndex + 1 : total ? 1 : 0, total })
          if (!first && commentMatches.length) await locateComment(commentMatches[0]!)
          if (first) {
            revealStage()
            if ("page" in first.location) revealDocxMatch(first.location.page, revision)
          }
        })
        .catch(() => {
          if (revision === searchRevision) setFindFailed(true)
        })
    }, 180)
    onCleanup(() => clearTimeout(timer))
  })
  const nextMatch = async (previous: boolean) => {
    const current = result()
    if (!viewer || !current?.total) return
    const revision = searchRevision
    try {
      if (commentMatches.length) {
        const bodyCount = current.total - commentMatches.length
        const next = (current.current - 1 + (previous ? -1 : 1) + current.total) % current.total
        if (next >= bodyCount) {
          viewer.clearFind()
          setResult({ ...current, current: next + 1 })
          await locateComment(commentMatches[next - bodyCount]!)
          return
        }
        // Re-enter native search at its first or last match after leaving a comment.
        if (current.current > bodyCount) {
          await viewer.findText(query().trim())
          if (revision !== searchRevision) return
        }
      }
      const match = await (previous ? viewer.findPrev() : viewer.findNext())
      if (match && revision === searchRevision) {
        if ("page" in match.location) setIndex(match.location.page)
        activeSpreadsheetMatchRef =
          "ref" in match.location && typeof (match.location as { ref?: unknown }).ref === "string"
            ? { ref: (match.location as { ref: string }).ref, revision }
            : undefined
        setResult((r) => r && { ...r, current: match.matchIndex + 1 })
        revealStage()
        if ("page" in match.location) revealDocxMatch(match.location.page, revision)
      }
    } catch {
      if (revision === searchRevision) setFindFailed(true)
    }
  }

  return {
    fit, notes, presentation, word, outline, setOutline, layout, linkError, setLinkError, overview,
    setOverview, cell, deck, retry, ready, error, partial, pageErrorID, pageDraft, setPageDraft, index, total,
    comment, commentIndex, commentLabel, locateComment,
    activeHeadingIndex, setOutlineHeadings, selectOutlineHeading,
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
