import { Feedback } from "./ui/Feedback"
// ── MemoryPanel Component ──
// Project semantic knowledge: search, inline original content, and deletion.
// The protected Project MEMORY.MD is read separately by MemoryContextPanel.

import { batch, createSignal, createMemo, createEffect, onCleanup, untrack, For, Show } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import type { PanelKnowledgeMemoryGetResponse, PanelKnowledgeMemoryListResponse, PanelKnowledgeMemorySearchResponse } from "@opencorvus-ai/sdk"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { nativeMessage } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { syncActiveDirectoryApiContext } from "../services/workspace"
import { Button } from "./ui/Button"
import { ArmedConfirmButton } from "./ui/ArmedConfirmButton"
import { Badge } from "./ui/Badge"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { Icon } from "./ui/Icon"
import { SettingsEmpty } from "./settings/layout"

// ── Types ──

type MemoryFile = Pick<PanelKnowledgeMemoryListResponse[number], "id" | "title" | "scope" | "source"> & {
  score?: number
  excerpt?: string
  timeUpdated?: number
}

interface MemoryDetail {
  title: string
  scope: string
  source: string
  timeCreated: number
  timeUpdated: number
  content: string
}

type MemoryDetailState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
  | { status: "ready"; detail: MemoryDetail }

interface MemoryFilesSource {
  directory: string
  authority: ApiAuthority
  generation: number
}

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

function memoryDialogErrorMessage(error: unknown): string {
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

// ── MemoryPanel ──

export interface MemoryPanelProps {
  directory?: string | (() => string | undefined)
  active?: boolean
  compact?: boolean
}

export function MemoryPanel(props: MemoryPanelProps) {
  const [files, setFiles] = createSignal<MemoryFile[]>([])
  const [searchQuery, setSearchQuery] = createSignal("")
  const [submittedQuery, setSubmittedQuery] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<{ operation: "list" | "search"; cause: unknown }>()
  const [expandedFileId, setExpandedFileId] = createSignal<string | null>(null)
  const [detailStates, setDetailStates] = createSignal<Record<string, MemoryDetailState>>({})
  const [filesSource, setFilesSource] = createSignal<MemoryFilesSource | null>(null)
  const [deletingKeys, setDeletingKeys] = createSignal<ReadonlySet<string>>(new Set())
  const isActive = () => props.active ?? true
  const currentDirectory = () => {
    if (props.directory !== undefined) {
      const value = typeof props.directory === "function" ? props.directory() : props.directory
      const directory = String(value || "").trim()
      return directory
    }
    return syncActiveDirectoryApiContext().trim()
  }
  let memoryLoadOwner: symbol | null = null
  let listController: AbortController | undefined
  const detailControllers = new Map<string, AbortController>()
  let sourceGeneration = 0
  let listElement: HTMLDivElement | undefined
  let searchInput: HTMLInputElement | undefined
  let deleteFocusFrame = 0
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
  })

  const abortListRequest = () => {
    listController?.abort()
    listController = undefined
  }

  const abortDetailRequests = () => {
    for (const controller of detailControllers.values()) controller.abort()
    detailControllers.clear()
  }

  function captureSource(): MemoryFilesSource {
    return {
      directory: currentDirectory(),
      authority: captureApiAuthority(),
      generation: sourceGeneration,
    }
  }

  function sourceMatches(source: MemoryFilesSource): boolean {
    return (
      isActive() &&
      source.generation === sourceGeneration &&
      isApiAuthorityCurrent(source.authority) &&
      currentDirectory() === source.directory
    )
  }

  function deleteKey(fileID: string, source = filesSource()): string {
    return source
      ? `${source.authority.revision}\u0000${source.generation}\u0000${source.directory}\u0000${fileID}`
      : ""
  }

  function memoryPath(path: string, directory: string): string {
    const query = new URLSearchParams()
    if (directory) query.set("directory", directory)
    const suffix = query.toString()
    return suffix ? `${path}?${suffix}` : path
  }

  // ── Data loading ──

  const retireVisibleFiles = () => {
    abortDetailRequests()
    setFiles([])
    setFilesSource(null)
    setExpandedFileId(null)
    setDetailStates({})
  }

  const loadMemory = async (source = captureSource(), retryTrigger?: HTMLButtonElement) => {
    if (!sourceMatches(source)) return
    const { directory, authority } = source
    abortListRequest()
    const token = Symbol("memory-load")
    memoryLoadOwner = token
    if (!directory) {
      batch(() => {
        retireVisibleFiles()
        setSubmittedQuery("")
        setFailure(undefined)
        setLoading(false)
      })
      return
    }
    const controller = new AbortController()
    listController = controller
    const ownsLoad = () => memoryLoadOwner === token && !controller.signal.aborted && sourceMatches(source)
    batch(() => {
      if (!retryTrigger) setFailure(undefined)
      setLoading(true)
    })
    let restoreFocus = false
    try {
      const data = await apiJson<PanelKnowledgeMemoryListResponse>(memoryPath("panel/knowledge/memory", directory), {
        authority,
        signal: controller.signal,
      })
      if (!ownsLoad()) return
      restoreFocus = !!retryTrigger && retryTrigger.ownerDocument.activeElement === retryTrigger
      batch(() => {
        setFiles(Array.isArray(data) ? data : [])
        setFilesSource(source)
        setSubmittedQuery("")
        setExpandedFileId(null)
        setDetailStates({})
        setFailure(undefined)
      })
    } catch (err) {
      if (ownsLoad()) {
        batch(() => {
          retireVisibleFiles()
          setSubmittedQuery("")
          setFailure({ operation: "list", cause: err })
        })
      }
    } finally {
      if (listController === controller) listController = undefined
      if (ownsLoad()) {
        memoryLoadOwner = null
        setLoading(false)
        if (restoreFocus) {
          const destination = listElement?.querySelector<HTMLButtonElement>('[data-ui="memory-row-main"]') ?? searchInput
          destination?.focus({ preventScroll: true })
        }
      }
    }
  }

  const returnToList = (source = captureSource()) => {
    if (!sourceMatches(source)) return
    return batch(() => {
      if (submittedQuery()) {
        retireVisibleFiles()
        setSubmittedQuery("")
      }
      return loadMemory(source)
    })
  }

  const doSearch = async (q: string) => {
    const source = captureSource()
    if (!sourceMatches(source)) return
    const query = q.trim()
    if (!query) {
      return returnToList(source)
    }
    const directory = currentDirectory()
    if (!directory) {
      return loadMemory(source)
    }
    abortListRequest()
    const controller = new AbortController()
    listController = controller
    const token = Symbol("memory-search")
    memoryLoadOwner = token
    const ownsSearch = () =>
      memoryLoadOwner === token && !controller.signal.aborted && sourceMatches(source) && submittedQuery() === query
    batch(() => {
      retireVisibleFiles()
      setSubmittedQuery(query)
      setFailure(undefined)
      setLoading(true)
    })
    try {
      const results = await apiJson<PanelKnowledgeMemorySearchResponse>(memoryPath("panel/knowledge/memory/search", directory), {
        authority: source.authority,
        signal: controller.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          limit: 20,
          resultUnit: "file",
        }),
      })
      if (!ownsSearch()) return
      batch(() => {
        setFiles(results.map((result) => ({
          id: result.fileId,
          title: result.fileTitle,
          scope: result.scope,
          source: result.source,
          score: result.score,
          excerpt: result.excerpt,
        })))
        setFilesSource(source)
      })
    } catch (err) {
      if (!ownsSearch()) return
      setFailure({ operation: "search", cause: err })
      console.error("[MemoryPanel] search failed", err)
    } finally {
      if (listController === controller) listController = undefined
      if (memoryLoadOwner === token && sourceMatches(source)) {
        memoryLoadOwner = null
        setLoading(false)
      }
    }
  }

  const handleSearchClear = () => {
    if (submittedQuery()) void returnToList()
  }

  const handleDeleteInline = async (fileId: string, source = filesSource()) => {
    if (!source || !sourceMatches(source)) return
    const operationKey = deleteKey(fileId, source)
    if (!operationKey || deletingKeys().has(operationKey)) return
    setDeletingKeys((current) => new Set([...current, operationKey]))
    try {
      await apiJson(memoryPath(`panel/knowledge/memory/${encodeURIComponent(fileId)}`, source.directory), {
        authority: source.authority,
        method: "DELETE",
      })
      if (!sourceMatches(source)) return
      const activeQuery = submittedQuery().trim()
      if (activeQuery) {
        await doSearch(activeQuery)
      } else {
        await loadMemory(source)
      }
      if (!sourceMatches(source)) return
      setDetailStates((current) => {
        const next = { ...current }
        delete next[fileId]
        return next
      })
    } catch (err) {
      if (!sourceMatches(source)) return
      const msg = memoryDialogErrorMessage(err)
      console.error("[MemoryPanel] inline delete failed", err)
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
        const target = listElement?.querySelector<HTMLButtonElement>(
          `[data-action="delete-memory"][data-id="${CSS.escape(fileId)}"]`,
        )
        if (target?.isConnected && !target.disabled) target.focus()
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

  const loadMemoryDetail = async (
    fileId: string,
    retry?: { trigger: HTMLButtonElement; focusContent: () => void },
  ) => {
    if (!filesSourceActive() || expandedFileId() !== fileId) return
    const current = detailStates()[fileId]
    if (current && current.status !== "error") return
    const source = captureSource()
    const { directory, authority } = source
    const pending: MemoryDetailState = retry && current?.status === "error"
      ? { status: "retrying", cause: current.cause }
      : { status: "loading" }
    detailControllers.get(fileId)?.abort()
    const controller = new AbortController()
    detailControllers.set(fileId, controller)
    const ownsDetail = () =>
      !controller.signal.aborted && sourceMatches(source) && detailStates()[fileId] === pending
    setDetailStates((current) => ({
      ...current,
      [fileId]: pending,
    }))
    try {
      const data = await apiJson<PanelKnowledgeMemoryGetResponse>(
        memoryPath(`panel/knowledge/memory/${encodeURIComponent(fileId)}`, directory),
        { authority, signal: controller.signal },
      )
      if (!ownsDetail()) return
      const f = data.file
      const restoreFocus = retry && expandedFileId() === fileId && retry.trigger.ownerDocument.activeElement === retry.trigger
      setDetailStates((current) => ({
        ...current,
        [fileId]: {
          status: "ready",
          detail: {
            title: f.title,
            scope: f.scope,
            source: f.source,
            timeCreated: f.timeCreated,
            timeUpdated: f.timeUpdated,
            content: data.content,
          },
        },
      }))
      if (restoreFocus) retry.focusContent()
    } catch (cause) {
      if (!ownsDetail()) return
      setDetailStates((current) => ({
        ...current,
        [fileId]: { status: "error", cause },
      }))
    } finally {
      if (detailControllers.get(fileId) === controller) detailControllers.delete(fileId)
    }
  }

  const toggleMemoryDetail = (fileId: string) => {
    if (!filesSourceActive()) return
    const next = expandedFileId() === fileId ? null : fileId
    setExpandedFileId(next)
    if (next) void loadMemoryDetail(next)
  }

  // The retained panel retires its source even while inactive.
  createEffect(() => {
    const active = isActive()
    currentDirectory()
    captureApiAuthority()
    sourceGeneration += 1
    memoryLoadOwner = null
    abortListRequest()
    retireVisibleFiles()
    setSubmittedQuery("")
    setSearchQuery("")
    setDeletingKeys(new Set<string>())
    setLoading(false)
    setFailure(undefined)
    if (active) untrack(() => void loadMemory())
    onCleanup(() => {
      sourceGeneration += 1
      memoryLoadOwner = null
      cancelDeleteFocusFrame()
      abortListRequest()
      abortDetailRequests()
    })
  })


  const filesSourceActive = createMemo(() => {
    const source = filesSource()
    return !!source && sourceMatches(source)
  })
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
          onSubmit={() => void doSearch(searchQuery())}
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
          <For each={files()}>
            {(f) => {
              const meta = () => {
                const time = formatDate(f.timeUpdated)
                const scoreHint = f.score != null
                  ? ` · ${t("memory.score", { value: new Intl.NumberFormat(localeTag(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(f.score) })}`
                  : ""
                return `${knowledgeSourceLabel(f.source)}${scoreHint}${time ? ` · ${time}` : ""}`
              }
              const detailState = () => detailStates()[f.id]
              const detail = () => {
                const state = detailState()
                return state?.status === "ready" ? state.detail : undefined
              }
              const detailFailure = () => {
                const state = detailState()
                return state?.status === "error" || state?.status === "retrying" ? state : undefined
              }
              const expanded = () => expandedFileId() === f.id
              const detailElementId = () => `memory-detail-${f.id.replace(/[^A-Za-z0-9_-]/g, "-")}`
              let originalContent: HTMLPreElement | undefined

              return (
                <div
                  class="knowledge-item"
                  data-mode={submittedQuery() ? "search" : "list"}
                  data-id={f.id}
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
                      onClick={() => toggleMemoryDetail(f.id)}
                    >
                      <span class="knowledge-item-title">{f.title}</span>
                      <span class="knowledge-item-meta-row">
                        <span class="knowledge-item-meta">{meta()}</span>
                        <Badge class="knowledge-scope" tone="neutral" size="sm" data-scope={f.scope}>
                          {knowledgeScopeLabel(f.scope)}
                        </Badge>
                      </span>
                      <Show when={f.excerpt}>
                        <span class="knowledge-item-meta knowledge-item-excerpt">{f.excerpt}</span>
                      </Show>
                    </Button>
                    <ArmedConfirmButton
                      type="button"
                      variant="outline"
                      size="icon"
                      tone="danger"
                      data-chrome="icon-action"
                      data-action="delete-memory"
                      data-id={f.id}
                      label={t("memory.delete_button_title", { title: f.title })}
                      armedDescription={t("memory.delete_confirm", { title: f.title })}
                      disabled={!filesSourceActive() || deletingKeys().has(deleteKey(f.id))}
                      onConfirm={() => void handleDeleteInline(f.id)}
                      confirmChildren={<Icon name="check" size="compact" />}
                    >
                      <Icon name="delete" />
                    </ArmedConfirmButton>
                  </div>
                  <Show when={expanded()}>
                    <div id={detailElementId()} class="memory-inline-detail">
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
                                onClick={(event) => void loadMemoryDetail(f.id, {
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
          </For>
        </Show>
      </div>
    </div>
  )
}
