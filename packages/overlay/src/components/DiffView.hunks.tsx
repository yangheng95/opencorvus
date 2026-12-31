import { Show } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import type { ComparisonHunk, TextComparison } from "../utils/text-comparison"
import type { DocumentReview } from "../utils/document-review"
import { Button } from "./ui/Button"

export const lineEndingLabels = {
  "\n": "diff.line_ending_lf",
  "\r\n": "diff.line_ending_crlf",
  "\r": "diff.line_ending_cr",
  none: "diff.line_ending_none",
} as const

export interface DocumentDiff {
  data: TextComparison
  rendered: boolean
  setIgnoreWhitespace: (value: boolean) => void
  review?: DocumentReview
  disabled: boolean
  decide?: (
    review: DocumentReview, hunk: ComparisonHunk, choice: "keep" | "replace", selectHunk: (index: number) => void,
  ) => void
}

export function HunkActions(props: { document: DocumentDiff; index: number; selectHunk: (index: number) => void }) {
  const hunk = () => props.document.data.hunks[props.index]
  const review = () => props.document.review
  const disk = () => review()?.snapshot.mode === "disk-draft"
  const kept = () => review()?.kept.has(hunk())
  return <Show when={review() && hunk()} keyed>{block => {
    const snapshot = review()!.snapshot
    const decide = (choice: "keep" | "replace") => {
      const current = review()
      if (current && current.snapshot === snapshot) props.document.decide?.(current, block, choice, props.selectHunk)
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
