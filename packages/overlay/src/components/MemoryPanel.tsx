import { Feedback } from "./ui/Feedback"
// ── MemoryPanel Component ──
// Project semantic knowledge: search, inline original content, and deletion.
// The protected Project MEMORY.MD is read separately by MemoryContextPanel.

import { createEffect, createMemo, onCleanup, Index, Show } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { ApiError, apiJson } from "../services/api"
import { createMemoryReads, type MemoryFile, type MemoryReadScope } from "./MemoryPanel.reads"
import { nativeMessage } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { Button } from "./ui/Button"
import { ArmedConfirmButton } from "./ui/ArmedConfirmButton"
import { Badge } from "./ui/Badge"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { Icon } from "./ui/Icon"
import { SettingsEmpty } from "./settings/layout"

// ── Helpers ──

function knowledgeScopeLabel(scope: string): string {
  if (scope === "project") return t("memory.scope.project")
  return scope || ""
}

function knowledgeSourceLabel(source: MemoryFile["source"]): string {
  switch (source) {
    case "agent": return t("memory.source.agent")
    case "compaction": return t("memory.source.compaction")
    case "reflection": return t("memory.source.reflection")
    case "user": return t("memory.source.user")
    default: return source
  }
}

function isProtectedProjectMemoryError(error: unknown): boolean {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object") return false
  const record = error.body as { name?: unknown; data?: { code?: unknown } }
  return record.name === "ProtectedProjectMemoryError" || record.data?.code === "protected_project_memory"
}

function memoryDialogErrorMessage(error: unknown): string {
  if (isProtectedProjectMemoryError(error)) return t("memory.project_document")
  return formatErrorSummary(error)
}

async function showMemoryMessage(
  owner: string,
  message: string,
  options: { title?: string; kind?: string } = {},
  isCurrent: () => boolean,
): Promise<void> {
  if (!isCurrent()) return
  try {
    await nativeMessage(message, options)
  } catch (error) {
    if (!isCurrent()) return
    reportError({
      id: `memory-panel:${owner}`,
      title: t("common.error"),
      message: memoryDialogErrorMessage(error),
      details: formatErrorDetails(error),
    })
  }
}

function formatDate(ts: number | undefined): string {
  if (!ts) return ""
  return new Date(ts).toLocaleDateString(localeTag())
}

function formatDateTime(ts: number): string {
  if (!ts) return ""
  return new Date(ts).toLocaleString(localeTag())
}

function revealMemoryStart(anchor: HTMLElement, target: Element) {
  const viewport = anchor.closest<HTMLElement>(".config-content")
  if (!viewport || !viewport.contains(target) || !viewport.clientHeight) return
  const top = viewport.getBoundingClientRect().top + viewport.clientTop
  const bottom = top + viewport.clientHeight
  const trigger = anchor.getBoundingClientRect()
  if (trigger.bottom <= top || trigger.top >= bottom) return

  // Reveal just the first line, keeping the trigger and any preceding status or metadata in view.
  const rect = target.getBoundingClientRect()
  const style = getComputedStyle(target)
  const line = parseFloat(style.lineHeight) || rect.height
  const firstLine = rect.top + target.clientTop + parseFloat(style.paddingTop) + line
  const delta = Math.ceil(Math.min(rect.bottom, firstLine) - bottom)
  if (delta > 0) viewport.scrollTop += delta
}

// ── MemoryPanel ──

export interface MemoryPanelProps extends MemoryReadScope {
  compact?: boolean
}

export function MemoryPanel(props: MemoryPanelProps) {
  let listElement: HTMLDivElement | undefined
  let searchInput: HTMLInputElement | undefined
  let deleteFocusFrame = 0
  let revealFrame = 0
  let searchSubmission = 0
  let disposed = false

  const cancelDeleteFocusFrame = () => {
    if (deleteFocusFrame) {
      window.cancelAnimationFrame(deleteFocusFrame)
      deleteFocusFrame = 0
    }
  }

  onCleanup(() => {
    disposed = true
    cancelDeleteFocusFrame()
    window.cancelAnimationFrame(revealFrame)
  })

  const {
    files, searchQuery, setSearchQuery, submittedQuery, loading, failure, expandedFileId, detailStates,
    filesSource, filesSourceActive, currentDirectory, captureSource, sourceMatches, deleteKey, memoryPath,
    deletingKeys, setDeletingKeys, loadMemory, doSearch, handleSearchClear, loadMemoryDetail, toggleMemoryDetail,
    discardDetail,
  } = createMemoryReads(props, {
    cancelDeleteFocusFrame,
    restoreListFocus() {
      const destination = listElement?.querySelector<HTMLButtonElement>('[data-ui="memory-row-main"]') ?? searchInput
      destination?.focus({ preventScroll: true })
    },
  })

  const submitSearch = async () => {
    const submission = ++searchSubmission
    const source = captureSource()
    const query = searchQuery().trim()
    await doSearch(query)
    if (disposed || !query || submission !== searchSubmission || !sourceMatches(source) || loading()) return
    window.cancelAnimationFrame(revealFrame)
    revealFrame = window.requestAnimationFrame(() => {
      if (submission !== searchSubmission || !sourceMatches(source) || loading() ||
          submittedQuery() !== query || searchQuery().trim() !== query || !searchInput || !listElement) return
      const active = searchInput.ownerDocument.activeElement
      if (active && active !== searchInput.ownerDocument.body && !searchInput.closest(".knowledge-toolbar")?.contains(active)) return
      const result = listElement.querySelector(".knowledge-item-title") ?? listElement.firstElementChild
      if (result) revealMemoryStart(searchInput, result)
    })
  }

  const refreshAfterDelete = (source: ReturnType<typeof captureSource>) => {
    ++searchSubmission
    const query = submittedQuery().trim()
    return query ? doSearch(query) : loadMemory(source)
  }

  const handleDeleteInline = async (fileId: string, source = filesSource()) => {
    if (!source || !sourceMatches(source)) return
    const operationKey = deleteKey(fileId, source)
    if (!operationKey || deletingKeys().has(operationKey)) return
    const hadRowFocus = Boolean(
      document.activeElement && (listElement?.contains(document.activeElement) || document.activeElement === document.body),
    )
    setDeletingKeys((current) => new Set([...current, operationKey]))
    try {
      await apiJson(memoryPath(`panel/knowledge/memory/${encodeURIComponent(fileId)}`, source.directory), {
        authority: source.authority,
        method: "DELETE",
      })
      if (!sourceMatches(source)) return
      await refreshAfterDelete(source)
      if (!sourceMatches(source)) return
      discardDetail(fileId)
      if (hadRowFocus) {
        cancelDeleteFocusFrame()
        deleteFocusFrame = window.requestAnimationFrame(() => {
          deleteFocusFrame = 0
          if (disposed || !sourceMatches(source)) return
          const active = document.activeElement
          if (active && active !== document.body && !listElement?.contains(active)) return
          const destination = listElement?.querySelector<HTMLButtonElement>('[data-ui="memory-row-main"]') ?? searchInput
          if (destination?.isConnected && !destination.disabled) {
            destination.focus({ preventScroll: true })
          }
        })
      }
    } catch (err) {
      if (!sourceMatches(source)) return
      const protectedMemory = isProtectedProjectMemoryError(err)
      const msg = memoryDialogErrorMessage(err)
      console.error("[MemoryPanel] inline delete failed", err)
      if (protectedMemory) {
        await refreshAfterDelete(source).catch(() => undefined)
        if (!sourceMatches(source)) return
        discardDetail(fileId)
      }
      await showMemoryMessage(
        "delete-failed",
        t("memory.delete_failed", { error: msg }),
        {
          title: t("memory.delete_failed_title"),
        },
        () => sourceMatches(source),
      )
      cancelDeleteFocusFrame()
      deleteFocusFrame = window.requestAnimationFrame(() => {
        deleteFocusFrame = 0
        if (disposed || !sourceMatches(source)) return
        const target =
          listElement?.querySelector<HTMLButtonElement>(
            `[data-action="delete-memory"][data-id="${CSS.escape(fileId)}"]`,
          ) ??
          listElement?.querySelector<HTMLButtonElement>('[data-ui="memory-row-main"]:enabled') ??
          searchInput
        if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true })
      })
    } finally {
      if (!sourceMatches(source)) return
      setDeletingKeys((current) => {
        const next = new Set(current)
        next.delete(operationKey)
        return next
      })
    }
  }

  const canBrowseNotes = () => filesSourceActive() && !loading() && files().length > 0
  const canEnterNotes = () => canBrowseNotes() && searchQuery().trim() === submittedQuery()
  const searchKeyboardHintID = "memory-search-keyboard-hint"
  const noteNavigation = createSearchResultNavigation(() => {
    if (!canBrowseNotes() || !listElement) return []
    return Array.from(listElement.querySelectorAll<HTMLButtonElement>('[data-ui="memory-row-main"]:enabled'))
  }, {
    returnToSearch: () => searchInput,
    pageViewport: (action) => action.closest<HTMLElement>(".config-content") ?? listElement,
    pageRow: (action) => action.closest<HTMLElement>(".knowledge-item-row"),
  })

  const listFailure = createMemo(() => {
    const current = failure()
    return current?.operation === "list" ? current : undefined
  })

  const emptyHint = createMemo(() => {
    if (loading()) return t("common.loading")
    const currentFailure = failure()
    const query = submittedQuery()
    if (currentFailure?.operation === "search") return t("memory.search_failed_title", { query })
    if (currentFailure) return t("memory.notes_list_load_failed")
    if (query) return t("memory.no_results", { query })
    if (!currentDirectory()) return t("memory.none_unselected")
    return t("memory.none")
  })

  const ordinaryEmptyState = () => {
    const empty = () => (props.compact ? <div class="empty-hint">{emptyHint()}</div> : <SettingsEmpty>{emptyHint()}</SettingsEmpty>)
    if (loading()) return empty()
    const currentFailure = failure()
    if (currentFailure) {
      return (
        <Feedback tone="error" data-ui="memory-panel-error" details={formatErrorDetails(currentFailure.cause)}>
          {emptyHint()}
        </Feedback>
      )
    }
    return empty()
  }

  const emptyState = () => (
    <Show when={listFailure()} fallback={ordinaryEmptyState()}>
      {(current) => (
        <Feedback
          tone="error"
          data-ui="memory-panel-error"
          details={formatErrorDetails(current().cause)}
          actions={(
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="memory-panel-retry"
              aria-disabled={loading() || undefined}
              aria-busy={loading() || undefined}
              onClick={(event) => {
                if (!loading()) void loadMemory(captureSource(), event.currentTarget)
              }}
            >
              <Icon name="refresh" />{t(loading() ? "common.loading" : "common.retry")}
            </Button>
          )}
        >
          {t("memory.notes_list_load_failed")}
        </Feedback>
      )}
    </Show>
  )

  return (
    <div class="memory-panel" data-compact={props.compact ? "true" : "false"}>
      {/* Search toolbar */}
      <div class="knowledge-toolbar">
        <SearchField
          clearable
          class="memory-search"
          inputID="memorySearch"
          size={props.compact ? "sm" : "md"}
          value={searchQuery()}
          inputRef={(element) => { searchInput = element }}
          placeholder={t("memory.search_placeholder")}
          disabled={!currentDirectory()}
          readOnly={loading()}
          ariaDescribedBy={canEnterNotes() ? searchKeyboardHintID : undefined}
          ariaKeyShortcuts={canEnterNotes() ? "ArrowUp ArrowDown" : undefined}
          resultFocusTarget={(edge) => canEnterNotes() ? noteNavigation.resultFocusTarget(edge) : undefined}
          onValueChange={setSearchQuery}
          onClear={handleSearchClear}
          clearDataUI="memory-search-clear"
          onSubmit={() => void submitSearch()}
          submitDataUI="memory-search-submit"
        />
      </div>

      {/* List */}
      <div id="memoryList" class="knowledge-list" ref={listElement}>
        <Show when={files().length > 0} fallback={emptyState()}>
          <Show when={submittedQuery() || canBrowseNotes()}>
            <p class="knowledge-results-query" role={submittedQuery() ? "status" : undefined}>
              <Show when={submittedQuery()}>
                {(query) => (
                  <>
                    {t("memory.results_for", { query: query() })}
                    <Show when={canBrowseNotes()}>{" · "}</Show>
                  </>
                )}
              </Show>
              <Show when={canEnterNotes()}>
                <span id={searchKeyboardHintID}>{t("memory.search_keyboard_hint")}</span>{" · "}
              </Show>
              <Show when={canBrowseNotes()}>{t("memory.search_result_keyboard_hint")}</Show>
            </p>
          </Show>
          <Index each={files()}>
            {(f) => {
              const meta = () => {
                const item = f()
                const time = formatDate(item.timeUpdated)
                const scoreHint = item.score != null
                  ? ` · ${t("memory.score", { value: new Intl.NumberFormat(localeTag(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(item.score) })}`
                  : ""
                return `${knowledgeSourceLabel(item.source)}${scoreHint}${time ? ` · ${time}` : ""}`
              }
              const detailState = createMemo(() => detailStates()[f().id])
              const detail = () => {
                const state = detailState()
                return state?.status === "ready" ? state.detail : undefined
              }
              const detailFailure = () => {
                const state = detailState()
                return state?.status === "error" || state?.status === "retrying" ? state : undefined
              }
              const expanded = () => expandedFileId() === f().id
              const detailElementId = () => `memory-detail-${f().id.replace(/[^A-Za-z0-9_-]/g, "-")}`
              let expansionTrigger: HTMLButtonElement | undefined
              let detailContainer: HTMLDivElement | undefined
              let originalContent: HTMLPreElement | undefined

              createEffect(() => {
                if (!expanded()) return
                const status = detailState()?.status
                if (!expansionTrigger || (status !== "ready" && status !== "error")) return
                const trigger = expansionTrigger
                expansionTrigger = undefined
                window.cancelAnimationFrame(revealFrame)
                revealFrame = window.requestAnimationFrame(() => {
                  if (!expanded() || !filesSourceActive() || !detailContainer?.isConnected ||
                      trigger.ownerDocument.activeElement !== trigger) return
                  const content = status === "ready" ? originalContent : detailContainer.firstElementChild
                  if (content) revealMemoryStart(trigger, content)
                })
              })

              return (
                <div
                  class="knowledge-item"
                  data-mode={submittedQuery() ? "search" : "list"}
                  data-id={f().id}
                  data-expanded={expanded() ? "true" : "false"}
                >
                  <div class="knowledge-item-row">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      class="knowledge-item-main"
                      data-chrome="row-action"
                      data-ui="memory-row-main"
                      aria-expanded={expanded()}
                      aria-controls={expanded() ? detailElementId() : undefined}
                      aria-keyshortcuts={canBrowseNotes() ? "ArrowUp ArrowDown PageUp PageDown Escape" : undefined}
                      disabled={!filesSourceActive()}
                      onKeyDown={noteNavigation.handleResultKeyDown}
                      onClick={(event) => {
                        expansionTrigger = expanded() ? undefined : event.currentTarget
                        toggleMemoryDetail(f().id)
                      }}
                    >
                      <span class="knowledge-item-title">{f().title}</span>
                      <span class="knowledge-item-meta-row">
                        <span class="knowledge-item-meta">{meta()}</span>
                        <Badge class="knowledge-scope" tone="neutral" size="sm" data-scope={f().scope}>
                          {knowledgeScopeLabel(f().scope)}
                        </Badge>
                      </span>
                      <Show when={f().excerpt}>
                        <span class="knowledge-item-meta knowledge-item-excerpt">{f().excerpt}</span>
                      </Show>
                    </Button>
                    <ArmedConfirmButton
                      type="button"
                      variant="outline"
                      size="icon"
                      tone="danger"
                      data-chrome="icon-action"
                      data-action="delete-memory"
                      data-id={f().id}
                      label={t("memory.delete_button_title", { title: f().title })}
                      armedDescription={t("memory.delete_confirm", { title: f().title })}
                      disabled={!filesSourceActive() || deletingKeys().has(deleteKey(f().id))}
                      onConfirm={() => void handleDeleteInline(f().id)}
                      confirmChildren={<Icon name="check" size="compact" />}
                    >
                      <Icon name="delete" />
                    </ArmedConfirmButton>
                  </div>
                  <Show when={expanded()}>
                    <div id={detailElementId()} class="memory-inline-detail" ref={detailContainer}>
                      <Show when={detailState()?.status === "loading"}>
                        <div class="loading-hint">{t("common.loading")}</div>
                      </Show>
                      <Show when={detailFailure()}>
                        {(failure) => (
                          <Feedback
                            tone="error"
                            data-ui="memory-detail-error"
                            details={formatErrorDetails(failure().cause)}
                            actions={(
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                tone="neutral"
                                aria-disabled={failure().status === "retrying" || undefined}
                                aria-busy={failure().status === "retrying" || undefined}
                                onClick={(event) => void loadMemoryDetail(f().id, {
                                  trigger: event.currentTarget,
                                  focusContent: () => {
                                    if (originalContent?.isConnected) originalContent.focus()
                                  },
                                })}
                              >
                                <Icon name="refresh" />
                                {t(failure().status === "retrying" ? "common.loading" : "common.retry")}
                              </Button>
                            )}
                          >
                            {t("memory.original_load_failed")}
                          </Feedback>
                        )}
                      </Show>
                      <Show when={detail()}>
                        {(d) => (
                          <>
                            <div class="memory-detail-meta">
                              <span>{t("memory.source", { value: knowledgeSourceLabel(d().source) })}</span>
                              <span>{t("memory.created", { value: formatDateTime(d().timeCreated) })}</span>
                              <span>{t("memory.updated", { value: formatDateTime(d().timeUpdated) })}</span>
                            </div>
                            <pre
                              class="memory-detail-content"
                              role="region"
                              aria-label={t("memory.original_content_label", { title: d().title })}
                              tabIndex={0}
                              ref={(element) => { originalContent = element }}
                              onKeyDown={(event) => {
                                if (
                                  event.key === "Escape" &&
                                  !event.altKey &&
                                  !event.ctrlKey &&
                                  !event.metaKey &&
                                  !event.shiftKey
                                ) {
                                  event.preventDefault()
                                  event.stopPropagation()
                                  if (searchInput?.isConnected && !searchInput.disabled) {
                                    searchInput.focus({ preventScroll: true })
                                  }
                                }
                              }}
                            >
                              {d().content || t("memory.empty_value")}
                            </pre>
                          </>
                        )}
                      </Show>
                    </div>
                  </Show>
                </div>
              )
            }}
          </Index>
        </Show>
      </div>
    </div>
  )
}
