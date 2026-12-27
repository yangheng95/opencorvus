import { Show } from "solid-js"
import { localeTag, t, tc } from "../utils/i18n"
import type { FileChange } from "../utils/file-change"

export function changeStatusLabel(status: FileChange["status"], previousPath?: string): string {
  if (status === "conflicted") return t("rsi.operation.conflict")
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
