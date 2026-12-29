import { DeliveryRows } from "./DeliveryRows"
import { For, Show, createEffect, createMemo, createSignal } from "solid-js"

import { activeTaskID, boardStore, isTaskActive, selectedConversationDirectory } from "../store/board"
import {
  currentChangeGroups,
  savedSessionChangeGroups,
  summarizeChangeGroups,
  type ChangeGroup,
} from "../services/diff"
import { requestReviewFocus, requestReviewPanel, reviewFocusSessionScopeKey } from "../services/review-focus"
import { activeProjectDirectory } from "../services/project-directory"
import { hasOlderConversationHistory } from "../services/conversation"
import { workLedgerActiveItem, workLedgerSessionExecution } from "../services/work-ledger"
import {
  artifactFileRowPresentation,
  conversationArtifactFileRows,
  changeGroupLabel,
  currentConversationAgentChangeGroups,
  mergeChangeGroups,
  type ArtifactFileRow,
} from "../utils/file-change-summary"
import { localeTag, t, tc } from "../utils/i18n"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { FileRowContent } from "./ui/FileRow"
import { fileIconName } from "../utils/file-icon"
import { Tooltip } from "./ui/Tooltip"
import { ChangeLineStats, changeStatusLabel } from "./DiffView"
import { recordedToolReceipts } from "./RecordedToolComparisons"

const DEFAULT_VISIBLE_FILE_COUNT = 5

function fileRowDetail(row: ArtifactFileRow, compact = false): string {
  const source = changeGroupLabel(row.group)
  if (row.evidence.kind === "complete") return source
  const reason = row.evidence.reason
  if (reason === "deferred") return `${source} · ${t(compact ? "files.review_to_load" : "diff.deferred_changes")}`
  if (compact && reason === "changed_input_batch") return `${source} · ${t("files.separate_requests")}`
  if (compact && reason === "intervening_tool") return `${source} · ${t("files.intervening_tool")}`
  if (compact && reason === "binary_versions") return source
  return `${source} · ${t(`diff.incomplete.${reason}`)}`
}

function individualEdits(row: ArtifactFileRow) {
  if (row.group.observationKind !== "tool_interval" || row.evidence.kind !== "incomplete" ||
      row.additions !== null || row.deletions !== null) return
  const count = recordedToolReceipts(row.evidence).length
  if (count > 1) return tc("files.individual_edit_count", count, { count: count.toLocaleString(localeTag()) })
}

function persistedSourceGroups(): ChangeGroup[] {
  const board = boardStore.board
  if (board?.kind === "session") {
    return savedSessionChangeGroups(board.changes, String(board.sessionID || ""))
  }
  return currentChangeGroups()
}

function conversationSettled(): boolean {
  const board = boardStore.board
  if (board?.kind === "session") return board.status !== "active"
  return !isTaskActive()
}

/** Conversation-level summary now owns file changes only. Artifact ownership is
 * turn-scoped and rendered by ConversationTurnArtifactSummary on its card. */
export function ConversationArtifactSummary(props: { onContentChanged?: () => void }) {
  const [expanded, setExpanded] = createSignal(false)
  const groups = createMemo(() => {
    const persisted = persistedSourceGroups()
    return mergeChangeGroups([...currentConversationAgentChangeGroups(), ...persisted])
  })
  const fileRows = createMemo(() => conversationArtifactFileRows(groups()))
  const baseDirectories = createMemo(() => {
    const selected = boardStore.selectedSource
    const item =
      selected?.kind === "session"
        ? workLedgerSessionExecution(selected.id)
        : selected?.kind === "task"
          ? workLedgerActiveItem({ taskID: selected.id })
          : null
    const dirs = [
      selectedConversationDirectory(),
      item?.kind === "chat" ? item.projectDirectory : undefined,
      item?.kind === "chat" ? item.fork?.sourceDirectory : undefined,
    ]
    return [...new Set(dirs.filter((value): value is string => typeof value === "string" && value.trim().length > 0))]
  })
  const visibleFiles = createMemo(() => (expanded() ? fileRows() : fileRows().slice(0, DEFAULT_VISIBLE_FILE_COUNT)))
  const remaining = createMemo(() => Math.max(0, fileRows().length - DEFAULT_VISIBLE_FILE_COUNT))
  const totals = createMemo(() => summarizeChangeGroups(groups()))
  const deferred = createMemo(() =>
    groups().some((group) =>
      group.unavailableReceipts?.some((receipt) => "deferredState" in receipt && receipt.deferredState),
    ),
  )
  const unresolvedHint = () => t(deferred() ? "diff.deferred_changes" : "diff.unresolved_changes")

  createEffect(() => {
    void boardStore.selectedSource?.id
    setExpanded(false)
  })
  createEffect(() => {
    void fileRows().length
    void totals().hasUnresolvedChanges
    void expanded()
    props.onContentChanged?.()
  })

  const contextNotes = createMemo(() => {
    const notes: string[] = []
    if (totals().hasUnresolvedChanges) notes.push(unresolvedHint())
    if (hasOlderConversationHistory()) notes.push(t("files.loaded_changes_hint"))
    if (fileRows().length > 0) {
      notes.push(t("files.recorded_changes_hint"))
      if (totals().additions === null || totals().deletions === null) {
        notes.push(t(totals().isText === false ? "diff.non_text" : "files.total_counts_unavailable"))
      }
    }
    return notes
  })

  return (
    <Show when={conversationSettled() && (fileRows().length > 0 || totals().hasUnresolvedChanges)}>
      <section class="conversation-artifact-summary" data-ui="conversation-file-change-summary">
        <header class="conversation-artifact-summary__header">
          <span class="conversation-artifact-summary__icon" aria-hidden="true">
            <Icon name="edit" size="medium" />
          </span>
          <div class="conversation-artifact-summary__identity">
            <strong>
              {fileRows().length > 0
                ? tc(hasOlderConversationHistory() ? "files.loaded_count" : "files.recorded_count", fileRows().length, {
                    count: fileRows().length.toLocaleString(localeTag()),
                  })
                : t(deferred() ? "diff.deferred_title" : "diff.unresolved_title")}
            </strong>
            <span class="conversation-artifact-summary__totals">
              <ChangeLineStats {...totals()} labelled aggregate />
            </span>
          </div>
          <div class="conversation-artifact-summary__actions">
            <Show when={contextNotes().length > 0}>
              <Tooltip.Root placement="top" fitViewport>
                <Tooltip.Trigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  class="conversation-artifact-summary__notice"
                  aria-label={contextNotes().join(" ")}
                >
                  <Icon name="info-circle" size="standard" />
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content class="conversation-artifact-summary__tooltip">
                    <For each={contextNotes()}>{(note) => <p>{note}</p>}</For>
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              class="conversation-artifact-summary__review"
              data-ui="conversation-artifact-review"
              onClick={requestReviewPanel}
            >
              {t("chat.artifacts.review")}
            </Button>
          </div>
        </header>
        <div class="conversation-artifact-summary__section">
          <div class="conversation-artifact-summary__files">
            <DeliveryRows each={visibleFiles()}>
              {(row) => {
                const presentation = () => artifactFileRowPresentation(row.file, baseDirectories())
                const detail = () => [presentation().directory, fileRowDetail(row, true)].filter(Boolean).join(" · ")
                return (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="conversation-artifact-summary__file oc-file-row"
                    title={row.file}
                    onClick={() => {
                      const directory = selectedConversationDirectory().trim() || activeProjectDirectory().trim()
                      requestReviewFocus({
                        taskID: reviewFocusSessionScopeKey(boardStore.selectedSource, directory),
                        groupID: row.groupID,
                        filePath: row.targetPath,
                      })
                    }}
                  >
                    <FileRowContent
                      name={filePathLabel(presentation().name)}
                      icon={fileIconName(row.targetPath || row.file)}
                      detail={detail()}
                      trailing={
                        <span class="conversation-artifact-summary__file-stats">
                          <span class="change-status" data-status={row.status}>
                            {changeStatusLabel(row.status, row.previousPath)}
                          </span>
                          <Show when={individualEdits(row)} fallback={
                            <ChangeLineStats additions={row.additions} deletions={row.deletions} isText={row.isText} />
                          }>
                            {(label) => <span class="diff-dialog-stat">{label()}</span>}
                          </Show>
                        </span>
                      }
                    />
                  </Button>
                )
              }}
            </DeliveryRows>
          </div>
        </div>
        <Show when={remaining() > 0}>
          <Button
            type="button"
            variant="ghost"
            size="mini"
            tone="neutral"
            class="conversation-artifact-summary__disclosure"
            data-expanded={expanded() ? "true" : "false"}
            aria-expanded={expanded()}
            onClick={() => setExpanded((value) => !value)}
          >
            <Icon name="chevron-down" size="compact" class="conversation-artifact-summary__disclosure-chevron" />
            <span>
              {expanded()
                ? t("chat.artifacts.show_less")
                : tc("chat.artifacts.show_more", remaining(), { count: remaining().toLocaleString(localeTag()) })}
            </span>
          </Button>
        </Show>
      </section>
    </Show>
  )
}
