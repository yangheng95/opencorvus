import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { ApiAuthorityChangedError, apiJson, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { formatErrorDetails } from "../services/diagnostics"
import {
  activeFileTab,
  fileTabDraftText,
  isFileTabDirty,
  openFileEditor,
  openFileTabs,
  recentFileTabIDs,
} from "../services/file-workbench"
import { activeDirectory } from "../services/workspace"
import { useDisclosure } from "../solid/disclosure"
import { useHotkey } from "../solid/hotkey"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { extractDocumentSymbols, filterDocumentSymbols, type DocumentSymbol } from "../utils/document-symbols"
import { fileIconName } from "../utils/file-icon"
import { t } from "../utils/i18n"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  parseQuickOpenQuery,
  rankQuickOpenCandidates,
  splitHighlightSegments,
  type QuickOpenCandidate,
} from "../utils/quick-open-query"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"

const QUICK_OPEN_FILE_LIMIT = 80
const QUICK_OPEN_DEBOUNCE_MS = 90

export function openQuickOpenDialog(): void {
  window.dispatchEvent(new CustomEvent("oc:open-quick-open"))
}

export function QuickOpenDialog() {
  const disclosure = useDisclosure()
  const [rawQuery, setRawQuery] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [errorDetails, setErrorDetails] = createSignal("")
  const [selectedIndex, setSelectedIndex] = createSignal(0)
  let inputRef: HTMLInputElement | undefined
  let listRef: HTMLDivElement | undefined
  let priorFocus: HTMLElement | null = null
  let activeController: AbortController | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let searchSequence = 0

  const parsedQuery = createMemo(() => parseQuickOpenQuery(rawQuery()))
  const directory = createMemo(() => activeDirectory().trim())

  const owner = createMemo(() => ({
    directory: directory(), authority: captureApiAuthority(), query: rawQuery(), open: disclosure.open(),
  }))
  type Owner = ReturnType<typeof owner>
  const [accepted, setAccepted] = createSignal<{ owner: Owner; paths: string[] }>()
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
    const scope = owner()
    const result = accepted()
    if (parsedQuery().mode !== "file") return []
    return rankQuickOpenCandidates({
      query: parsedQuery().pathQuery,
      openTabs: openTabsForProject(),
      workspacePaths: result?.owner === scope ? result.paths : [],
      recentTabIDs: recentFileTabIDs(),
      limit: QUICK_OPEN_FILE_LIMIT,
    }).map(candidate => ({ ...candidate, owner: scope }))
  })

  const visibleItemCount = createMemo(() => {
    const mode = parsedQuery().mode
    if (mode === "symbol") return symbolCandidates().length
    if (mode === "line") return activeTextFile() && parsedQuery().line ? 1 : 0
    return candidates().length
  })

  createEffect(() => {
    const count = visibleItemCount()
    setSelectedIndex((current) => (count === 0 ? 0 : Math.max(0, Math.min(current, count - 1))))
  })

  function cancelPending() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    activeController?.abort()
    activeController = undefined
  }

  async function fetchFiles(term: string, scope: Owner) {
    const { directory: dir, authority } = scope
    if (!dir || !disclosure.open()) return
    cancelPending()
    const seq = ++searchSequence
    const controller = new AbortController()
    activeController = controller
    setLoading(true)
    setErrorDetails("")
    try {
      const params = new URLSearchParams({
        query: term,
        type: "file",
        dirs: "false",
        limit: String(QUICK_OPEN_FILE_LIMIT),
        directory: dir,
      })
      const result = (await apiJson(`find/file?${params.toString()}`, {
        authority,
        signal: controller.signal,
      })) as string[]
      if (seq !== searchSequence || !isApiAuthorityCurrent(authority) || controller.signal.aborted) return
      if (scope === owner()) setAccepted({ owner: scope, paths: result })
    } catch (error) {
      if (
        seq !== searchSequence ||
        controller.signal.aborted ||
        error instanceof ApiAuthorityChangedError ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return
      }
      setErrorDetails(formatErrorDetails(error))
      setAccepted(undefined)
    } finally {
      if (seq === searchSequence) {
        setLoading(false)
        if (activeController === controller) activeController = undefined
      }
    }
  }

  createEffect(
    on(
      owner,
      (scope) => {
        const { open, directory: dir } = scope
        const { mode, pathQuery: term } = parsedQuery()
        cancelPending()
        searchSequence++
        setLoading(false)
        setErrorDetails("")
        setSelectedIndex(0)
        setAccepted(undefined)
        if (!open) {
          setRawQuery("")
          return
        }
        if (!dir || mode !== "file") return
        if (!term) {
          void fetchFiles("", scope)
          return
        }
        debounceTimer = setTimeout(() => {
          debounceTimer = undefined
          void fetchFiles(term, scope)
        }, QUICK_OPEN_DEBOUNCE_MS)
      },
    ),
  )

  onCleanup(() => cancelPending())

  function open() {
    if (!directory() || disclosure.open() || hasBlockingModalLayer()) return
    priorFocus = (document.activeElement as HTMLElement | null) ?? null
    disclosure.openIt()
  }

  function close() {
    disclosure.close()
  }

  function selectCandidate(candidate: (QuickOpenCandidate & { owner: Owner }) | undefined, openInSplit = false) {
    if (!candidate || candidate.owner !== owner() || !candidate.owner.directory) return
    const dir = candidate.owner.directory
    const { line, column } = parsedQuery()
    close()
    void openFileEditor(
      candidate.path,
      { directory: dir },
      line ? { startLine: line, endLine: line, ...(column ? { startColumn: column } : {}) } : undefined,
      openInSplit ? { split: true } : undefined,
    )
  }

  function jumpInActiveFile(line: number, column?: number) {
    const current = activeTextFile()
    if (!current) return
    close()
    void openFileEditor(
      current.path,
      { directory: current.directory },
      { startLine: line, endLine: line, ...(column ? { startColumn: column } : {}) },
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
      const row = listRef?.querySelector<HTMLElement>(`[data-quick-open-index="${index}"]`)
      row?.scrollIntoView({ block: "nearest" })
    })
  }

  onMount(() => {
    const onEvent = () => open()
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
        inputRef?.focus()
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        const target = priorFocus
        priorFocus = null
        if (target?.isConnected && target.getClientRects().length > 0) {
          target.focus({ preventScroll: true })
        }
      }}
    >
      <div class="quick-open-body" data-ui="quick-open-dialog">
        <SearchField
          class="quick-open-input"
          clearable
          size="md"
          inputRef={(el) => {
            inputRef = el
          }}
          inputDataUI="quick-open-input"
          value={rawQuery()}
          placeholder={t("quick_open.placeholder")}
          onValueChange={(value) => {
            setRawQuery(value)
            setSelectedIndex(0)
          }}
          onKeyDown={(event) => {
            const count = visibleItemCount()
            if (event.key === "Escape") {
              event.preventDefault()
              event.stopPropagation()
              close()
              return
            }
            if (event.key === "ArrowDown") {
              event.preventDefault()
              if (count === 0) return
              const next = (selectedIndex() + 1) % count
              setSelectedIndex(next)
              scrollActiveIntoView(next)
              return
            }
            if (event.key === "ArrowUp") {
              event.preventDefault()
              if (count === 0) return
              const next = (selectedIndex() - 1 + count) % count
              setSelectedIndex(next)
              scrollActiveIntoView(next)
              return
            }
            if (event.key === "Enter") {
              event.preventDefault()
              selectActiveIndex(event.altKey)
            }
          }}
        />
        <Show when={parsedQuery().line}>
          {(line) => (
            <div class="quick-open-line-hint">
              {parsedQuery().column
                ? t("quick_open.jump_line_col", { line: line(), column: parsedQuery().column })
                : t("quick_open.jump_line", { line: line() })}
            </div>
          )}
        </Show>
        <Show when={errorDetails()}>
          <Feedback tone="error" details={errorDetails()}>
            {t("quick_open.load_failed")}
          </Feedback>
        </Show>
        <div
          ref={(el) => {
            listRef = el
          }}
          class="quick-open-list"
          role="listbox"
          aria-label={t("quick_open.title")}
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
                      <div class="quick-open-empty" role="status">
                        {loading() ? t("common.loading") : t("quick_open.empty")}
                      </div>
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
                              type="button"
                              role="option"
                              aria-selected={isSelected()}
                              class="quick-open-item"
                              data-ui="quick-open-item"
                              data-quick-open-index={index()}
                              data-selected={isSelected() ? "true" : undefined}
                              title={item.path}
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
                            type="button"
                            role="option"
                            aria-selected={isSelected()}
                            class="quick-open-item"
                            data-ui="quick-open-symbol-item"
                            data-quick-open-index={index()}
                            data-selected={isSelected() ? "true" : undefined}
                            onMouseEnter={() => setSelectedIndex(index())}
                            onClick={() => jumpInActiveFile(sym.line)}
                          >
                            <span class="quick-open-symbol__kind">{sym.detail || sym.kind}</span>
                            <span class="quick-open-item__name">{sym.name}</span>
                            <span class="quick-open-item__badge">L{sym.line}</span>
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
              when={activeTextFile() && parsedQuery().line}
              fallback={
                <div class="quick-open-empty" role="status">
                  {t("quick_open.no_active_file")}
                </div>
              }
            >
              <button
                type="button"
                role="option"
                aria-selected="true"
                class="quick-open-item"
                data-ui="quick-open-line-item"
                data-quick-open-index={0}
                data-selected="true"
                onClick={() => jumpInActiveFile(parsedQuery().line!, parsedQuery().column)}
              >
                <Icon name="locate-current" size="compact" />
                <span class="quick-open-item__name">
                  {t("quick_open.jump_active_file", {
                    file: activeTextFile()!.fileName,
                    line: parsedQuery().line!,
                  })}
                </span>
                <span class="quick-open-item__dir">{activeTextFile()!.path}</span>
              </button>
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
