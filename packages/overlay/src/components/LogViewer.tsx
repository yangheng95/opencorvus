// Merge the overlay log with the current server log.
import { createEffect, createSignal, createMemo, For, on, onCleanup, Show } from "solid-js"
import { VList, type VListHandle } from "virtua/solid"
import { appStore, setAppStore, filteredLogEntries } from "../store/app"
import type { LogEntry, LogLevel, LogSource } from "../store/app"
import { localeTag, t, tc } from "../utils/i18n"
import { isFormSubmitShortcut } from "../utils/keyboard"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { pathRevealFailureKey, pathRevealLabelKey, pathRevealNoticeKey, revealPath } from "../services/workspace"
import { useAsyncAction } from "../solid/async-action"
import { Dialog } from "./ui/Dialog"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { SelectControl } from "./ui/SelectControl"
import { SearchField } from "./ui/SearchField"
import { formatLogDelta, formatLogText, logDetailFields, matchesLogEntrySearch, parseServerLogLine, readServerRequestLog, stringifyLogValue } from "../utils/log"
import { createLogTimestampFormatter, orderLogEntries } from "../utils/log-clock"
import { copyText } from "../services/clipboard"
import { formatErrorDetails, formatErrorSummary } from "../utils/error-details"

// ── Re-export types so callers can use them without importing store/app ──
export type { LogEntry }

const LOG_LEVEL_OPTIONS: LogLevel[] = ["debug", "info", "warn", "error"]
const LOG_TAIL_TOLERANCE = 8
type LogLevelSelectOption = { value: LogLevel; label: string }
const LOG_LEVEL_SELECT_OPTIONS: LogLevelSelectOption[] = LOG_LEVEL_OPTIONS.map((level) => ({
  value: level,
  label: level.toUpperCase(),
}))

interface ServerLogTail {
  path: string
  lines: string[]
}

function parseServerLogTailResponse(data: unknown): ServerLogTail {
  const body = data as { path?: unknown; lines?: unknown }
  if (!body || typeof body.path !== "string" || !body.path.trim()) {
    throw new Error("log/tail response is missing the current log file path")
  }
  if (!Array.isArray(body.lines) || body.lines.some((line) => typeof line !== "string")) {
    throw new Error("log/tail response lines must be a string array")
  }
  return {
    path: body.path,
    lines: body.lines,
  }
}

async function fetchServerLogs(authority: ApiAuthority, signal?: AbortSignal): Promise<ServerLogTail> {
  const data = await apiJson("log/tail?n=500", { authority, signal })
  return parseServerLogTailResponse(data)
}

function clipText(value: string, limit = 80): string {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return ""
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 3)).trim()}...`
}

function logPreviewValue(value: unknown): string {
  return clipText(stringifyLogValue(value), 80)
}

const LOG_SOURCE_KEYS = {
  overlay: "log.source_overlay",
  server: "log.source_server",
} satisfies Record<LogSource, string>

function logSourceLabel(source: LogSource): string {
  return t(LOG_SOURCE_KEYS[source])
}

function requestLogSummary(entry: LogEntry): string | undefined {
  const request = readServerRequestLog(entry)
  if (!request) return undefined
  const { method, path } = request
  if (request.status === "completed") {
    return t("log.request_responded", { method, path, statusCode: request.statusCode })
  }
  return t(request.status === "started" ? "log.request_started" : "log.request_failed", { method, path })
}

// ── Merge all log sources (

function buildLogEntries(
  serverLogLines: readonly string[],
  overlayEntries: LogEntry[],
  filterLevel: LogLevel,
): LogEntry[] {
  const levelOrder: Record<string, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
  }
  const threshold = levelOrder[filterLevel] ?? 0

  // Server log lines (parsed from raw strings)
  const serverLines: LogEntry[] = serverLogLines
    .map((line): LogEntry => {
      const entry = parseServerLogLine(line)
      return {
        ...entry,
        level: entry.level as LogLevel,
        source: "server",
      }
    })
    .filter((e) => (levelOrder[e.level] ?? 0) >= threshold)

  return orderLogEntries([...serverLines, ...overlayEntries])
}

// ── LogEntryDetail subcomponent ──
// Ports renderLogEntryDetail ( 10928–10944)

function LogEntryDetail(props: { entry: LogEntry; requestSummary?: string }) {
  const fields = createMemo(() => logDetailFields(props.entry.fields))
  const items = createMemo(() => Object.entries(fields()))

  return (
    <>
      <Show when={items().length > 0}>
        <div class="log-fields">
          <For each={items().slice(0, 6)}>
            {([key, value]) => (
              <span class="log-chip">
                {key}={logPreviewValue(value)}
              </span>
            )}
          </For>
        </div>
        <Disclosure.Root class="log-detail">
          <Disclosure.Trigger
            aria-label={props.requestSummary ? t("log.request_details", { summary: props.requestSummary }) : undefined}
          >
            {t("log.details")}
          </Disclosure.Trigger>
          <Disclosure.Content>
            <div class="log-detail-block">
              <div class="log-detail-title oc-section-heading">{t("log.fields")}</div>
              <pre class="log-detail-pre">{stringifyLogValue(fields(), 2)}</pre>
            </div>
            <Show when={!!props.entry.raw}>
              <div class="log-detail-block">
                <div class="log-detail-title oc-section-heading">{t("log.raw")}</div>
                <pre class="log-detail-pre">{props.entry.raw}</pre>
              </div>
            </Show>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
      <Show when={items().length === 0 && !!props.entry.raw}>
        <Disclosure.Root class="log-detail">
          <Disclosure.Trigger>{t("log.details")}</Disclosure.Trigger>
          <Disclosure.Content>
            <div class="log-detail-block">
              <div class="log-detail-title oc-section-heading">{t("log.raw")}</div>
              <pre class="log-detail-pre">{props.entry.raw}</pre>
            </div>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
    </>
  )
}

// ── LogLine subcomponent ──

function LogLine(props: { entry: LogEntry; timestamp: string; delta: string }) {
  const summary = createMemo(() => requestLogSummary(props.entry))
  return (
    <div class="log-line" data-source={props.entry.source}>
      <div class="log-line-head">
        <span class="log-source" data-source={props.entry.source}>
          {logSourceLabel(props.entry.source)}
        </span>
        <span class={`log-level log-level-${props.entry.level}`}>{props.entry.level.toUpperCase()}</span>
        <Show when={!!props.delta}>
          <span class="log-delta">{props.delta}</span>
        </Show>
        <Show when={!!props.entry.service}>
          <span class="log-service">{props.entry.service}</span>
        </Show>
        <span class="log-ts" title={props.entry.ts || undefined}>{props.timestamp}</span>
      </div>
      <div class="log-msg">{summary() ?? (props.entry.message || props.entry.raw)}</div>
      <LogEntryDetail entry={props.entry} requestSummary={summary()} />
    </div>
  )
}

// ── LogViewer component props ──

export interface LogViewerProps {
  /** Whether the dialog is open. */
  open?: boolean
  onClose?: () => void
}

type LogIssue = { operation: "refresh" | "reveal"; cause: unknown }

// ── LogViewer ──

export function LogViewer(props: LogViewerProps) {
  const [searchQuery, setSearchQuery] = createSignal("")
  const [serverLog, setServerLog] = createSignal<{ authority: ApiAuthority; tail: ServerLogTail } | null>(null)
  const [logIssue, setLogIssue] = createSignal<LogIssue | null>(null)
  const [refreshPending, setRefreshPending] = createSignal(false)
  const [copyPending, setCopyPending] = createSignal(false)
  const [copyNotice, setCopyNotice] = createSignal<{ tone: "success" | "error"; message: string } | null>(null)
  const countFormatter = createMemo(() => new Intl.NumberFormat(localeTag()))
  const timestampFormatter = createMemo(() => createLogTimestampFormatter(localeTag()))
  const timestampLabel = (value: string) => timestampFormatter()(value) ?? t("log.time_unknown")
  const deltaLabel = (value: string) => formatLogDelta(value, localeTag())
  let logList: VListHandle | undefined
  let refreshButtonRef: HTMLButtonElement | undefined
  let copyButtonRef: HTMLButtonElement | undefined
  let disposed = false
  let followTail = true
  let refreshGeneration = 0
  let refreshController: AbortController | undefined
  let revealGeneration = 0
  let copyGeneration = 0
  let copyNoticeTimer: ReturnType<typeof setTimeout> | undefined
  let copyFocusFrame: number | undefined

  const currentServerLog = createMemo(() => {
    const accepted = serverLog()
    return accepted && isApiAuthorityCurrent(accepted.authority) ? accepted.tail : null
  })
  const waitingForServerLog = () => refreshPending() && !currentServerLog()

  // Current level-qualified records, independent of the local search query.
  const loadedEntries = createMemo(() =>
    buildLogEntries(currentServerLog()?.lines ?? [], filteredLogEntries().filter(entry => entry.authority && isApiAuthorityCurrent(entry.authority)), appStore.logFilterLevel),
  )

  const entries = createMemo(() => {
    const loaded = loadedEntries()
    const query = searchQuery()
    return query.trim()
      ? loaded.filter((entry) => matchesLogEntrySearch(entry, query, logSourceLabel(entry.source), requestLogSummary(entry), timestampLabel(entry.ts), deltaLabel(entry.delta)))
      : loaded
  })
  const hasClearableLogs = createMemo(() =>
    loadedEntries().length > 0 || Boolean(currentServerLog()) || appStore.logEntries.length > 0,
  )

  const invalidateRefresh = () => {
    refreshGeneration += 1
    refreshController?.abort()
    refreshController = undefined
    setRefreshPending(false)
  }

  const invalidateReveal = () => {
    revealGeneration += 1
  }

  const invalidateCopy = () => {
    copyGeneration += 1
    if (copyNoticeTimer !== undefined) clearTimeout(copyNoticeTimer)
    copyNoticeTimer = undefined
    if (copyFocusFrame !== undefined) cancelAnimationFrame(copyFocusFrame)
    copyFocusFrame = undefined
    setCopyPending(false)
    setCopyNotice(null)
  }

  const ownsOpenConnection = (authority: ApiAuthority) => !disposed && props.open === true && isApiAuthorityCurrent(authority)

  const refreshServerLogs = async (retry?: HTMLButtonElement) => {
    const authority = captureApiAuthority()
    refreshController?.abort()
    const controller = new AbortController()
    refreshController = controller
    const generation = ++refreshGeneration
    invalidateReveal()
    const ownsRefresh = () =>
      generation === refreshGeneration && !controller.signal.aborted && ownsOpenConnection(authority)
    if (retry && document.activeElement === retry && refreshButtonRef?.isConnected && !refreshButtonRef.disabled) {
      refreshButtonRef.focus({ preventScroll: true })
    }
    setLogIssue(null)
    setRefreshPending(true)
    try {
      const tail = await fetchServerLogs(authority, controller.signal)
      if (!ownsRefresh()) return
      setServerLog({ authority, tail })
    } catch (error) {
      if (!ownsRefresh()) return
      setLogIssue({ operation: "refresh", cause: error })
    } finally {
      if (refreshController === controller) refreshController = undefined
      if (ownsRefresh()) setRefreshPending(false)
    }
  }

  const currentServerLogPath = () =>
    logIssue()?.operation === "refresh" ? "" : currentServerLog()?.path.trim() ?? ""
  const refreshFailureKey = () => currentServerLog() ? "log.refresh_failed_retained" : "log.refresh_failed"

  /** Show a short-lived notice, replacing whatever one is on screen. */
  function flashNotice(
    tone: "success" | "error",
    message: string,
    authority: ApiAuthority,
    generation = ++copyGeneration,
  ): void {
    if (copyNoticeTimer !== undefined) clearTimeout(copyNoticeTimer)
    setCopyNotice({ tone, message })
    copyNoticeTimer = setTimeout(() => {
      if (generation !== copyGeneration || !ownsOpenConnection(authority)) return
      setCopyNotice(null)
      copyNoticeTimer = undefined
    }, 2000)
  }

  const openFileAction = useAsyncAction(async (authority: ApiAuthority, path: string, generation: number) => {
    setLogIssue(null)
    const outcome = await revealPath(path)
    const notice = pathRevealNoticeKey(outcome)
    if (notice && generation === revealGeneration && ownsOpenConnection(authority)) {
      flashNotice("success", t(notice, { path }), authority)
    }
  })

  const handleOpenLogFile = () => {
    const path = currentServerLogPath()
    if (!path || refreshPending() || openFileAction.pending()) return
    const authority = captureApiAuthority()
    const generation = ++revealGeneration
    void openFileAction.run(authority, path, generation).catch((error) => {
      if (generation === revealGeneration && ownsOpenConnection(authority) && logIssue()?.operation !== "refresh") {
        setLogIssue({ operation: "reveal", cause: error })
      }
    })
  }

  const handleCopy = async () => {
    if (refreshPending() || copyPending()) return
    const text = formatLogText(entries())
    if (!text) return
    const authority = captureApiAuthority()
    const generation = ++copyGeneration
    const ownsCopy = () => generation === copyGeneration && ownsOpenConnection(authority)
    if (copyNoticeTimer !== undefined) clearTimeout(copyNoticeTimer)
    copyNoticeTimer = undefined
    setCopyNotice(null)
    setCopyPending(true)
    try {
      await copyText(text)
      if (!ownsCopy()) return
      flashNotice("success", t("log.copy_success"), authority, generation)
    } catch (error) {
      if (!ownsCopy()) return
      setCopyNotice({ tone: "error", message: t("log.copy_failed", { error: formatErrorSummary(error) }) })
      if (copyFocusFrame !== undefined) cancelAnimationFrame(copyFocusFrame)
      copyFocusFrame = requestAnimationFrame(() => {
        copyFocusFrame = undefined
        if (ownsCopy() && copyButtonRef?.isConnected) copyButtonRef.focus()
      })
    } finally {
      if (ownsCopy()) setCopyPending(false)
    }
  }

  const handleClear = (origin?: HTMLButtonElement) => {
    if (refreshPending() || copyPending() || openFileAction.pending() || !hasClearableLogs()) return
    if (origin && document.activeElement === origin && refreshButtonRef?.isConnected && !refreshButtonRef.disabled) {
      refreshButtonRef.focus({ preventScroll: true })
    }
    invalidateRefresh()
    invalidateReveal()
    invalidateCopy()
    setLogIssue(null)
    // Clear overlay client log entries via the store
    setAppStore("logEntries", [])
    setServerLog(null)
  }

  const handleClose = () => {
    setSearchQuery("")
    invalidateRefresh()
    invalidateReveal()
    invalidateCopy()
    props.onClose?.()
  }

  const selectedLogLevelOption = () =>
    LOG_LEVEL_SELECT_OPTIONS.find((option) => option.value === appStore.logFilterLevel) ?? null

  const setLogLevel = (option: LogLevelSelectOption | null) => {
    if (!option) return
    setAppStore("logFilterLevel", option.value)
  }

  createEffect(on(
    () => [props.open, captureApiAuthority().revision] as const,
    ([open, revision], previous) => {
      const authorityChanged = previous?.[1] !== revision
      if (authorityChanged) {
        setServerLog(null)
        setLogIssue(null)
      }
      if (authorityChanged || !open) {
        invalidateRefresh()
        invalidateReveal()
        invalidateCopy()
      }
      if (open) void refreshServerLogs()
      else setSearchQuery("")
    },
  ))

  onCleanup(() => {
    disposed = true
    invalidateRefresh()
    invalidateReveal()
    invalidateCopy()
  })

  createEffect(
    on(
      () => [props.open, searchQuery().trim(), appStore.logFilterLevel, entries()] as const,
      ([open, query, level, rows], previous) => {
        if (!open) return
        if (!previous?.[0] || previous[1] !== query || previous[2] !== level || !rows.length) followTail = true
        if (!followTail || !rows.length) return
        queueMicrotask(() => {
          if (disposed || !props.open || !followTail) return
          const last = entries().length - 1
          if (last >= 0) logList?.scrollToIndex(last, { align: "end" })
        })
      },
    ),
  )

  return (
    <Dialog
      id="logDialog"
      open={props.open === true}
      wide={true}
      formClass="log-viewer-dialog-form"
      title={t("log.title")}
      onClose={handleClose}
      headerActions={
        <>
          <SelectControl<LogLevelSelectOption>
            id="logLevelFilter"
            class="log-level-select"
            options={LOG_LEVEL_SELECT_OPTIONS}
            value={selectedLogLevelOption()}
            onChange={setLogLevel}
            optionValue="value"
            optionTextValue="label"
            disallowEmptySelection
            gutter={4}
            sameWidth
            ariaLabel={t("log.filter_level")}
            renderValue={(option) => <span>{option?.label ?? "DEBUG"}</span>}
            renderOptionLabel={(option) => option.label}
          />
          <Button
            ref={refreshButtonRef}
            type="button"
            id="btnLogRefresh"
            variant="ghost"
            size="sm"
            tone="neutral"
            onClick={() => {
              if (!refreshPending()) void refreshServerLogs()
            }}
            aria-disabled={refreshPending() || undefined}
            aria-busy={refreshPending() || undefined}
          >
            <Icon name={refreshPending() ? "loading" : "refresh"} size="compact" />
            {t(refreshPending() ? "log.refreshing" : "common.refresh")}
          </Button>
          <Button
            type="button"
            id="btnLogOpenFile"
            variant="ghost"
            size="sm"
            tone="neutral"
            title={t(pathRevealLabelKey())}
            aria-label={t(pathRevealLabelKey())}
            onClick={handleOpenLogFile}
            disabled={!currentServerLogPath()}
            aria-disabled={(refreshPending() || openFileAction.pending()) || undefined}
            aria-busy={openFileAction.pending() || undefined}
          >
            <Icon name="folder-open" size="compact" />
            {t(pathRevealLabelKey())}
          </Button>
          <Button
            ref={copyButtonRef}
            type="button"
            id="btnLogCopy"
            variant="ghost"
            size="sm"
            tone="neutral"
            onClick={() => void handleCopy()}
            disabled={entries().length === 0}
            aria-disabled={(refreshPending() || copyPending()) || undefined}
            aria-busy={copyPending() || undefined}
          >
            <Icon name="copy" size="compact" />
            {copyPending() ? t("log.copying") : t("common.copy")}
          </Button>
          <Button
            type="button"
            id="btnLogClear"
            variant="ghost"
            size="sm"
            tone="danger"
            disabled={!hasClearableLogs()}
            aria-disabled={(refreshPending() || copyPending() || openFileAction.pending()) || undefined}
            aria-busy={(refreshPending() || copyPending() || openFileAction.pending()) || undefined}
            onClick={(event) => handleClear(event.currentTarget)}
          >
            <Icon name="delete" size="compact" />
            {t("common.clear")}
          </Button>
          <Button type="button" id="btnCloseLog" variant="outline" size="sm" tone="neutral" onClick={handleClose}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      <SearchField
        clearable
        spellcheck={false}
        autocapitalize="off"
        class="log-viewer-search"
        value={searchQuery()}
        placeholder={t("log.search_loaded")}
        clearLabel={t("log.clear_search")}
        onValueChange={setSearchQuery}
        onKeyDown={(event) => {
          if (isFormSubmitShortcut(event, false)) event.preventDefault()
        }}
      />
      <Show when={searchQuery().trim() ? entries().length : 0}>
        {(count) => (
          <p class="log-viewer-search-count" role="status">
            {tc("log.search_matches", count(), { count: countFormatter().format(count()) })}
          </p>
        )}
      </Show>
      <Show when={copyNotice()}>
        {(notice) => (
          <div
            class="log-copy-feedback"
            data-tone={notice().tone}
            data-ui="log-copy-feedback"
            role={notice().tone === "error" ? "alert" : "status"}
            aria-live="polite"
            aria-atomic="true"
          >
            {notice().message}
          </div>
        )}
      </Show>
      <Show when={logIssue()}>
        {(issue) => (
          <Feedback
            tone="error"
            details={formatErrorDetails(issue().cause)}
            actions={
              <Show when={issue().operation === "refresh"}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="log-refresh-retry"
                  aria-disabled={refreshPending() || undefined}
                  aria-busy={refreshPending() || undefined}
                  onClick={(event) => {
                    if (!refreshPending()) void refreshServerLogs(event.currentTarget)
                  }}
                >
                  {t(refreshPending() ? "common.retrying" : "common.retry")}
                </Button>
              </Show>
            }
          >
            {t(issue().operation === "refresh" ? refreshFailureKey() : pathRevealFailureKey())}
          </Feedback>
        )}
      </Show>
      <Show
        when={entries().length > 0}
        fallback={
          <Show when={logIssue()?.operation !== "refresh"}>
            <div id="logViewerBody" class="log-viewer" classList={{ "log-viewer-loading": waitingForServerLog() }}>
              <Show
                when={waitingForServerLog()}
                fallback={<div class="empty-hint">{t(searchQuery().trim() ? "log.search_empty" : "log.empty")}</div>}
              >
                <div class="log-viewer-loading-message" role="status">
                  <Icon name="loading" />
                  <span>{t("log.loading_server")}</span>
                </div>
              </Show>
            </div>
          </Show>
        }
      >
        <VList
          id="logViewerBody"
          class="log-viewer"
          role="region"
          aria-label={t("log.loaded_entries")}
          tabIndex={0}
          data={entries()}
          itemSize={88}
          bufferSize={88 * 8}
          onScroll={(offset) => {
            if (logList) followTail = logList.scrollSize - logList.viewportSize - offset <= LOG_TAIL_TOLERANCE
          }}
          ref={(handle) => {
            logList = handle
          }}
        >
          {(entry) => <LogLine entry={entry} timestamp={timestampLabel(entry.ts)} delta={deltaLabel(entry.delta)} />}
        </VList>
      </Show>
    </Dialog>
  )
}
