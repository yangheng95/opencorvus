import { createCollator, createListState, ListKeyboardDelegate } from "@kobalte/core"
import { batch, createEffect, createMemo, createSignal, createUniqueId, on } from "solid-js"
import type { VirtualizerHandle } from "virtua/solid"
import {
  changeGroupIdentity,
  summarizeChangeGroups,
  type GitReviewActions,
  type ChangeGroup,
  type DiffTarget,
} from "../services/diff"
import { matchesSearchTerms } from "../services/text-search"
import { formatNumber, t } from "../utils/i18n"
import { isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { changeGroupLabel } from "../utils/file-change-summary"
import { disambiguateChangeRowPaths } from "../utils/change-row-disambiguation"
import { renderedListPageIndex } from "../utils/rendered-list-navigation"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { shortRelativePath } from "../utils/tool"
import { virtualListPageIndex } from "../utils/virtual-list-navigation"
import { changeStatusLabel, type FileChange } from "./DiffView"
import type { SegmentedControlOption } from "./ui/SegmentedControl"
import {
  cancelReviewFocus,
  completeReviewFocus,
  failReviewFocus,
  pendingReviewFocus,
  resolveReviewFocusTarget,
} from "../services/review-focus"
import {
  clearReviewItemsViewed,
  countReviewedItems,
  isReviewItemViewed,
  loadReviewedMap,
  markAllReviewItemsViewed,
  reviewEntryKey,
  reviewItemFingerprint,
  saveReviewedMap,
  sortReviewEntries,
  toggleReviewItemViewed,
  visibleChangeStatusFilters,
  type ChangeStatusFilter,
  type ReviewSortMode,
} from "../utils/review-viewed"
import {
  type ChangeRowModel, type ChangeSelection, type VisibleGroup,
  fileSearchText, splitFilePath, groupTitle, diffTargetFromRow,
} from "./FileChangesView.rows"
import { VIRTUAL_CHANGE_ROW_THRESHOLD } from "./FileChangesView.virtual"

export interface FileChangesViewProps {
  git?: GitReviewActions
  pendingMovedFile?: {
    path: string
    sourceScope: "staged" | "unstaged"
    targetScope: "staged" | "unstaged"
    revision: number
  }
  groups: ChangeGroup[]
  directory: string
  emptyMessage: string
  showHeading?: boolean
  scopeKey?: string
  groupsSettled?: boolean
}

export function createFileChangesModel(props: FileChangesViewProps) {
  const refs: {
    rowVirtualizer?: VirtualizerHandle
    filterInputEl?: HTMLInputElement
    listEl?: HTMLUListElement
    diffPaneEl?: HTMLElement
  } = {}
  let pendingVirtualRowFocus: {
    list: HTMLUListElement
    row: ChangeRowModel
    rows: readonly ChangeRowModel[]
    scopeKey: string | undefined
  } | undefined
  const [selection, setSelection] = createSignal<ChangeSelection & { keepViewed?: boolean }>({ key: "", origin: "automatic" })
  const selectedRowKey = () => selection().key
  const retainedRowKey = createMemo(() => selection().keepViewed ? selectedRowKey() : undefined)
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
  const revealRowGroup = (row: ChangeRowModel) => {
    if (!row.group.gitScope) return
    setCollapsed(current => {
      if (!current.has(row.groupKey)) return current
      const next = new Set(current)
      next.delete(row.groupKey)
      return next
    })
  }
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
      if (refs.listEl?.isConnected) refs.listEl.focus()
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
    const rawRows = groups().flatMap((group) => {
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
          accessibleFileLabel: fileName,
          pathLabel,
          directory,
          displayDirectory: directory,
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
    const disambiguated = disambiguateChangeRowPaths(
      rawRows.map((row) => ({
        fileName: row.fileName,
        directory: row.directory,
        isRename: Boolean(row.item.previousPath),
      })),
    )
    return rawRows.map((row, rowIndex) => ({
      ...row,
      displayDirectory: disambiguated[rowIndex]!.displayDirectory,
      accessibleFileLabel: disambiguated[rowIndex]!.accessibleFileLabel,
    }))
  })
  const rowReviewKey = (row: ChangeRowModel) => reviewEntryKey(row.item.file, row.group.gitScope ?? row.group.id)
  const fingerprints = createMemo(() => allRows().map(({ item, group }) =>
    reviewItemFingerprint(item, group.reviewedFiles?.get(item.file)),
  ))
  const rowFingerprint = (row: ChangeRowModel) => fingerprints()[row.index]!
  const isRowViewed = (row: ChangeRowModel) => isReviewItemViewed(reviewedMap(), rowReviewKey(row), rowFingerprint(row))
  const reviewedCount = createMemo(() =>
    countReviewedItems(
      allRows().map((row) => ({ key: rowReviewKey(row), fingerprint: rowFingerprint(row) })),
      reviewedMap(),
    ),
  )

  const filteredRows = createMemo<ChangeRowModel[]>(() => {
    const query = fileSearchText(filterQuery().trim())
    const status = statusFilter()
    const hideDone = hideReviewed()
    // While hiding reviewed files, keep the just-marked comparison until the reader moves on.
    const retained = retainedRowKey()
    const matched = allRows().filter((row) => {
      if (status !== "all" && (row.item.status ?? "changed") !== status) return false
      if (hideNonTextFiles() && row.item.isText === false) return false
      if (hideDone && row.key !== retained && isRowViewed(row)) return false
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
    const scopeRows = filteredRows().length < allRows().length ? filteredRows() : allRows()
    const targets = scopeRows.map((row) => ({ key: rowReviewKey(row), fingerprint: rowFingerprint(row) }))
    if (targets.length === 0) return
    const nextMap = markAllReviewItemsViewed(reviewedMap(), targets)
    setReviewedMap(nextMap)
    saveReviewedMap(props.scopeKey || "", nextMap)
  }

  const resetAllReviewed = () => {
    const keys = allRows().map((row) => rowReviewKey(row))
    if (keys.length === 0) return
    const nextMap = clearReviewItemsViewed(reviewedMap(), keys)
    setReviewedMap(nextMap)
    saveReviewedMap(props.scopeKey || "", nextMap)
  }

  const toggleRowViewed = (row: ChangeRowModel) => {
    const key = rowReviewKey(row)
    const fingerprint = rowFingerprint(row)
    const nextMap = toggleReviewItemViewed(reviewedMap(), key, fingerprint)
    const keepViewed = hideReviewed() && isReviewItemViewed(nextMap, key, fingerprint)
    batch(() => {
      setSelection({ key: row.key, origin: "reader", keepViewed })
      setReviewedMap(nextMap)
    })
    saveReviewedMap(props.scopeKey || "", nextMap)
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
      conflicted: 0,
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
  const shouldShowFilter = createMemo(
    () =>
      allRows().length > 4 ||
      Boolean(filterQuery().trim()) ||
      statusFilter() !== "all" ||
      hideNonTextFiles() ||
      hideReviewed(),
  )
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
  // Collapsing a scope unmounts its rows but keeps them in the searchable collection.
  // Reveal the keyboard target on entry as well as on a change of focused key.
  createEffect(() => {
    if (!props.git) return
    const manager = listState.selectionManager()
    if (!manager.isFocused()) return
    const key = manager.focusedKey()
    const row = key == null ? undefined : filteredByKey().get(key)
    if (row) revealRowGroup(row)
  })
  const selectedRow = createMemo(() => allRows().find((row) => row.key === selectedRowKey()) || null)
  const selectedDiffTarget = createMemo<DiffTarget | null>(() => {
    const row = selectedRow()
    return row ? diffTargetFromRow(row) : null
  })
  const statusFilterLabel = (status: ChangeStatusFilter): string =>
    status === "all" ? t("files.status.all") : changeStatusLabel(status === "changed" ? undefined : status)
  const statusFilterOptions = createMemo<SegmentedControlOption<ChangeStatusFilter>[]>(() =>
    visibleChangeStatusFilters(statusCounts(), statusFilter()).map((status) => ({
      value: status,
      label: (
        <>
          <span class="changes-status-option-label">{statusFilterLabel(status)}</span>
          <span class="changes-status-option-count" aria-hidden="true">
            {formatNumber(statusCounts()[status])}
          </span>
        </>
      ),
      tone: status === "added" ? "ok" : status === "deleted" || status === "conflicted" ? "bad" : status === "modified" ? "accent" : "neutral",
      title: status === "changed"
        ? t("files.status.changed_hint")
        : status === "modified"
          ? props.git
            ? statusFilterLabel(status)
            : t("files.status.modified_hint")
          : statusFilterLabel(status),
    })),
  )

  let lastSelectedMeta: { key: string; file: string; gitScope?: "staged" | "unstaged" } | undefined
  let consumedMoveRevision = 0

  createEffect(() => {
    const rows = filteredRows()
    const current = selection()
    if (rows.length === 0) {
      lastSelectedMeta = undefined
      if (current.key) setSelection({ key: "", origin: "automatic" })
      return
    }
    const selected = rows.find((row) => row.key === current.key)
    const readable = rows.find((row) => row.item.evidence.kind === "complete" && row.item.isText === true)
    if (selected) {
      lastSelectedMeta = { key: selected.key, file: selected.item.file, gitScope: selected.group.gitScope }
      if (
        current.origin === "reader" ||
        !readable ||
        (selected.item.evidence.kind === "complete" && selected.item.isText === true)
      ) {
        return
      }
    } else {
      const moved = props.pendingMovedFile
      if (
        moved &&
        moved.revision !== consumedMoveRevision &&
        lastSelectedMeta &&
        lastSelectedMeta.key === current.key &&
        lastSelectedMeta.file === moved.path &&
        lastSelectedMeta.gitScope === moved.sourceScope
      ) {
        const destination = rows.find(
          (row) => row.group.gitScope === moved.targetScope && row.item.file === moved.path,
        )
        if (destination) {
          consumedMoveRevision = moved.revision
          lastSelectedMeta = {
            key: destination.key,
            file: destination.item.file,
            gitScope: destination.group.gitScope,
          }
          setSelection({ key: destination.key, origin: current.origin })
          return
        }
      }
    }
    const initial = readable ?? rows[0]!
    lastSelectedMeta = { key: initial.key, file: initial.item.file, gitScope: initial.group.gitScope }
    if (current.key !== initial.key) setSelection({ key: initial.key, origin: "automatic" })
  })

  const revealDiffInStackedReview = () => {
    const diffPane = refs.diffPaneEl
    if (!diffPane?.isConnected) return
    const scroller = diffPane.closest<HTMLElement>(".file-changes-body > .file-changes-view")
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 4) return
    const scrollerRect = scroller.getBoundingClientRect()
    const stickyToolbar = scroller.querySelector<HTMLElement>(".changes-panel-toolbar")
    const stickyHeight = stickyToolbar ? stickyToolbar.getBoundingClientRect().height : 0
    const diffRect = diffPane.getBoundingClientRect()
    const visibleTop = scrollerRect.top + stickyHeight
    const visibleDiffHeight = Math.min(diffRect.bottom, scrollerRect.bottom) - Math.max(diffRect.top, visibleTop)
    if (diffRect.top >= scrollerRect.bottom - 24 || visibleDiffHeight < Math.min(120, Math.max(0, scrollerRect.height - stickyHeight) * 0.45)) {
      const targetTop = Math.max(0, scroller.scrollTop + (diffRect.top - visibleTop))
      scroller.scrollTop = targetTop
    }
  }

  const selectRow = (row: ChangeRowModel) => {
    setSelectedRowKey(row.key)
    requestAnimationFrame(revealDiffInStackedReview)
  }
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

  const renderedRow = (row: ChangeRowModel) => refs.listEl?.querySelector<HTMLElement>(`#change-row-${row.index}`)
  const scrollRenderedRowIntoView = (row: ChangeRowModel) => {
    renderedRow(row)?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }

  const keyByPage = (key: string, direction: -1 | 1) => {
    const rows = filteredRows()
    const index = rows.findIndex((row) => row.key === key)
    const adjacent = index + direction
    if (index < 0 || !rows[adjacent]) return

    if (shouldVirtualizeRows()) {
      const virtualizer = refs.rowVirtualizer
      if (!virtualizer) return
      return rows[virtualListPageIndex(virtualizer, index, rows.length, direction)]?.key
    }

    const list = refs.listEl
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
    new ListKeyboardDelegate(listState.collection, () => refs.listEl, createCollator({ usage: "search", sensitivity: "base" })),
    {
      getKeyPageAbove: (key: string) => keyByPage(key, -1),
      getKeyPageBelow: (key: string) => keyByPage(key, 1),
    },
  )

  const focusExactRow = (row: ChangeRowModel) => {
    resetFilters()
    revealRowGroup(row)
    setFileListVisible(true)
    setSelectedRowKey(row.key)
    window.requestAnimationFrame(() => {
      const position = filteredRows().findIndex((candidate) => candidate.key === row.key)
      if (position >= 0 && shouldVirtualizeRows()) refs.rowVirtualizer?.scrollToIndex(position)
      window.requestAnimationFrame(() => {
        const current = allRows().find((candidate) => candidate.key === row.key)
        if (!current) return
        scrollRenderedRowIntoView(current)
        const target = renderedRow(current)
        if (target) {
          target.focus({ preventScroll: true })
          return
        }
        if (refs.listEl) {
          pendingVirtualRowFocus = {
            list: refs.listEl,
            row: current,
            rows: filteredRows(),
            scopeKey: props.scopeKey,
          }
          refs.listEl.focus({ preventScroll: true })
          settleVirtualRowFocus()
        }
      })
    })
  }

  createEffect(() => {
    const request = pendingReviewFocus()
    if (!request) return
    if (request.target.taskID !== props.scopeKey) {
      if (props.scopeKey?.startsWith("session:") && request.target.taskID.startsWith("session:")) {
        cancelReviewFocus(request.id)
      }
      return
    }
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
    refs.filterInputEl?.focus()
    refs.filterInputEl?.select()
    return true
  }

  const currentVirtualRowFocus = () => {
    const request = pendingVirtualRowFocus
    if (!request) return
    if (
      request.list !== refs.listEl || !request.list.isConnected || !fileListVisible() ||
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
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return
    if (event.target === refs.listEl && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === "Enter" || event.key === " ")) {
      const request = currentVirtualRowFocus()
      if (request) {
        event.preventDefault()
        selectRow(request.row)
        return
      }
    }
    const slash = event.key === "/" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    const findShortcut = event.key.toLowerCase() === "f" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
    if (slash || findShortcut) {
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
    const list = refs.listEl
    const active = list?.ownerDocument.activeElement
    const target = renderedRow(row)
    if (list && active && list.contains(active) && (!target || getComputedStyle(target).visibility !== "visible")) {
      // The list survives the jump even when the old focused option leaves the virtual window.
      pendingVirtualRowFocus = { list, row, rows, scopeKey: props.scopeKey }
      list.focus({ preventScroll: true })
    }
    refs.rowVirtualizer?.scrollToIndex(position)
    if (pendingVirtualRowFocus) queueMicrotask(settleVirtualRowFocus)
  }

  const onFilterKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !isPlainEscapeKey(event)) return
    event.preventDefault()
    if (filterQuery()) {
      setFilterQuery("")
      refs.filterInputEl?.select()
      return
    }
    refs.listEl?.focus()
  }

  const cancelVirtualRowFocus = () => {
    pendingVirtualRowFocus = undefined
  }

  return {
    refs, cancelVirtualRowFocus, pinCurrentSelection, filterQuery, setFilterQuery, statusFilter, setStatusFilter,
    sortMode, setSortMode, hideNonTextFiles, setHideNonTextFiles, hideReviewed, setHideReviewed, fileListVisible,
    setFileListVisible, collapsed, showList, toggleScope, fileControlsID, fileListID, filterKeyboardHintID,
    sharedVirtualGroupID, clearFilters, groups, files, summary, hasGroupLabels, summaryCommitRef, allRows,
    isRowViewed, reviewedCount, filteredRows, markAllReviewed, resetAllReviewed, toggleRowViewed, visibleGroups,
    filteredByKey, shouldShowFilter, shouldVirtualizeRows, sharedVirtualGroup, disallowEmptySelection, listState,
    selectedRow, selectedDiffTarget, statusCounts, statusFilterOptions, selectRow, selectedRowPosition, selectAdjacentRow,
    keyboardDelegate, canBrowseFilterResults, settleVirtualRowFocus, onListShortcutKeyDown, scrollToFocusedRow,
    onFilterKeyDown,
  }
}
