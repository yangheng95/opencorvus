import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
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
import { filterWorkspaceProblems, type ProblemSeverity } from "../utils/lsp-diagnostics"
import { localeTag, t } from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { SearchField } from "./ui/SearchField"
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
  const [failed, setFailed] = createSignal(false)
  const directory = () => props.directory().trim()
  const problems = createMemo(() => workspaceProblems(directory()))
  const visible = createMemo(() => filterWorkspaceProblems(problems(), filter(), query()))
  const count = (n: number) => n.toLocaleString(localeTag())

  createEffect(() => {
    const dir = directory()
    const scope = diagnosticScope(dir)
    if (!dir || !props.active()) return
    refresh()
    const controller = new AbortController()
    const paths = untrack(openFileTabs)
      .flatMap(({ target }) =>
        target.directory === dir && !target.attachment && !target.sourceAbsolutePath ? [target.path] : [],
      )
      .slice(0, 200)
    setLoading(true)
    setFailed(false)
    void fetchWorkspaceProblems(dir, { paths }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) publishWorkspaceProblems(scope, result)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    onCleanup(() => controller.abort())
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
            onClick={() => setRefresh((n) => n + 1)}
            disabled={loading() || !directory()}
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
      <Show when={failed()}>
        <p class="empty-hint" role="alert">
          {t("problems.failed")}
        </p>
      </Show>
      <div class="problems-list" aria-busy={loading()}>
        <Show when={!visible().files.length && !failed()}>
          <p class="empty-hint" role="status">
            {t(
              !directory()
                ? "files.select_target"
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
