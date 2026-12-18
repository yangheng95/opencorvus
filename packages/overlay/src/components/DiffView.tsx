// ── DiffView ──
// Shared unified diff renderer (jsdiff + revealable context). Extracted from
// ChangesPanel so both the inline file list and the workspace diff preview
// render the same visuals from a single source.

import { diffChars } from "diff"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { createEffect, createMemo, createSignal, For, lazy, on, Show, Suspense } from "solid-js"
import { VList } from "virtua/solid"
import { localeTag, t, tc } from "../utils/i18n"
import { downloadBlob } from "../services/file-download"
import { reportError } from "../services/diagnostics"
import { openAttachmentPreview } from "../services/attachment-preview"
import type { StoredAttachmentReference } from "../services/attachment-reference"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { compareLineEndings, comparisonParts, splitComparisonLines } from "../utils/text-comparison"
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

interface DiffLine {
  kind: "context" | "add" | "del"
  left: number | ""
  right: number | ""
  text: string
}

type DiffOp = DiffLine | { kind: "skip"; lines: DiffLine[] }
const LONG_DIFF_RUN = 80

function buildDiffOps(before: string, after: string): DiffLine[] | undefined {
  const parts = comparisonParts(before, after)
  if (!parts) return
  const ops: DiffLine[] = []
  let leftLine = 1
  let rightLine = 1

  for (const part of parts) {
    const lines = splitComparisonLines(part.value)
    if (part.added) {
      for (const text of lines) {
        ops.push({ kind: "add", left: "", right: rightLine, text })
        rightLine += 1
      }
      continue
    }
    if (part.removed) {
      for (const text of lines) {
        ops.push({ kind: "del", left: leftLine, right: "", text })
        leftLine += 1
      }
      continue
    }
    for (const text of lines) {
      ops.push({ kind: "context", left: leftLine, right: rightLine, text })
      leftLine += 1
      rightLine += 1
    }
  }

  return ops
}

function collapseDiffOps(ops: DiffLine[]): DiffOp[] {
  const next: DiffOp[] = []
  let index = 0
  while (index < ops.length) {
    const kind = ops[index].kind
    let end = index
    while (end < ops.length && ops[end].kind === kind) {
      end += 1
    }
    const chunk = ops.slice(index, end)
    if (chunk.length <= (kind === "context" ? 8 : LONG_DIFF_RUN)) {
      next.push(...chunk)
    } else {
      next.push(...chunk.slice(0, 3))
      next.push({ kind: "skip", lines: chunk.slice(3, -3) })
      next.push(...chunk.slice(-3))
    }
    index = end
  }
  return next
}

function DiffLineRow(props: { line: DiffLine }) {
  return (
    <div class="diff-row" data-kind={props.line.kind}>
      <div class="diff-gutter">{props.line.kind === "add" ? "+" : props.line.kind === "del" ? "-" : " "}</div>
      <div class="diff-num">{props.line.left}</div>
      <div class="diff-num">{props.line.right}</div>
      <div class="diff-code">{props.line.text || " "}</div>
    </div>
  )
}

function DiffContext(props: { lines: DiffLine[] }) {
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
  item: FileChange
  editLabel?: string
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
          <TextDiffView before={value().before} after={value().after} path={props.item.openPath}
            beforePath={props.item.previousPath} showLineHeader />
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

/** Read-only comparison of actual text values, independent of persisted change receipts. */
export function TextDiffView(props: {
  before: string
  after: string
  path?: string
  beforePath?: string
  beforeLabel?: string
  afterLabel?: string
  showLineHeader?: boolean
}) {
  const [readerOpen, setReaderOpen] = createSignal(false)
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
  const handleFind = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f") return
    event.preventDefault()
    event.stopPropagation()
    if (readerOpen()) navigation()?.find()
    else openReader()
  }
  createEffect(on([readerOpen, navigation], ([open, current]) => {
    if (open && current) current.find()
  }))
  createEffect(on(() => [props.before, props.after, props.path, props.beforePath], () => setReaderOpen(false), { defer: true }))
  const endings = createMemo(() => compareLineEndings(props.before, props.after))
  const ops = createMemo(() => {
    if (endings()) return []
    const lines = buildDiffOps(props.before, props.after)
    return lines && collapseDiffOps(lines)
  })
  const hasChanges = createMemo(() => ops()?.some((op) => op.kind === "add" || op.kind === "del"))
  const number = (line: number) => line.toLocaleString(localeTag())
  return (
    <section class="diff-text-comparison" role="region" tabIndex={0} aria-label={comparisonLabel()}
      aria-keyshortcuts="Control+f Meta+f"
      onKeyDown={handleFind}>
      <div class="diff-text-comparison__toolbar">
        <Button type="button" variant="outline" size="sm" tone="neutral" onClick={openReader}
          aria-label={`${t("diff.find_version_text")} (Ctrl/Cmd+F)`}>
          <Icon name="search" size="compact" decorative />
          {t("diff.find_version_text")}
        </Button>
      </div>
      <Show when={endings()} fallback={
        <>
          <Show when={props.showLineHeader && hasChanges()}>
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
          <Show when={hasChanges()} fallback={
            <div class="diff-empty">
              <p class="empty-hint">{t(ops() ? "diff.empty_unchanged" : "diff.alignment_limit")}</p>
            </div>
          }>
            <div class="diff-lines">
              <For each={ops()}>
                {(line) => (line.kind === "skip" ? <DiffContext lines={line.lines} /> : <DiffLineRow line={line} />)}
              </For>
            </div>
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
      <Dialog open={readerOpen()} title={t("diff.find_version_text")} wide class="diff-version-dialog"
        onClose={() => setReaderOpen(false)}
        onOpenAutoFocus={(event) => event.preventDefault()}
        footer={<Button type="button" variant="outline" size="md" tone="neutral" onClick={() => setReaderOpen(false)}>
          {t("common.close")}
        </Button>}>
        <div class="diff-version-reader" onKeyDown={handleFind}>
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
