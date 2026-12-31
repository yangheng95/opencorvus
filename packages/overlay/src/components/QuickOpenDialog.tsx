import { createMemo, For, Show } from "solid-js"
import { fileIconName } from "../utils/file-icon"
import { localeTag, t } from "../utils/i18n"
import { isImeKeyboardEvent, isPlainEscapeKey, resolveClearableSearchEscape } from "../utils/keyboard"
import { splitHighlightSegments } from "../utils/quick-open-query"
import { localizedSymbolKindLabel } from "../utils/symbol-kind"
import { Button } from "./ui/Button"
import { clearPendingModalOpener, Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { createQuickOpenController } from "./quick-open-controller"

export function openQuickOpenDialog(returnFocusTarget?: HTMLElement | null): void {
  window.dispatchEvent(
    new CustomEvent("oc:open-quick-open", {
      detail: returnFocusTarget ? { returnFocusTarget } : undefined,
    }),
  )
}

export function QuickOpenDialog() {
  const controller = createQuickOpenController()
  const {
    disclosure, rawQuery, setRawQuery, selectedIndex, setSelectedIndex, parsedQuery, directory, scopeID,
    activeWorkspaceLabel, loading, errorDetails, retry, activeTextFile, targetLine, symbolCandidates,
    candidates, activeOptionID, moveSelection, close, selectCandidate, jumpInActiveFile,
    selectActiveIndex, QUICK_OPEN_LISTBOX_ID, quickOpenOptionID,
  } = controller
  const footerHint = createMemo(() => {
    const hint = t("quick_open.hint")
    if (parsedQuery().mode === "file") return hint
    return hint
      .split(" · ")
      .filter((segment) => !segment.includes("Alt+Enter"))
      .join(" · ")
  })
  return (
    <Dialog
      id="quickOpenDialog"
      open={disclosure.open()}
      title={t("quick_open.title")}
      titleAs="h2"
      class="quick-open-dialog"
      overlayClass="cmdk-backdrop"
      formClass="cmdk-panel quick-open-panel"
      headerClass="cmdk-header"
      onClose={close}
      initialFocusTarget={() => controller.inputRef}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (controller.inputRef?.isConnected) controller.inputRef.focus()
      }}
      returnFocusTarget={() => {
        const target = controller.priorFocus
        const skipRestore = controller.openingTarget
        controller.priorFocus = null
        controller.openingTarget = false
        if (skipRestore) {
          clearPendingModalOpener(target)
          return null
        }
        return target
      }}
      onCloseAutoFocus={(event) => {
        if (disclosure.open()) {
          event.preventDefault()
          return
        }
        if (controller.openingTarget) {
          event.preventDefault()
          clearPendingModalOpener(controller.priorFocus)
          controller.priorFocus = null
          controller.openingTarget = false
        }
      }}
    >
      <div class="quick-open-body" data-ui="quick-open-dialog">
        <Show when={activeWorkspaceLabel()}>
          {(label) => (
            <div class="quick-open-line-hint" id={scopeID} data-ui="quick-open-workspace-scope" title={directory()}>
              {label()}
            </div>
          )}
        </Show>
        <SearchField
          class="quick-open-input"
          clearable
          clearDataUI="quick-open-clear"
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
          size="md"
          inputRef={(el) => {
            controller.inputRef = el
          }}
          inputDataUI="quick-open-input"
          inputRole="combobox"
          ariaExpanded={disclosure.open()}
          ariaControls={QUICK_OPEN_LISTBOX_ID}
          ariaDescribedBy={activeWorkspaceLabel() ? scopeID : undefined}
          ariaActiveDescendant={activeOptionID()}
          ariaAutocomplete="list"
          value={rawQuery()}
          placeholder={t("quick_open.placeholder")}
          onValueChange={(value) => {
            controller.updateQuery(value)
          }}
          onKeyDown={(event) => {
            if (event.defaultPrevented || isImeKeyboardEvent(event)) return
            if (isPlainEscapeKey(event)) {
              if (resolveClearableSearchEscape(rawQuery()) === "clear") return
              event.preventDefault()
              event.stopPropagation()
              close()
              return
            }
            const plainNav = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
            if (plainNav && event.key === "ArrowDown") {
              event.preventDefault()
              moveSelection(1, { wrap: true })
              return
            }
            if (plainNav && event.key === "ArrowUp") {
              event.preventDefault()
              moveSelection(-1, { wrap: true })
              return
            }
            if (plainNav && (event.key === "PageDown" || event.key === "PageUp")) {
              event.preventDefault()
              moveSelection(event.key === "PageDown" ? 8 : -8)
              return
            }
            if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
              event.preventDefault()
              selectActiveIndex(event.altKey)
            }
          }}
        />
        <Show when={parsedQuery().mode === "file" ? parsedQuery().line : undefined}>
          {(line) => (
            <div class="quick-open-line-hint" data-ui="quick-open-line-hint">
              {parsedQuery().column
                ? t("quick_open.jump_line_col", {
                    line: line().toLocaleString(localeTag()),
                    column: parsedQuery().column!.toLocaleString(localeTag()),
                  })
                : t("quick_open.jump_line", {
                    line: parsedQuery().endLine
                      ? new Intl.NumberFormat(localeTag()).formatRange(line(), parsedQuery().endLine!)
                      : line().toLocaleString(localeTag()),
                  })}
            </div>
          )}
        </Show>
        <Show when={errorDetails()}>
          <Feedback
            tone="error"
            details={errorDetails()}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="quick-open-retry"
                aria-disabled={loading() || undefined}
                aria-busy={loading() || undefined}
                onClick={(event) => {
                  if (loading()) return
                  if (document.activeElement === event.currentTarget) {
                    controller.inputRef?.focus({ preventScroll: true })
                  }
                  retry()
                }}
              >
                {t(loading() ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {t("quick_open.load_failed")}
          </Feedback>
        </Show>
        <div
          id={QUICK_OPEN_LISTBOX_ID}
          ref={(el) => {
            controller.listRef = el
          }}
          class="quick-open-list"
          role="listbox"
          aria-label={t("quick_open.title")}
          onKeyDown={(event) => {
            if (event.defaultPrevented || isImeKeyboardEvent(event)) return
            if (
              event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              event.key === "Enter" &&
              parsedQuery().mode === "file"
            ) {
              const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-ui="quick-open-item"]') : null
              if (target) {
                event.preventDefault()
                event.stopPropagation()
                const rawIndex = Number(target.dataset.quickOpenIndex)
                const candidate = Number.isInteger(rawIndex) ? candidates()[rawIndex] : undefined
                if (candidate) selectCandidate(candidate, true)
                else selectActiveIndex(true)
                return
              }
            }
            const plainNav = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
            if (!plainNav) return
            if (event.key === "ArrowDown") {
              event.preventDefault()
              moveSelection(1, { wrap: true, focusOption: true })
            } else if (event.key === "ArrowUp") {
              event.preventDefault()
              moveSelection(-1, { wrap: true, focusOption: true })
            } else if (event.key === "PageDown" || event.key === "PageUp") {
              event.preventDefault()
              moveSelection(event.key === "PageDown" ? 8 : -8, { focusOption: true })
            }
          }}
        >
          <Show
            when={parsedQuery().mode === "line"}
            fallback={
              <Show
                when={parsedQuery().mode === "symbol"}
                fallback={
                  <Show
                    when={candidates().length > 0}
                    fallback={
                      <Show when={!errorDetails()}>
                        <div class="quick-open-empty" role="status">
                          {loading() ? t("common.loading") : t("quick_open.empty")}
                        </div>
                      </Show>
                    }
                  >
                    <For each={candidates()}>
                      {(item, index) => {
                        const isSelected = () => index() === selectedIndex()
                        const nameSegments = createMemo(() =>
                          splitHighlightSegments(item.fileName, item.fileNameMatchIndexes),
                        )
                        const dirSegments = createMemo(() =>
                          splitHighlightSegments(item.directory, item.directoryMatchIndexes),
                        )
                        return (
                          <div
                            class="quick-open-item-row"
                            data-selected={isSelected() ? "true" : undefined}
                            onMouseEnter={() => setSelectedIndex(index())}
                          >
                            <button
                              id={quickOpenOptionID(index())}
                              type="button"
                              role="option"
                              aria-selected={isSelected()}
                              tabIndex={isSelected() ? 0 : -1}
                              class="quick-open-item"
                              data-ui="quick-open-item"
                              data-quick-open-index={index()}
                              data-selected={isSelected() ? "true" : undefined}
                              title={item.path}
                              onFocus={() => setSelectedIndex(index())}
                              onClick={(event) => selectCandidate(item, event.altKey)}
                            >
                              <Icon name={fileIconName(item.path)} size="compact" />
                              <span class="quick-open-item__name">
                                <For each={nameSegments()}>
                                  {(seg) =>
                                    seg.matched ? (
                                      <mark class="quick-open-match">{seg.text}</mark>
                                    ) : (
                                      seg.text
                                    )
                                  }
                                </For>
                              </span>
                              <Show when={item.directory}>
                                <span class="quick-open-item__dir">
                                  <For each={dirSegments()}>
                                    {(seg) =>
                                      seg.matched ? (
                                        <mark class="quick-open-match">{seg.text}</mark>
                                      ) : (
                                        seg.text
                                      )
                                    }
                                  </For>
                                </span>
                              </Show>
                              <Show when={item.isOpen}>
                                <span class="quick-open-item__badge" data-dirty={item.isDirty ? "true" : undefined}>
                                  {t(item.isDirty ? "quick_open.unsaved" : "quick_open.open_tab")}
                                </span>
                              </Show>
                            </button>
                            <button
                              type="button"
                              tabIndex={isSelected() ? 0 : -1}
                              class="quick-open-item__split-btn"
                              data-ui="quick-open-open-split"
                              title={t("right_dock.split.open_to_side_hint")}
                              aria-label={`${t("right_dock.split.open_to_side")}: ${item.path}`}
                              onFocus={() => setSelectedIndex(index())}
                              onClick={(event) => {
                                event.stopPropagation()
                                selectCandidate(item, true)
                              }}
                            >
                              <Icon name="panel-right" size="compact" />
                            </button>
                          </div>
                        )
                      }}
                    </For>
                  </Show>
                }
              >
                <Show
                  when={activeTextFile()}
                  fallback={
                    <div class="quick-open-empty" role="status">
                      {t("quick_open.no_active_file")}
                    </div>
                  }
                >
                  <Show
                    when={symbolCandidates().length > 0}
                    fallback={
                      <div class="quick-open-empty" role="status">
                        {t("quick_open.no_symbols")}
                      </div>
                    }
                  >
                    <For each={symbolCandidates()}>
                      {(sym, index) => {
                        const isSelected = () => index() === selectedIndex()
                        return (
                          <button
                            id={quickOpenOptionID(index())}
                            type="button"
                            role="option"
                            aria-selected={isSelected()}
                            class="quick-open-item"
                            data-ui="quick-open-symbol-item"
                            data-quick-open-index={index()}
                            data-selected={isSelected() ? "true" : undefined}
                            onMouseEnter={() => setSelectedIndex(index())}
                            onFocus={() => setSelectedIndex(index())}
                            onClick={() => jumpInActiveFile(sym.line)}
                          >
                            <span class="quick-open-symbol__kind">{localizedSymbolKindLabel(sym.kind, sym.detail)}</span>
                            <span class="quick-open-item__name">{sym.name}</span>
                            <span class="quick-open-item__badge">L{sym.line.toLocaleString(localeTag())}</span>
                          </button>
                        )
                      }}
                    </For>
                  </Show>
                </Show>
              </Show>
            }
          >
            <Show
              when={activeTextFile()}
              fallback={
                <div class="quick-open-empty" role="status">
                  {t("quick_open.no_active_file")}
                </div>
              }
            >
              {(file) => (
                <Show
                  when={targetLine()}
                  fallback={
                    <div class="quick-open-empty" data-ui="quick-open-line-prompt" role="status">
                      {t("quick_open.enter_line_number", {
                        file: file().fileName,
                        max: file().lineCount.toLocaleString(localeTag()),
                      })}
                    </div>
                  }
                >
                  {(line) => (
                    <button
                      id={quickOpenOptionID(0)}
                      type="button"
                      role="option"
                      aria-selected="true"
                      class="quick-open-item"
                      data-ui="quick-open-line-item"
                      data-quick-open-index={0}
                      data-selected="true"
                      onClick={() => jumpInActiveFile(line(), parsedQuery().column)}
                    >
                      <Icon name="locate-current" size="compact" />
                      <span class="quick-open-item__name">
                        {parsedQuery().column
                          ? t("quick_open.jump_active_file_col", {
                              file: file().fileName,
                              line: line().toLocaleString(localeTag()),
                              column: parsedQuery().column!.toLocaleString(localeTag()),
                            })
                          : t("quick_open.jump_active_file", {
                              file: file().fileName,
                              line: line().toLocaleString(localeTag()),
                            })}
                      </span>
                      <span class="quick-open-item__dir">{file().path}</span>
                    </button>
                  )}
                </Show>
              )}
            </Show>
          </Show>
        </div>
        <footer class="quick-open-footer">
          <span>{footerHint()}</span>
        </footer>
      </div>
    </Dialog>
  )
}
