import { Show } from "solid-js"
import { Feedback } from "./ui/Feedback"
import { t } from "../utils/i18n"
import { guardNativeFormEnter, isFormSubmitShortcut, isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { formatErrorDetails } from "../utils/error-details"
import { handleDocumentFindKey, DocumentMatchButtons } from "./DocumentFind"
import { TextField } from "./ui/TextField"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { SegmentedControl } from "./ui/SegmentedControl"
import { PDF_MIN_ZOOM, PDF_MAX_ZOOM } from "../utils/pdf-destination"
import { SearchField } from "./ui/SearchField"
import { Checkbox } from "./ui/Checkbox"
import { PdfThumbnails } from "./PdfThumbnails"
import { Virtualizer } from "virtua/solid"
import { PdfAction } from "./PdfPreview.action"
import { PdfOutlineItems } from "./PdfPreview.outline"
import type { createPdfPreview } from "./PdfPreview.controller"

export function PdfPreviewView(controller: ReturnType<typeof createPdfPreview>) {
  const {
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
    startScroll,
    bindViewport,
    viewportSize,
    renderPage,
    estimate,
    windowPages,
    restoreReading,
  } = controller
  return (
    <Show
      when={!source.error && !currentPage.error && !error()}
      fallback={
        <Feedback
          class="msg-artifact-render-error"
          tone="error"
          title={source.error ? t("file_editor.load_failed") : t("chat.artifacts.render_failed")}
          details={formatErrorDetails(error() ?? currentPage.error ?? source.error) || undefined}
        >
          {source.error ? t("file_editor.load_failed_hint") : t("chat.artifacts.render_failed_hint")}
        </Feedback>
      }
    >
      <div
        class={["msg-artifact-file__pdf-preview", props.class].filter(Boolean).join(" ")}
        data-finding={findOpen() && findQuery() ? true : undefined}
        onKeyDown={(event) =>
          handleDocumentFindKey(event, {
            input: controller.findInput,
            opened: findOpen(),
            query: findQuery(),
            open: openFind,
            close: closeFind,
            step: (previous) => find(findQuery(), true, previous),
          })
        }
      >
        <style>{`
          ::highlight(${highlightID}) { background-color: var(--pdf-find-match); color: transparent; }
          ::highlight(${selectedHighlightID}) { background-color: var(--pdf-find-current); color: transparent; }
        `}</style>
        <Show when={passwordChallenge()}>
          {(challenge) => (
            <div
              class="msg-artifact-file__pdf-unlock"
              role="group"
              tabIndex={-1}
              aria-label={t("artifact.file.password_title")}
              ref={bindPasswordControls}
            >
              <form
                onKeyDown={(event) => {
                  guardNativeFormEnter(event)
                }}
                onSubmit={submitPassword}
                aria-busy={challenge().pending || undefined}
              >
                <h3>{t("artifact.file.password_title")}</h3>
                <TextField.Root as="label" invalid={passwordEmpty() || challenge().incorrect}>
                  <TextField.Label>{t("artifact.file.password_label")}</TextField.Label>
                  <TextField.Input
                    ref={controller.passwordInput}
                    type="password"
                    autocomplete="off"
                    readOnly={challenge().pending}
                    onInput={() => setPasswordEmpty(false)}
                  />
                  <TextField.Description>
                    {t("artifact.file.password_hint", { name: props.filename || props.label })}
                  </TextField.Description>
                  <Show when={passwordEmpty() || challenge().incorrect}>
                    <TextField.ErrorMessage role="alert">
                      {t(passwordEmpty() ? "artifact.file.password_empty" : "artifact.file.password_incorrect")}
                    </TextField.ErrorMessage>
                  </Show>
                </TextField.Root>
                <Button
                  type="submit"
                  variant="solid"
                  size="sm"
                  tone="accent"
                  aria-disabled={challenge().pending || undefined}
                  aria-busy={challenge().pending || undefined}
                >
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
            <div
              class="msg-artifact-file__toolbar"
              ref={controller.navigationControls}
              role={props.onNavigationReady ? "group" : undefined}
              aria-label={props.onNavigationReady ? t("file_editor.pdf_navigation") : undefined}
              tabIndex={props.onNavigationReady ? -1 : undefined}
            >
              <div class="msg-artifact-file__page-controls">
                <PdfAction
                  icon="nav-back"
                  label={t("artifact.file.previous")}
                  aria-disabled={!canPreviousPage() || undefined}
                  tabIndex={canPreviousPage() ? undefined : -1}
                  onClick={() => {
                    if (canPreviousPage()) changePage(Math.max(1, page() - 1))
                  }}
                />
                <TextField.Root
                  class="msg-artifact-file__page-number"
                  size="sm"
                  invalid={pageDraft()?.invalid}
                  disabled={!pageCount()}
                >
                  <TextField.Input
                    type="text"
                    inputMode="numeric"
                    spellcheck={false}
                    autocomplete="off"
                    value={pageDraft()?.value ?? pageNumberFormat().format(page())}
                    aria-label={t("artifact.file.page_number", { total: totalPages() })}
                    aria-describedby={pageDraft()?.invalid ? pageErrorID : undefined}
                    disabled={!pageCount()}
                    onFocus={(event) => event.currentTarget.select()}
                    onInput={(event) => setPageDraft({ value: event.currentTarget.value, invalid: false })}
                    onBlur={() => setPageDraft(undefined)}
                    onKeyDown={(event) => {
                      if (isFormSubmitShortcut(event, false)) {
                        event.preventDefault()
                        event.stopPropagation()
                        submitPageDraft()
                        return
                      }
                      if (isPlainEscapeKey(event) && pageDraft()) {
                        event.preventDefault()
                        event.stopPropagation()
                        setPageDraft(undefined)
                      }
                    }}
                  />
                </TextField.Root>
                <span class="msg-artifact-file__page-total" aria-hidden="true">
                  / {totalPages()}
                </span>
                <PdfAction
                  icon="nav-forward"
                  label={t("artifact.file.next")}
                  aria-disabled={!canNextPage() || undefined}
                  tabIndex={canNextPage() ? undefined : -1}
                  onClick={() => {
                    if (canNextPage()) changePage(Math.min(pageCount(), page() + 1))
                  }}
                />
              </div>
              <div class="msg-artifact-file__page-controls">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  tone="neutral"
                  class="pdf-toolbar-toggle"
                  data-active={thumbnails() ? "true" : undefined}
                  data-ui="pdf-thumbnails-toggle"
                  disabled={!pageCount()}
                  aria-expanded={thumbnails()}
                  title={t("pdf.thumbnails")}
                  onClick={() => updateLayout(() => setThumbnails((v) => !v))}
                >
                  <Icon name="panel-left" size="compact" />
                  <span>{t("pdf.thumbnails")}</span>
                </Button>
                <Button
                  ref={controller.outlineTrigger}
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  class="pdf-toolbar-toggle"
                  data-active={outlineOpen() ? "true" : undefined}
                  disabled={!pageCount()}
                  aria-expanded={outlineOpen()}
                  aria-controls={outlineID}
                  onClick={() => setOutlineOpen(!outlineOpen())}
                >
                  <Icon name="config-expert-squad-details" size="compact" />
                  <span>{t("artifact.file.outline")}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  class="pdf-toolbar-toggle"
                  data-active={findOpen() ? "true" : undefined}
                  disabled={!pageCount()}
                  aria-expanded={findOpen()}
                  aria-keyshortcuts="Control+f Meta+f"
                  title={t("artifact.file.find")}
                  aria-label={t("artifact.file.find")}
                  onClick={openFind}
                >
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
                    {
                      value: "page",
                      label: t("artifact.file.fit_page"),
                      title: t("artifact.file.fit_page_keyboard_hint"),
                      disabled: !pageCount(),
                    },
                  ]}
                  onChange={(next) => {
                    if (next === "width") changeZoom(1)
                    else if (next === "page") changeZoom("page")
                  }}
                />
              </div>
              <div class="msg-artifact-file__zoom-controls">
                <PdfAction
                  icon="minimize"
                  label={t("artifact.file.zoom_out")}
                  aria-disabled={!canZoomOut() || undefined}
                  tabIndex={canZoomOut() ? undefined : -1}
                  onClick={() => {
                    if (canZoomOut()) changeZoom(Math.max(PDF_MIN_ZOOM, zoom() - 0.25))
                  }}
                />
                <span class="msg-artifact-file__zoom-level">{zoomLabel()}</span>
                <PdfAction
                  icon="plus"
                  label={t("artifact.file.zoom_in")}
                  aria-disabled={!canZoomIn() || undefined}
                  tabIndex={canZoomIn() ? undefined : -1}
                  onClick={() => {
                    if (canZoomIn()) changeZoom(Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, zoom() + 0.25)))
                  }}
                />
                <PdfAction
                  icon="rotate-right"
                  label={t("artifact.file.rotate_clockwise")}
                  disabled={!pageCount()}
                  onClick={rotatePage}
                />
              </div>
              <Show when={props.filename && !props.hideFilename}>
                <p class="msg-artifact-file__preview-filename">
                  {t("artifact.file.preview_filename", { filename: props.filename! })}
                </p>
              </Show>
            </div>
            <Show when={outlineOpen()}>
              <div
                ref={controller.outlineRegion}
                id={outlineID}
                class="msg-artifact-file__outline"
                role="navigation"
                tabIndex={-1}
                aria-label={t("artifact.file.outline_named", { name: props.label })}
                onKeyDown={(event) => {
                  if (event.defaultPrevented || !isPlainEscapeKey(event)) return
                  event.preventDefault()
                  event.stopPropagation()
                  setOutlineOpen(false)
                  if (controller.outlineTrigger?.isConnected) {
                    controller.outlineTrigger.focus({ preventScroll: true })
                  }
                }}
              >
                <Show
                  when={!outline.error}
                  fallback={
                    <Feedback
                      tone="error"
                      details={formatErrorDetails(outline.error)}
                      actions={
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          aria-disabled={outline.loading || undefined}
                          aria-busy={outline.loading || undefined}
                          onClick={(event) => {
                            if (outline.loading) return
                            const origin = event.currentTarget,
                              documentOwner = currentDocument()
                            void Promise.resolve(refetchOutline()).then(
                              () =>
                                queueMicrotask(() => {
                                  if (
                                    currentDocument() === documentOwner &&
                                    outlineOpen() &&
                                    controller.outlineRegion?.isConnected &&
                                    (document.activeElement === origin ||
                                      (!origin.isConnected && document.activeElement === document.body))
                                  )
                                    controller.outlineRegion.focus({ preventScroll: true })
                                }),
                              () => undefined,
                            )
                          }}
                        >
                          {t(outline.loading ? "common.retrying" : "common.retry")}
                        </Button>
                      }
                    >
                      {t("artifact.file.outline_failed")}
                    </Feedback>
                  }
                >
                  <Show when={outline.state === "ready"} fallback={<div role="status">{t("common.loading")}</div>}>
                    <Show when={outline()?.length} fallback={<p role="status">{t("artifact.file.outline_empty")}</p>}>
                      <PdfOutlineItems
                        items={outline()!}
                        onNavigate={(destination) => {
                          const loaded = currentDocument()
                          if (loaded) void linkServiceFor(loaded, "retain").goToDestination(destination)
                        }}
                      />
                    </Show>
                  </Show>
                </Show>
              </div>
            </Show>
          </div>
          <Show when={findOpen()}>
            <div class="msg-artifact-file__find" role="search" aria-label={t("artifact.file.find")}>
                <SearchField
                  size="sm"
                  clearable
                  spellcheck={false}
                  autocomplete="off"
                  autocapitalize="off"
                  class="msg-artifact-file__find-input"
                  inputRef={(el) => {
                    controller.findInput = el
                  }}
                  value={findQuery()}
                  ariaLabel={t("artifact.file.find_query")}
                  placeholder={t("artifact.file.find_query")}
                  ariaDescribedBy={findStatusID}
                  onValueChange={(value) => find(value)}
                  onClear={() => find("")}
                />
                <Checkbox
                  checked={findCaseSensitive()}
                  onChange={(value) => {
                    setFindCaseSensitive(value)
                    refreshFindOptions()
                  }}
                >
                  {t("artifact.file.find_match_case")}
                </Checkbox>
                <Checkbox
                  checked={findEntireWord()}
                  onChange={(value) => {
                    setFindEntireWord(value)
                    refreshFindOptions()
                  }}
                >
                  {t("artifact.file.find_entire_word")}
                </Checkbox>
                <Checkbox
                  checked={findMatchDiacritics()}
                  onChange={(value) => {
                    setFindMatchDiacritics(value)
                    refreshFindOptions()
                  }}
                >
                  {t("artifact.file.find_match_diacritics")}
                </Checkbox>
                <div class="msg-artifact-file__find-actions">
                  <span id={findStatusID} role="status" aria-live="polite">
                    {findStatus()}
                  </span>
                  <DocumentMatchButtons
                    disabled={!findQuery()}
                    step={(previous) => find(findQuery(), true, previous)}
                  />
                  <PdfAction icon="close" label={t("artifact.file.find_close")} onClick={closeFind} />
                </div>
              </div>
          </Show>
          <Show when={findError()}>
            <Feedback tone="error" details={formatErrorDetails(findError())}>
              {t("artifact.file.find_failed")}
            </Feedback>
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
          <Show when={props.selection && noText()}>
            <div class="document-tools document-scan-status" role="status">
              {t("document.no_text")}
            </div>
          </Show>
          <span class="msg-artifact-file__page-status" role="status" aria-live="polite">
            {paintedText() ? "" : t("common.loading")}
          </span>
          <div class="pdf-reading-layout">
            <Show when={thumbnails() && currentDocument()} keyed>
              {(loaded) => (
                <PdfThumbnails
                  document={loaded}
                  pages={pages()}
                  current={page()}
                  select={changePage}
                  pool={pool}
                  rotation={rotation()}
                />
              )}
            </Show>
            <div
              class="msg-artifact-pdf"
              data-mode={mode()}
              style={{ "--pdf-inline-page-height": continuous() ? undefined : inlinePageHeight() }}
              role={pageCount() ? "region" : undefined}
              tabIndex={pageCount() ? 0 : undefined}
              aria-label={
                pageCount()
                  ? t("artifact.file.reading_region", {
                      name: props.label,
                      page: pageNumberFormat().format(page()),
                      total: totalPages(),
                    })
                  : undefined
              }
              aria-description={zoomIntent() === "page" ? t("artifact.file.fit_page_keyboard_hint") : undefined}
              aria-keyshortcuts={zoomIntent() === "page" ? "PageUp PageDown" : undefined}
              aria-busy={!paintedText() || undefined}
              onKeyDown={(event) => {
                if (event.defaultPrevented || isImeKeyboardEvent(event)) return
                if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", " ", "Tab", "PageUp", "PageDown"].includes(event.key)) {
                  startScroll()
                }
                if (
                  zoomIntent() !== "page" ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  (event.key !== "PageUp" && event.key !== "PageDown")
                )
                  return
                if (
                  event.target !== event.currentTarget &&
                  !(event.target instanceof Node && paintedText()?.host.contains(event.target))
                )
                  return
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
              onScroll={scrollReading.schedule}
              onWheel={startScroll}
              onTouchStart={startScroll}
              onPointerDown={startScroll}
              ref={bindViewport}
            >
              <Show when={viewportSize().width > 0 && currentDocument()} keyed>
                {(loaded) => (
                  <Show
                    when={continuous()}
                    fallback={
                      <Show when={page()} keyed>
                        {(number) => renderPage(loaded, number)}
                      </Show>
                    }
                  >
                    <Virtualizer
                      data={pages()}
                      itemSize={estimate()}
                      bufferSize={estimate()}
                      keepMounted={Array.from(windowPages(), (n) => n - 1)}
                      ref={(handle) => {
                        controller.list = handle
                        if (handle) restoreReading.schedule()
                      }}
                    >
                      {(number) => <div class="pdf-page-slot">{renderPage(loaded, number)}</div>}
                    </Virtualizer>
                  </Show>
                )}
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  )
}
