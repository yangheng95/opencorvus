import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js"
import { apiJson, captureApiAuthority } from "../services/api"
import {
  activeFileTab,
  fileTabDraftText,
  isFileTabDirty,
  openFileEditor,
  openFileTabs,
  recentFileTabIDs,
} from "../services/file-workbench"
import { normalizeProjectFilePath } from "../utils/server-path"
import { createQuickOpenFileSearch, type QuickOpenProjectScope } from "../services/quick-open-search"
import { activeDirectory } from "../services/workspace"
import { useDisclosure } from "../solid/disclosure"
import { useHotkey } from "../solid/hotkey"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { extractDocumentSymbols, filterDocumentSymbols, type DocumentSymbol } from "../utils/document-symbols"
import { fileIconName } from "../utils/file-icon"
import { localeTag, t } from "../utils/i18n"
import { isImeKeyboardEvent, isPlainEscapeKey, resolveClearableSearchEscape } from "../utils/keyboard"
import { projectDirectoryKey, projectLedgerDisplayName } from "../utils/project-directory"
import {
  parseQuickOpenQuery,
  rankQuickOpenCandidates,
  splitHighlightSegments,
  type QuickOpenCandidate,
} from "../utils/quick-open-query"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"

const QUICK_OPEN_FILE_LIMIT = 80
const QUICK_OPEN_DEBOUNCE_MS = 90
const QUICK_OPEN_LISTBOX_ID = "quickOpenListbox"
const quickOpenOptionID = (index: number) => `quickOpenOption-${index}`

export function openQuickOpenDialog(returnFocusTarget?: HTMLElement | null): void {
  window.dispatchEvent(
    new CustomEvent("oc:open-quick-open", {
      detail: returnFocusTarget ? { returnFocusTarget } : undefined,
    }),
  )
}

export function QuickOpenDialog() {
  const disclosure = useDisclosure()
  const [rawQuery, setRawQuery] = createSignal("")
  const [selectedIndex, setSelectedIndex] = createSignal(0)
  let disposed = false
  let inputRef: HTMLInputElement | undefined
  let listRef: HTMLDivElement | undefined
  let priorFocus: HTMLElement | null = null
  onCleanup(() => {
    disposed = true
    priorFocus = null
  })

  const parsedQuery = createMemo(() => parseQuickOpenQuery(rawQuery()))
  const directory = createMemo(() => activeDirectory().trim())
  const scopeID = createUniqueId()
  const activeWorkspaceLabel = createMemo(() => {
    const dir = directory()
    if (!dir) return ""
    return projectLedgerDisplayName({
      directory: dir,
      unknownName: dir,
      implicitProjectName: dir,
    })
  })

  const { projectScope, workspacePaths, loading, errorDetails, retry } = createQuickOpenFileSearch({
    directory,
    authority: captureApiAuthority,
    open: disclosure.open,
    parsedQuery,
    debounceMs: QUICK_OPEN_DEBOUNCE_MS,
    onScopeReset: (scope) => {
      setSelectedIndex(0)
      if (!scope.open) setRawQuery("")
    },
    fetchPaths: ({ term, directory: dir, authority, signal }) => {
      const params = new URLSearchParams({
        query: term,
        type: "file",
        dirs: "false",
        limit: String(QUICK_OPEN_FILE_LIMIT),
        directory: dir,
      })
      return apiJson<string[]>(`find/file?${params.toString()}`, { authority, signal })
    },
  })
  const openTabsForProject = createMemo(() => {
    const dirKey = projectDirectoryKey(directory())
    if (!dirKey) return []
    return openFileTabs()
      .filter(
        (tab) =>
          !tab.target.attachment &&
          !tab.target.sourceAbsolutePath &&
          projectDirectoryKey(tab.target.directory) === dirKey,
      )
      .map((tab) => ({
        tabID: tab.id,
        path: tab.target.path,
        dirty: isFileTabDirty(tab.id),
      }))
  })

  const activeTextFile = createMemo(() => {
    const current = activeFileTab()
    const dirKey = projectDirectoryKey(directory())
    if (
      !current ||
      current.target.attachment ||
      !dirKey ||
      projectDirectoryKey(current.target.directory) !== dirKey
    ) {
      return null
    }
    const draft = fileTabDraftText(current.id)
    if (draft === undefined) return null
    return {
      tabID: current.id,
      path: current.target.path,
      directory: current.target.directory,
      fileName: current.target.path.replace(/\\/g, "/").split("/").at(-1) || current.target.path,
      draft,
      lineCount: Math.max(1, draft.split(/\r\n|\r|\n/).length),
    }
  })

  const symbolCandidates = createMemo<DocumentSymbol[]>(() => {
    const parsed = parsedQuery()
    if (parsed.mode !== "symbol") return []
    const current = activeTextFile()
    if (!current || !current.draft) return []
    const all = extractDocumentSymbols(current.draft, current.path)
    return filterDocumentSymbols(all, parsed.symbolQuery ?? "")
  })

  const candidates = createMemo(() => {
    const scope = projectScope()
    if (parsedQuery().mode !== "file") return []
    return rankQuickOpenCandidates({
      query: parsedQuery().pathQuery,
      projectDirectory: scope.directory,
      openTabs: openTabsForProject(),
      workspacePaths: workspacePaths(),
      recentTabIDs: recentFileTabIDs(),
      limit: QUICK_OPEN_FILE_LIMIT,
    }).map(candidate => ({ ...candidate, scope }))
  })

  const visibleItemCount = createMemo(() => {
    const mode = parsedQuery().mode
    if (mode === "symbol") return symbolCandidates().length
    if (mode === "line") return activeTextFile() && parsedQuery().line ? 1 : 0
    return candidates().length
  })
  const activeOptionID = createMemo(() =>
    visibleItemCount() > 0 ? quickOpenOptionID(Math.min(selectedIndex(), visibleItemCount() - 1)) : undefined,
  )

  createEffect(() => {
    const count = visibleItemCount()
    setSelectedIndex((current) => (count === 0 ? 0 : Math.max(0, Math.min(current, count - 1))))
  })

  let openingTarget = false
  let editorFocusFrame: number | undefined

  function cancelEditorFocusHandoff() {
    if (editorFocusFrame !== undefined) {
      cancelAnimationFrame(editorFocusFrame)
      editorFocusFrame = undefined
    }
  }

  function isVisibleFocusable(element: HTMLElement): boolean {
    if (!element.isConnected || element.getClientRects().length === 0) return false
    if (element.hasAttribute("disabled") || element.hasAttribute("inert")) return false
    if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    const style = getComputedStyle(element)
    return style.display !== "none" && style.visibility !== "hidden"
  }

  function findFileTabID(dir: string, filePath: string): string | undefined {
    const dirKey = projectDirectoryKey(dir)
    const normalizedPath = normalizeProjectFilePath(filePath, dir)
    const match = openFileTabs().find(
      (tab) =>
        !tab.target.attachment &&
        projectDirectoryKey(tab.target.directory) === dirKey &&
        normalizeProjectFilePath(tab.target.path, dir) === normalizedPath,
    )
    return match?.id ?? activeFileTab()?.id
  }

  function focusTargetFileEditor(targetTabID: string | undefined, requireTextEditor: boolean): boolean {
    const exactView = targetTabID
      ? document.getElementById(`centerWorkbenchFile-${targetTabID}`)
      : null
    const view =
      exactView instanceof HTMLElement && exactView.dataset.active === "true"
        ? exactView
        : !targetTabID
          ? document.querySelector<HTMLElement>('.center-workbench-view[data-workbench-view="file"][data-active="true"]')
          : null
    if (!view || !isVisibleFocusable(view)) return false
    const editorCandidates = view.querySelectorAll<HTMLElement>('.cm-content[contenteditable="true"], textarea:not([disabled])')
    for (const candidate of editorCandidates) {
      if (!isVisibleFocusable(candidate)) continue
      candidate.focus({ preventScroll: true })
      if (document.activeElement === candidate || candidate.contains(document.activeElement)) {
        return true
      }
    }
    if (requireTextEditor) return false
    // Wait while the file content is still loading rather than focusing header controls prematurely.
    if (view.querySelector('[data-loading="true"], .file-editor-loading, [aria-busy="true"]')) return false
    if (view.querySelector('.file-editor-body > .file-editor-empty:not(:has(button, svg, [data-ui]))')) return false
    const fallbackSelectors = [
      '[tabindex="0"]',
      'iframe:not([inert])',
      'summary, button:not([disabled]), input:not([disabled]):not([type="hidden"])',
    ]
    for (const selector of fallbackSelectors) {
      for (const candidate of view.querySelectorAll<HTMLElement>(selector)) {
        if (!isVisibleFocusable(candidate)) continue
        candidate.focus({ preventScroll: true })
        if (document.activeElement === candidate || candidate.contains(document.activeElement)) {
          return true
        }
      }
    }
    if (!view.hasAttribute("tabindex")) view.setAttribute("tabindex", "-1")
    view.focus({ preventScroll: true })
    return document.activeElement === view || view.contains(document.activeElement)
  }

  function moveSelection(delta: number, options?: { wrap?: boolean; focusOption?: boolean }) {
    const count = visibleItemCount()
    if (count === 0) return
    const next = options?.wrap
      ? (selectedIndex() + delta + count) % count
      : Math.max(0, Math.min(count - 1, selectedIndex() + delta))
    setSelectedIndex(next)
    scrollActiveIntoView(next)
    if (options?.focusOption) {
      const option = document.getElementById(quickOpenOptionID(next))
      if (option instanceof HTMLElement && option.isConnected) {
        option.focus({ preventScroll: true })
      }
    }
  }

  function scheduleEditorFocusHandoff(
    savedPrior: HTMLElement | null,
    openPromise: Promise<boolean>,
    options: { resolveTabID: () => string | undefined; requireTextEditor?: boolean },
  ) {
    cancelEditorFocusHandoff()
    void openPromise.then((opened) => {
      if (disposed) return
      if (!opened) {
        if (savedPrior?.isConnected && savedPrior.getClientRects().length > 0 && document.activeElement === document.body) {
          savedPrior.focus({ preventScroll: true })
        }
        return
      }
      const requireTextEditor = Boolean(options.requireTextEditor)
      const deadline = performance.now() + 5000
      const attempt = () => {
        editorFocusFrame = undefined
        if (disposed || disclosure.open()) return
        const current = document.activeElement
        if (current && current !== document.body && current !== savedPrior && !current.closest("#quickOpenDialog")) {
          return
        }
        if (focusTargetFileEditor(options.resolveTabID(), requireTextEditor)) return
        if (performance.now() < deadline) {
          editorFocusFrame = requestAnimationFrame(attempt)
        }
      }
      editorFocusFrame = requestAnimationFrame(attempt)
    })
  }

  onCleanup(cancelEditorFocusHandoff)

  function open(returnFocusTarget?: HTMLElement | null) {
    if (!directory() || disclosure.open() || hasBlockingModalLayer()) return
    cancelEditorFocusHandoff()
    openingTarget = false
    priorFocus =
      returnFocusTarget?.isConnected
        ? returnFocusTarget
        : ((document.activeElement as HTMLElement | null) ?? null)
    disclosure.openIt()
  }

  function close() {
    disclosure.close()
  }

  function selectCandidate(candidate: (QuickOpenCandidate & { scope: QuickOpenProjectScope }) | undefined, openInSplit = false) {
    if (!candidate || candidate.scope !== projectScope() || !candidate.scope.directory) return
    const dir = candidate.scope.directory
    const { line, column } = parsedQuery()
    const savedPrior = priorFocus
    openingTarget = true
    close()
    scheduleEditorFocusHandoff(
      savedPrior,
      openFileEditor(
        candidate.path,
        { directory: dir },
        line ? { startLine: line, endLine: line, ...(column ? { startColumn: column } : {}) } : undefined,
        openInSplit ? { split: true } : undefined,
      ),
      {
        resolveTabID: () => findFileTabID(dir, candidate.path),
        requireTextEditor: Boolean(line),
      },
    )
  }

  function jumpInActiveFile(line: number, column?: number) {
    const current = activeTextFile()
    if (!current) return
    const savedPrior = priorFocus
    openingTarget = true
    close()
    scheduleEditorFocusHandoff(
      savedPrior,
      openFileEditor(
        current.path,
        { directory: current.directory },
        { startLine: line, endLine: line, ...(column ? { startColumn: column } : {}) },
      ),
      {
        resolveTabID: () => current.tabID,
        requireTextEditor: true,
      },
    )
  }

  function selectActiveIndex(openInSplit = false) {
    const parsed = parsedQuery()
    if (parsed.mode === "line" && parsed.line) {
      jumpInActiveFile(parsed.line, parsed.column)
      return
    }
    if (parsed.mode === "symbol") {
      const sym = symbolCandidates()[selectedIndex()]
      if (sym) jumpInActiveFile(sym.line)
      return
    }
    selectCandidate(candidates()[selectedIndex()], openInSplit)
  }

  function scrollActiveIntoView(index: number) {
    queueMicrotask(() => {
      if (disposed || !disclosure.open() || selectedIndex() !== index || !listRef?.isConnected) return
      const row = listRef.querySelector<HTMLElement>(`[data-quick-open-index="${index}"]`)
      row?.scrollIntoView({ block: "nearest" })
    })
  }

  onMount(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ returnFocusTarget?: HTMLElement | null } | undefined>).detail
      open(detail?.returnFocusTarget)
    }
    window.addEventListener("oc:open-quick-open", onEvent)
    onCleanup(() => window.removeEventListener("oc:open-quick-open", onEvent))
  })

  useHotkey({
    key: "p",
    cmdOrCtrl: true,
    alt: false,
    shift: false,
    target: "window",
    capture: true,
    when: () => Boolean(directory()) && (disclosure.open() || !hasBlockingModalLayer()),
    run: (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (disclosure.open()) close()
      else open()
    },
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
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (inputRef?.isConnected) inputRef.focus()
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        const target = priorFocus
        const skipRestore = openingTarget
        priorFocus = null
        openingTarget = false
        if (skipRestore) return
        if (target?.isConnected && target.getClientRects().length > 0) {
          target.focus({ preventScroll: true })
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
            inputRef = el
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
            setRawQuery(value)
            setSelectedIndex(0)
          }}
          onKeyDown={(event) => {
            if (event.defaultPrevented || isImeKeyboardEvent(event)) return
            const count = visibleItemCount()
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
                : t("quick_open.jump_line", { line: line().toLocaleString(localeTag()) })}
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
                onClick={() => {
                  if (!loading()) retry()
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
            listRef = el
          }}
          class="quick-open-list"
          role="listbox"
          aria-label={t("quick_open.title")}
          onKeyDown={(event) => {
            if (event.defaultPrevented || isImeKeyboardEvent(event)) return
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
                              class="quick-open-item__split-btn"
                              data-ui="quick-open-open-split"
                              title={t("right_dock.split.open_to_side_hint")}
                              aria-label={`${t("right_dock.split.open_to_side")}: ${item.fileName}`}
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
                            <span class="quick-open-symbol__kind">{sym.detail || sym.kind}</span>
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
                  when={parsedQuery().line}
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
          <span>{t("quick_open.hint")}</span>
        </footer>
      </div>
    </Dialog>
  )
}
