// ── DiffView ──
// Shared unified diff renderer (jsdiff + revealable context). Extracted from
// ChangesPanel so both the inline file list and the workspace diff preview
// render the same visuals from a single source.

import { allowsMotion } from "../utils/motion"
import { parseUnifiedHunks, buildSingleHunkPatch, type UnifiedHunk } from "../utils/git-hunk-patch"
import type { GitReviewActions, GitScope } from "../services/diff"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { createEffect, createMemo, createSignal, For, lazy, on, onCleanup, Show, Suspense, untrack } from "solid-js"
import { resolveDiffEmptyMessageKey } from "../utils/diff-empty-message"
import { localeTag, t, tc } from "../utils/i18n"
import { formatErrorDetails, formatErrorSummary } from "../utils/error-details"
import { isImeKeyboardEvent } from "../utils/keyboard"
import { downloadBlob } from "../services/file-download"
import { reportError } from "../services/diagnostics"
import { compareText } from "../utils/text-comparison"
import { pendingHunks } from "../utils/document-review"
import { MarkdownComparison } from "./MarkdownComparison"
import {
  richDiffFromParts,
  buildSplitDiffRows,
  collapseRichDiffLines,
  collapseSplitDiffRows,
  type RichDiffLine,
  type SplitDiffRow,
} from "../utils/inline-diff"
import type { FileChange } from "../utils/file-change"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import type { CodeEditorNavigation } from "./ui/CodeEditor"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import {
  resolveVersionReaderState,
  type DiffVersionLoadState,
  type DiffVersionSides,
} from "./diff-version-source"
import { SegmentedControl } from "./ui/SegmentedControl"
import {
  sharedDiffViewMode,
  sharedDiffIgnoreWhitespace,
  sharedDiffWordWrap,
  setSharedDiffViewMode,
  setSharedDiffIgnoreWhitespace,
  setSharedDiffWordWrap,
} from "./DiffView.preferences"
import {
  type DiffLineCommentPayload,
  type ActiveLineCommentTarget,
  DiffLineRow,
  SplitDiffRowView,
  DiffContext,
} from "./DiffView.rows"
import { lineEndingLabels, type DocumentDiff, HunkActions } from "./DiffView.hunks"
import { TextChangeExcerpt, RecordedFileVersions } from "./DiffView.recorded"

export type { DiffLineCommentPayload } from "./DiffView.rows"
export { changeStatusLabel, ChangeLineStats } from "./DiffView.stats"

const ComparisonCodeEditor = lazy(async () => ({ default: (await import("./ui/CodeEditor")).CodeEditor }))

export type { FileChange, FileChangeReceipt } from "../utils/file-change"

// ── DiffView component ──

interface CompleteVersionSource {
  requestKey: string
  load: (signal: AbortSignal) => Promise<DiffVersionSides | null>
}

interface DiffViewProps {
  git?: GitReviewActions
  gitScope?: GitScope
  completeVersionSource?: CompleteVersionSource
  item: FileChange
  editLabel?: string
  onOpenLine?: (line: number, options?: { split?: boolean }) => void
  onCommentLine?: (payload: DiffLineCommentPayload) => boolean
}

export function DiffView(props: DiffViewProps) {
  const text = createMemo(() => {
    const item = props.item
    return item.evidence.kind === "complete" && item.isText === true &&
      typeof item.before === "string" && typeof item.after === "string"
      ? { before: item.before, after: item.after }
      : undefined
  })
  const emptyMessage = createMemo(() => t(resolveDiffEmptyMessageKey(props.item, props.gitScope)))
  const recordedFile = createMemo(() =>
    props.item.evidence.kind === "complete" ? props.item.afterAttachment : undefined,
  )

  return (
    <Show
      when={text()}
      fallback={
        <Show when={recordedFile()} fallback={
          <Show when={props.item.excerpt} fallback={<div class="diff-empty"><p class="empty-hint">{emptyMessage()}</p></div>}>
            {(excerpt) => <TextChangeExcerpt value={excerpt()} />}
          </Show>
        }>
          {(file) => <RecordedFileVersions file={file()} before={props.item.beforeAttachment} editLabel={props.editLabel} />}
        </Show>
      }
    >
      {(value) => (
        <div class="diff-comparison">
          <TextDiffView
            git={props.git}
            gitScope={props.gitScope}
            gitPatch={props.item.gitPatch}
            completeVersionSource={props.completeVersionSource}
            before={value().before}
            after={value().after}
            path={props.item.openPath}
            beforePath={props.item.previousPath}
            showLineHeader
            onOpenLine={props.onOpenLine}
            onCommentLine={props.onCommentLine}
          />
        </div>
      )}
    </Show>
  )
}

/** File editors may supply a versioned review. Receipt and Git actions stay independent. */
export function TextDiffView(props: {
  document?: DocumentDiff
  git?: GitReviewActions
  gitScope?: GitScope
  gitPatch?: string
  completeVersionSource?: CompleteVersionSource
  before: string
  after: string
  path?: string
  beforePath?: string
  beforeLabel?: string
  afterLabel?: string
  showLineHeader?: boolean
  onOpenLine?: (line: number, options?: { split?: boolean }) => void
  onCommentLine?: (payload: DiffLineCommentPayload) => boolean
  onRegisterFind?: (trigger: (() => void) | undefined) => void
}) {
  let diffContainerEl: HTMLElement | undefined
  let commentReturnFocusEl: HTMLButtonElement | undefined
  const [readerOpen, setReaderOpen] = createSignal(false)
  const viewMode = sharedDiffViewMode
  const setViewMode = setSharedDiffViewMode
  const file = () => props.gitPatch ? undefined : props.document
  const rendered = () => file()?.rendered
  const ignoreWhitespace = () => file()?.data.ignoreWhitespace ?? sharedDiffIgnoreWhitespace()
  const setIgnoreWhitespace = (value: boolean) => (file()?.setIgnoreWhitespace ?? setSharedDiffIgnoreWhitespace)(value)
  const wordWrap = sharedDiffWordWrap
  const setWordWrap = setSharedDiffWordWrap
  const [expandAllContext, setExpandAllContext] = createSignal(false)
  const [activeHunkIndex, setActiveHunkIndex] = createSignal(-1)
  const [activeCommentTarget, setActiveCommentTarget] = createSignal<ActiveLineCommentTarget | null>(null)
  const [version, setVersion] = createSignal<"before" | "after">("after")
  const [navigation, setNavigation] = createSignal<CodeEditorNavigation>()
  const [versionLoadState, setVersionLoadState] = createSignal<DiffVersionLoadState>({ status: "idle" })
  const beforeLabel = () => props.beforeLabel ?? t("artifact.diff.original")
  const afterLabel = () => props.afterLabel ?? t("artifact.diff.modified")
  const versionLabel = () => version() === "before" ? beforeLabel() : afterLabel()
  const versionPath = () => version() === "before" ? (props.beforePath ?? props.path) : props.path
  const readerState = createMemo(() =>
    resolveVersionReaderState({
      requiresFullLoad: Boolean(props.completeVersionSource),
      requestKey: props.completeVersionSource?.requestKey ?? "",
      loadState: versionLoadState(),
      fallbackBefore: props.before,
      fallbackAfter: props.after,
      side: version(),
    }),
  )
  const versionText = () => readerState().text
  createEffect(() => {
    const open = readerOpen()
    const source = props.completeVersionSource
    if (!open || !source) return
    const key = source.requestKey
    const current = untrack(versionLoadState)
    if (current.status === "ready" && current.requestKey === key) return
    const controller = new AbortController()
    const { signal } = controller
    setVersionLoadState({ status: "loading", requestKey: key })
    void source.load(signal).then(
      (sides) => {
        if (signal.aborted) return
        if (sides) setVersionLoadState({ status: "ready", requestKey: key, sides })
        else setVersionLoadState({ status: "unavailable", requestKey: key })
      },
      (cause) => {
        if (!signal.aborted) setVersionLoadState({ status: "unavailable", requestKey: key, cause })
      },
    )
    onCleanup(() => controller.abort())
  })
  const comparisonLabel = () => t("diff.text_comparison", { before: beforeLabel(), after: afterLabel() })
  const openReader = () => {
    setVersion("after")
    setReaderOpen(true)
  }
  const triggerFind = () => {
    if (readerOpen()) navigation()?.find()
    else openReader()
  }
  createEffect(() => {
    const register = props.onRegisterFind
    if (!register) return
    register(triggerFind)
    onCleanup(() => register(undefined))
  })
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return
    if (!event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault()
      event.stopPropagation()
      triggerFind()
      return
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && hasChanges() && !endings() && !readerOpen()) {
      const target = event.target
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      if (isEditable) return
      if (event.key === "]") {
        event.preventDefault()
        jumpToHunk(1)
      } else if (event.key === "[") {
        event.preventDefault()
        jumpToHunk(-1)
      }
    }
  }
  createEffect(on([readerOpen, navigation], ([open, current]) => {
    if (open && current) current.find()
  }))
  createEffect(on(() => [props.before, props.after, props.path, props.beforePath, props.completeVersionSource?.requestKey], () => {
    setReaderOpen(false)
    setVersionLoadState({ status: "idle" })
    setExpandAllContext(false)
    setActiveHunkIndex(-1)
    setActiveCommentTarget(null)
    commentReturnFocusEl = undefined
  }, { defer: true }))
  const gitLines = createMemo(() => {
    const first = new Map<RichDiffLine, UnifiedHunk>()
    const hunks = parseUnifiedHunks(props.gitPatch ?? "")
    const lines = hunks.flatMap((hunk, hunkIndex) => {
      let left = hunk.oldStart
      let right = hunk.newStart
      const rows: RichDiffLine[] = []
      for (const line of hunk.lines) {
        if (line.startsWith("\\")) continue
        const kind = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "context"
        rows.push({ kind, hunkIndex, left: kind === "add" ? "" : left++, right: kind === "del" ? "" : right++,
          text: line.slice(1).replace(/\r$/, "") })
      }
      if (rows[0]) first.set(rows[0], hunk)
      return rows
    })
    return { lines, first, hunkCount: hunks.length }
  })
  const gitHeader = (line?: RichDiffLine) => (
    <Show when={line && gitLines().first.get(line)}>
      {hunk => (
        <div class="git-hunk-header">
          <code tabIndex={0} title={hunk().header}>{hunk().header}</code>
          <Show when={props.gitScope}>
            {scope => (
              <Button type="button" variant="outline" tone="neutral" size="sm"
                aria-disabled={props.git?.busy || undefined}
                aria-busy={props.git?.busy || undefined}
                data-ui={scope() === "staged" ? "git-unstage-hunk" : "git-stage-hunk"}
                onClick={() => { if (!props.git?.busy) props.git?.index(scope(), { patch: buildSingleHunkPatch(props.path!, hunk()) }) }}>
                {t(scope() === "staged" ? "git_review.unstage_hunk" : "git_review.stage_hunk")}
              </Button>
            )}
          </Show>
        </div>
      )}
    </Show>
  )
  const comparison = createMemo(() => props.gitPatch ? undefined :
    file()?.data ?? compareText(props.before, props.after, ignoreWhitespace()))
  const endings = () => comparison()?.endings
  const richDiff = createMemo(() => props.gitPatch ? gitLines() : richDiffFromParts(comparison()?.parts))
  const ops = createMemo(() => viewMode() === "split" ? [] : collapseRichDiffLines(richDiff()?.lines ?? []))
  const splitOps = createMemo(() => viewMode() === "split"
    ? collapseSplitDiffRows(buildSplitDiffRows(richDiff()?.lines ?? [])) : [])
  const hasSkippedContext = createMemo(() => ops().some(row => row.kind === "skip") ||
    splitOps().some(row => row.kind === "skip"))
  const hunkCount = createMemo(() => richDiff()?.hunkCount ?? 0)
  const hasChanges = createMemo(() => hunkCount() > 0)

  const number = (line: number) => line.toLocaleString(localeTag())
  const selected = () => file() && hasChanges() ? Math.min(hunkCount() - 1, Math.max(0, activeHunkIndex())) : activeHunkIndex()
  const reviewHeader = (line?: RichDiffLine) => {
    const index = line?.hunkIndex
    if (index === undefined || !line || !file()) return
    const hunk = file()!.data.hunks[index]
    if (!hunk || (hunk.left.count ? line.left !== hunk.left.line : line.right !== hunk.right.line)) return
    return <HunkActions document={file()!} index={index} />
  }

  const lineActions = {
    get onOpenLine() { return props.onOpenLine },
    get canComment() { return Boolean(props.onCommentLine) },
    get activeCommentKey() { return activeCommentTarget()?.key },
    onStartComment(target: ActiveLineCommentTarget) {
      setActiveCommentTarget((current) => {
        if (current?.key === target.key) {
          commentReturnFocusEl = undefined
          return null
        }
        commentReturnFocusEl = target.trigger
        return target
      })
    },
    onSubmitComment(comment: string) {
      const current = activeCommentTarget()
      if (!current || !props.onCommentLine?.({
        line: current.line, side: current.side, lineText: current.lineText, comment,
      })) return false
      commentReturnFocusEl = undefined
      setActiveCommentTarget(null)
      return true
    },
    onCancelComment() {
      const target = commentReturnFocusEl
      const key = activeCommentTarget()?.key
      commentReturnFocusEl = undefined
      setActiveCommentTarget(null)
      queueMicrotask(() => {
        const trigger =
          target?.isConnected
            ? target
            : key
              ? diffContainerEl?.querySelector<HTMLButtonElement>(
                  `[data-ui="diff-line-comment-trigger"][data-comment-key="${CSS.escape(key)}"]`,
                )
              : undefined
        if (trigger?.isConnected) trigger.focus({ preventScroll: true })
        else diffContainerEl?.focus({ preventScroll: true })
      })
    },
  }
  const renderLine = (line: RichDiffLine) => (
    <>{gitHeader(line)}{reviewHeader(line)}
      <DiffLineRow line={line} activeHunk={line.hunkIndex !== undefined && line.hunkIndex === selected()} {...lineActions} />
    </>
  )
  const renderSplit = (row: SplitDiffRow) => (
    <>{gitHeader(row.left ?? row.right)}{reviewHeader(row.left ?? row.right)}
      <SplitDiffRowView row={row} activeHunk={row.hunkIndex !== undefined && row.hunkIndex === selected()} {...lineActions} />
    </>
  )

  const jumpToHunk = (delta: -1 | 1) => {
    const total = hunkCount()
    if (total === 0) return
    const current = selected()
    const next = current < 0 ? (delta > 0 ? 0 : total - 1) : (current + delta + total) % total
    setActiveHunkIndex(next)
    if (rendered()) return
    queueMicrotask(() => {
      const target = diffContainerEl?.querySelector<HTMLElement>(`[data-hunk="${next}"]`)
      if (!target) return
      const toolbarHeight = diffContainerEl?.querySelector<HTMLElement>(".diff-text-comparison__toolbar")?.getBoundingClientRect().height ?? 0
      if (toolbarHeight > 0) {
        target.style.scrollMarginTop = `${Math.ceil(toolbarHeight) + 8}px`
      }
      target.scrollIntoView({ block: "center", behavior: allowsMotion() ? "smooth" : "instant" })
      const focusTarget =
        target.querySelector<HTMLElement>('button:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? target
      if (focusTarget === target && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1")
      focusTarget.focus({ preventScroll: true })
    })
  }

  return (
    <section
      ref={(el) => {
        diffContainerEl = el
      }}
      class="diff-text-comparison"
      data-diff-layout={viewMode()}
      data-diff-wrap={wordWrap() ? "on" : "off"}
      role="region"
      tabIndex={0}
      aria-label={comparisonLabel()}
      aria-keyshortcuts="Control+f Meta+f [ ]"
      onKeyDown={handleKeyDown}
    >
      <div class="diff-text-comparison__toolbar">
        <Show when={file()?.review}>{review =>
          <span class="diff-pending" data-ui="review-pending-count" role="status">
            {t("review.pending", { count: number(pendingHunks(review())) })}
          </span>}
        </Show>
        <Show when={hasChanges() && !endings()}>
          <Show when={!rendered()}>
          <SegmentedControl<"unified" | "split">
            size="sm"
            value={viewMode()}
            ariaLabel={t("diff.view_mode")}
            options={[
              { value: "unified", label: t("diff.mode.unified") },
              { value: "split", label: t("diff.mode.split") },
            ]}
            onChange={setViewMode}
          />
          </Show>
          <div class="diff-hunk-nav">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="diff-hunk-prev"
              title={`${t("diff.prev_change")} ([)`}
              aria-label={t("diff.prev_change")}
              onClick={() => jumpToHunk(-1)}
            >
              <Icon name="chevron-up" size="compact" />
            </Button>
            <span class="diff-hunk-nav__count" role="status">
              {selected() >= 0
                ? t("diff.hunk_position", { current: number(selected() + 1), total: number(hunkCount()) })
                : tc("diff.hunk_total", hunkCount(), { total: number(hunkCount()) })}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="diff-hunk-next"
              title={`${t("diff.next_change")} (])`}
              aria-label={t("diff.next_change")}
              onClick={() => jumpToHunk(1)}
            >
              <Icon name="chevron-down" size="compact" />
            </Button>
          </div>
        </Show>
        <Show when={!props.gitPatch && !endings() && (hasChanges() || ignoreWhitespace())}>
          <Button
            type="button"
            variant={ignoreWhitespace() ? "outline" : "ghost"}
            size="sm"
            tone={ignoreWhitespace() ? "accent" : "neutral"}
            data-ui="diff-ignore-whitespace"
            aria-pressed={ignoreWhitespace()}
            title={t("diff.ignore_whitespace_hint")}
            onClick={() => {
              setIgnoreWhitespace(!ignoreWhitespace())
              setActiveHunkIndex(-1)
            }}
          >
            {t("diff.ignore_whitespace")}
          </Button>
        </Show>
        <Show when={!rendered() && !endings() && hasChanges()}>
          <Button
            type="button"
            variant={wordWrap() ? "outline" : "ghost"}
            size="sm"
            tone={wordWrap() ? "accent" : "neutral"}
            data-ui="diff-word-wrap"
            aria-pressed={wordWrap()}
            title={t("diff.word_wrap_hint")}
            onClick={() => setWordWrap(!wordWrap())}
          >
            {t("diff.word_wrap")}
          </Button>
        </Show>
        <Show when={!rendered() && !endings() && hasChanges() && hasSkippedContext()}>
          <Button
            type="button"
            variant={expandAllContext() ? "outline" : "ghost"}
            size="sm"
            tone={expandAllContext() ? "accent" : "neutral"}
            data-ui="diff-expand-all-context"
            aria-pressed={expandAllContext()}
            title={t(expandAllContext() ? "diff.collapse_context" : "diff.expand_all_context")}
            onClick={() => setExpandAllContext((current) => !current)}
          >
            <Icon name={expandAllContext() ? "minimize" : "maximize"} size="compact" decorative />
            {t(expandAllContext() ? "diff.collapse_context" : "diff.expand_all_context")}
          </Button>
        </Show>
        <Button type="button" variant="outline" size="sm" tone="neutral" onClick={openReader}
          aria-label={`${t("diff.find_version_text")} (Ctrl/Cmd+F)`}>
          <Icon name="search" size="compact" decorative />
          {t("diff.find_version_text")}
        </Button>
      </div>
      <Show when={comparison()?.kind === "changes" && file()?.data.reason}>
        <p class="diff-review-note">{t("file_editor.read_only")}</p>
      </Show>
      <Show when={!rendered() && (richDiff() as { limited?: boolean })?.limited}>
        <p class="diff-review-note">{t("review.inline_limit")}</p>
      </Show>
      <Show when={rendered() && file()?.data} keyed fallback={
      <Show when={endings()} fallback={
        <>
          <Show when={hasChanges()} fallback={
            <div class="diff-empty">
              <p class="empty-hint">
                {t(
                  comparison()?.kind === "budget" ? "diff.alignment_limit"
                    : comparison()?.kind === "whitespace" ? "diff.whitespace_only_hidden"
                    : "diff.empty_unchanged",
                )}
              </p>
            </div>
          }>
            <Show
              when={viewMode() === "split"}
              fallback={
                <>
                  <Show when={props.showLineHeader}>
                    <div class="diff-row diff-columns">
                      <div class="diff-gutter" aria-hidden="true" />
                      <div class="diff-num" aria-label={t("diff.before_line_hint")}>{t("diff.before_line")}</div>
                      <div class="diff-num" aria-label={t("diff.after_line_hint")}>{t("diff.after_line")}</div>
                      <div class="diff-code diff-columns__legend">
                        <span data-tone="del">− {t("files.status.deleted")}</span>
                        <span data-tone="add">+ {t("files.status.added")}</span>
                      </div>
                    </div>
                  </Show>
                  <div class="diff-lines">
                    <For each={ops()}>
                      {line => line.kind === "skip"
                        ? <DiffContext rows={line.lines} expandAll={expandAllContext()} render={renderLine} />
                        : renderLine(line)}
                    </For>
                  </div>
                </>
              }
            >
              <div class="diff-split-viewport">
                <Show when={props.showLineHeader}>
                  <div class="diff-split-header">
                    <div class="diff-split-header__side" data-tone="del">− {beforeLabel()}</div>
                    <div class="diff-split-header__side" data-tone="add">+ {afterLabel()}</div>
                  </div>
                </Show>
                <div class="diff-lines diff-lines--split">
                  <For each={splitOps()}>
                    {row => row.kind === "skip"
                      ? <DiffContext rows={row.rows} expandAll={expandAllContext()} render={renderSplit} />
                      : renderSplit(row)}
                  </For>
                </div>
              </div>
            </Show>
          </Show>
        </>
      }>
        {(changes) => (
          <table class="diff-line-endings">
            <caption>{t("diff.line_endings_changed")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("diff.line_endings_lines")}</th>
                <th scope="col">{t("diff.line_endings_before")}</th>
                <th scope="col">{t("diff.line_endings_after")}</th>
              </tr>
            </thead>
            <tbody>
              <For each={changes()}>
                {(range) => (
                  <tr>
                    <td>
                      {range.firstLine === range.lastLine
                        ? number(range.firstLine)
                        : `${number(range.firstLine)}–${number(range.lastLine)}`}
                    </td>
                    <td>{t(lineEndingLabels[range.before ?? "none"])}</td>
                    <td>{t(lineEndingLabels[range.after ?? "none"])}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        )}
      </Show>
      }>{data => <>
        <HunkActions document={file()!} index={selected()} />
        <MarkdownComparison data={data} index={selected()} left={beforeLabel()} right={afterLabel()} />
      </>}</Show>
      <Dialog open={readerOpen()} title={t("diff.find_version_text")} wide class="diff-version-dialog"
        onClose={() => setReaderOpen(false)}
        onOpenAutoFocus={(event) => event.preventDefault()}
        footer={<Button type="button" variant="outline" size="md" tone="neutral" onClick={() => setReaderOpen(false)}>
          {t("common.close")}
        </Button>}>
        <div
          class="diff-version-reader"
          onKeyDown={handleKeyDown}
          ref={(node) => {
            const onCaptureKeyDown = (event: KeyboardEvent) => {
              if (
                event.key === "Escape" &&
                !event.defaultPrevented &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.shiftKey
              ) {
                event.preventDefault()
                event.stopPropagation()
                setReaderOpen(false)
              }
            }
            node.addEventListener("keydown", onCaptureKeyDown, { capture: true })
            onCleanup(() => node.removeEventListener("keydown", onCaptureKeyDown, { capture: true }))
          }}
        >
          <div class="diff-version-reader__context">
            <Show when={versionPath()}>{(path) => <p class="diff-version-reader__path">{filePathLabel(path())}</p>}</Show>
            <p class="diff-version-reader__hint">{t("diff.find_version_hint")}</p>
          </div>
          <div class="diff-version-reader__toolbar">
            <SegmentedControl<"before" | "after"> value={version()} onChange={setVersion}
              ariaLabel={t("diff.select_version")}
              options={[{ value: "before", label: beforeLabel() }, { value: "after", label: afterLabel() }]} />
            <Button type="button" variant="outline" size="sm" tone="neutral" disabled={!readerState().canSearch || !navigation()}
              onClick={() => navigation()?.find()}>{t("code_editor.find")}</Button>
            <Button type="button" variant="outline" size="sm" tone="neutral" disabled={!readerState().canSearch || !navigation()}
              onClick={() => navigation()?.goToLine()}>{t("code_editor.go_to_line")}</Button>
            <Show when={versionPath()}>{(path) => (
              <Button type="button" variant="outline" size="sm" tone="neutral"
                disabled={!readerState().canDownload}
                title={t("diff.download_version_text_hint")}
                aria-label={t("diff.download_version_text_named", { version: versionLabel(), name: filePathLabel(path()) })}
                onClick={() => {
                  if (!readerState().canDownload) return
                  void downloadBlob(new Blob([versionText()], { type: "text/plain;charset=utf-8" }), path()).catch((error) => {
                  reportError({
                    id: "diff-version-download",
                    title: t("common.error"),
                    message: formatErrorSummary(error),
                    details: formatErrorDetails(error),
                  })
                  })
                }}>
                <Icon name="download" size="compact" decorative />
                {t("diff.download_version_text")}
              </Button>
            )}</Show>
          </div>
          <Show
            when={readerState().ready}
            fallback={
              <Show
                when={readerState().unavailable}
                fallback={<p role="status">{t("diff.loading")}</p>}
              >
                <Feedback
                  tone="warning"
                  data-ui="diff-version-unavailable"
                  details={readerState().cause ? formatErrorDetails(readerState().cause) : undefined}
                >
                  {t("diff.incomplete.excerpt")}
                </Feedback>
              </Show>
            }
          >
            <Suspense fallback={<p role="status">{t("common.loading")}</p>}>
              <ComparisonCodeEditor class="diff-version-reader__editor" value={versionText()}
                path={versionPath() ?? ""} ariaLabel={[versionPath() ? filePathLabel(versionPath()!) : "", versionLabel()].filter(Boolean).join(" · ")}
                readOnly onValueChange={() => {}} onNavigationReady={setNavigation} />
            </Suspense>
          </Show>
        </div>
      </Dialog>
    </section>
  )
}
