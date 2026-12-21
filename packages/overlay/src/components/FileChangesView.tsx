import { createCollator, createListState, ListKeyboardDelegate } from "@kobalte/core"
import { ListboxItem, ListboxRoot } from "./ui/Listbox"
import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show } from "solid-js"
import {
  Virtualizer,
  type CustomContainerComponentProps,
  type CustomItemComponentProps,
  type VirtualizerHandle,
} from "virtua/solid"
import { changeGroupIdentity, summarizeChangeGroups, type GitReviewActions, type ChangeGroup, type DiffTarget } from "../services/diff"
import { matchesSearchTerms } from "../services/text-search"
import { formatNumber, localeTag, t, tc } from "../utils/i18n"
import { changeGroupLabel } from "../utils/file-change-summary"
import { renderedListPageIndex } from "../utils/rendered-list-navigation"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { shortRelativePath } from "../utils/tool"
import { virtualListPageIndex } from "../utils/virtual-list-navigation"
import { ChangeLineStats, changeStatusLabel, type FileChange } from "./DiffView"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { Button } from "./ui/Button"
import { FileRowContent } from "./ui/FileRow"
import { SegmentedControl, type SegmentedControlOption } from "./ui/SegmentedControl"
import { SearchField } from "./ui/SearchField"
import { Feedback } from "./ui/Feedback"
import { Checkbox } from "./ui/Checkbox"
import { DiffPreviewPanel } from "./DiffPreviewPanel"
import { Popover } from "./ui/Popover"
import {
  completeReviewFocus,
  failReviewFocus,
  pendingReviewFocus,
  resolveReviewFocusTarget,
  reviewFocusFailure,
} from "../services/review-focus"
import {
  clearReviewItemsViewed,
  countReviewedItems,
  findNextUnviewedRowKey,
  isReviewItemViewed,
  loadReviewedMap,
  markAllReviewItemsViewed,
  reviewItemFingerprint,
  saveReviewedMap,
  sortReviewEntries,
  toggleReviewItemViewed,
  type ReviewSortMode,
} from "../utils/review-viewed"

export interface FileChangesViewProps {
  git?: GitReviewActions
  groups: ChangeGroup[]
  directory: string
  emptyMessage: string
  showHeading?: boolean
  scopeKey?: string
  groupsSettled?: boolean
}

const VIRTUAL_CHANGE_ROW_THRESHOLD = 32
const ESTIMATED_CHANGE_ROW_HEIGHT = 28
const VIRTUAL_CHANGE_ROW_BUFFER_PIXELS = ESTIMATED_CHANGE_ROW_HEIGHT * 3

type ChangeStatusFilter = "all" | "changed" | NonNullable<FileChange["status"]>

const CHANGE_STATUS_FILTERS: ChangeStatusFilter[] = ["all", "changed", "modified", "added", "deleted"]

interface ChangeRowModel {
  group: ChangeGroup
  groupKey: string
  item: FileChange
  key: string
  index: number
  fileName: string
  pathLabel: string
  directory: string
  groupLabel: string
  groupTitle: string
  searchText: string
}

type ChangeSelection = { key: string; origin: "automatic" | "reader" }

interface VisibleGroup {
  key: string
  group: ChangeGroup
  label: string
  title: string
  rows: ChangeRowModel[]
}

interface ChangeRowCollectionNode {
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

function fileSearchText(value: string): string {
  return value.replaceAll("\\", "/").toLowerCase()
}

function splitFilePath(file: string): { fileName: string; directory: string } {
  const normalized = String(file || "").replace(/\\/g, "/")
  const idx = normalized.lastIndexOf("/")
  if (idx < 0) return { fileName: normalized, directory: "" }
  return {
    fileName: normalized.slice(idx + 1) || normalized,
    directory: normalized.slice(0, idx),
  }
}

function shortCommit(ref: string | undefined): string {
  const value = String(ref || "").trim()
  return value.length > 12 ? value.slice(0, 12) : value
}

function groupTitle(group: ChangeGroup): string {
  return [group.agentID, group.sessionID].filter(Boolean).join(" - ") || changeGroupLabel(group)
}

function ChangeRowContent(props: { row: ChangeRowModel; showScope: boolean }) {
  return (
    <FileRowContent
      name={props.row.fileName}
      icon={fileIconName(props.row.item.file || props.row.fileName)}
      detail={props.row.directory}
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

function ChangeRow(props: {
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
        aria-label={`${t(props.viewed ? "diff.unmark_viewed" : "diff.mark_viewed")}: ${props.row.fileName}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          props.onToggleViewed()
        }}
      >
        <Icon name="check" size="compact" />
      </button>
      <ChangeRowContent row={props.row} showScope={props.showScope} />
      <Show when={props.row.group.gitScope}>
        {scope => (
          <span class="git-row-actions" onPointerDown={event => event.stopPropagation()}
            onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
            <Show when={scope() === "unstaged" && props.row.group.reviewedFiles?.get(props.row.item.file)}>
              {entry => (
              <button type="button" disabled={props.git?.busy || entry().conflicted} data-ui="git-discard-file"
                aria-label={t("git_review.discard_file", { file: props.row.pathLabel })} title={t("git_review.discard")}
                onClick={() => props.git?.discard(entry())}>
                <Icon name="rewind" size="compact" />
              </button>
              )}
            </Show>
            <button type="button" disabled={props.git?.busy}
              data-ui={scope() === "staged" ? "git-unstage-file" : "git-stage-file"}
              title={t(scope() === "staged" ? "git_review.unstage" : "git_review.stage")}
              aria-label={t(scope() === "staged" ? "git_review.unstage_file" : "git_review.stage_file", { file: props.row.pathLabel })}
              onClick={() => props.git?.index(scope(), { paths: [props.row.item.file] })}>
              <Icon name={scope() === "staged" ? "minimize" : "plus"} size="compact" />
            </button>
          </span>
        )}
      </Show>
    </ListboxItem>
  )
}

function diffTargetFromRow(row: ChangeRowModel): DiffTarget {
  return {
    filePath: row.item.file,
    groupID: row.group.id,
    ...(row.group.sessionID ? { sessionID: row.group.sessionID } : {}),
    ...(row.group.agentID ? { agentID: row.group.agentID } : {}),
  }
}

function ChangesVirtualWindow(props: CustomContainerComponentProps) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  return (
    <div ref={setRef} class="changes-list-virtual-window" style={props.style}>
      {props.children}
    </div>
  )
}

function ChangesVirtualItem(props: CustomItemComponentProps & { onLayout: () => void }) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  createEffect(() => {
    if (props.style.visibility !== "hidden") queueMicrotask(props.onLayout)
  })
  return (
    <div ref={setRef} class="changes-list-virtual-item" style={props.style}>
      {props.children}
    </div>
  )
}

export function FileChangesView(props: FileChangesViewProps) {
  let rowVirtualizer: VirtualizerHandle | undefined
  let filterInputEl: HTMLInputElement | undefined
  let listEl: HTMLUListElement | undefined
  let pendingVirtualRowFocus: {
    list: HTMLUListElement
    row: ChangeRowModel
    rows: readonly ChangeRowModel[]
    scopeKey: string | undefined
  } | undefined
  const [selection, setSelection] = createSignal<ChangeSelection>({ key: "", origin: "automatic" })
  const selectedRowKey = () => selection().key
  const setSelectedRowKey = (key: string) => setSelection({ key, origin: key ? "reader" : "automatic" })
  const pinCurrentSelection = () => {
    const current = selection()
    if (current.key && current.origin === "automatic") setSelectedRowKey(current.key)
  }
  const [filterQuery, setFilterQuery] = createSignal("")
  const [statusFilter, setStatusFilter] = createSignal<ChangeStatusFilter>("all")
  const [sortMode, setSortMode] = createSignal<ReviewSortMode>("default")
  const [hideNonTextFiles, setHideNonTextFiles] = createSignal(false)
  const [hideReviewed, setHideReviewed] = createSignal(false)
  const [reviewedMap, setReviewedMap] = createSignal<Record<string, string>>(loadReviewedMap(props.scopeKey || ""))
  const [fileListVisible, setFileListVisible] = createSignal(true)
  const [collapsed, setCollapsed] = createSignal(new Set<string>())
  const showList = () => !!props.git || allRows().length > 1
  const toggleScope = (key: string) => setCollapsed(current => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const fileControlsID = createUniqueId()
  const fileListID = createUniqueId()
  const filterKeyboardHintID = createUniqueId()
  const sharedVirtualGroupID = createUniqueId()
  const resetFilters = () => {
    setFilterQuery("")
    setStatusFilter("all")
    setSortMode("default")
    setHideNonTextFiles(false)
    setHideReviewed(false)
  }
  const clearFilters = () => {
    resetFilters()
    setFileListVisible(true)
    window.requestAnimationFrame(() => {
      if (listEl?.isConnected) listEl.focus()
    })
  }

  createEffect(
    on(
      () => props.scopeKey,
      (scopeKey) => {
        resetFilters()
        setReviewedMap(loadReviewedMap(scopeKey || ""))
        setSelectedRowKey("")
        setFileListVisible(true)
      },
      { defer: true },
    ),
  )

  const groups = createMemo<ChangeGroup[]>(() =>
    props.groups.filter((group) => group.gitScope || group.changes.length > 0 || (group.unavailableReceipts?.length ?? 0) > 0),
  )
  const files = createMemo<FileChange[]>(() => groups().flatMap((group) => group.changes))
  const summary = createMemo(() => summarizeChangeGroups(groups()))
  const hasGroupLabels = createMemo(
    () => !!props.git || groups().length > 1 || groups().some((group) => !!group.sessionID || !!group.agentID),
  )
  const summaryCommitRef = createMemo(() => {
    const refs = [
      ...new Set(
        groups()
          .map((group) => group.commitRef)
          .filter((ref): ref is string => !!ref),
      ),
    ]
    return refs.length === 1 ? refs[0] : ""
  })
  const scopedGroupKey = (group: ChangeGroup) => JSON.stringify([props.scopeKey ?? "", changeGroupIdentity(group)])
  const allRows = createMemo<ChangeRowModel[]>(() => {
    let index = 0
    return groups().flatMap((group) => {
      const label = changeGroupLabel(group)
      const title = groupTitle(group)
      const groupKey = scopedGroupKey(group)
      return group.changes.map((item) => {
        const path = splitFilePath(item.file)
        const fileName = filePathLabel(path.fileName)
        const pathLabel = filePathLabel(item.file)
        const directory = item.previousPath
          ? t("files.rename_from", { path: filePathLabel(shortRelativePath(item.previousPath, props.directory)) })
          : filePathLabel(path.directory)
        const status = changeStatusLabel(item.status, item.previousPath)
        const physicalStatus = changeStatusLabel(item.status)
        const row: ChangeRowModel = {
          group,
          groupKey,
          item,
          key: JSON.stringify([groupKey, item.file]),
          index,
          fileName,
          pathLabel,
          directory,
          groupLabel: label,
          groupTitle: title,
          searchText: fileSearchText(
            [
              item.file, item.openPath, item.previousPath ?? "",
              fileName, pathLabel, directory, filePathLabel(item.openPath),
              status, physicalStatus, label, title,
            ].join(" "),
          ),
        }
        index += 1
        return row
      })
    })
  })
  const rowFingerprint = (row: ChangeRowModel) => reviewItemFingerprint(row.item)
  const isRowViewed = (row: ChangeRowModel) => isReviewItemViewed(reviewedMap(), row.item.file, rowFingerprint(row))
  const reviewedCount = createMemo(() =>
    countReviewedItems(
      allRows().map((row) => ({ key: row.item.file, fingerprint: rowFingerprint(row) })),
      reviewedMap(),
    ),
  )

  const filteredRows = createMemo<ChangeRowModel[]>(() => {
    const query = fileSearchText(filterQuery().trim())
    const status = statusFilter()
    const hideDone = hideReviewed()
    const reviewed = reviewedMap()
    const matched = allRows().filter((row) => {
      if (status !== "all" && (row.item.status ?? "changed") !== status) return false
      if (hideNonTextFiles() && row.item.isText === false) return false
      if (hideDone && isReviewItemViewed(reviewed, row.item.file, rowFingerprint(row))) return false
      if (query && !matchesSearchTerms(query, [row.searchText])) return false
      return true
    })
    const mode = sortMode()
    if (mode === "default") return matched
    return sortReviewEntries(
      matched.map((row) => ({
        row,
        index: row.index,
        file: row.item.file,
        additions: row.item.additions,
        deletions: row.item.deletions,
      })),
      mode,
    ).map((entry) => entry.row)
  })

  const markAllReviewed = () => {
    const targets = allRows().map((row) => ({ key: row.item.file, fingerprint: rowFingerprint(row) }))
    if (targets.length === 0) return
    const nextMap = markAllReviewItemsViewed(reviewedMap(), targets)
    setReviewedMap(nextMap)
    saveReviewedMap(props.scopeKey || "", nextMap)
  }

  const resetAllReviewed = () => {
    const keys = allRows().map((row) => row.item.file)
    if (keys.length === 0) return
    const nextMap = clearReviewItemsViewed(reviewedMap(), keys)
    setReviewedMap(nextMap)
    saveReviewedMap(props.scopeKey || "", nextMap)
  }

  const toggleRowViewed = (row: ChangeRowModel, advanceOnMark = false) => {
    const fp = rowFingerprint(row)
    const currentMap = reviewedMap()
    const wasViewed = isReviewItemViewed(currentMap, row.item.file, fp)
    const nextMap = toggleReviewItemViewed(currentMap, row.item.file, fp)
    setReviewedMap(nextMap)
    saveReviewedMap(props.scopeKey || "", nextMap)
    if (!wasViewed && advanceOnMark) {
      const nextKey = findNextUnviewedRowKey(
        filteredRows().map((candidate) => ({
          rowKey: candidate.key,
          fileKey: candidate.item.file,
          fingerprint: rowFingerprint(candidate),
        })),
        row.key,
        nextMap,
      )
      if (nextKey) setSelectedRowKey(nextKey)
    }
  }
  const visibleGroups = createMemo<VisibleGroup[]>(() => {
    const byGroup = new Map<string, ChangeRowModel[]>()
    for (const row of filteredRows()) {
      const bucket = byGroup.get(row.groupKey) ?? []
      bucket.push(row)
      byGroup.set(row.groupKey, bucket)
    }
    return groups().flatMap((group) => {
      const key = scopedGroupKey(group)
      const rows = byGroup.get(key) ?? []
      if (rows.length === 0 && !group.gitScope) return []
      return [{ key, group, label: changeGroupLabel(group), title: groupTitle(group), rows }]
    })
  })
  const filteredByKey = createMemo(() => new Map(filteredRows().map(row => [row.key, row])))
  const statusCounts = createMemo<Record<ChangeStatusFilter, number>>(() => {
    const counts: Record<ChangeStatusFilter, number> = {
      all: 0,
      changed: 0,
      modified: 0,
      added: 0,
      deleted: 0,
    }
    for (const row of allRows()) {
      counts.all += 1
      counts[row.item.status ?? "changed"] += 1
    }
    return counts
  })
  const shouldShowFilter = createMemo(() => allRows().length > 0)
  const shouldVirtualizeRows = createMemo(() => !props.git && filteredRows().length > VIRTUAL_CHANGE_ROW_THRESHOLD)
  const sharedVirtualGroup = createMemo(() => {
    if (!shouldVirtualizeRows() || !hasGroupLabels() || visibleGroups().length !== 1) return
    return visibleGroups()[0]
  })
  const selectedKeys = createMemo(() => (selectedRowKey() ? [selectedRowKey()] : []))
  const disallowEmptySelection = () => filteredRows().length > 0
  const listState = createListState({
    selectionMode: "single",
    selectedKeys,
    onSelectionChange: (keys) => setSelectedRowKey([...keys][0] ?? ""),
    disallowEmptySelection,
    dataSource: filteredRows,
    getKey: () => (row: ChangeRowModel) => row.key,
    getTextValue: () => (row: ChangeRowModel) => row.searchText,
  })
  const selectedRow = createMemo(() => allRows().find((row) => row.key === selectedRowKey()) || null)
  const selectedDiffTarget = createMemo<DiffTarget | null>(() => {
    const row = selectedRow()
    return row ? diffTargetFromRow(row) : null
  })
  const statusFilterLabel = (status: ChangeStatusFilter): string =>
    status === "all" ? t("files.status.all") : changeStatusLabel(status === "changed" ? undefined : status)
  const statusFilterOptions = createMemo<SegmentedControlOption<ChangeStatusFilter>[]>(() =>
    CHANGE_STATUS_FILTERS.map((status) => ({
      value: status,
      label: (
        <>
          <span class="changes-status-option-label">{statusFilterLabel(status)}</span>
          <span class="changes-status-option-count" aria-hidden="true">
            {formatNumber(statusCounts()[status])}
          </span>
        </>
      ),
      tone: status === "added" ? "ok" : status === "deleted" ? "bad" : status === "modified" ? "accent" : "neutral",
      title: status === "changed"
        ? t("files.status.changed_hint")
        : status === "modified"
          ? t("files.status.modified_hint")
          : statusFilterLabel(status),
    })),
  )

  createEffect(() => {
    const rows = filteredRows()
    const current = selection()
    if (rows.length === 0) {
      if (current.key) setSelection({ key: "", origin: "automatic" })
      return
    }
    const selected = rows.find((row) => row.key === current.key)
    const readable = rows.find((row) => row.item.evidence.kind === "complete" && row.item.isText === true)
    if (
      selected && (current.origin === "reader" || !readable ||
        (selected.item.evidence.kind === "complete" && selected.item.isText === true))
    ) return
    const initial = readable ?? rows[0]!
    if (current.key !== initial.key) setSelection({ key: initial.key, origin: "automatic" })
  })

  const selectRow = (row: ChangeRowModel) => setSelectedRowKey(row.key)
  const selectedRowPosition = createMemo(() => {
    const key = selectedRowKey()
    if (!key) return -1
    return filteredRows().findIndex((row) => row.key === key)
  })
  const selectAdjacentRow = (delta: -1 | 1) => {
    const rows = filteredRows()
    if (rows.length <= 1) return
    const current = selectedRowPosition()
    const nextIndex = current < 0 ? 0 : (current + delta + rows.length) % rows.length
    const next = rows[nextIndex]
    if (next) setSelectedRowKey(next.key)
  }

  const renderedRow = (row: ChangeRowModel) => listEl?.querySelector<HTMLElement>(`#change-row-${row.index}`)
  const scrollRenderedRowIntoView = (row: ChangeRowModel) => {
    renderedRow(row)?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }

  const keyByPage = (key: string, direction: -1 | 1) => {
    const rows = filteredRows()
    const index = rows.findIndex((row) => row.key === key)
    const adjacent = index + direction
    if (index < 0 || !rows[adjacent]) return

    if (shouldVirtualizeRows()) {
      const virtualizer = rowVirtualizer
      if (!virtualizer) return
      return rows[virtualListPageIndex(virtualizer, index, rows.length, direction)]?.key
    }

    const list = listEl
    if (!list) return
    const stickyInset = Number.parseFloat(getComputedStyle(list).scrollPaddingBlockStart) || 0
    const target = renderedListPageIndex(
      index,
      rows.length,
      direction,
      list.clientHeight - stickyInset,
      (position) => renderedRow(rows[position]!)?.getBoundingClientRect(),
    )
    return target === undefined ? undefined : rows[target]?.key
  }
  const keyboardDelegate = Object.assign(
    new ListKeyboardDelegate(listState.collection, () => listEl, createCollator({ usage: "search", sensitivity: "base" })),
    {
      getKeyPageAbove: (key: string) => keyByPage(key, -1),
      getKeyPageBelow: (key: string) => keyByPage(key, 1),
    },
  )

  const focusExactRow = (row: ChangeRowModel) => {
    resetFilters()
    setFileListVisible(true)
    setSelectedRowKey(row.key)
    window.requestAnimationFrame(() => {
      const position = filteredRows().findIndex((candidate) => candidate.key === row.key)
      if (position >= 0 && shouldVirtualizeRows()) rowVirtualizer?.scrollToIndex(position)
      window.requestAnimationFrame(() => {
        const current = allRows().find((candidate) => candidate.key === row.key)
        if (current) scrollRenderedRowIntoView(current)
      })
    })
  }

  createEffect(() => {
    const request = pendingReviewFocus()
    if (!request || request.target.taskID !== props.scopeKey) return
    const target = resolveReviewFocusTarget(groups(), request.target)
    if (target) {
      const row = allRows().find(
        (candidate) => candidate.group.id === target.groupID && candidate.item.file === target.filePath,
      )
      if (!row) throw new Error(`Resolved Review target has no canonical row: ${target.groupID}:${target.filePath}`)
      focusExactRow(row)
      completeReviewFocus(request.id)
      return
    }
    if (props.groupsSettled ?? true) failReviewFocus(request.id)
  })

  const canBrowseFilterResults = () => Boolean(filterQuery().trim()) && filteredRows().length > 0

  const focusFilterInput = () => {
    if (!shouldShowFilter()) return false
    filterInputEl?.focus()
    filterInputEl?.select()
    return true
  }

  const currentVirtualRowFocus = () => {
    const request = pendingVirtualRowFocus
    if (!request) return
    if (
      request.list !== listEl || !request.list.isConnected || !fileListVisible() ||
      request.list.ownerDocument.activeElement !== request.list ||
      request.scopeKey !== props.scopeKey || request.rows !== filteredRows()
    ) {
      pendingVirtualRowFocus = undefined
      return
    }
    return request
  }

  const settleVirtualRowFocus = (): void => {
    const request = currentVirtualRowFocus()
    if (!request) return
    const target = renderedRow(request.row)
    if (!target || getComputedStyle(target).visibility !== "visible") return
    const rowBox = target.getBoundingClientRect()
    const viewport = request.list.getBoundingClientRect()
    if (!rowBox.height || rowBox.bottom <= viewport.top || rowBox.top >= viewport.bottom) return
    if (rowBox.height <= viewport.height && (rowBox.top < viewport.top - 1 || rowBox.bottom > viewport.bottom + 1)) return
    pendingVirtualRowFocus = undefined
    target.focus({ preventScroll: true })
  }

  const onListShortcutKeyDown = (event: KeyboardEvent) => {
    if (!event.defaultPrevented && !event.isComposing && event.target === listEl && (event.key === "Enter" || event.key === " ")) {
      const request = currentVirtualRowFocus()
      if (request) {
        event.preventDefault()
        selectRow(request.row)
        return
      }
    }
    if (event.key === "/" || (event.key.toLowerCase() === "f" && (event.ctrlKey || event.metaKey))) {
      if (focusFilterInput()) event.preventDefault()
    }
  }

  const scrollToFocusedRow = (key: string) => {
    const rows = filteredRows()
    const position = rows.findIndex((row) => row.key === key)
    pendingVirtualRowFocus = undefined
    if (position < 0) return
    const row = rows[position]!
    if (!shouldVirtualizeRows()) {
      scrollRenderedRowIntoView(row)
      return
    }
    const list = listEl
    const active = list?.ownerDocument.activeElement
    const target = renderedRow(row)
    if (list && active && list.contains(active) && (!target || getComputedStyle(target).visibility !== "visible")) {
      // The list survives the jump even when the old focused option leaves the virtual window.
      pendingVirtualRowFocus = { list, row, rows, scopeKey: props.scopeKey }
      list.focus({ preventScroll: true })
    }
    rowVirtualizer?.scrollToIndex(position)
    if (pendingVirtualRowFocus) queueMicrotask(settleVirtualRowFocus)
  }

  const onFilterKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    if (filterQuery()) {
      setFilterQuery("")
      filterInputEl?.select()
      return
    }
    listEl?.focus()
  }

  return (
    <div class="file-changes-view">
      <Show when={props.showHeading}>
        <div class="file-changes-view__heading oc-section-heading">
          <Icon name="file-document" class="file-changes-view__heading-icon" />
          <span>{t("section.files")}</span>
        </div>
      </Show>
      <Show when={reviewFocusFailure()?.target.taskID === props.scopeKey}>
        <p class="empty-hint" role="alert">
          {t("files.focus_unavailable", { file: reviewFocusFailure()!.target.filePath })}
        </p>
      </Show>
      <Show when={summary().hasUnresolvedChanges && (files().length === 0 || groups().some((group) => (group.unavailableReceipts?.length ?? 0) > 0))}>
        <p class="empty-hint">{t("diff.unresolved_changes")}</p>
      </Show>
      <Show when={files().length > 0}>
        <div class="changes-summary">
          <span>{tc("files.recorded_count", allRows().length, { count: allRows().length.toLocaleString(localeTag()) })}</span>
          <span class="changes-total">
            <Show when={summaryCommitRef()}>
              <span class="changes-commit" title={`${t("chat.git.commit")} ${summaryCommitRef()}`}>
                {t("chat.git.commit")} {shortCommit(summaryCommitRef())}
              </span>
            </Show>
            <ChangeLineStats {...summary()} labelled aggregate />
          </span>
        </div>

        <div class="changes-review-toolbar">
          <Show when={showList()}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              aria-expanded={fileListVisible()}
              aria-controls={`${fileControlsID} ${fileListID}`}
              onClick={() => setFileListVisible((visible) => !visible)}
            >
              {t(fileListVisible() ? "files.hide_record_list" : "files.show_record_list")}
            </Button>
          </Show>
          <span
            class="changes-reviewed-pill"
            data-ui="changes-reviewed-progress"
            data-complete={allRows().length > 0 && reviewedCount() === allRows().length ? "true" : undefined}
            role="status"
          >
            <Icon name="check" size="compact" />
            <span>
              {t("files.reviewed_progress", {
                reviewed: reviewedCount().toLocaleString(localeTag()),
                total: allRows().length.toLocaleString(localeTag()),
              })}
            </span>
          </span>
          <Show when={allRows().length > 1 && reviewedCount() < allRows().length}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="changes-mark-all-reviewed"
              title={t("files.mark_all_reviewed_hint")}
              onClick={markAllReviewed}
            >
              {t("files.mark_all_reviewed")}
            </Button>
          </Show>
          <Show when={reviewedCount() > 0}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="changes-reset-reviewed"
              title={t("files.reset_reviewed_hint")}
              onClick={resetAllReviewed}
            >
              {t("files.reset_reviewed")}
            </Button>
          </Show>
          <Show when={allRows().length > 1}>
            <Checkbox
              class="changes-hide-reviewed-filter"
              data-ui="changes-hide-reviewed"
              checked={hideReviewed()}
              onChange={setHideReviewed}
            >
              {t("files.hide_reviewed")}
            </Checkbox>
          </Show>
          <Show when={fileListVisible() && sharedVirtualGroup()} keyed>
            {(group) => (
              <span class="changes-shared-group" id={sharedVirtualGroupID} title={group.label}>
                {group.label}
              </span>
            )}
          </Show>
          <Popover.Root placement="bottom-end" gutter={6} fitViewport>
            <Popover.Trigger as={Button} type="button" class="changes-reading-guide-trigger" variant="outline" size="sm" tone="neutral">
              <Icon name="info-circle" size="compact" decorative />
              {t("files.reading_help")}
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content class="changes-reading-guide" aria-label={t("files.reading_help")}>
                <p>{t("files.recorded_comparison_hint", { action: t("diff.open_current_file") })}</p>
                <Show when={summary().additions === null || summary().deletions === null}>
                  <p>{t(summary().isText === false ? "diff.non_text" : "files.total_counts_unavailable")}</p>
                </Show>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
        <div class="changes-review-workspace" data-file-list-visible={showList() && fileListVisible()}>
          <Show when={showList()}>
            <div id={fileControlsID} class="changes-file-controls" hidden={!fileListVisible()}>
              <Show when={shouldShowFilter()}>
                <div class="changes-toolbar">
                  <SearchField
                    clearable
                    class="changes-filter-field"
                    inputRef={(element) => {
                      filterInputEl = element
                    }}
                    inputDataUI="file-changes-search-input"
                    value={filterQuery()}
                    placeholder={t("files.filter_placeholder")}
                    ariaDescribedBy={canBrowseFilterResults() ? filterKeyboardHintID : undefined}
                    ariaKeyShortcuts={canBrowseFilterResults() ? "ArrowUp ArrowDown" : undefined}
                    resultFocusTarget={() => canBrowseFilterResults() ? listEl : undefined}
                    onValueChange={setFilterQuery}
                    onKeyDown={onFilterKeyDown}
                    clearLabel={t("files.clear_filter")}
                    clearDataUI="file-changes-search-clear"
                  />
                </div>
              </Show>

              <Show when={canBrowseFilterResults()}>
                <p class="changes-status-explanation" id={filterKeyboardHintID}>{t("files.filter_keyboard_hint")}</p>
              </Show>

              <Show when={allRows().length > 0}>
                <div class="changes-status-strip">
                  <div class="changes-status-filter-group">
                    <SegmentedControl<ChangeStatusFilter>
                      options={statusFilterOptions()}
                      value={statusFilter()}
                      onChange={setStatusFilter}
                      onActivate={setStatusFilter}
                      ariaLabel={t("files.status_filter_label")}
                      class="changes-status-filter"
                      itemAttributes={(option) => ({
                        "data-ui": "file-changes-status-filter-option",
                        "data-status": option.value,
                        "data-size": "sm",
                      })}
                    />
                  </div>
                  <div class="changes-filter-summary">
                    <Checkbox
                      class="changes-non-text-filter"
                      data-ui="file-changes-non-text-filter"
                      checked={hideNonTextFiles()}
                      onChange={setHideNonTextFiles}
                    >
                      {t("files.hide_non_text")}
                    </Checkbox>
                    <Show when={allRows().length > 1}>
                      <SegmentedControl<ReviewSortMode>
                        size="sm"
                        class="changes-sort-control"
                        value={sortMode()}
                        ariaLabel={t("files.sort.label")}
                        options={[
                          { value: "default", label: t("files.sort.default") },
                          { value: "changes", label: t("files.sort.changes") },
                          { value: "path", label: t("files.sort.path") },
                        ]}
                        itemAttributes={(option) => ({
                          "data-ui": "changes-sort-option",
                          "data-sort": option.value,
                        })}
                        onChange={setSortMode}
                      />
                    </Show>
                    <p class="changes-status-explanation" role="status" aria-atomic="true">
                      {t("files.filter_result_count", {
                        shown: filteredRows().length.toLocaleString(localeTag()),
                        total: allRows().length.toLocaleString(localeTag()),
                      })}
                    </p>
                  </div>
                </div>
              </Show>

              <Show when={statusFilter() === "changed"}>
                <p class="changes-status-explanation">{t("files.status.changed_hint")}</p>
              </Show>
            </div>
          </Show>
          <div class="changes-review-content">
            <section
              class="changes-diff-pane"
              aria-label={t("workspace.diff")}
              onFocusIn={pinCurrentSelection}
              onPointerDown={pinCurrentSelection}
              onKeyDown={(event) => {
                if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                if (event.key === "ArrowUp") {
                  event.preventDefault()
                  selectAdjacentRow(-1)
                } else if (event.key === "ArrowDown") {
                  event.preventDefault()
                  selectAdjacentRow(1)
                }
              }}
            >
              <Show
                when={filteredRows().length > 0}
                fallback={
                  <div class="changes-filter-empty">
                    <Feedback tone="neutral" actions={
                      <Button type="button" variant="outline" size="sm" tone="neutral" onClick={clearFilters}>
                        {t("files.clear_filters")}
                      </Button>
                    }>
                      {t("files.clear_filters_hint")}
                    </Feedback>
                  </div>
                }
              >
                <DiffPreviewPanel
                  git={props.git}
                  gitScope={selectedRow()?.group.gitScope}
                  target={selectedDiffTarget()}
                  currentFilePath={selectedRow()?.item.openPath}
                  scopeKey={props.scopeKey || ""}
                  groups={groups()}
                  directory={props.directory}
                  viewed={selectedRow() ? isRowViewed(selectedRow()!) : false}
                  onToggleViewed={selectedRow() ? () => toggleRowViewed(selectedRow()!, true) : undefined}
                  filePosition={
                    selectedRowPosition() >= 0 && filteredRows().length > 1
                      ? { index: selectedRowPosition(), total: filteredRows().length }
                      : undefined
                  }
                  onPrevFile={filteredRows().length > 1 ? () => selectAdjacentRow(-1) : undefined}
                  onNextFile={filteredRows().length > 1 ? () => selectAdjacentRow(1) : undefined}
                />
              </Show>
            </section>

            <Show when={showList()}>
              <aside id={fileListID} class="changes-file-pane" hidden={!fileListVisible()} aria-label={t("section.files")}>
                <ListboxRoot<ChangeRowModel>
                  ref={listEl}
                  class="changes-list"
                  density="default"
                  data-grouped={hasGroupLabels() ? "true" : "false"}
                  data-virtualized={shouldVirtualizeRows() ? "true" : "false"}
                  aria-label={t("section.files")}
                  aria-describedby={fileListVisible() && sharedVirtualGroup() ? sharedVirtualGroupID : undefined}
                  state={listState}
                  keyboardDelegate={keyboardDelegate}
                  disallowEmptySelection={disallowEmptySelection()}
                  virtualized
                  scrollToItem={scrollToFocusedRow}
                  onKeyDown={onListShortcutKeyDown}
                  onFocusIn={pinCurrentSelection}
                  onFocusOut={(event) => {
                    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                      pendingVirtualRowFocus = undefined
                    }
                  }}
                >
                  {(collection) => {
                    const nodeByKey = createMemo(() => {
                      const map = new Map<string, ChangeRowCollectionNode>()
                      for (const node of collection()) {
                        if (node.type === "item") map.set(node.key, node as ChangeRowCollectionNode)
                      }
                      return map
                    })
                    const nodeForRow = (row: ChangeRowModel): ChangeRowCollectionNode => {
                      const node = nodeByKey().get(row.key)
                      if (!node) throw new Error(`missing file change row node: ${row.key}`)
                      return node
                    }

                    return (
                      <Show
                        when={filteredRows().length > 0}
                        fallback={<p class="empty-hint changes-empty-hint">{t("files.no_matches")}</p>}
                      >
                        <Show
                          when={shouldVirtualizeRows()}
                          fallback={
                            <For each={visibleGroups().map((entry) => entry.key)}>
                              {(key) => (
                                <Show when={visibleGroups().find((entry) => entry.key === key)}>
                                  {(entry) => (
                                    <div class="changes-list-group" data-group-id={entry().group.id}>
                                      <Show when={entry().group.gitScope} fallback={
                                        <Show when={hasGroupLabels()}>
                                          <div class="changes-group-header oc-section-heading" title={entry().title}>
                                            <span class="changes-group-label">{entry().label}</span>
                                            <span class="changes-group-meta">
                                              <Show when={entry().group.commitRef}>
                                                <span class="changes-group-commit">
                                                  {shortCommit(entry().group.commitRef)}
                                                </span>
                                              </Show>
                                              <span>{entry().rows.length}</span>
                                            </span>
                                          </div>
                                        </Show>
                                      }>
                                        {scope => (
                                          <div class="git-section-header">
                                            <button type="button" aria-expanded={!collapsed().has(key)}
                                              onClick={() => toggleScope(key)} onKeyDown={event => event.stopPropagation()}>
                                              <Icon name={collapsed().has(key) ? "chevron" : "chevron-down"} size="compact" />
                                              {t(scope() === "staged" ? "git_review.staged" : "git_review.changes",
                                                { count: entry().group.changes.length.toLocaleString(localeTag()) })}
                                            </button>
                                            <button type="button" disabled={props.git?.busy || !entry().group.changes.length}
                                              data-ui={scope() === "staged" ? "git-unstage-all" : "git-stage-all"}
                                              onKeyDown={event => event.stopPropagation()}
                                              onClick={() => props.git?.index(scope(), { paths: entry().group.changes.map(item => item.file) })}>
                                              {t(scope() === "staged" ? "git_review.unstage_all" : "git_review.stage_all")}
                                            </button>
                                          </div>
                                        )}
                                      </Show>
                                      <div class="changes-list-chunk" data-group-id={entry().group.id} data-active={String(!collapsed().has(key))}>
                                        <For each={collapsed().has(key) ? [] : entry().rows.map((row) => row.key)}>
                                          {(rowKey) => (
                                            <Show when={filteredByKey().get(rowKey)}>
                                              {(row) => (
                                                <ChangeRow
                                                  git={props.git}
                                                  node={nodeForRow(row())}
                                                  row={row()}
                                                  showScope={false}
                                                  viewed={isRowViewed(row())}
                                                  onToggleViewed={() => toggleRowViewed(row(), false)}
                                                  onSelect={selectRow}
                                                />
                                              )}
                                            </Show>
                                          )}
                                        </For>
                                      </div>
                                    </div>
                                  )}
                                </Show>
                              )}
                            </For>
                          }
                        >
                          <Virtualizer
                            ref={(handle) => {
                              rowVirtualizer = handle
                            }}
                            data={filteredRows().map((row) => row.key)}
                            bufferSize={VIRTUAL_CHANGE_ROW_BUFFER_PIXELS}
                            itemSize={ESTIMATED_CHANGE_ROW_HEIGHT}
                            as={ChangesVirtualWindow}
                            item={(itemProps) => <ChangesVirtualItem {...itemProps} onLayout={settleVirtualRowFocus} />}
                            onScrollEnd={settleVirtualRowFocus}
                          >
                            {(key) => (
                              <Show when={filteredByKey().get(key)}>
                                {(row) => (
                                  <ChangeRow
                                    node={nodeForRow(row())}
                                    row={row()}
                                    showScope={hasGroupLabels() && !sharedVirtualGroup()}
                                    viewed={isRowViewed(row())}
                                    onToggleViewed={() => toggleRowViewed(row(), false)}
                                    onSelect={selectRow}
                                  />
                                )}
                              </Show>
                            )}
                          </Virtualizer>
                        </Show>
                      </Show>
                    )
                  }}
                </ListboxRoot>
              </aside>
            </Show>
          </div>
        </div>
      </Show>
      <Show when={files().length === 0 && !summary().hasUnresolvedChanges}>
        <div class="right-dock-panel-empty">
          <span class="right-dock-panel-empty__icon" aria-hidden="true">
            <Icon name="files" size="medium" />
          </span>
          <strong>{t("right_dock.tool.review")}</strong>
          <p>{props.emptyMessage}</p>
        </div>
      </Show>
    </div>
  )
}
