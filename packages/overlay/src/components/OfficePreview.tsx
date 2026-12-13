import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import type { DocxScrollViewer } from "@silurus/ooxml/docx"
import type { PptxPresentation, PptxViewer } from "@silurus/ooxml/pptx"
import type { XlsxViewer } from "@silurus/ooxml/xlsx"
import type { ApiAuthority } from "../services/api"
import { officeReadingPosition, setOfficeReadingPosition, type OfficeFit } from "../store/conversation-ui"
import { formatErrorDetails } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import type { OfficeFormat } from "../utils/office-file"
import { readSelectedCell, SpreadsheetCellBar } from "./SpreadsheetCellBar"
import { SlideOverview } from "./SlideOverview"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon, type IconName } from "./ui/Icon"
import "./OfficePreview.css"

type Viewer = DocxScrollViewer | Omit<PptxViewer, "load"> | XlsxViewer

function action(icon: IconName, label: string, press: () => void, disabled = false) {
  return <Button type="button" variant="ghost" size="icon" tone="neutral"
    title={label} aria-label={label} disabled={disabled} onClick={press}>
    <Icon name={icon} />
  </Button>
}

export function OfficePreview(props: {
  name: string
  source: { format: OfficeFormat; key: string; authority: ApiAuthority; read: (signal: AbortSignal) => Promise<Blob> }
}) {
  let host!: HTMLDivElement
  let search: HTMLInputElement | undefined
  let viewer: Viewer | undefined
  let searchRevision = 0
  let fittingSheet = false
  const [fit, setFit] = createSignal<OfficeFit>()
  const [notes, setNotes] = createSignal("")
  const [presentation, setPresentation] = createSignal<PptxPresentation>()
  const [overview, setOverview] = createSignal(true)
  const [cell, setCell] = createSignal<ReturnType<typeof readSelectedCell>>()
  const deck = () => props.source.format === "pptx"
  const [attempt, retry] = createSignal(0)
  const [ready, setReady] = createSignal(false)
  const [error, setError] = createSignal<unknown>()
  const [partial, setPartial] = createSignal(false)
  const [index, setIndex] = createSignal(0)
  const [total, setTotal] = createSignal(0)
  const [scale, setScale] = createSignal(1)
  const [finding, setFinding] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [result, setResult] = createSignal<{ current: number; total: number }>()
  const [findFailed, setFindFailed] = createSignal(false)
  const percent = () => new Intl.NumberFormat(localeTag(), { style: "percent" }).format(scale())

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
    attempt()
    const controller = new AbortController()
    const { signal } = controller
    const mount = document.createElement("div")
    mount.className = "office-preview__viewport"
    let observer: ResizeObserver | undefined
    setFit(undefined)
    host.replaceChildren(mount)
    setReady(false)
    setError(undefined)
    setPartial(false)
    setCell(undefined)
    const fail = (cause: unknown) => { if (!signal.aborted) setError(cause) }
    // A page can be shorter than the viewport. At the document end the
    // viewer can still report a sliver of the preceding page as topmost.
    let scrollHost: HTMLElement | undefined
    const visible = (page: number, count: number) => {
      if (signal.aborted) return
      const atEnd = scrollHost && scrollHost.scrollTop > 0 &&
        scrollHost.scrollHeight - scrollHost.clientHeight - scrollHost.scrollTop <= 1
      setIndex(atEnd && count ? count - 1 : page)
      setTotal(count)
      if (viewer && "getNotes" in viewer) setNotes(viewer.getNotes(page)?.trim() ?? "")
    }
    if (source.format === "docx") {
      mount.addEventListener("scroll", (event) => {
        if (!viewer || !("topVisiblePage" in viewer) || !(event.target instanceof HTMLElement)) return
        scrollHost = event.target
        visible(viewer.topVisiblePage, viewer.pageCount)
      }, { capture: true, signal })
    }
    const common = {
      enableHyperlinks: false,
      onError: fail,
      onPartFailure: () => { if (!signal.aborted) setPartial(true) },
      onScaleChange: (value: number) => {
        if (signal.aborted) return
        if (ready() && source.format === "xlsx" && !fittingSheet) setFit(undefined)
        setScale(value)
      },
    }
    const scroll = { ...common, enableTextSelection: true, refitOnResize: false, paddingLeft: 12, paddingRight: 12, gap: 14 }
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
          ...common, enableTextSelection: true, onSlideChange: visible,
        })
        viewer = active
      } else {
        active = "DocxScrollViewer" in reader
          ? new reader.DocxScrollViewer(mount, { ...scroll, onVisiblePageChange: visible })
          : new reader.XlsxViewer(mount, {
              ...common, showZoomSlider: false,
              onSelectionStateChange: (selection) => {
                if (signal.aborted || !viewer || !("sheetIndex" in viewer)) return
                setCell(readSelectedCell(viewer, selection))
              },
              onSheetChange: (sheet, count) => {
                if (signal.aborted) return
                setCell(undefined)
                visible(sheet, count)
                if (ready() && viewer) void fitView(viewer).catch(fail)
              },
              minCols: 1, minRows: 1, marginCols: 0, marginRows: 0,
            })
        viewer = active
        await active.load(buffer)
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
        if (!signal.aborted && saved && "scrollToPage" in active && saved.index < active.pageCount) active.scrollToPage(saved.index)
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
    }
    void load().catch(fail)
    onCleanup(() => {
      controller.abort()
      observer?.disconnect()
      searchRevision++
      const active = viewer
      viewer = undefined
      if (active && ready()) {
        const position = "sheetIndex" in active
          ? { index: active.sheetIndex, offset: active.getViewportOffset() }
          : { index: index() }
        setOfficeReadingPosition(source.key, { ...position, zoom: fit() ?? active.getScale() }, source.authority)
      }
      active?.destroy()
      const documentModel = presentation()
      setPresentation(undefined)
      documentModel?.destroy()
      mount.remove()
    })
  })

  const move = (page: number) => {
    if (!viewer || !Number.isInteger(page) || page < 0 || page >= total()) return
    if ("scrollToPage" in viewer) {
      viewer.scrollToPage(page)
      setIndex(page)
    }
    else if ("goToSlide" in viewer) {
      const active = viewer
      void active.goToSlide(page).catch((cause) => { if (viewer === active) setError(cause) })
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
    } catch (cause) { if (viewer === active) setError(cause) }
  }
  const openSearch = () => {
    setFinding(true)
    queueMicrotask(() => { search?.focus(); search?.select() })
  }
  const closeSearch = () => {
    setFinding(false)
    setQuery("")
    host.focus()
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
      void active.findText(value).then(async (matches) => {
        if (revision !== searchRevision) return
        const first = matches.length ? await active.findNext() : null
        if (revision !== searchRevision) return
        if (first && "page" in first.location) setIndex(first.location.page)
        setResult({ current: first ? first.matchIndex + 1 : 0, total: matches.length })
      }).catch(() => { if (revision === searchRevision) setFindFailed(true) })
    }, 180)
    onCleanup(() => clearTimeout(timer))
  })
  const nextMatch = async (direction: 1 | -1) => {
    if (!viewer || !result()?.total) return
    const revision = searchRevision
    try {
      const match = await (direction > 0 ? viewer.findNext() : viewer.findPrev())
      if (match && revision === searchRevision) {
        if ("page" in match.location) setIndex(match.location.page)
        setResult((r) => r && { ...r, current: match.matchIndex + 1 })
      }
    } catch {
      if (revision === searchRevision) setFindFailed(true)
    }
  }
  return (
    <section class="office-preview" data-format={props.source.format} aria-label={props.name} onKeyDown={(event) => {
      if (ready() && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault()
        event.stopPropagation()
        openSearch()
      } else if (finding() && event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        closeSearch()
      } else if (deck() && ready() && !(event.target instanceof HTMLInputElement) &&
        ["ArrowRight", "ArrowLeft", "PageDown", "PageUp"].includes(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        move(index() + (event.key === "ArrowRight" || event.key === "PageDown" ? 1 : -1))
      }
    }}>
      <Show when={ready() && !error()}>
        <div class="office-preview__toolbar">
          <Show when={props.source.format !== "xlsx"}>
            <div class="office-preview__group">
              <Show when={deck() && total() > 1}>
                <Button type="button" size="icon" variant={overview() ? "outline" : "ghost"} tone="neutral"
                  aria-expanded={overview()} aria-label={t("artifact.presentation.overview")}
                  title={t("artifact.presentation.overview")} onClick={() => setOverview(!overview())}>
                  <Icon name="presentation" />
                </Button>
              </Show>
              {action("nav-back", t(deck() ? "artifact.presentation.previous" : "artifact.file.previous"), () => move(index() - 1), index() === 0)}
              <input type="text" inputmode="numeric" class="office-preview__page"
                aria-label={t("artifact.file.page_number", { total: total() })}
                value={index() + 1} onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
                onBlur={(e) => { move(Number(e.currentTarget.value) - 1); e.currentTarget.value = String(index() + 1) }} />
              <span>/ {total().toLocaleString(localeTag())}</span>
              {action("nav-forward", t(deck() ? "artifact.presentation.next" : "artifact.file.next"), () => move(index() + 1), index() + 1 >= total())}
            </div>
          </Show>
          <div class="office-preview__group">
            {action("minimize", t("artifact.file.zoom_out"), () => void zoom("zoomOut"))}
            <span class="office-preview__percent">{percent()}</span>
            {action("plus", t("artifact.file.zoom_in"), () => void zoom("zoomIn"))}
          </div>
          <div class="office-preview__group">
            <Button type="button" size="sm" variant={fit() === "width" ? "solid" : "ghost"} tone="neutral"
              aria-pressed={fit() === "width"} onClick={() => void zoom("width")}>
              {t("artifact.file.fit_width")}
            </Button>
            <Show when={deck()}>
              <Button type="button" size="sm" variant={fit() === "page" ? "solid" : "ghost"} tone="neutral"
                aria-pressed={fit() === "page"} onClick={() => void zoom("page")}>
                {t("artifact.file.fit_page")}
              </Button>
            </Show>
            {action("search", t("artifact.file.find"), finding() ? closeSearch : openSearch)}
          </div>
        </div>
        <Show when={finding()}>
          <div class="office-preview__toolbar" role="search">
            <input ref={search} type="search" value={query()} placeholder={t("artifact.file.find")}
              aria-label={t("artifact.file.find")} onInput={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void nextMatch(e.shiftKey ? -1 : 1) }} />
            <span role="status">{findFailed() ? t("artifact.file.find_failed") : !query().trim() ? "" :
              !result() ? t("artifact.file.find_pending") : result()!.total ?
                t("artifact.file.find_count", result()!) : t("artifact.file.find_empty")}</span>
            <div class="office-preview__group">
              {action("chevron-up", t("artifact.file.find_previous"), () => void nextMatch(-1), !result()?.total)}
              {action("chevron-down", t("artifact.file.find_next"), () => void nextMatch(1), !result()?.total)}
              {action("close", t("artifact.file.find_close"), closeSearch)}
            </div>
          </div>
        </Show>
        <Show when={props.source.format === "xlsx"}><SpreadsheetCellBar cell={cell()} /></Show>
        <Show when={partial()}><Feedback tone="warning">{t("file_editor.partial_document")}</Feedback></Show>
      </Show>
      <div class="office-preview__stage" ref={host} tabindex="0" hidden={!!error()} />
      <Show when={ready() && !error() && overview() && total() > 1 && presentation()} keyed>
        {(model) => <SlideOverview model={model} current={index()} total={total()} onSelect={move} />}
      </Show>
      <Show when={ready() && !error() && notes()}>
        <div class="office-preview__notes">
          <strong>{t("artifact.presentation.notes")}</strong>
          <p>{notes()}</p>
        </div>
      </Show>
      <Show when={!ready() && !error()}><div role="status" class="office-preview__loading">{t("common.loading")}</div></Show>
      <Show when={error()}>{(cause) =>
        <Feedback tone="error" details={formatErrorDetails(cause())} actions={
          <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => retry((v) => v + 1)}>
            {t("file.retry_preview")}
          </Button>
        }>{t("file.load_failed", { name: props.name })}</Feedback>
      }</Show>
    </section>
  )
}
