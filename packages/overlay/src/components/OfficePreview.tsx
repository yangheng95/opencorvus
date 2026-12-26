import { pageNumber } from "./interactive-artifact/preview-lifetime"
import { reportError } from "../services/diagnostics"
import { selectionPages, spreadsheetSelection } from "../utils/document-selection"
import type { DocumentSelectionController } from "./DocumentSelectionActions"
import { createEffect, createSignal, createUniqueId, onCleanup, Show, untrack } from "solid-js"
import { DocxOutline } from "./DocxOutline"
import { externalUrl } from "../utils/external-url"
import { nativeOpen } from "../utils/native"
import type { DocxDocument, DocxScrollViewer } from "@silurus/ooxml/docx"
import type { PptxPresentation, PptxViewer } from "@silurus/ooxml/pptx"
import type { XlsxViewer } from "@silurus/ooxml/xlsx"
import type { ApiAuthority } from "../services/api"
import { officeReadingPosition, setOfficeReadingPosition, type OfficeFit } from "../store/conversation-ui"
import { formatErrorDetails } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import { isFormSubmitShortcut, isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import type { OfficeFormat } from "../utils/office-file"
import { readSelectedCell, SpreadsheetCellBar } from "./SpreadsheetCellBar"
import { SlideOverview } from "./SlideOverview"
import { DocumentMatchButtons, handleDocumentFindKey } from "./DocumentFind"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon, type IconName } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { TextField } from "./ui/TextField"
import "./OfficePreview.css"

type Viewer = Omit<DocxScrollViewer, "load"> | Omit<PptxViewer, "load"> | XlsxViewer

function localizeXlsxNavButtons(container: HTMLElement | undefined) {
  if (!container) return
  for (const button of container.querySelectorAll<HTMLButtonElement>("button")) {
    let role = button.dataset.ocXlsxNav
    if (!role) {
      const label = (button.getAttribute("aria-label") ?? "").trim().toLowerCase()
      if (label === "scroll tabs left") {
        role = "prev"
        button.dataset.ocXlsxNav = role
      } else if (label === "scroll tabs right") {
        role = "next"
        button.dataset.ocXlsxNav = role
      }
    }
    if (role === "prev") {
      button.setAttribute("aria-label", t("artifact.office.scroll_tabs_left"))
      button.setAttribute("title", t("artifact.office.scroll_tabs_left_hint"))
    } else if (role === "next") {
      button.setAttribute("aria-label", t("artifact.office.scroll_tabs_right"))
      button.setAttribute("title", t("artifact.office.scroll_tabs_right_hint"))
    }
  }
}

function action(icon: IconName, label: string, press: () => void, disabled = false) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      tone="neutral"
      title={label}
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) press()
      }}
    >
      <Icon name={icon} />
    </Button>
  )
}

export function OfficePreview(props: {
  name: string
  selection: DocumentSelectionController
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
        props.selection.capture(selected, host)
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
        await active.load(buffer)
        localizeXlsxNavButtons(mount)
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
      }
    } catch {
      if (revision === searchRevision) setFindFailed(true)
    }
  }
  return (
    <section
      class="office-preview"
      data-format={props.source.format}
      aria-label={props.name}
      onKeyDown={(event) => {
        if (!ready() || error() || event.defaultPrevented || isImeKeyboardEvent(event)) return
        if (
          handleDocumentFindKey(event, {
            input: search,
            opened: finding(),
            query: query(),
            open: openSearch,
            close: closeSearch,
            step: nextMatch,
          })
        )
          return
        if (
          deck() &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey &&
          !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) &&
          ["ArrowRight", "ArrowLeft", "PageDown", "PageUp"].includes(event.key)
        ) {
          event.preventDefault()
          event.stopPropagation()
          move(index() + (event.key === "ArrowRight" || event.key === "PageDown" ? 1 : -1))
        }
      }}
    >
      <Show when={ready() && !error()}>
        <div class="office-preview__toolbar">
          <Show when={props.source.format !== "xlsx"}>
            <div class="office-preview__group">
              <Show when={word()}>
                <Button
                  ref={outlineButton}
                  type="button"
                  size="sm"
                  variant="ghost"
                  tone="neutral"
                  class="office-preview__toggle"
                  data-active={outline() ? "true" : undefined}
                  data-ui="docx-outline-toggle"
                  aria-expanded={outline()}
                  onClick={() => setOutline(!outline())}
                >
                  <Icon name="config-expert-squad-details" size="compact" />
                  <span>{t("file_editor.contents")}</span>
                </Button>
              </Show>
              <Show when={deck() && total() > 1}>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  tone="neutral"
                  class="office-preview__toggle"
                  data-active={overview() ? "true" : undefined}
                  aria-expanded={overview()}
                  aria-label={t("artifact.presentation.overview")}
                  title={t("artifact.presentation.overview")}
                  onClick={() => setOverview(!overview())}
                >
                  <Icon name="presentation" size="compact" />
                </Button>
              </Show>
              {action(
                "nav-back",
                t(deck() ? "artifact.presentation.previous" : "artifact.file.previous"),
                () => move(index() - 1),
                index() === 0,
              )}
              <TextField.Root size="sm" class="office-preview__page-field" invalid={pageDraft()?.invalid}>
                <TextField.Input
                  type="text"
                  inputmode="numeric"
                  spellcheck={false}
                  autocomplete="off"
                  class="office-preview__page"
                  aria-label={t("artifact.file.page_number", { total: total().toLocaleString(localeTag()) })}
                  aria-describedby={pageDraft()?.invalid ? pageErrorID : undefined}
                  value={pageDraft()?.value ?? (index() + 1).toLocaleString(localeTag(), { useGrouping: false })}
                  onFocus={(e) => e.currentTarget.select()}
                  onInput={(e) => setPageDraft({ value: e.currentTarget.value, invalid: false })}
                  onBlur={() => setPageDraft(undefined)}
                  onKeyDown={(e) => {
                    if (!pageDraft()) return
                    if (isPlainEscapeKey(e)) {
                      e.preventDefault()
                      e.stopPropagation()
                      setPageDraft(undefined)
                      return
                    }
                    if (!isFormSubmitShortcut(e, false)) return
                    e.preventDefault()
                    e.stopPropagation()
                    const value = pageNumber(e.currentTarget.value, total())
                    if (value === undefined) {
                      setPageDraft({ value: e.currentTarget.value, invalid: true })
                      return
                    }
                    setPageDraft(undefined)
                    move(value - 1)
                  }}
                />
              </TextField.Root>
              <span class="office-preview__total">/ {total().toLocaleString(localeTag())}</span>
              {action(
                "nav-forward",
                t(deck() ? "artifact.presentation.next" : "artifact.file.next"),
                () => move(index() + 1),
                index() + 1 >= total(),
              )}
            </div>
          </Show>
          <div class="office-preview__group">
            {action("minimize", t("artifact.file.zoom_out"), () => void zoom("zoomOut"))}
            <span class="office-preview__percent">{percent()}</span>
            {action("plus", t("artifact.file.zoom_in"), () => void zoom("zoomIn"))}
          </div>
          <div class="office-preview__group">
            <Show
              when={deck()}
              fallback={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  tone="neutral"
                  class="office-preview__toggle"
                  data-active={fit() === "width" ? "true" : undefined}
                  aria-pressed={fit() === "width"}
                  onClick={() => void zoom("width")}
                >
                  {t("artifact.file.fit_width")}
                </Button>
              }
            >
              <SegmentedControl<"width" | "page" | "">
                size="sm"
                value={fit() === "width" ? "width" : fit() === "page" ? "page" : ""}
                ariaLabel={t("artifact.file.fit_width")}
                options={[
                  { value: "width", label: t("artifact.file.fit_width") },
                  { value: "page", label: t("artifact.file.fit_page") },
                ]}
                onChange={(next) => {
                  if (next === "width" || next === "page") void zoom(next)
                }}
              />
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              class="office-preview__toggle"
              data-active={finding() ? "true" : undefined}
              aria-expanded={finding()}
              aria-label={t("artifact.file.find")}
              title={t("artifact.file.find")}
              onClick={finding() ? closeSearch : openSearch}
            >
              <Icon name="search" size="compact" />
            </Button>
          </div>
        </div>
        <Show when={finding()}>
          <div class="office-preview__toolbar office-preview__find-bar" role="search">
            <SearchField
              size="sm"
              clearable
              spellcheck={false}
              autocomplete="off"
              autocapitalize="off"
              class="office-preview__find-field"
              inputRef={(el) => {
                search = el
              }}
              value={query()}
              placeholder={t("artifact.file.find")}
              ariaLabel={t("artifact.file.find")}
              onValueChange={setQuery}
              onClear={() => setQuery("")}
            />
            <span class="office-preview__find-status" role="status">
              {findFailed()
                ? t("artifact.file.find_failed")
                : !query().trim()
                  ? ""
                  : !result()
                    ? t("artifact.file.find_pending")
                    : result()!.total
                      ? t("artifact.file.find_count", {
                          current: result()!.current.toLocaleString(localeTag()),
                          total: result()!.total.toLocaleString(localeTag()),
                        })
                      : t("artifact.file.find_empty")}
            </span>
            <div class="office-preview__group">
              <DocumentMatchButtons disabled={!result()?.total} step={nextMatch} />
              {action("close", t("artifact.file.find_close"), closeSearch)}
            </div>
          </div>
        </Show>
        <Show when={props.source.format === "xlsx"}>
          <SpreadsheetCellBar cell={cell()} />
        </Show>
        <Show when={pageDraft()?.invalid}>
          <Feedback id={pageErrorID} tone="error">
            {t("artifact.file.page_number_error", { total: total().toLocaleString(localeTag()) })}
          </Feedback>
        </Show>
        <Show when={linkError()}>
          <Feedback
            tone="warning"
            actions={
              <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={() => setLinkError("")}>
                {t("common.close")}
              </Button>
            }
          >
            {t(linkError())}
          </Feedback>
        </Show>
        <Show when={outline() && word()} keyed>
          {(model) => (
            <DocxOutline
              model={model}
              layout={layout()}
              pages={total()}
              current={index()}
              onSelect={move}
              onClose={() => {
                setOutline(false)
                outlineButton?.focus({ preventScroll: true })
              }}
            />
          )}
        </Show>
        <Show when={partial()}>
          <Feedback tone="warning">{t("file_editor.partial_document")}</Feedback>
        </Show>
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
      <Show when={!ready() && !error()}>
        <div role="status" class="office-preview__loading">
          {t("common.loading")}
        </div>
      </Show>
      <Show when={error()}>
        {(cause) => (
          <Feedback
            tone="error"
            details={formatErrorDetails(cause())}
            actions={
              <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => retry((v) => v + 1)}>
                {t("file.retry_preview")}
              </Button>
            }
          >
            {t("file.load_failed", { name: props.name })}
          </Feedback>
        )}
      </Show>
    </section>
  )
}
