import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { openFileTabs } from "../services/file-workbench"
import {
  diagnosticScope,
  fetchWorkspaceProblems,
  publishWorkspaceProblems,
  workspaceProblems,
  type EditorLocation,
} from "../services/lsp"
import {
  formatProblemDiagnosticForChat,
  formatProblemsSummaryForChat,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import { formatErrorDetails } from "../utils/error-details"
import { filterWorkspaceProblems, type ProblemSeverity } from "../utils/lsp-diagnostics"
import { localeTag, t } from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"

export function ProblemsPanel(props: {
  active: () => boolean
  directory: () => string
  onNavigateToLocation: (location: EditorLocation) => void
}) {
  const [filter, setFilter] = createSignal<ProblemSeverity>("all")
  const [query, setQuery] = createSignal("")
  const [refresh, setRefresh] = createSignal(0)
  const [loading, setLoading] = createSignal(false)
  const [loadError, setLoadError] = createSignal<unknown>()
  let searchInput: HTMLInputElement | undefined
  let listElement: HTMLDivElement | undefined
  const directory = () => props.directory().trim()
  const problems = createMemo(() => workspaceProblems(directory()))
  const visible = createMemo(() => filterWorkspaceProblems(problems(), filter(), query()))
  const count = (n: number) => n.toLocaleString(localeTag())
  const hasVisibleProblems = () => visible().files.length > 0
  const problemNavigation = createSearchResultNavigation(
    () => Array.from(listElement?.querySelectorAll<HTMLButtonElement>('[data-ui="problems-item"]:enabled') ?? []),
    {
      homeEnd: true,
      returnToSearch: () => searchInput,
      pageViewport: (action) => action.closest<HTMLElement>(".problems-list"),
      pageRow: (action) => action.closest<HTMLElement>(".problem-row"),
    },
  )

  createEffect(
    on(
      () => [directory(), captureApiAuthority().revision] as const,
      (_next, previous) => {
        setLoadError(undefined)
        if (previous !== undefined) {
          setFilter("all")
          setQuery("")
        }
      },
    ),
  )

  createEffect(() => {
    const dir = directory()
    const authority = captureApiAuthority()
    const scope = diagnosticScope(dir, authority)
    if (!dir) {
      setLoading(false)
      setLoadError(undefined)
      return
    }
    if (!props.active()) {
      setLoading(false)
      return
    }
    refresh()
    const controller = new AbortController()
    const owns = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    const paths = untrack(openFileTabs)
      .flatMap(({ target }) =>
        target.directory === dir && !target.attachment && !target.sourceAbsolutePath ? [target.path] : [],
      )
      .slice(0, 200)
    setLoading(true)
    setLoadError(undefined)
    void fetchWorkspaceProblems(dir, { paths }, controller.signal, authority)
      .then((result) => {
        if (owns()) publishWorkspaceProblems(scope, result)
      })
      .catch((error) => {
        if (
          !owns() ||
          error instanceof ApiAuthorityChangedError ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return
        }
        setLoadError(error)
      })
      .finally(() => {
        if (owns()) setLoading(false)
      })
    onCleanup(() => {
      controller.abort()
      setLoading(false)
    })
  })

  return (
    <section class="problems-panel" data-ui="problems-panel" aria-label={t("problems.title")}>
      <div class="problems-toolbar">
        <div class="problems-actions">
          <SegmentedControl<ProblemSeverity>
            size="sm"
            value={filter()}
            ariaLabel={t("problems.title")}
            options={(["all", "error", "warning"] as const).map((severity) => ({
              value: severity,
              label: `${t("problems." + severity)} ${count(
                severity === "all"
                  ? problems().files.reduce((n, file) => n + file.diagnostics.length, 0)
                  : severity === "error"
                    ? problems().totalErrors
                    : problems().totalWarnings,
              )}`,
            }))}
            onChange={setFilter}
          />
          <Button
            type="button"
            tone="neutral"
            variant="ghost"
            size="icon"
            data-ui="problems-refresh"
            onClick={() => {
              if (!loading() && directory()) setRefresh((n) => n + 1)
            }}
            disabled={!directory()}
            aria-disabled={loading() || undefined}
            aria-busy={loading() || undefined}
            title={t("common.refresh")}
            aria-label={t("common.refresh")}
          >
            <Icon name={loading() ? "loading" : "refresh"} size="compact" />
          </Button>
        </div>
        <div class="problems-actions">
          <SearchField
            size="sm"
            clearable
            class="problems-search"
            inputRef={(el) => {
              searchInput = el
            }}
            inputDataUI="problems-search-input"
            clearDataUI="problems-search-clear"
            ariaKeyShortcuts={hasVisibleProblems() ? "ArrowUp ArrowDown" : undefined}
            resultFocusTarget={problemNavigation.resultFocusTarget}
            placeholder={t("problems.search")}
            ariaLabel={t("problems.search")}
            value={query()}
            onValueChange={setQuery}
            onClear={() => setQuery("")}
          />
          <Button
            type="button"
            tone="neutral"
            variant="outline"
            size="sm"
            data-ui="problems-send-errors"
            disabled={!problems().totalErrors}
            onClick={() => sendContextToChat(formatProblemsSummaryForChat(problems()))}
          >
            <Icon name="send" size="compact" />
            <span>{t("problems.send_errors")}</span>
          </Button>
        </div>
      </div>
      <Show when={loadError()}>
        {(cause) => (
          <Feedback
            tone="error"
            data-ui="problems-load-error"
            details={formatErrorDetails(cause())}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="problems-load-retry"
                disabled={!directory()}
                aria-disabled={loading() || undefined}
                aria-busy={loading() || undefined}
                onClick={() => {
                  if (!loading() && directory()) setRefresh((n) => n + 1)
                }}
              >
                {t(loading() ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {t("problems.failed")}
          </Feedback>
        )}
      </Show>
      <div
        ref={(el) => {
          listElement = el
        }}
        class="problems-list"
        aria-busy={loading()}
      >
        <Show when={!visible().files.length && !loadError()}>
          <p class="empty-hint" role="status">
            {t(
              !directory()
                ? "problems.select_project"
                : loading()
                  ? "common.loading"
                  : problems().files.length
                    ? "problems.no_matches"
                    : "problems.empty",
            )}
          </p>
        </Show>
        <For each={visible().files}>
          {(file) => (
            <details open class="problems-file-group" data-ui="problems-file-group">
              <summary class="problems-file-summary">
                <Icon name="chevron" size="compact" class="problems-file-chevron" />
                <Icon name="file-document" size="compact" class="problems-file-icon" />
                <span class="problems-file-path">{file.path}</span>
                <span class="problems-file-count">{count(file.diagnostics.length)}</span>
              </summary>
              <For each={file.diagnostics}>
                {(item) => (
                  <div class="problem-row" data-severity={item.severity}>
                    <button
                      type="button"
                      data-ui="problems-item"
                      class="problem-link"
                      aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Home End Escape"
                      onKeyDown={problemNavigation.handleResultKeyDown}
                      onClick={() =>
                        props.onNavigateToLocation({ path: file.path, line: item.line, character: item.character })
                      }
                    >
                      <span class="problem-icon" aria-label={t("problems.level_" + item.severity)}>
                        <Icon
                          name={
                            item.severity === "error"
                              ? "status-failed"
                              : item.severity === "warning"
                                ? "error-reason"
                                : "info-circle"
                          }
                          size="compact"
                        />
                      </span>
                      <span>
                        {item.message}
                        <small>
                          {item.source}
                          {item.code !== undefined ? "(" + item.code + ")" : ""} {count(item.line)}:
                          {count(item.character)}
                        </small>
                      </span>
                    </button>
                    <Button
                      type="button"
                      tone="neutral"
                      variant="ghost"
                      size="icon"
                      data-ui="problems-send-item"
                      aria-label={t("problems.send")}
                      title={t("problems.send")}
                      onClick={() => sendContextToChat(formatProblemDiagnosticForChat(file.path, item))}
                    >
                      <Icon name="send" size="compact" />
                    </Button>
                  </div>
                )}
              </For>
            </details>
          )}
        </For>
      </div>
    </section>
  )
}
