// ── DiffPreviewPanel ──
// Main workspace view that shows the full diff for a single file.
// Given a file path, it resolves the FileChange from the shared diff service
// (which lazy-loads from the acceptance API when necessary) and renders it
// through the shared DiffView component.

import { createTwoFilesPatch } from "diff"
import type { GitReviewActions, GitScope } from "../services/diff"
import { createResource, createMemo, createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { diffVersionRequestKey } from "./diff-version-source"
import { ChangeLineStats, DiffView, changeStatusLabel, type FileChange } from "./DiffView"
import {
  changeGroupsRevisionKey,
  hasDiffBody,
  isKnownTextDiff,
  loadHistoricalFileSides,
  resolveDiff,
  type ChangeGroup,
  type DiffTarget,
} from "../services/diff"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { fileEditorReserved, openFileReference } from "../services/file-workbench"
import {
  formatDiffContextForChat,
  formatDiffLineCommentForChat,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import { boardStore } from "../store/board"
import type { DiffLineTarget } from "../utils/inline-diff"
import { Dialog } from "./ui/Dialog"
import { CodeEditor } from "./ui/CodeEditor"
import { Panel } from "./ui/Panel"
import { Button } from "./ui/Button"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { Feedback } from "./ui/Feedback"
import { localeTag, t } from "../utils/i18n"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { shortRelativePath } from "../utils/tool"
import { formatErrorDetails } from "../utils/error-details"
import { RecordedToolComparisons } from "./RecordedToolComparisons"
import type { JSX } from "solid-js"

export interface DiffPreviewPanelProps {
  git?: GitReviewActions
  gitScope?: GitScope
  /** Diff target to show — null/empty renders the empty state. */
  target: DiffTarget | null
  /** Exact task/source identity that owns the target. */
  scopeKey: string
  /** Exact visible collection that owns the target. */
  groups?: readonly ChangeGroup[]
  /** Owning project of the visible comparison, also used for current-file reads. */
  directory: string
  /** Canonical destination of the selected comparison, independent of its display label. */
  currentFilePath: string | undefined
  /** Whether the currently displayed file is marked as reviewed. */
  viewed?: boolean
  /** Toggle viewed state for the currently displayed file. */
  onToggleViewed?: () => void
  /** Current file position inside the filtered review list when multiple files exist. */
  filePosition?: { index: number; total: number }
  /** Navigate to previous changed file. */
  onPrevFile?: () => void
  /** Navigate to next changed file. */
  onNextFile?: () => void
}

type DiffPreviewRequest = {
  authority: ApiAuthority
  scopeKey: string
  target: DiffTarget
  groups?: readonly ChangeGroup[]
}

export function DiffPreviewPanel(props: DiffPreviewPanelProps) {
  const request = createMemo<{ key: string; value: DiffPreviewRequest } | null>(
    () => {
      const target = props.target
      const scopeKey = props.scopeKey.trim()
      const groups = props.groups
      if (!target?.filePath || (!scopeKey && !groups)) return null
      const authority = captureApiAuthority()
      const value: DiffPreviewRequest = {
        authority,
        scopeKey,
        target: {
          filePath: target.filePath,
          groupID: target.groupID,
          sessionID: target.sessionID,
          agentID: target.agentID,
        },
        groups,
      }
      return {
        key: JSON.stringify([
          authority.revision,
          scopeKey,
          value.target,
          groups === undefined ? null : changeGroupsRevisionKey(groups),
        ]),
        value,
      }
    },
    null,
    { equals: (previous, current) => previous?.key === current?.key },
  )
  let activeDiffController: AbortController | undefined
  const abortDiffRead = () => {
    activeDiffController?.abort()
    activeDiffController = undefined
  }
  const [change, { refetch }] = createResource<FileChange | null, DiffPreviewRequest | null>(
    () => request()?.value ?? null,
    async (nextRequest) => {
      abortDiffRead()
      if (!nextRequest) return null
      const controller = new AbortController()
      activeDiffController = controller
      try {
        return await resolveDiff(nextRequest.target, nextRequest.groups, {
          authority: nextRequest.authority,
          signal: controller.signal,
        })
      } catch (error) {
        if (
          controller.signal.aborted ||
          error instanceof ApiAuthorityChangedError ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return null
        }
        throw error
      } finally {
        if (activeDiffController === controller) activeDiffController = undefined
      }
    },
  )

  const item = createMemo(() => (change.loading || change.error ? null : (change() ?? null)))
  const renamePaths = createMemo(() => {
    const current = item()
    return current?.previousPath ? { previousPath: current.previousPath, openPath: current.openPath } : undefined
  })
  const loading = () => change.loading
  const [historical, setHistorical] = createSignal<DiffLineTarget>()
  let fullHistory: { before: string; after: string } | undefined
  const [opening, setOpening] = createSignal(false)
  const [chatUnavailable, setChatUnavailable] = createSignal(false)
  const [openFailure, setOpenFailure] = createSignal<{ error: unknown } | null>(null)
  let panelEl: HTMLElement | undefined
  let focusInDiffBody = false
  let disposed = false
  onCleanup(() => {
    disposed = true
    focusInDiffBody = false
    abortDiffRead()
  })
  createEffect(
    on(
      () => [request()?.key, props.directory, props.gitScope, props.currentFilePath, boardStore.selectEpoch],
      () => {
        setOpening(false)
        fullHistory = undefined
        setHistorical(undefined)
        setChatUnavailable(false)
        setOpenFailure(null)
      },
    ),
  )
  createEffect(
    on(item, (current) => {
      if (!current || !focusInDiffBody) return
      queueMicrotask(() => {
        if (disposed || !focusInDiffBody || !panelEl?.isConnected) return
        const active = document.activeElement
        if (active !== document.body && active !== null && active !== panelEl) {
          focusInDiffBody = false
          return
        }
        const target = panelEl.querySelector<HTMLElement>(".diff-text-comparison")
        if (target?.isConnected) target.focus({ preventScroll: true })
      })
    }),
  )

  const canCopyPatch = createMemo(() => {
    const current = item()
    return Boolean(current && hasDiffBody(current) && isKnownTextDiff(current))
  })

  const patchText = createMemo(() => {
    const current = item()
    if (!current || !hasDiffBody(current) || !isKnownTextDiff(current)) return ""
    const beforeName = current.previousPath || current.file
    const afterName = current.file
    return current.gitPatch ?? createTwoFilesPatch(
      `a/${beforeName}`,
      `b/${afterName}`,
      current.before ?? "",
      current.after ?? "",
      "",
      "",
    )
  })

  const patchClipboard = createClipboardCopy({
    text: patchText,
    label: () => t("diff.copy_patch"),
    diagnosticID: "diff-preview-copy-patch",
  })

  const pathClipboard = createClipboardCopy({
    text: () => props.currentFilePath || props.target?.filePath || "",
    label: () => t("explorer.copy_relative_path"),
    diagnosticID: "diff-preview-copy-path",
  })

  const openCurrentFile = async (line?: number, openInSplit = false) => {
    const path = props.currentFilePath
    const directory = props.directory.trim()
    if (!path || !directory || opening() || fileEditorReserved()) return
    const authority = captureApiAuthority()
    const key = request()?.key
    const epoch = boardStore.selectEpoch
    const current = () =>
      !disposed &&
      isApiAuthorityCurrent(authority) &&
      boardStore.selectEpoch === epoch &&
      props.directory.trim() === directory &&
      props.currentFilePath === path &&
      request()?.key === key
    setOpening(true)
    setOpenFailure(null)
    try {
      await openFileReference(
        path,
        { directory, authority },
        line ? { startLine: line, endLine: line } : undefined,
        undefined,
        openInSplit ? { split: true } : undefined,
      )
    } catch (error) {
      if (current()) setOpenFailure({ error })
    } finally {
      if (current()) setOpening(false)
    }
  }

  // DiffView forwards its options unchanged. A line without a side cannot identify a document.
  const openDiffLine = (line: number, target?: Partial<DiffLineTarget>) => {
    if (!target?.side || target.line !== line) return
    if (target.side === "before" || !props.currentFilePath) {
      setHistorical({ side: target.side, line, split: target.split })
      return
    }
    void openCurrentFile(line, target.split)
  }

  // Compute header content in a memo keyed only on target presence so switching
  // files preserves DOM identity and keyboard focus on header navigation buttons.
  const hasTargetPath = createMemo(() => Boolean(props.target?.filePath))
  const targetPathLabel = createMemo(() => {
    const path = props.target?.filePath
    return path ? filePathLabel(path) : ""
  })
  const headerContent = createMemo((): JSX.Element | undefined => {
    if (!hasTargetPath()) return undefined
    return (
      <>
        <div class="diff-preview-copy" classList={{ "diff-preview-copy--rename": !!renamePaths() }}>
          <Show when={renamePaths()} keyed fallback={
            <div class="diff-preview-path-row">
              <span class="diff-preview-path" title={targetPathLabel()}>
                {targetPathLabel()}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone={pathClipboard.copied() ? "accent" : "neutral"}
                class="diff-preview-copy-path"
                data-ui="diff-preview-copy-path"
                data-copied={pathClipboard.copied() ? "true" : undefined}
                aria-disabled={pathClipboard.pending() || undefined}
                aria-busy={pathClipboard.pending() || undefined}
                title={pathClipboard.copied() ? t("common.copied") : t("explorer.copy_relative_path")}
                aria-label={pathClipboard.copied() ? t("common.copied") : t("explorer.copy_relative_path")}
                onClick={() => {
                  if (!pathClipboard.pending()) void pathClipboard.copy()
                }}
              >
                <Icon name={pathClipboard.copied() ? "check" : "copy"} size="compact" />
              </Button>
            </div>
          }>
            {(paths) => (
              <dl class="diff-preview-paths">
                <dt class="diff-preview-scope">{t("diff.original_path")}</dt>
                <dd class="diff-preview-path" title={filePathLabel(paths.previousPath)}>
                  {filePathLabel(shortRelativePath(paths.previousPath, props.directory))}
                </dd>
                <dt class="diff-preview-scope">{t("diff.destination_path")}</dt>
                <dd class="diff-preview-path" title={filePathLabel(paths.openPath)}>
                  {filePathLabel(shortRelativePath(paths.openPath, props.directory))}
                </dd>
              </dl>
            )}
          </Show>
        </div>
        <Show when={item()} keyed>
          {(current) => (
            <span class="diff-preview-meta">
              <span class="change-status" data-status={current.status}>
                {changeStatusLabel(current.status, current.previousPath)}
              </span>
              <Show when={current.evidence.kind === "complete"}>
                <ChangeLineStats additions={current.additions} deletions={current.deletions} isText={current.isText} />
              </Show>
            </span>
          )}
        </Show>
        <div class="diff-preview-header-actions">
          <Show when={props.filePosition && props.filePosition.total > 1 && props.onPrevFile && props.onNextFile}>
            <div class="diff-preview-file-nav" data-ui="diff-preview-file-nav">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="diff-preview-prev-file"
                title={`${t("diff.prev_file")} (Alt+↑)`}
                aria-label={t("diff.prev_file")}
                onClick={() => props.onPrevFile?.()}
              >
                <Icon name="chevron-up" size="compact" />
              </Button>
              <span class="diff-preview-file-nav__count" data-ui="diff-preview-file-position" role="status">
                {`${(props.filePosition!.index + 1).toLocaleString(localeTag())} / ${props.filePosition!.total.toLocaleString(localeTag())}`}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="diff-preview-next-file"
                title={`${t("diff.next_file")} (Alt+↓)`}
                aria-label={t("diff.next_file")}
                onClick={() => props.onNextFile?.()}
              >
                <Icon name="chevron-down" size="compact" />
              </Button>
            </div>
          </Show>
          <Show when={props.onToggleViewed}>
            {(toggleViewed) => (
              <Button
                class="diff-preview-viewed-btn"
                type="button"
                variant="outline"
                size="sm"
                tone={props.viewed ? "accent" : "neutral"}
                data-ui="diff-preview-viewed-toggle"
                data-viewed={props.viewed ? "true" : undefined}
                aria-pressed={Boolean(props.viewed)}
                title={t(props.viewed ? "diff.unmark_viewed" : "diff.mark_viewed_hint")}
                onClick={() => toggleViewed()()}
              >
                <Icon name="check" size="compact" />
                {t(props.viewed ? "diff.viewed" : "diff.mark_viewed")}
              </Button>
            )}
          </Show>
          <Button
            class="diff-preview-copy-patch"
            type="button"
            variant="outline"
            size="sm"
            tone={patchClipboard.copied() ? "accent" : "neutral"}
            data-ui="diff-preview-copy-patch"
            data-copied={patchClipboard.copied() ? "true" : undefined}
            disabled={!canCopyPatch()}
            aria-disabled={patchClipboard.pending() || undefined}
            aria-busy={patchClipboard.pending() || undefined}
            title={patchClipboard.copied() ? t("diff.patch_copied") : t("diff.copy_patch_hint")}
            onClick={() => {
              if (canCopyPatch() && !patchClipboard.pending()) void patchClipboard.copy()
            }}
          >
            <Icon name={patchClipboard.copied() ? "check" : "copy"} size="compact" />
            {t(patchClipboard.copied() ? "diff.patch_copied" : "diff.copy_patch")}
          </Button>
          <Button
            class="diff-preview-open-file"
            type="button"
            variant="outline"
            size="sm"
            tone="accent"
            disabled={!props.currentFilePath || !props.directory.trim() || fileEditorReserved()}
            aria-disabled={opening() || undefined}
            aria-busy={opening() || undefined}
            aria-label={
              props.currentFilePath
                ? `${t("diff.open_current_file")}: ${filePathLabel(props.currentFilePath)}`
                : t("diff.open_current_file")
            }
            title={t("diff.open_current_file_split_hint")}
            onClick={(event) => {
              if (!opening()) void openCurrentFile(undefined, event.altKey)
            }}
          >
            <Icon name={opening() ? "loading" : fileIconName(props.currentFilePath)} />
            {t("diff.open_current_file")}
          </Button>
          <Button
            class="diff-preview-ask-ai"
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            data-ui="diff-preview-ask-ai"
            disabled={!item()}
            title={t("diff.ask_ai_hint")}
            onClick={() => {
              const current = item()
              if (!current) return
              const text = formatDiffContextForChat({
                path: current.openPath || current.file,
                status: current.status,
                additions: current.additions,
                deletions: current.deletions,
                patch: current.gitPatch,
                before: current.before,
                after: current.after,
              })
              if (text) setChatUnavailable(!sendContextToChat(text))
            }}
          >
            <Icon name="quotation" size="compact" />
            {t("diff.ask_ai")}
          </Button>
        </div>
      </>
    )
  })

  return (
    <Panel ref={(el) => { panelEl = el }} class="diff-preview-panel" header={headerContent()}>
      <Show when={chatUnavailable()}><Feedback tone="error">{t("browser_preview.live.chat_unavailable")}</Feedback></Show>
      <Show when={pathClipboard.failure() ?? patchClipboard.failure()}>
        {(failure) => (
          <Feedback tone="error" data-ui="diff-preview-copy-error" title={t("clipboard.copy_failed")} details={failure().details}>
            {failure().message}
          </Feedback>
        )}
      </Show>
      <Show when={openFailure()}>
        <Feedback tone="error" details={formatErrorDetails(openFailure()!.error)}>
          {t("diff.open_current_file_failed")}
        </Feedback>
      </Show>
      <Show
        when={props.target?.filePath}
        fallback={
          <div class="diff-preview-empty">
            <p class="empty-hint">{t("diff.select_file")}</p>
          </div>
        }
      >
        <Show
          when={!loading()}
          fallback={
            <div class="diff-preview-empty">
              <p class="empty-hint">{t("diff.loading")}</p>
            </div>
          }
        >
          <Show
            when={!change.error}
            fallback={
              <div class="diff-preview-empty">
                <Feedback
                  tone="error"
                  details={formatErrorDetails(change.error)}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="diff-preview-retry"
                      aria-disabled={change.loading || undefined}
                      aria-busy={change.loading || undefined}
                      onClick={() => {
                        if (!change.loading) void refetch()
                      }}
                    >
                      {t(change.loading ? "common.retrying" : "common.retry")}
                    </Button>
                  }
                >
                  {t("diff.preview_load_failed")}
                </Feedback>
              </div>
            }
          >
            <Show
              when={item()}
              keyed
              fallback={
                <div class="diff-preview-empty">
                  <p class="empty-hint">{t("diff.no_preview")}</p>
                </div>
              }
            >
              {(current) => (
                <div
                  class="diff-preview-body"
                  classList={{
                    "diff-preview-body--text":
                      hasDiffBody(current) && isKnownTextDiff(current) && current.before !== current.after,
                  }}
                  onFocusIn={() => {
                    focusInDiffBody = true
                  }}
                  onFocusOut={(event) => {
                    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
                      focusInDiffBody = false
                    }
                  }}
                >
                  <Show
                    when={
                      current.evidence.kind === "incomplete" &&
                      props.groups?.some(
                        (group) => group.id === props.target?.groupID && group.observationKind === "tool_interval",
                      )
                    }
                    fallback={
                      <>
                        <Show when={historical()} keyed>
                          {(target) => {
                            const before = target.side === "before"
                            const path = before ? current.previousPath || current.file : current.file
                            const title = () => `${t(before ? "diff.recorded_before" : "diff.recorded_after")} · ${path} · ${target.line.toLocaleString(localeTag())}`
                            const mode = props.gitScope
                            const [reading, setReading] = createSignal(!!mode && !fullHistory)
                            const [failure, setFailure] = createSignal<{ cause?: unknown }>()
                            if (mode && !fullHistory) {
                              const controller = new AbortController()
                              const { signal } = controller
                              onCleanup(() => controller.abort())
                              void loadHistoricalFileSides({
                                mode, file: current.file, directory: props.directory, signal,
                                authority: captureApiAuthority(),
                              }).then(sides => {
                                if (signal.aborted) return
                                if (sides) fullHistory = sides
                                else setFailure({})
                              }, cause => {
                                if (!signal.aborted) setFailure({ cause })
                              }).finally(() => {
                                if (!signal.aborted) setReading(false)
                              })
                            }
                            return (
                              <Dialog open wide title={title()} onClose={() => setHistorical(undefined)}>
                                <div class="diff-historical-reader">
                                  <Show when={!reading()} fallback={<p role="status">{t("diff.loading")}</p>}>
                                    <Show when={failure()}>
                                      {issue => (
                                        <Feedback tone="warning" details={issue().cause ? formatErrorDetails(issue().cause) : undefined}>
                                          {t("diff.incomplete.excerpt")}
                                        </Feedback>
                                      )}
                                    </Show>
                                    <CodeEditor
                                      readOnly
                                      path={path}
                                      ariaLabel={title()}
                                      value={fullHistory?.[target.side] ?? current[target.side] ?? ""}
                                      lineRange={{ startLine: target.line, endLine: target.line }}
                                      onValueChange={() => undefined}
                                    />
                                  </Show>
                                </div>
                              </Dialog>
                            )
                          }}
                        </Show>
                        <DiffView
                          item={current}
                          git={props.git}
                          gitScope={props.gitScope}
                          completeVersionSource={
                            current.vcsDiffMode
                              ? {
                                  requestKey: diffVersionRequestKey({
                                    directory: props.directory,
                                    mode: current.vcsDiffMode,
                                    file: current.file,
                                    patch: current.gitPatch ?? `${current.before ?? ""}\0${current.after ?? ""}`,
                                  }),
                                  load: async (signal) => {
                                    if (fullHistory) return fullHistory
                                    const sides = await loadHistoricalFileSides({
                                      mode: current.vcsDiffMode!,
                                      file: current.file,
                                      directory: props.directory,
                                      signal,
                                      authority: captureApiAuthority(),
                                    })
                                    if (!signal.aborted && sides) fullHistory = sides
                                    return sides
                                  },
                                }
                              : undefined
                          }
                          onOpenLine={openDiffLine}
                          onCommentLine={(payload) => {
                            const text = formatDiffLineCommentForChat({
                              path: current.openPath || current.file,
                              line: payload.line,
                              side: payload.side,
                              lineText: payload.lineText,
                              comment: payload.comment,
                            })
                            return !!text && sendContextToChat(text)
                          }}
                        />
                      </>
                    }
                  >
                    <RecordedToolComparisons item={current} />
                  </Show>
                </div>
              )}
            </Show>
          </Show>
        </Show>
      </Show>
    </Panel>
  )
}
