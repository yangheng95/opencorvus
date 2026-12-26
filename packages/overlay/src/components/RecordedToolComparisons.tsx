import { createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import type { FileChange, FileChangeReceipt } from "./DiffView"
import { ChangeLineStats, DiffView, changeStatusLabel } from "./DiffView"
import { readRecordedToolComparison } from "../services/diff"
import { getLocale, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"

type ToolComparisonReceipt = Extract<FileChangeReceipt, { partID: string }> & { directory: string; fileIndex: number }

export function recordedToolReceipts(evidence: FileChange["evidence"]) {
  return evidence.receipts.filter(
    (receipt): receipt is ToolComparisonReceipt =>
      "partID" in receipt &&
      Boolean(receipt.directory?.trim()) &&
      typeof receipt.fileIndex === "number" &&
      Number.isSafeInteger(receipt.fileIndex) &&
      receipt.fileIndex >= 0,
  )
}

function RecordedToolComparison(props: {
  receipt: ToolComparisonReceipt
  index: number
  count: number
  binary: boolean
  initiallyOpen: boolean
}) {
  const [open, setOpen] = createSignal(props.initiallyOpen)
  const [change] = createResource(() => {
    if (!open()) return false
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return { ...props.receipt, signal: controller.signal }
  }, readRecordedToolComparison)
  const editLabel = createMemo(() => t(props.binary ? "diff.original_binary_change" : "diff.original_change", {
    index: props.index.toLocaleString(getLocale()),
    count: props.count.toLocaleString(getLocale()),
  }))
  return (
    <Disclosure.Root class="msg-tool-diff-card" open={open()} onOpenChange={setOpen}>
      <Disclosure.Trigger>
        <span>{editLabel()}</span>
        <Show when={!change.loading && !change.error && change()}>
          {(item) => (
            <>
              <span class="change-status" data-status={item().status}>
                {changeStatusLabel(item().status, item().previousPath)}
              </span>
              <ChangeLineStats additions={item().additions} deletions={item().deletions} isText={item().isText} />
            </>
          )}
        </Show>
      </Disclosure.Trigger>
      <Disclosure.Content>
        <Show when={open()}>
          <Show when={!change.loading} fallback={<p class="empty-hint">{t("diff.loading")}</p>}>
            <Show
              when={!change.error}
              fallback={
                <Feedback tone="error" details={formatErrorDetails(change.error)}>
                  {t("diff.load_failed")}
                </Feedback>
              }
            >
              <Show when={change()}>{(item) => <DiffView item={item()} editLabel={props.binary ? editLabel() : undefined} />}</Show>
            </Show>
          </Show>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}

/** Keep each canonical Tool comparison separate when the interval cannot be composed. */
export function RecordedToolComparisons(props: { item: FileChange }) {
  const receipts = createMemo(() => recordedToolReceipts(props.item.evidence))
  return (
    <Show when={receipts().length > 0} fallback={<DiffView item={props.item} />}>
      <section class="msg-tool-diffs" aria-label={t("diff.original_changes")}>
        <p class="empty-hint">
          <Show when={props.item.evidence.kind === "incomplete" ? props.item.evidence : undefined}>
            {(evidence) => <>{t(`diff.incomplete.${evidence().reason}`)}{" "}</>}
          </Show>
          <Show when={props.item.isText !== false}>{t("diff.original_changes_hint")}</Show>
        </p>
        <For each={receipts()}>
          {(receipt, index) => (
            <RecordedToolComparison
              receipt={receipt}
              binary={props.item.isText === false}
              index={index() + 1}
              count={receipts().length}
              initiallyOpen={index() === receipts().length - 1}
            />
          )}
        </For>
      </section>
    </Show>
  )
}
