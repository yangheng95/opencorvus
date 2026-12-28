import { ListboxItem } from "./ui/Listbox"
import { Show } from "solid-js"
import type { GitReviewActions, ChangeGroup, DiffTarget } from "../services/diff"
import { t } from "../utils/i18n"
import { isImeKeyboardEvent } from "../utils/keyboard"
import { changeGroupLabel } from "../utils/file-change-summary"
import { assistantMessageAuthorLabel } from "../utils/message"
import { ChangeLineStats, changeStatusLabel, type FileChange } from "./DiffView"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { FileRowContent } from "./ui/FileRow"

export type { ChangeStatusFilter } from "../utils/review-viewed"

export interface ChangeRowModel {
  group: ChangeGroup
  groupKey: string
  item: FileChange
  key: string
  index: number
  fileName: string
  accessibleFileLabel: string
  pathLabel: string
  directory: string
  displayDirectory: string
  groupLabel: string
  groupTitle: string
  searchText: string
}

export type ChangeSelection = { key: string; origin: "automatic" | "reader" }

export interface VisibleGroup {
  key: string
  group: ChangeGroup
  label: string
  title: string
  rows: ChangeRowModel[]
}

export interface ChangeRowCollectionNode {
  type: "item" | "section"
  key: string
  rawValue: ChangeRowModel
  textValue: string
  disabled: boolean
  level: number
  index: number
  prevKey?: string
  nextKey?: string
}

export function fileSearchText(value: string): string {
  return value.replaceAll("\\", "/").toLowerCase()
}

export function splitFilePath(file: string): { fileName: string; directory: string } {
  const normalized = String(file || "").replace(/\\/g, "/")
  const idx = normalized.lastIndexOf("/")
  if (idx < 0) return { fileName: normalized, directory: "" }
  return {
    fileName: normalized.slice(idx + 1) || normalized,
    directory: normalized.slice(0, idx),
  }
}

export function shortCommit(ref: string | undefined): string {
  const value = String(ref || "").trim()
  return value.length > 12 ? value.slice(0, 12) : value
}

export function groupTitle(group: ChangeGroup): string {
  const owner = group.agentID ? assistantMessageAuthorLabel(group.agentID) : undefined
  return [owner, group.sessionID].filter(Boolean).join(" - ") || changeGroupLabel(group)
}

function ChangeRowContent(props: { row: ChangeRowModel; showScope: boolean }) {
  return (
    <FileRowContent
      name={props.row.fileName}
      icon={fileIconName(props.row.item.file || props.row.fileName)}
      detail={props.row.displayDirectory}
      prefix={
        props.showScope ? (
          <span class="change-scope" title={props.row.groupTitle}>
            {props.row.groupLabel}
          </span>
        ) : undefined
      }
      trailing={
        <>
          <span class="change-status" data-status={props.row.item.status}>
            {changeStatusLabel(props.row.item.status, props.row.item.previousPath)}
          </span>
          <ChangeLineStats
            additions={props.row.item.additions}
            deletions={props.row.item.deletions}
            isText={props.row.item.isText}
          />
        </>
      }
    />
  )
}

export function ChangeRow(props: {
  git?: GitReviewActions
  node: ChangeRowCollectionNode
  row: ChangeRowModel
  showScope: boolean
  viewed: boolean
  onToggleViewed: () => void
  onSelect: (row: ChangeRowModel) => void
}) {
  const open = () => {
    props.onSelect(props.row)
  }
  const reviewed = () => props.row.group.reviewedFiles?.get(props.row.item.file)
  const resolveLabel = () => `${t("rsi.operation.conflict")} · ${t("git_review.stage_file", { file: props.row.pathLabel })}`

  return (
    <ListboxItem
      item={props.node}
      class="oc-file-row change-row"
      data-clickable="true"
      data-viewed={props.viewed ? "true" : undefined}
      data-change-index={props.row.index}
      title={props.row.pathLabel}
      id={`change-row-${props.row.index}`}
      onClick={open}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.target !== event.currentTarget ||
          isImeKeyboardEvent(event) ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        ) {
          return
        }
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        event.stopPropagation()
        open()
      }}
    >
      <button
        type="button"
        class="change-row__viewed"
        data-ui="change-row-viewed"
        data-viewed={props.viewed ? "true" : undefined}
        aria-pressed={props.viewed}
        title={t(props.viewed ? "diff.unmark_viewed" : "diff.mark_viewed")}
        aria-label={`${t(props.viewed ? "diff.unmark_viewed" : "diff.mark_viewed")}: ${props.row.accessibleFileLabel}`}
        onPointerDown={(event) => event.stopPropagation()}
        onFocusIn={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          props.onToggleViewed()
        }}
      >
        <Icon name="check" size="compact" />
      </button>
      <ChangeRowContent row={props.row} showScope={props.showScope} />
      <Show when={props.row.group.gitScope}>
        {scope => {
          const scopeDisabled = () => Boolean(props.git?.isScopeDisabled?.(scope()))
          return (
          <span class="git-row-actions" onPointerDown={event => event.stopPropagation()}
            onMouseDown={event => event.stopPropagation()}
            onFocusIn={event => event.stopPropagation()}
            onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
            <Show when={props.row.item.status !== "conflicted"} fallback={
              <button type="button" disabled={props.git?.busy || scopeDisabled() || !reviewed()?.conflicted}
                data-ui="git-resolve-conflict" aria-haspopup="dialog"
                title={resolveLabel()} aria-label={resolveLabel()}
                onClick={() => {
                  const entry = reviewed()
                  if (entry?.conflicted && !props.git?.busy && !scopeDisabled()) props.git?.resolveConflict(entry)
                }}>
                <Icon name="check" size="compact" />
              </button>
            }>
            <Show when={scope() === "unstaged" && reviewed()}>
              {entry => (
              <button type="button"
                disabled={scopeDisabled()}
                aria-disabled={props.git?.busy || scopeDisabled() || undefined}
                aria-busy={props.git?.busy || undefined}
                data-ui="git-discard-file"
                aria-label={t("git_review.discard_file", { file: props.row.pathLabel })} title={t("git_review.discard")}
                onClick={() => { if (!props.git?.busy && !scopeDisabled()) props.git?.discard(entry()) }}>
                <Icon name="rewind" size="compact" />
              </button>
              )}
            </Show>
            <button type="button"
              disabled={scopeDisabled()}
              aria-disabled={props.git?.busy || scopeDisabled() || undefined}
              aria-busy={props.git?.busy || undefined}
              data-ui={scope() === "staged" ? "git-unstage-file" : "git-stage-file"}
              data-git-file-path={props.row.item.file}
              title={t(scope() === "staged" ? "git_review.unstage" : "git_review.stage")}
              aria-label={t(scope() === "staged" ? "git_review.unstage_file" : "git_review.stage_file", { file: props.row.pathLabel })}
              onClick={(event) => {
                if (!props.git?.busy && !scopeDisabled()) {
                  event.currentTarget.focus({ preventScroll: true })
                  props.git?.index(scope(), { paths: [props.row.item.file] })
                }
              }}>
              <Icon name={scope() === "staged" ? "minimize" : "plus"} size="compact" />
            </button>
            </Show>
          </span>
          )
        }}
      </Show>
    </ListboxItem>
  )
}

export function diffTargetFromRow(row: ChangeRowModel): DiffTarget {
  return {
    filePath: row.item.file,
    groupID: row.group.id,
    ...(row.group.sessionID ? { sessionID: row.group.sessionID } : {}),
    ...(row.group.agentID ? { agentID: row.group.agentID } : {}),
  }
}
