import { pageNumber } from "./interactive-artifact/preview-lifetime"
import { createEffect, onCleanup, Show } from "solid-js"
import { DocxOutline } from "./DocxOutline"
import { formatErrorDetails } from "../utils/error-details"
import { formatDocumentFindCount } from "../utils/document-find"
import { localeTag, t } from "../utils/i18n"
import { isFormSubmitShortcut, isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { SpreadsheetCellBar } from "./SpreadsheetCellBar"
import { SlideOverview } from "./SlideOverview"
import { DocumentMatchButtons, handleDocumentFindKey } from "./DocumentFind"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon, type IconName } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { TextField } from "./ui/TextField"
import { createOfficePreview } from "./OfficePreview.controller"

import "./OfficePreview.css"

function action(icon: IconName, label: string, press: () => void, disabled = () => false) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      tone="neutral"
      title={label}
      aria-label={label}
      aria-disabled={disabled() || undefined}
      onClick={() => {
        if (!disabled()) press()
      }}
    >
      <Icon name={icon} />
    </Button>
  )
}

export function OfficePreview(
  props: Parameters<typeof createOfficePreview>[0] & {
    onStageReady?: (element: HTMLDivElement | undefined) => void
  },
) {
  const state = createOfficePreview(props)
  const {
    fit, notes, presentation, word, outline, setOutline, layout, linkError, setLinkError, overview,
    setOverview, cell, deck, retry, ready, error, partial, pageErrorID, pageDraft, setPageDraft, index, total,
    activeHeadingIndex, setOutlineHeadings, selectOutlineHeading,
    finding, compactFind, query, setQuery, result, findFailed, percent, move, zoom, openSearch, closeSearch, nextMatch,
  } = state
  const overviewVisible = () => overview() && !compactFind()
  const findStatus = () => {
    if (findFailed()) return t("artifact.file.find_failed")
    if (!query().trim()) return ""
    const match = result()
    if (!match) return t("artifact.file.find_pending")
    return match.total ? formatDocumentFindCount(match.current, match.total) : t("artifact.file.find_empty")
  }
  createEffect(() => {
    props.onStageReady?.(ready() && !error() ? state.host : undefined)
  })
  onCleanup(() => props.onStageReady?.(undefined))

  return (
    <section
      ref={state.root}
      class="office-preview"
      data-format={props.source.format}
      data-finding={finding() ? "true" : undefined}
      data-compact-find={compactFind() ? "true" : undefined}
      aria-label={props.name}
      onKeyDown={(event) => {
        if (!ready() || error() || event.defaultPrevented || isImeKeyboardEvent(event)) return
        if (
          handleDocumentFindKey(event, {
            input: state.search,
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
                  ref={state.outlineButton}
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
                  data-active={overviewVisible() ? "true" : undefined}
                  aria-expanded={overviewVisible()}
                  aria-label={t("artifact.presentation.overview")}
                  title={t("artifact.presentation.overview")}
                  onClick={() => {
                    if (compactFind()) {
                      closeSearch()
                      setOverview(true)
                      return
                    }
                    setOverview(!overview())
                  }}
                >
                  <Icon name="presentation" size="compact" />
                </Button>
              </Show>
              {action(
                "nav-back",
                t(deck() ? "artifact.presentation.previous" : "artifact.file.previous"),
                () => move(index() - 1),
                () => index() === 0,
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
                () => index() + 1 >= total(),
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
                state.search = el
              }}
              value={query()}
              placeholder={t("artifact.file.find")}
              ariaLabel={t("artifact.file.find")}
              onValueChange={setQuery}
              onClear={() => setQuery("")}
            />
            <span class="office-preview__find-status" role="status">
              {findStatus()}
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
              activeHeadingIndex={activeHeadingIndex()}
              onHeadingsChange={setOutlineHeadings}
              onSelectHeading={selectOutlineHeading}
              onClose={() => {
                setOutline(false)
                state.outlineButton?.focus({ preventScroll: true })
              }}
            />
          )}
        </Show>
        <Show when={partial()}>
          <Feedback tone="warning">{t("file_editor.partial_document")}</Feedback>
        </Show>
      </Show>
      <div class="office-preview__stage" ref={state.host} tabindex="0" hidden={!!error()} />
      <Show when={ready() && !error() && overviewVisible() && total() > 1 && presentation()} keyed>
        {(model) => <SlideOverview model={model} current={index()} total={total()} onSelect={move} />}
      </Show>
      <Show when={ready() && !error() && notes()}>
        <div class="office-preview__notes">
          <strong>{t("artifact.presentation.notes")}</strong>
          <p>{notes()}</p>
        </div>
      </Show>
      <Show when={ready() && !error() && word()?.comments.length && word()} keyed>
        {(document) => (
          <div class="office-preview__notes">
            <div class="office-preview__group">
              <strong>{state.commentLabel(state.commentIndex(), document.comments.length)}</strong>
              {action(
                "nav-back", t("docx.comment_previous"),
                () => void state.locateComment(state.commentIndex() - 1),
                () => state.commentIndex() === 0,
              )}
              {action(
                "nav-forward", t("docx.comment_next"),
                () => void state.locateComment(state.commentIndex() + 1),
                () => state.commentIndex() + 1 >= document.comments.length,
              )}
              <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={() => void state.locateComment(state.commentIndex())}>
                {t("docx.comment_locate")}
              </Button>
            </div>
            <p aria-live="polite">
              <Show when={state.comment()?.author}>{(author) => <strong>{author()} · </strong>}</Show>
              {state.comment()?.text}
            </p>
          </div>
        )}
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
