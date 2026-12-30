import { batch, createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import { INTERACTIVE_TABLE_LIMITS } from "@opencorvus-ai/util/interactive-artifact-limits"
import type { DelimitedTextFormat } from "@opencorvus-ai/util/mime"
import { showAppDialog } from "../services/app-dialog"
import { delimitedCellComparator, DelimitedTableLimitError, projectDelimitedTable } from "../services/delimited-text-table"
import {
  cellInputValue, DelimitedEditError, editDelimitedDocument, readDelimitedDocument, sameTableOwner,
  type DelimitedDocument, type TableCell, type TableEdit, type TableOwner,
} from "../utils/delimited-text-edit"
import { graphemePrefix } from "../utils/document-selection"
import {
  computeScrollRevealLeft,
  computeScrollRevealTop,
  resolveTableCancelScrollLeft,
  resolveTablePostCommitTarget,
  type TableCommitAction,
} from "../utils/table-navigation"
import { localeTag, t } from "../utils/i18n"
import { isFormSubmitShortcut, isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import type { DocumentSelectionController } from "./DocumentSelectionActions"
import { TableArtifact, type TableEditor } from "./interactive-artifact/TableArtifact"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

function revealCell(region: HTMLElement, cell: HTMLElement) {
  if (!region.isConnected || !region.clientHeight || !region.clientWidth) return
  const bounds = region.getBoundingClientRect()
  const item = cell.getBoundingClientRect()
  const x = region.scrollLeft - bounds.left - region.clientLeft
  const y = region.scrollTop - bounds.top - region.clientTop
  const top = computeScrollRevealTop({
    scrollTop: region.scrollTop, clientHeight: region.clientHeight,
    stickyHeaderHeight: region.querySelector("thead")?.getBoundingClientRect().height ?? 0,
    itemTop: item.top + y, itemBottom: item.bottom + y,
  })
  const left = computeScrollRevealLeft({
    scrollLeft: region.scrollLeft, clientWidth: region.clientWidth,
    itemLeft: item.left + x, itemRight: item.right + x,
  })
  if (top !== region.scrollTop) region.scrollTop = top
  if (left !== region.scrollLeft) region.scrollLeft = left
}

function reserveEditingRegionHeight(region: HTMLElement, cell: HTMLElement, editorEl: HTMLElement): () => void {
  const apply = () => {
    if (!region.isConnected || !editorEl.isConnected) return
    const headerHeight = region.querySelector("thead")?.getBoundingClientRect().height ?? 0
    const horizontalScrollbarHeight = Math.max(0, region.offsetHeight - region.clientHeight)
    const editorHeight = Math.max(editorEl.getBoundingClientRect().height, cell.getBoundingClientRect().height)
    const needed = Math.ceil(headerHeight + horizontalScrollbarHeight + editorHeight + 16)
    region.style.minHeight = `${needed}px`
    revealCell(region, cell)
    cell.scrollIntoView({ block: "nearest", inline: "nearest" })
  }
  apply()
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(apply) : undefined
  observer?.observe(editorEl)
  return () => {
    observer?.disconnect()
    region.style.removeProperty("min-height")
  }
}

export function WorkspaceTablePreview(props: {
  title: string
  draft: string
  format: DelimitedTextFormat
  stateKey: string
  selection: DocumentSelectionController
  owner: TableOwner
  onEdit?: (next: string, owner: TableOwner) => boolean
  onPending: (commit?: () => boolean) => void
  canStart: boolean
}) {
  const compare = createMemo(() => delimitedCellComparator(localeTag()))
  const [editing, setEditing] = createSignal<TableCell & { owner: TableOwner; doc: DelimitedDocument }>()
  const [failure, setFailure] = createSignal<"" | "table_edit.conflict" | "table_edit.composing" | DelimitedEditError | DelimitedTableLimitError>("")
  const controller = new AbortController()
  let previewRef: HTMLDivElement | undefined
  let input: HTMLTextAreaElement | undefined
  let releaseEditingRegionHeight: (() => void) | undefined
  let lastFocusedCell: { sourceRecord: string; column: string; file: string; loadGeneration: number } | undefined
  let preEditScrollLeft: number | undefined
  let buffer = ""
  let composing = false

  onCleanup(() => {
    releaseEditingRegionHeight?.()
    releaseEditingRegionHeight = undefined
  })

  createEffect(() => {
    if (!editing()) {
      releaseEditingRegionHeight?.()
      releaseEditingRegionHeight = undefined
    }
  })

  function captureEditCellTarget(el: HTMLElement | null | undefined) {
    const td = el?.closest("td")
    const region =
      td?.closest<HTMLElement>('[role="region"]') ??
      previewRef?.querySelector<HTMLElement>('[role="region"]')
    const committed = td
      ? { sourceRecord: td.dataset.sourceRecord ?? "", column: td.dataset.column ?? "" }
      : undefined
    return { region, committed }
  }

  function focusPostEditTarget(
    region: HTMLElement | null | undefined,
    committed: { sourceRecord: string; column: string } | undefined,
    action: TableCommitAction,
    restoreScrollLeft?: number,
  ) {
    if (!committed || !region?.isConnected) return
    const nextScrollLeft = resolveTableCancelScrollLeft({
      action,
      preEditScrollLeft: restoreScrollLeft,
      currentScrollLeft: region.scrollLeft,
    })
    if (nextScrollLeft !== region.scrollLeft) {
      region.scrollLeft = nextScrollLeft
    }
    const visibleCells = Array.from(
      region.querySelectorAll<HTMLElement>("td[data-source-record][data-column][tabindex]"),
    )
    const targetKey = resolveTablePostCommitTarget(
      visibleCells.map((cell) => ({
        sourceRecord: cell.dataset.sourceRecord ?? "",
        column: cell.dataset.column ?? "",
      })),
      committed,
      action,
    )
    const targetCell = targetKey
      ? visibleCells.find(
          (cell) =>
            cell.dataset.sourceRecord === targetKey.sourceRecord &&
            cell.dataset.column === targetKey.column,
        )
      : undefined
    if (targetCell && targetCell.isConnected) {
      lastFocusedCell = {
        sourceRecord: targetKey!.sourceRecord,
        column: targetKey!.column,
        file: props.owner.file,
        loadGeneration: props.owner.loadGeneration,
      }
      revealCell(region, targetCell)
      targetCell.focus({ preventScroll: true })
    } else if (region.isConnected) {
      region.focus({ preventScroll: true })
    }
  }
  const message = (error: unknown) => {
    if (typeof error === "string") return t(error)
    if (error instanceof DelimitedTableLimitError) return t("file_editor.table_limit", {
      rows: INTERACTIVE_TABLE_LIMITS.rows.toLocaleString(localeTag()),
      columns: INTERACTIVE_TABLE_LIMITS.columns.toLocaleString(localeTag()),
    })
    if (error instanceof DelimitedEditError && error.code === "format")
      return t("table_edit.format", { record: error.record.toLocaleString(localeTag()) })
    return t("table_edit.conflict")
  }
  // Hold the original projection during editing, even if the live draft is
  // replaced. An invalidated cell must remain available to copy or cancel.
  const parsed = createMemo(() => {
    try {
      return readDelimitedDocument(props.draft, props.format)
    } catch (error) {
      if (error instanceof DelimitedTableLimitError || error instanceof DelimitedEditError) return error
      throw error
    }
  })
  const document = createMemo(() => editing()?.doc ?? parsed())
  const table = createMemo(() => {
    const doc = document()
    if (!(doc instanceof Error)) return projectDelimitedTable(props.title, doc,
      position => t("artifact.table.column", { position: position.toLocaleString(localeTag()) }))
  })
  // Preserve keyboard focus across non-edit draft re-projections (such as Ctrl+Z / Ctrl+Y
  // history undo/redo) so replacing row elements never drops focus to BODY and hijacks shortcuts.
  // Match by file + loadGeneration rather than draftRevision, because undo/redo bumps draftRevision.
  createEffect(
    on(
      table,
      (nextTable) => {
        if (!nextTable || editing()) return
        const remembered = lastFocusedCell
        if (
          !remembered ||
          remembered.file !== props.owner.file ||
          remembered.loadGeneration !== props.owner.loadGeneration
        ) {
          return
        }
        const { file, loadGeneration } = props.owner
        queueMicrotask(() => {
          if (
            controller.signal.aborted ||
            editing() ||
            props.owner.file !== file ||
            props.owner.loadGeneration !== loadGeneration
          ) {
            return
          }
          const active = globalThis.document.activeElement
          const focusLost =
            !active ||
            active === globalThis.document.body ||
            active === globalThis.document.documentElement ||
            !active.isConnected
          if (!focusLost) return
          const region = previewRef?.querySelector<HTMLElement>('[role="region"]')
          if (!region?.isConnected) return
          const targetCell = Array.from(
            region.querySelectorAll<HTMLElement>("td[data-source-record][data-column][tabindex]"),
          ).find(
            (cell) =>
              cell.dataset.sourceRecord === remembered.sourceRecord &&
              cell.dataset.column === remembered.column,
          )
          if (targetCell?.isConnected) {
            revealCell(region, targetCell)
            targetCell.focus({ preventScroll: true })
          } else {
            region.focus({ preventScroll: true })
          }
        })
      },
      { defer: true },
    ),
  )
  const stale = () => {
    const cell = editing()
    return cell && (!props.onEdit || !sameTableOwner(cell.owner, props.owner) || cell.doc.source !== props.draft)
  }
  // When an earlier edit saves while another cell is open untouched, the draft
  // revision advances without changing the table text. Rebind an untouched cell
  // to the current owner when the document text is identical, or retire it cleanly
  // if the underlying document changed, rather than stranding a false conflict.
  createEffect(() => {
    const cell = editing()
    const currentOwner = props.owner
    const currentDraft = props.draft
    if (!cell || sameTableOwner(cell.owner, currentOwner)) return
    if (composing || buffer !== cell.originalValue) return
    if (!props.onEdit) {
      cancel()
      return
    }
    if (
      cell.owner.file === currentOwner.file &&
      cell.owner.loadGeneration === currentOwner.loadGeneration &&
      cell.doc.source === currentDraft
    ) {
      setEditing({ ...cell, owner: currentOwner })
      setFailure("")
      return
    }
    cancel()
  })
  function cancel() {
    input = undefined
    preEditScrollLeft = undefined
    buffer = ""
    composing = false
    setFailure("")
    setEditing(undefined)
    props.onPending()
  }
  onCleanup(() => {
    controller.abort()
    props.onPending()
  })

  function apply(doc: DelimitedDocument, owner: TableOwner, edit: TableEdit) {
    if (controller.signal.aborted) return false
    try {
      const next = editDelimitedDocument(doc, edit, owner, props.owner)
      if (doc.source !== props.draft || !props.onEdit?.(next, owner)) {
        setFailure("table_edit.conflict")
        return false
      }
      cancel()
      return true
    } catch (error) {
      if (!(error instanceof DelimitedEditError || error instanceof DelimitedTableLimitError)) throw error
      setFailure(error)
      return false
    }
  }
  function commit() {
    const cell = editing()
    if (!cell) return true
    if (composing) setFailure("table_edit.composing")
    else if (batch(() => apply(cell.doc, cell.owner, { ...cell, kind: "set", value: buffer }))) return true
    if (input?.isConnected) input.focus()
    return false
  }

  const syncPendingDirty = () => {
    const cell = editing()
    props.onPending(cell && buffer !== cell.originalValue ? commit : undefined)
  }

  const editor: TableEditor = {
    get active() { return editing() },
    get ready() { return props.canStart && !editing() },
    begin(cell) {
      const doc = document()
      if (doc instanceof Error || !editor.ready) return
      const region = previewRef?.querySelector<HTMLElement>('[role="region"]')
      preEditScrollLeft = region ? region.scrollLeft : undefined
      props.selection.clear()
      setFailure("")
      buffer = cell.originalValue
      setEditing({ ...cell, owner: props.owner, doc })
      props.onPending(undefined)
    },
    append() {
      const doc = document()
      if (doc instanceof Error || !editor.ready) return undefined
      const nextRecord = Math.max(1, doc.records.length)
      return apply(doc, props.owner, { kind: "append" }) ? nextRecord : undefined
    },
    async remove(sourceRecord) {
      const doc = document()
      if (doc instanceof Error || !editor.ready) return
      const owner = props.owner
      const original = doc.records[sourceRecord]
      const preview = original.map(value => JSON.stringify(value)).join(" · ")
      const region = previewRef?.querySelector<HTMLElement>('[role="region"]') ?? undefined
      const visibleDeleteButtons = () =>
        Array.from(region?.querySelectorAll<HTMLButtonElement>('button[data-ui="table-delete-row"]:not(:disabled)') ?? [])
      const visibleRows = Array.from(region?.querySelectorAll<HTMLTableRowElement>("tbody tr") ?? [])
      const rowIndex = visibleRows.findIndex(
        (tr) => tr.querySelector(`td[data-source-record="${sourceRecord}"]`) !== null,
      )
      const deletedRowIndex = rowIndex >= 0 ? rowIndex : 0
      const activeEl = globalThis.document.activeElement
      const triggerButton =
        (rowIndex >= 0
          ? visibleRows[rowIndex]?.querySelector<HTMLButtonElement>('button[data-ui="table-delete-row"]')
          : null) ??
        (activeEl instanceof HTMLButtonElement && region?.contains(activeEl)
          ? activeEl
          : null)
      let deleted = false
      const resolveDeleteReturnTarget = () => {
        if (!region?.isConnected) return null
        if (!deleted) {
          if (triggerButton?.isConnected) {
            revealCell(region, triggerButton.closest("td") ?? triggerButton)
            return triggerButton
          }
          return null
        }
        const remaining = visibleDeleteButtons()
        const target = remaining[Math.min(deletedRowIndex, remaining.length - 1)]
        if (target?.isConnected) {
          revealCell(region, target.closest("td") ?? target)
          return target
        }
        return region
      }
      const result = await showAppDialog({
        title: t("table_edit.delete"),
        message: t("table_edit.confirm_delete", {
          record: sourceRecord.toLocaleString(localeTag()),
          preview: preview.length > 180 ? graphemePrefix(preview, 180) + "…" : preview,
        }),
        okLabel: t("common.delete"), okTone: "danger", cancel: true, signal: controller.signal,
        openingGuard: () => editor.ready && sameTableOwner(owner, props.owner),
        returnFocusTarget: resolveDeleteReturnTarget,
      })
      if (result.confirmed && !controller.signal.aborted) {
        if (editor.ready) {
          if (apply(doc, owner, { kind: "delete", sourceRecord, original })) {
            deleted = true
            const focusSurviving = () => {
              if (controller.signal.aborted || !region?.isConnected) return
              const target = resolveDeleteReturnTarget()
              if (target?.isConnected) target.focus({ preventScroll: true })
            }
            focusSurviving()
            queueMicrotask(() => {
              if (globalThis.document.activeElement === globalThis.document.body) focusSurviving()
            })
          }
        } else setFailure("table_edit.conflict")
      }
    },
    render() {
      return <div class="msg-artifact-table__editor">
        <textarea rows={3} data-ui="table-cell-editor" aria-label={t("table_edit.keys")}
          ref={el => {
            input = el
            el.value = buffer
            queueMicrotask(() => {
              if (el !== input || !el.isConnected) return
              const td = el.closest("td")
              const region = (td ?? el).closest<HTMLElement>('[role="region"]')
              releaseEditingRegionHeight?.()
              releaseEditingRegionHeight = region ? reserveEditingRegionHeight(region, td ?? el, el) : undefined
              el.focus({ preventScroll: true })
              el.select()
            })
          }}
          onInput={event => {
            buffer = cellInputValue(buffer, event.currentTarget.value)
            syncPendingDirty()
            setFailure("")
          }}
          onCompositionStart={() => { composing = true }}
          onCompositionEnd={() => { composing = false; setFailure("") }}
          onKeyDown={event => {
            if (isImeKeyboardEvent(event) || composing) return
            const isEscape = isPlainEscapeKey(event)
            const isTab = event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey
            const isNewline = event.key === "Enter" && !event.ctrlKey && !event.metaKey && (event.shiftKey || event.altKey)
            const isCommitEnter = isFormSubmitShortcut(event, false)
            if (!isEscape && !isTab && !isNewline && !isCommitEnter) return
            event.preventDefault()
            event.stopPropagation()
            const el = event.currentTarget
            if (isNewline) {
              el.setRangeText("\n", el.selectionStart, el.selectionEnd, "end")
              buffer = cellInputValue(buffer, el.value)
              syncPendingDirty()
              const td = el.closest("td")
              const region = (td ?? el).closest<HTMLElement>('[role="region"]')
              if (region) {
                releaseEditingRegionHeight?.()
                releaseEditingRegionHeight = reserveEditingRegionHeight(region, td ?? el, el)
              }
              return
            }
            const { region, committed } = captureEditCellTarget(el)
            const restoreScrollLeft = preEditScrollLeft
            const action: TableCommitAction = isEscape
              ? "escape"
              : isTab
                ? event.shiftKey
                  ? "shift_tab"
                  : "tab"
                : "enter"
            if (isEscape) cancel()
            else if (!commit()) return
            focusPostEditTarget(region, committed, action, restoreScrollLeft)
          }} />
        <Button
          type="button"
          size="sm"
          variant="outline"
          tone="accent"
          onClick={(event) => {
            const { region, committed } = captureEditCellTarget(input ?? event.currentTarget)
            if (!commit()) return
            focusPostEditTarget(region, committed, "enter")
          }}
        >
          {t("table_edit.apply")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          tone="neutral"
          onClick={(event) => {
            const { region, committed } = captureEditCellTarget(input ?? event.currentTarget)
            const restoreScrollLeft = preEditScrollLeft
            cancel()
            focusPostEditTarget(region, committed, "escape", restoreScrollLeft)
          }}
        >
          {t("common.cancel")}
        </Button>
      </div>
    },
  }

  return (
    <div
      ref={previewRef}
      class="file-editor-table-preview"
      data-editing={editing() ? "true" : undefined}
      onFocusIn={(event) => {
        if (
          event.target instanceof HTMLButtonElement &&
          event.target.matches('button[data-ui="table-delete-row"]') &&
          previewRef?.contains(event.target)
        ) {
          revealCell(previewRef, event.target.closest("td") ?? event.target)
        }
        const td =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("td[data-source-record][data-column][tabindex]")
            : null
        if (td && previewRef?.contains(td)) {
          lastFocusedCell = {
            sourceRecord: td.dataset.sourceRecord ?? "",
            column: td.dataset.column ?? "",
            file: props.owner.file,
            loadGeneration: props.owner.loadGeneration,
          }
        }
      }}
      onFocusOut={(event) => {
        const next = event.relatedTarget
        if (
          next instanceof Node &&
          next.isConnected &&
          next !== globalThis.document.body &&
          next !== globalThis.document.documentElement &&
          !previewRef?.contains(next)
        ) {
          lastFocusedCell = undefined
        }
      }}
    >
      <Show when={table()} fallback={<Feedback tone="info" data-ui="table-edit-error">{message(document())}</Feedback>}>
        {payload => <>
          <Show when={stale() || failure()}>
            <Feedback tone="error" data-ui="table-edit-error">{stale() ? t("table_edit.conflict") : message(failure())}</Feedback>
          </Show>
          <TableArtifact embedded payload={payload()} compareCells={compare()} stateKey={props.stateKey}
            copyFullTableText={() => props.draft}
            selection={props.selection} editor={props.onEdit || editing() ? editor : undefined} />
        </>}
      </Show>
    </div>
  )
}
