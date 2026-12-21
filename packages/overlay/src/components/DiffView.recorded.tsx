import { diffChars } from "diff"
import { createMemo, For, Show } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { openAttachmentPreview } from "../services/attachment-preview"
import type { StoredAttachmentReference } from "../services/attachment-reference"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { compareLineEndings } from "../utils/text-comparison"
import type { ToolTextExcerpt } from "@opencorvus-ai/transport-protocol"
import { OriginalFileDownload } from "./OriginalFileDownload"
import { storedFilePresentation } from "./FilePart"
import { Button } from "./ui/Button"
import { lineEndingLabels } from "./DiffView.hunks"

export function TextChangeExcerpt(props: { value: ToolTextExcerpt }) {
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

export function RecordedFileVersions(props: { file: StoredAttachmentReference; before?: StoredAttachmentReference; editLabel?: string }) {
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
