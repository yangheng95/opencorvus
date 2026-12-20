// ── DiffView ──
// Shared unified diff renderer (jsdiff + revealable context). Extracted from
// ChangesPanel so both the inline file list and the workspace diff preview
// render the same visuals from a single source.

import { diffChars } from "diff"
import { parseUnifiedHunks, buildSingleHunkPatch, type UnifiedHunk } from "../utils/git-hunk-patch"
import type { GitReviewActions, GitScope } from "../services/diff"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { createEffect, createMemo, createSignal, For, lazy, on, Show, Suspense } from "solid-js"
import { VList } from "virtua/solid"
import { localeTag, t, tc } from "../utils/i18n"
import { downloadBlob } from "../services/file-download"
import { reportError } from "../services/diagnostics"
import { openAttachmentPreview } from "../services/attachment-preview"
import type { StoredAttachmentReference } from "../services/attachment-reference"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { compareLineEndings, type ComparisonHunk, type TextComparison } from "../utils/text-comparison"
import { pendingHunks, type DocumentReview } from "../utils/document-review"
import { MarkdownComparison } from "./MarkdownComparison"
import {
  buildRichDiffLines,
  richDiffFromParts,
  buildSplitDiffRows,
  collapseRichDiffLines,
  collapseSplitDiffRows,
  type InlineDiffSegment,
  type RichDiffLine,
  type SplitDiffRow,
} from "../utils/inline-diff"
import type { ConversationDeferredToolState, ToolTextExcerpt } from "@opencorvus-ai/transport-protocol"
import { Disclosure } from "./ui/Disclosure"
import { OriginalFileDownload } from "./OriginalFileDownload"
import { storedFilePresentation } from "./FilePart"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import type { CodeEditorNavigation } from "./ui/CodeEditor"
import { Dialog } from "./ui/Dialog"
import { SegmentedControl } from "./ui/SegmentedControl"

const ComparisonCodeEditor = lazy(async () => ({ default: (await import("./ui/CodeEditor")).CodeEditor }))

// ── Types ──

export type FileChangeReceipt =
  | {
      sessionID: string
      messageID: string
      partID: string
      fileIndex?: number
      directory?: string
      deferredState?: ConversationDeferredToolState
    }
  | { artifactID: string; fileIndex: number }
  | { sessionID: string; fileIndex: number }

export type FileChangeIncompleteReason =
  | "binary_versions"
  | "excerpt"
  | "missing_endpoints"
  | "saved_session_flags_missing"
  | "path_only"
  | "deferred"
  | "missing_message_facts"
  | "ambiguous_tool_step"
  | "non_normal_step"
  | "intervening_tool"
  | "changed_input_batch"
  | "endpoint_discontinuity"
  | "unsupported_lifecycle"
  | "conflicting_receipt"
  | "unknown_resource"

export type FileChangeEvidence =
  | { kind: "complete"; receipts: readonly FileChangeReceipt[] }
  | { kind: "incomplete"; reason: FileChangeIncompleteReason; receipts: readonly FileChangeReceipt[] }

export interface FileChange {
  gitPatch?: string
  /** Comparison identity; a rename includes both original and target labels. */
  file: string
  /** Actual current-file destination, resolved within the owning project. */
  openPath: string
  /** Recorded source path when the Tool moved this file. */
  previousPath?: string
  status?: "added" | "deleted" | "modified"
  additions: number | null
  deletions: number | null
  evidence: FileChangeEvidence
  before?: string
  after?: string
  isText?: boolean
  beforeObject?: { oid: string; bytes: number } | null
  afterObject?: { oid: string; bytes: number } | null
  /** Exact immutable versions recorded by one attachment write. */
  beforeAttachment?: StoredAttachmentReference
  afterAttachment?: StoredAttachmentReference
  excerpt?: ToolTextExcerpt
}

const LONG_DIFF_RUN = 80
const DIFF_VIEW_MODE_STORAGE_KEY = "opencorvus.diff.viewMode"
const DIFF_IGNORE_WHITESPACE_STORAGE_KEY = "opencorvus.diff.ignoreWhitespace"
const DIFF_WORD_WRAP_STORAGE_KEY = "opencorvus.diff.wordWrap"

function readStoredDiffViewMode(): "unified" | "split" {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(DIFF_VIEW_MODE_STORAGE_KEY) : null
    return raw === "split" ? "split" : "unified"
  } catch {
    return "unified"
  }
}

function readStoredDiffIgnoreWhitespace(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(DIFF_IGNORE_WHITESPACE_STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

function readStoredDiffWordWrap(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem(DIFF_WORD_WRAP_STORAGE_KEY) !== "0"
  } catch {
    return true
  }
}

const [sharedDiffViewMode, setSharedDiffViewModeSignal] = createSignal<"unified" | "split">(readStoredDiffViewMode())
const [sharedDiffIgnoreWhitespace, setSharedDiffIgnoreWhitespaceSignal] = createSignal<boolean>(
  readStoredDiffIgnoreWhitespace(),
)
const [sharedDiffWordWrap, setSharedDiffWordWrapSignal] = createSignal<boolean>(readStoredDiffWordWrap())

function setSharedDiffViewMode(mode: "unified" | "split"): void {
  setSharedDiffViewModeSignal(mode)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DIFF_VIEW_MODE_STORAGE_KEY, mode)
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function setSharedDiffIgnoreWhitespace(ignore: boolean): void {
  setSharedDiffIgnoreWhitespaceSignal(ignore)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DIFF_IGNORE_WHITESPACE_STORAGE_KEY, ignore ? "1" : "0")
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function setSharedDiffWordWrap(wrap: boolean): void {
  setSharedDiffWordWrapSignal(wrap)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DIFF_WORD_WRAP_STORAGE_KEY, wrap ? "1" : "0")
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export interface DiffLineCommentPayload {
  line: number
  side: "before" | "after"
  lineText: string
  comment: string
}

interface ActiveLineCommentTarget {
  key: string
  line: number
  side: "before" | "after"
  lineText: string
}

function InlineCommentComposer(props: {
  target: ActiveLineCommentTarget
  onSubmit: (comment: string) => boolean
  onCancel: () => void
}) {
  const [draft, setDraft] = createSignal("")
  const [unavailable, setUnavailable] = createSignal(false)
  let boxRef: HTMLDivElement | undefined
  let inputRef: HTMLTextAreaElement | undefined
  createEffect(() => {
    queueMicrotask(() => {
      boxRef?.scrollIntoView({ block: "nearest", behavior: "smooth" })
      inputRef?.focus({ preventScroll: true })
    })
  })
  const submit = () => {
    const text = draft().trim()
    if (!text) return
    setUnavailable(!props.onSubmit(text))
  }
  return (
    <div
      ref={(el) => {
        boxRef = el
      }}
      class="diff-inline-comment"
      data-ui="diff-inline-comment-box"
    >
      <Show when={unavailable()}><span role="alert">{t("browser_preview.live.chat_unavailable")}</span></Show>
      <div class="diff-inline-comment__header">
        <span class="diff-inline-comment__label">
          {t("diff.comment_line_label", { line: props.target.line.toLocaleString(localeTag()) })}
        </span>
      </div>
      <textarea
        ref={(el) => {
          inputRef = el
        }}
        class="diff-inline-comment__input"
        data-ui="diff-inline-comment-input"
        rows={2}
        value={draft()}
        placeholder={t("diff.comment_placeholder")}
        aria-label={t("diff.comment_placeholder")}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            props.onCancel()
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            event.stopPropagation()
            submit()
          }
        }}
      />
      <div class="diff-inline-comment__actions">
        <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={props.onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          variant="solid"
          size="sm"
          tone="accent"
          data-ui="diff-inline-comment-submit"
          disabled={!draft().trim()}
          onClick={submit}
        >
          <Icon name="quotation" size="compact" />
          <span>{t("diff.send_comment_to_chat")}</span>
        </Button>
      </div>
    </div>
  )
}

function DiffCodeSegments(props: { line: RichDiffLine }) {
  return (
    <Show when={props.line.segments && props.line.segments.length > 0} fallback={props.line.text || " "}>
      <For each={props.line.segments}>
        {(segment: InlineDiffSegment) =>
          segment.changed ? (
            <mark class="diff-inline-mark" data-kind={props.line.kind}>
              {segment.text}
            </mark>
          ) : (
            segment.text
          )
        }
      </For>
    </Show>
  )
}

function DiffLineRow(props: {
  line: RichDiffLine
  activeHunk?: boolean
  onOpenLine?: (line: number, options?: { split?: boolean }) => void
  canComment?: boolean
  activeCommentKey?: string
  onStartComment?: (target: ActiveLineCommentTarget) => void
  onSubmitComment?: (comment: string) => boolean
  onCancelComment?: () => void
}) {
  const numericLine = () => {
    const raw = props.line.kind === "del" ? props.line.left : props.line.right || props.line.left
    const parsed = Number.parseInt(String(raw ?? ""), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  const commentSide = (): "before" | "after" => (props.line.kind === "del" ? "before" : "after")
  const commentKey = () => {
    const num = numericLine()
    return num ? `u:${commentSide()}:${num}` : ""
  }
  const openableLine = () => {
    const raw = props.line.right || props.line.left
    const parsed = Number.parseInt(String(raw ?? ""), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  const isCommenting = () => Boolean(commentKey() && props.activeCommentKey === commentKey())

  return (
    <>
      <div
        class="diff-row"
        data-kind={props.line.kind}
        data-hunk={props.line.hunkIndex}
        data-active-hunk={props.activeHunk ? "true" : undefined}
      >
        <div class="diff-gutter">
          <Show
            when={props.canComment && numericLine()}
            fallback={props.line.kind === "add" ? "+" : props.line.kind === "del" ? "-" : " "}
          >
            {(lineNum) => (
              <>
                <span class="diff-gutter__sign">
                  {props.line.kind === "add" ? "+" : props.line.kind === "del" ? "-" : " "}
                </span>
                <button
                  type="button"
                  class="diff-gutter__comment-btn"
                  data-ui="diff-line-comment-trigger"
                  title={t("diff.comment_on_line", { line: lineNum().toLocaleString(localeTag()) })}
                  aria-label={t("diff.comment_on_line", { line: lineNum().toLocaleString(localeTag()) })}
                  onClick={() =>
                    props.onStartComment?.({
                      key: commentKey(),
                      line: lineNum(),
                      side: commentSide(),
                      lineText: props.line.text,
                    })
                  }
                >
                  +
                </button>
              </>
            )}
          </Show>
        </div>
        <div class="diff-num">{props.line.left}</div>
        <div class="diff-num">
          <Show when={props.onOpenLine && openableLine()} fallback={props.line.right}>
            {(lineNum) => (
              <button
                type="button"
                class="diff-num-btn"
                data-ui="diff-open-line"
                title={t("diff.open_line_in_editor", { line: lineNum().toLocaleString(localeTag()) })}
                onClick={(event) => props.onOpenLine?.(lineNum(), event.altKey ? { split: true } : undefined)}
              >
                {props.line.right || props.line.left}
              </button>
            )}
          </Show>
        </div>
        <div class="diff-code">
          <DiffCodeSegments line={props.line} />
        </div>
      </div>
      <Show when={isCommenting() && numericLine()}>
        {(lineNum) => (
          <InlineCommentComposer
            target={{
              key: commentKey(),
              line: lineNum(),
              side: commentSide(),
              lineText: props.line.text,
            }}
            onSubmit={(comment) => props.onSubmitComment?.(comment) === true}
            onCancel={() => props.onCancelComment?.()}
          />
        )}
      </Show>
    </>
  )
}

function SplitDiffRowView(props: {
  row: SplitDiffRow
  activeHunk?: boolean
  onOpenLine?: (line: number, options?: { split?: boolean }) => void
  canComment?: boolean
  activeCommentKey?: string
  onStartComment?: (target: ActiveLineCommentTarget) => void
  onSubmitComment?: (comment: string) => boolean
  onCancelComment?: () => void
}) {
  const left = () => props.row.left
  const right = () => props.row.right
  const parseNum = (raw: string | number | undefined) => {
    const parsed = Number.parseInt(String(raw ?? ""), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  const leftNum = () => parseNum(left()?.left)
  const rightNum = () => parseNum(right()?.right)
  const leftKey = () => (leftNum() ? `s:before:${leftNum()}` : "")
  const rightKey = () => (rightNum() ? `s:after:${rightNum()}` : "")
  const activeTarget = (): ActiveLineCommentTarget | undefined => {
    if (rightKey() && props.activeCommentKey === rightKey() && rightNum()) {
      return { key: rightKey(), line: rightNum()!, side: "after", lineText: right()?.text ?? "" }
    }
    if (leftKey() && props.activeCommentKey === leftKey() && leftNum()) {
      return { key: leftKey(), line: leftNum()!, side: "before", lineText: left()?.text ?? "" }
    }
    return undefined
  }
  return (
    <>
      <div
        class="diff-split-row"
        data-kind={props.row.kind}
        data-hunk={props.row.hunkIndex}
        data-active-hunk={props.activeHunk ? "true" : undefined}
      >
        <div class="diff-split-cell" data-side="left" data-kind={left()?.kind ?? "empty"}>
          <div class="diff-num">
            <Show when={props.onOpenLine && leftNum()} fallback={left()?.left ?? ""}>
              {(num) => (
                <button
                  type="button"
                  class="diff-num-btn"
                  data-ui="diff-open-line"
                  title={t("diff.open_line_in_editor", { line: num().toLocaleString(localeTag()) })}
                  onClick={(event) => props.onOpenLine?.(num(), event.altKey ? { split: true } : undefined)}
                >
                  {left()?.left}
                </button>
              )}
            </Show>
          </div>
          <div class="diff-gutter">
            <Show when={props.canComment && leftNum()} fallback={left()?.kind === "del" ? "-" : " "}>
              {(num) => (
                <>
                  <span class="diff-gutter__sign">{left()?.kind === "del" ? "-" : " "}</span>
                  <button
                    type="button"
                    class="diff-gutter__comment-btn"
                    data-ui="diff-line-comment-trigger"
                    title={t("diff.comment_on_line", { line: num().toLocaleString(localeTag()) })}
                    aria-label={t("diff.comment_on_line", { line: num().toLocaleString(localeTag()) })}
                    onClick={() =>
                      props.onStartComment?.({
                        key: leftKey(),
                        line: num(),
                        side: "before",
                        lineText: left()?.text ?? "",
                      })
                    }
                  >
                    +
                  </button>
                </>
              )}
            </Show>
          </div>
          <div class="diff-code">
            <Show when={left()}>{(line) => <DiffCodeSegments line={line()} />}</Show>
          </div>
        </div>
        <div class="diff-split-cell" data-side="right" data-kind={right()?.kind ?? "empty"}>
          <div class="diff-num">
            <Show when={props.onOpenLine && rightNum()} fallback={right()?.right ?? ""}>
              {(num) => (
                <button
                  type="button"
                  class="diff-num-btn"
                  data-ui="diff-open-line"
                  title={t("diff.open_line_in_editor", { line: num().toLocaleString(localeTag()) })}
                  onClick={(event) => props.onOpenLine?.(num(), event.altKey ? { split: true } : undefined)}
                >
                  {right()?.right}
                </button>
              )}
            </Show>
          </div>
          <div class="diff-gutter">
            <Show when={props.canComment && rightNum()} fallback={right()?.kind === "add" ? "+" : " "}>
              {(num) => (
                <>
                  <span class="diff-gutter__sign">{right()?.kind === "add" ? "+" : " "}</span>
                  <button
                    type="button"
                    class="diff-gutter__comment-btn"
                    data-ui="diff-line-comment-trigger"
                    title={t("diff.comment_on_line", { line: num().toLocaleString(localeTag()) })}
                    aria-label={t("diff.comment_on_line", { line: num().toLocaleString(localeTag()) })}
                    onClick={() =>
                      props.onStartComment?.({
                        key: rightKey(),
                        line: num(),
                        side: "after",
                        lineText: right()?.text ?? "",
                      })
                    }
                  >
                    +
                  </button>
                </>
              )}
            </Show>
          </div>
          <div class="diff-code">
            <Show when={right()}>{(line) => <DiffCodeSegments line={line()} />}</Show>
          </div>
        </div>
      </div>
      <Show when={activeTarget()}>
        {(target) => (
          <InlineCommentComposer
            target={target()}
            onSubmit={(comment) => props.onSubmitComment?.(comment) === true}
            onCancel={() => props.onCancelComment?.()}
          />
        )}
      </Show>
    </>
  )
}

function DiffContext(props: { lines: RichDiffLine[] }) {
  const [expanded, setExpanded] = createSignal(false)
  const label = () => {
    const kind = props.lines[0].kind
    const key = kind === "add"
      ? (expanded() ? "diff.hide_added" : "diff.show_added")
      : kind === "del"
        ? (expanded() ? "diff.hide_deleted" : "diff.show_deleted")
        : (expanded() ? "diff.hide_unchanged" : "diff.show_unchanged")
    return tc(key, props.lines.length, { count: props.lines.length.toLocaleString(localeTag()) })
  }
  return (
    <Disclosure.Root class="diff-context" open={expanded()} onOpenChange={setExpanded}>
      <Disclosure.Trigger class="diff-context__trigger">
        <span>{label()}</span>
      </Disclosure.Trigger>
      <Disclosure.Content class="diff-context__lines">
        <Show when={expanded()}>
          <Show when={props.lines.length > LONG_DIFF_RUN}
            fallback={<For each={props.lines}>{(line) => <DiffLineRow line={line} />}</For>}>
            <div class="diff-context__viewport">
              <VList data={props.lines} role="region" aria-label={label()} tabIndex={0}>
                {(line) => <DiffLineRow line={line} />}
              </VList>
            </div>
          </Show>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}

function SplitDiffContext(props: { rows: SplitDiffRow[] }) {
  const [expanded, setExpanded] = createSignal(false)
  const label = () => {
    const key = expanded() ? "diff.hide_unchanged" : "diff.show_unchanged"
    return tc(key, props.rows.length, { count: props.rows.length.toLocaleString(localeTag()) })
  }
  return (
    <Disclosure.Root class="diff-context" open={expanded()} onOpenChange={setExpanded}>
      <Disclosure.Trigger class="diff-context__trigger">
        <span>{label()}</span>
      </Disclosure.Trigger>
      <Disclosure.Content class="diff-context__lines">
        <Show when={expanded()}>
          <For each={props.rows}>{(row) => <SplitDiffRowView row={row} />}</For>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}

// ── Status label helper ──

export function changeStatusLabel(status: FileChange["status"], previousPath?: string): string {
  if (previousPath) return t("files.status.renamed")
  if (status === "added") return t("files.status.added")
  if (status === "deleted") return t("files.status.deleted")
  if (status === "modified") return t("files.status.modified")
  return t("files.status.changed")
}

export function ChangeLineStats(props: { additions: number | null; deletions: number | null; isText?: boolean; labelled?: boolean; aggregate?: boolean }) {
  const number = (value: number | null) => value?.toLocaleString(localeTag()) ?? ""
  const addedLabel = () => tc("diff.lines_added", props.additions!, { count: number(props.additions) })
  const deletedLabel = () => tc("diff.lines_deleted", props.deletions!, { count: number(props.deletions) })
  return (
    <Show
      when={props.additions !== null && props.deletions !== null}
      fallback={
        <span
          class="diff-dialog-stat"
          aria-label={props.isText === false ? t("diff.non_text") : t(props.aggregate ? "files.total_counts_unavailable" : "diff.counts_unavailable_detail")}
        >
          {props.isText === false ? t("diff.non_text_short") : t(props.aggregate ? "diff.total_counts_unavailable" : "diff.counts_unavailable")}
        </span>
      }
    >
      <span class="diff-dialog-stat" data-tone="add" aria-label={addedLabel()}>
        {props.labelled ? addedLabel() : `+${number(props.additions)}`}
      </span>
      <span class="diff-dialog-stat" data-tone="del" aria-label={deletedLabel()}>
        {props.labelled ? deletedLabel() : `-${number(props.deletions)}`}
      </span>
    </Show>
  )
}

// ── DiffView component ──

interface DiffViewProps {
  git?: GitReviewActions
  gitScope?: GitScope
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
  const emptyMessage = createMemo(() => {
    const it = props.item
    if (it.evidence.kind === "incomplete") return t(`diff.incomplete.${it.evidence.reason}`)
    if (it.isText === false) return t("diff.non_text")
    if (typeof it.before === "string" && typeof it.after === "string" && it.before === it.after) {
      return t("diff.empty_unchanged")
    }
    return t("diff.no_preview")
  })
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

function TextChangeExcerpt(props: { value: ToolTextExcerpt }) {
  const number = (value: number) => value.toLocaleString(localeTag())
  // Emphasis applies to the visible samples only, never to the reported line counts.
  const highlights = createMemo(() => {
    const { before, after } = props.value
    if (before && after) return diffChars(before, after, { maxEditLength: 128 })
  })
  const endings = createMemo(() => compareLineEndings(props.value.before, props.value.after))
  return (
    <section class="diff-excerpt">
      <Show when={props.value.before || props.value.after} fallback={
        <p class="empty-hint">{t("diff.empty_unchanged")}</p>
      }>
        <strong>{t("diff.excerpt_title", { line: number(props.value.firstLine) })}</strong>
        <span>{t("diff.excerpt_totals", {
          before: number(props.value.beforeLines), after: number(props.value.afterLines),
        })}</span>
        <For each={endings()}>{range =>
          <span>
            {number(props.value.firstLine + range.firstLine - 1)}
            {range.lastLine !== range.firstLine && "–" + number(props.value.firstLine + range.lastLine - 1)}
            {" · "}{t(lineEndingLabels[range.before ?? "none"])} → {t(lineEndingLabels[range.after ?? "none"])}
          </span>
        }</For>
        <For each={["before", "after"] as const}>{side =>
          <Show when={props.value[side]}>{sample =>
            <div data-side={side}>
              <strong>{t(side === "before" ? "artifact.diff.original" : "artifact.diff.modified")}</strong>
              <pre>
                <For each={highlights()} fallback={sample()}>{part => {
                  if (side === "before" ? part.added : part.removed) return null
                  return part.added || part.removed ? <mark>{part.value}</mark> : part.value
                }}</For>
              </pre>
            </div>
          }</Show>
        }</For>
      </Show>
    </section>
  )
}

function RecordedFileVersions(props: { file: StoredAttachmentReference; before?: StoredAttachmentReference; editLabel?: string }) {
  const title = () => t(props.before ? "diff.recorded_replacement" : "diff.recorded_file_title")
  const versions = createMemo(() => props.before
    ? [{ file: props.before, name: t("diff.recorded_before") }, { file: props.file, name: t("diff.recorded_after") }]
    : [{ file: props.file, name: title() }])
  const bytes = createMemo(() => new Intl.NumberFormat(localeTag(), { style: "unit", unit: "byte", unitDisplay: "long" }))
  return (
    <section class="diff-recorded-file" aria-label={props.editLabel ?? title()}>
      <Show when={!props.editLabel || !props.before}><strong>{title()}</strong></Show>
      <Show when={!props.editLabel}>
        <span class="diff-recorded-file__name">{props.file.filename}</span>
        <p class="empty-hint">{t(props.before ? "diff.recorded_replacement_detail" : "diff.recorded_file_detail")}</p>
      </Show>
      <For each={versions()}>{({ file, name }) => {
        const label = () => [file.filename, props.editLabel, name].filter(Boolean).join(t("card.meta_separator"))
        const previewable = file.mime && isStoredAttachmentUrl(file.url) &&
          storedFilePresentation({ type: "file", ...file }) !== "download"
        return (
          <div class="diff-recorded-file__row">
            <Show when={props.before}>
              <span class="diff-recorded-file__version">{name} · {bytes().format(file.size)}</span>
            </Show>
            <div class="diff-recorded-file__actions">
              <Show when={previewable}>
                <Button type="button" variant="outline" tone="accent" size="sm"
                  aria-label={`${t("diff.preview_recorded_file")} · ${label()}`}
                  onClick={(event) => openAttachmentPreview({
                    url: file.url, reference: file, label: label(), trigger: event.currentTarget,
                  })}>
                  {t(props.before ? "artifact.actions.preview" : "diff.preview_recorded_file")}
                </Button>
              </Show>
              <OriginalFileDownload url={file.url} name={file.filename} displayLabel={label()} />
            </div>
          </div>
        )
      }}</For>
    </section>
  )
}

const lineEndingLabels = {
  "\n": "diff.line_ending_lf",
  "\r\n": "diff.line_ending_crlf",
  "\r": "diff.line_ending_cr",
  none: "diff.line_ending_none",
} as const

interface DocumentDiff {
  data: TextComparison
  rendered: boolean
  setIgnoreWhitespace: (value: boolean) => void
  review?: DocumentReview
  disabled: boolean
  decide?: (review: DocumentReview, hunk: ComparisonHunk, choice: "keep" | "replace") => void
}

function HunkActions(props: { document: DocumentDiff; index: number }) {
  const hunk = () => props.document.data.hunks[props.index]
  const review = () => props.document.review
  const disk = () => review()?.snapshot.mode === "disk-draft"
  const kept = () => review()?.kept.has(hunk())
  return <Show when={review() && hunk()} keyed>{block => {
    const snapshot = review()!.snapshot
    const decide = (choice: "keep" | "replace") => {
      const current = review()
      if (current && current.snapshot === snapshot) props.document.decide?.(current, block, choice)
    }
    return <div class="diff-review-actions" data-ui="review-hunk" data-review-index={props.index}>
      <span>{t("diff.hunk_position", { current: (props.index + 1).toLocaleString(localeTag()),
        total: props.document.data.hunks.length.toLocaleString(localeTag()) })}</span>
      <Button type="button" variant="outline" size="sm" tone="accent"
        disabled={props.document.disabled || (!disk() && kept())}
        data-ui={disk() ? "review-hunk-adopt-disk" : "review-hunk-accept"}
        onClick={() => decide(disk() ? "replace" : "keep")}>
        {t(disk() ? "review.adopt" : kept() ? "review.accepted" : "review.accept")}
      </Button>
      <Button type="button" variant="ghost" size="sm" tone="neutral"
        disabled={props.document.disabled || (disk() && kept())}
        data-ui={disk() ? "review-hunk-keep-mine" : "review-hunk-reject"}
        onClick={() => decide(disk() ? "keep" : "replace")}>
        {t(disk() ? kept() ? "review.kept" : "review.keep" : "review.reject")}
      </Button>
    </div>
  }}</Show>
}

/** File editors may supply a versioned review. Receipt and Git actions stay independent. */
export function TextDiffView(props: {
  document?: DocumentDiff
  git?: GitReviewActions
  gitScope?: GitScope
  gitPatch?: string
  before: string
  after: string
  path?: string
  beforePath?: string
  beforeLabel?: string
  afterLabel?: string
  showLineHeader?: boolean
  onOpenLine?: (line: number, options?: { split?: boolean }) => void
  onCommentLine?: (payload: DiffLineCommentPayload) => boolean
}) {
  let diffContainerEl: HTMLElement | undefined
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
  const beforeLabel = () => props.beforeLabel ?? t("artifact.diff.original")
  const afterLabel = () => props.afterLabel ?? t("artifact.diff.modified")
  const versionLabel = () => version() === "before" ? beforeLabel() : afterLabel()
  const versionPath = () => version() === "before" ? (props.beforePath ?? props.path) : props.path
  const versionText = () => version() === "before" ? props.before : props.after
  const comparisonLabel = () => t("diff.text_comparison", { before: beforeLabel(), after: afterLabel() })
  const openReader = () => {
    setVersion("after")
    setReaderOpen(true)
  }
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    if (!event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault()
      event.stopPropagation()
      if (readerOpen()) navigation()?.find()
      else openReader()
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
  createEffect(on(() => [props.before, props.after, props.path, props.beforePath], () => {
    setReaderOpen(false)
    setExpandAllContext(false)
    setActiveHunkIndex(-1)
    setActiveCommentTarget(null)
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
          <code>{hunk().header}</code>
          <Show when={props.gitScope}>
            {scope => (
              <Button type="button" variant="outline" tone="neutral" size="sm" disabled={props.git?.busy}
                data-ui={scope() === "staged" ? "git-unstage-hunk" : "git-stage-hunk"}
                onClick={() => props.git?.index(scope(), { patch: buildSingleHunkPatch(props.path!, hunk()) })}>
                {t(scope() === "staged" ? "git_review.unstage_hunk" : "git_review.stage_hunk")}
              </Button>
            )}
          </Show>
        </div>
      )}
    </Show>
  )
  const endings = createMemo(() => props.gitPatch ? undefined : file() ? file()!.data.endings : compareLineEndings(props.before, props.after))
  const richDiff = createMemo(() => {
    if (props.gitPatch) return gitLines()
    if (endings()) return { lines: [] as RichDiffLine[], hunkCount: 0 }
    if (file()) return richDiffFromParts(file()!.data.parts)
    return buildRichDiffLines(props.before, props.after, { ignoreWhitespace: ignoreWhitespace() })
  })
  const collapsedOps = createMemo(() => {
    const built = richDiff()
    return built ? collapseRichDiffLines(built.lines) : undefined
  })
  const ops = createMemo(() => {
    const built = richDiff()
    return built ? collapseRichDiffLines(built.lines, { expandAll: expandAllContext() }) : undefined
  })
  const splitRows = createMemo(() => {
    const built = richDiff()
    return built ? buildSplitDiffRows(built.lines) : undefined
  })
  const collapsedSplitOps = createMemo(() => {
    const rows = splitRows()
    return rows ? collapseSplitDiffRows(rows) : undefined
  })
  const splitOps = createMemo(() => {
    const rows = splitRows()
    return rows ? collapseSplitDiffRows(rows, { expandAll: expandAllContext() }) : undefined
  })
  const hasSkippedContext = createMemo(() => {
    if (viewMode() === "split") return Boolean(collapsedSplitOps()?.some((row) => row.kind === "skip"))
    return Boolean(collapsedOps()?.some((line) => line.kind === "skip"))
  })
  const hunkCount = createMemo(() => richDiff()?.hunkCount ?? 0)
  const hasChanges = createMemo(() => hunkCount() > 0)
  const hiddenByWhitespaceOnly = createMemo(() => ignoreWhitespace() && !hasChanges() && props.before !== props.after)
  const number = (line: number) => line.toLocaleString(localeTag())
  const selected = () => file() && hasChanges() ? Math.min(hunkCount() - 1, Math.max(0, activeHunkIndex())) : activeHunkIndex()
  const reviewHeader = (line?: RichDiffLine) => {
    const index = line?.hunkIndex
    if (index === undefined || !line || !file()) return
    const hunk = file()!.data.hunks[index]
    if (!hunk || (hunk.left.count ? line.left !== hunk.left.line : line.right !== hunk.right.line)) return
    return <HunkActions document={file()!} index={index} />
  }

  const jumpToHunk = (delta: -1 | 1) => {
    const total = hunkCount()
    if (total === 0) return
    const current = selected()
    const next = current < 0 ? (delta > 0 ? 0 : total - 1) : (current + delta + total) % total
    setActiveHunkIndex(next)
    if (rendered()) return
    queueMicrotask(() => {
      const target = diffContainerEl?.querySelector<HTMLElement>(`[data-hunk="${next}"]`)
      target?.scrollIntoView({ block: "center", behavior: "smooth" })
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
                : t("diff.hunk_total", { total: number(hunkCount()) })}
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
      <Show when={file()?.data.reason}>{reason =>
        <p class="diff-review-note">{t("review." + reason())}</p>}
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
                  hiddenByWhitespaceOnly()
                    ? "diff.whitespace_only_hidden"
                    : ops()
                      ? "diff.empty_unchanged"
                      : "diff.alignment_limit",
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
                      {(line) =>
                        line.kind === "skip" ? (
                          <DiffContext lines={line.lines} />
                        ) : (
                          <>{gitHeader(line)}{reviewHeader(line)}
                          <DiffLineRow
                            line={line}
                            activeHunk={line.hunkIndex !== undefined && line.hunkIndex === selected()}
                            onOpenLine={props.onOpenLine}
                            canComment={Boolean(props.onCommentLine)}
                            activeCommentKey={activeCommentTarget()?.key}
                            onStartComment={(target) =>
                              setActiveCommentTarget((current) => (current?.key === target.key ? null : target))
                            }
                            onSubmitComment={(comment) => {
                              const current = activeCommentTarget()
                              if (!current) return false
                              if (!props.onCommentLine?.({
                                line: current.line,
                                side: current.side,
                                lineText: current.lineText,
                                comment,
                              })) return false
                              setActiveCommentTarget(null)
                              return true
                            }}
                            onCancelComment={() => setActiveCommentTarget(null)}
                          /></>
                        )
                      }
                    </For>
                  </div>
                </>
              }
            >
              <Show when={props.showLineHeader}>
                <div class="diff-split-header">
                  <div class="diff-split-header__side" data-tone="del">− {beforeLabel()}</div>
                  <div class="diff-split-header__side" data-tone="add">+ {afterLabel()}</div>
                </div>
              </Show>
              <div class="diff-lines diff-lines--split">
                <For each={splitOps()}>
                  {(row) =>
                    row.kind === "skip" ? (
                      <SplitDiffContext rows={row.rows} />
                    ) : (
                      <>{gitHeader(row.left ?? row.right)}{reviewHeader(row.left ?? row.right)}
                      <SplitDiffRowView
                        row={row}
                        activeHunk={row.hunkIndex !== undefined && row.hunkIndex === selected()}
                        onOpenLine={props.onOpenLine}
                        canComment={Boolean(props.onCommentLine)}
                        activeCommentKey={activeCommentTarget()?.key}
                        onStartComment={(target) =>
                          setActiveCommentTarget((current) => (current?.key === target.key ? null : target))
                        }
                        onSubmitComment={(comment) => {
                          const current = activeCommentTarget()
                          if (!current) return false
                          if (!props.onCommentLine?.({
                            line: current.line,
                            side: current.side,
                            lineText: current.lineText,
                            comment,
                          })) return false
                          setActiveCommentTarget(null)
                          return true
                        }}
                        onCancelComment={() => setActiveCommentTarget(null)}
                      /></>
                    )
                  }
                </For>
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
        <div class="diff-version-reader" onKeyDown={handleKeyDown}>
          <div class="diff-version-reader__context">
            <Show when={versionPath()}>{(path) => <p class="diff-version-reader__path">{filePathLabel(path())}</p>}</Show>
            <p class="diff-version-reader__hint">{t("diff.find_version_hint")}</p>
          </div>
          <div class="diff-version-reader__toolbar">
            <SegmentedControl<"before" | "after"> value={version()} onChange={setVersion}
              ariaLabel={t("diff.select_version")}
              options={[{ value: "before", label: beforeLabel() }, { value: "after", label: afterLabel() }]} />
            <Button type="button" variant="outline" size="sm" tone="neutral" disabled={!navigation()}
              onClick={() => navigation()?.find()}>{t("code_editor.find")}</Button>
            <Button type="button" variant="outline" size="sm" tone="neutral" disabled={!navigation()}
              onClick={() => navigation()?.goToLine()}>{t("code_editor.go_to_line")}</Button>
            <Show when={versionPath()}>{(path) => (
              <Button type="button" variant="outline" size="sm" tone="neutral"
                title={t("diff.download_version_text_hint")}
                aria-label={t("diff.download_version_text_named", { version: versionLabel(), name: filePathLabel(path()) })}
                onClick={() => void downloadBlob(new Blob([versionText()], { type: "text/plain;charset=utf-8" }), path()).catch((error) => {
                  reportError({
                    id: "diff-version-download",
                    title: t("common.error"),
                    message: error instanceof Error ? error.message : String(error),
                  })
                })}>
                <Icon name="download" size="compact" decorative />
                {t("diff.download_version_text")}
              </Button>
            )}</Show>
          </div>
          <Suspense fallback={<p role="status">{t("common.loading")}</p>}>
            <ComparisonCodeEditor class="diff-version-reader__editor" value={versionText()}
              path={versionPath() ?? ""} ariaLabel={[versionPath() ? filePathLabel(versionPath()!) : "", versionLabel()].filter(Boolean).join(" · ")}
              readOnly onValueChange={() => {}} onNavigationReady={setNavigation} />
          </Suspense>
        </div>
      </Dialog>
    </section>
  )
}
