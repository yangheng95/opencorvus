import {
  batch,
  createComputed,
  createDeferred,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
  type Accessor,
} from "solid-js"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { fileIconName } from "../utils/file-icon"
import { ContextMenu } from "./ui/ContextMenu"
import { DropdownMenu } from "./ui/DropdownMenu"
import { dialogOpeningFocusTarget } from "./ui/Dialog"
import { Virtualizer, type VirtualizerHandle, type CustomContainerComponentProps, type CustomItemComponentProps } from "virtua/solid"
import { ApiAuthorityChangedError, ApiError, apiJson, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { copyText } from "../services/clipboard"
import { formatFileContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import {
  EMPTY_PROJECT_GIT_STATUS,
  fileGitStatusLabelKey,
  fileGitStatusLetter,
  indexProjectGitStatus,
  loadProjectGitStatus,
  lookupExplorerGitStatus,
  type ProjectGitStatusIndex,
  type ResolvedExplorerGitStatus,
} from "../services/file-git-status"
import { boardStore } from "../store/board"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { workLedgerProject } from "../services/work-ledger"
import { showAppDialog } from "../services/app-dialog"
import {
  cancelFileExplorerFolderReveal,
  collectFileRefreshReceipts,
  completeFileExplorerFolderRequest,
  copyFileItem,
  fileEditorReserved,
  fileExplorerFolderRequest,
  fileWorkbenchRevision,
  FileEditorAdmissionError,
  createFileItem,
  deleteFileItem,
  loadFileDirectory,
  moveFileItem,
  openFileEditor,
  requestFileExplorerFolder,
  selectedFileTarget,
  uploadDroppedFiles,
  type FileCopyResult,
  type FileDeleteResult,
  type FileExplorerFolderRequest,
  type FileMoveResult,
  type FileNode,
  type FileListingNode,
  type FileOperationScope,
  type FileRefreshReceipt,
  type FileRefreshState,
  type FileRefreshTarget,
  type FileUploadResult,
} from "../services/file-workbench"
import {
  classifyProjectPathInput,
  isWindowsPath,
  normalizeProjectFilePath,
  parentProjectPath,
  projectFileLocation,
  shortestDistinctPathSuffixLengths,
} from "../utils/server-path"
import { projectDirectoryKey, projectDisplayName } from "../utils/project-directory"
import { currentUIScale } from "../utils/layout-tokens"
import { localeTag, t, tc } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { virtualListPageIndex } from "../utils/virtual-list-navigation"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { SearchField } from "./ui/SearchField"
import { FileRowContent } from "./ui/FileRow"
import { SurfaceHeader } from "./ui/SurfaceHeader"
import { Feedback } from "./ui/Feedback"

const FILE_EXPLORER_ROW_HEIGHT_PX = 32
const FILE_EXPLORER_ROW_INDENT_PX = 16
const FILE_EXPLORER_ROW_CHEVRON_WIDTH_PX = 14
const FILE_EXPLORER_ROW_ICON_WIDTH_PX = 16
const FILE_EXPLORER_ROW_GAP_PX = 6
const FILE_EXPLORER_ROW_PADDING_START_PX = 8
const FILE_EXPLORER_ROW_PADDING_END_PX = 8
const SEARCH_LIMIT = 80
const INITIAL_DIRECTORY_LOAD_DELAY_MS = 250
const ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS = 15_000
const GIT_STATUS_REFRESH_DEBOUNCE_MS = 200
const EXPLORER_SELECTION_MIME = "application/x-opencorvus-explorer-selection"
const EXPLORER_ROW_KEY_SHORTCUTS = "PageUp PageDown Control+Space Shift+Space"

type ExplorerRow =
  | {
      kind: "node"
      key: string
      node: FileListingNode
      depth: number
      expanded: boolean
      loading: boolean
      error: ExplorerFailure | null
      empty: boolean
    }
  | { kind: "search"; key: string; entry: ExplorerSearchEntry; depth: number }

type ExplorerSearchEntry = { path: string; type: "file" | "directory" }

type ExplorerSelection = {
  path: string
  name: string
  type: "file" | "directory"
  source: "listing" | "file" | "search"
}

type FileMutationKind = "create-file" | "create-directory" | "rename" | "copy" | "move" | "delete" | "refresh" | ""
type FileMutationOperation = {
  token: number
  kind: FileMutationKind
  directory: string
  onSearchFocusReturn?: (origin: HTMLElement, target: HTMLInputElement) => void
}
type ExplorerOperationScope = FileOperationScope & { selectionEpoch: number }
type ExplorerRefreshTarget = "project" | ReadonlySet<string>

type ExplorerFailure = { error: unknown }
type ExplorerDirectoryFailure = ExplorerFailure & { reveal?: { target: string; notListed?: true } }
type ExplorerDirectoryReadState = Exclude<FileRefreshState, { status: "loaded" }> |
  { status: "loaded"; membershipChanged: boolean }
type ExplorerFailureOperation = Exclude<FileMutationKind, ""> | "open" | "upload" | "load" | "search"
type ExplorerValidation = "selection" | "directory" | "name" | "copy-target" | "move-target"
type ExplorerOutcome = {
  kind: "outcome"
  operation: Exclude<FileMutationKind, ""> | "upload"
  completed: (FileNode | FileCopyResult | FileMoveResult | FileDeleteResult | FileUploadResult)[]
  target?: string
  alreadyAtDestination?: number
  failures: { phase: "member" | "operation"; path?: string; error: unknown }[]
  refresh: FileRefreshReceipt[]
  postOpen?: { path: string; status: "opened" | "stopped" } | { path: string; status: "failed"; error: unknown }
}
type ExplorerFeedback =
  | ExplorerOutcome
  | { kind: "validation"; reason: ExplorerValidation }
  | { kind: "failure"; operation: ExplorerFailureOperation; error: unknown }

type PathCopyState = { kind: "pending" } | { kind: "copied" } | { kind: "failure"; error: unknown }

type ExplorerDropStatus = "move" | "upload" | "invalid"

export interface FileExplorerPanelProps {
  active?: Accessor<boolean>
  folderRevealVisible?: Accessor<boolean>
  directory?: Accessor<string>
  onOpenSearchInFolder?: (folderPath: string) => void
  onOpenInTerminal?: (relativeDirectory: string) => void
}

function ExplorerVirtualWindow(props: CustomContainerComponentProps) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  return (
    <div ref={setRef} class="file-explorer-virtual-window" style={props.style}>
      {props.children}
    </div>
  )
}

function scaledExplorerRowHeight(): number {
  return FILE_EXPLORER_ROW_HEIGHT_PX * currentUIScale()
}

function dragHasFiles(event: DragEvent): boolean {
  const transfer = event.dataTransfer
  if (!transfer) return false
  if (transfer.files.length > 0) return true
  return Array.from(transfer.items ?? []).some((item) => item.kind === "file")
}

function dataTransferFiles(dataTransfer: DataTransfer | null): File[] {
  return Array.from(dataTransfer?.files ?? [])
}

function FileExplorerContextMenuItem(props: {
  dataUi: string
  label: string
  detail?: string
  tone?: "neutral" | "danger"
  disabled?: boolean
  onSelect: () => void
}) {
  return (
    <ContextMenu.Item
      class="file-explorer-menu-item"
      data-ui={props.dataUi}
      data-tone={props.tone ?? "neutral"}
      title={props.detail ? `${props.label} - ${props.detail}` : props.label}
      aria-label={props.label}
      disabled={props.disabled}
      onSelect={props.onSelect}
    >
      <span class="file-explorer-menu-item-label">{props.label}</span>
      <Show when={props.detail}>
        <span class="file-explorer-menu-item-detail">{props.detail}</span>
      </Show>
    </ContextMenu.Item>
  )
}

async function searchExplorerEntries(query: string, scope: ExplorerOperationScope): Promise<ExplorerSearchEntry[]> {
  const directory = scope.directory.trim()
  if (!directory) throw new Error("searchExplorerEntries: directory is required")
  const params = new URLSearchParams({
    query,
    limit: String(SEARCH_LIMIT + 1),
    directory,
  })
  const paths = (await apiJson(`find/file?${params.toString()}`, { authority: scope.authority })) as string[]
  return paths.map((path) => ({ path, type: path.endsWith("/") ? "directory" : "file" }))
}

function operationFailureMessage(operation: ExplorerFailureOperation): string {
  const keys: Record<ExplorerFailureOperation, string> = {
    "create-file": "explorer.create_failed",
    "create-directory": "explorer.create_failed",
    rename: "explorer.rename_failed",
    copy: "explorer.copy_failed",
    move: "explorer.move_failed",
    delete: "explorer.delete_failed",
    refresh: "explorer.refresh_failed",
    open: "explorer.open_failed",
    upload: "explorer.upload_failed",
    load: "explorer.load_failed",
    search: "explorer.search_failed",
  }
  return t(keys[operation])
}

function explorerDirectoryDisplayPath(path: string | undefined): string | undefined {
  return path === "" ? t("explorer.root_directory") : path === undefined ? undefined : filePathLabel(path)
}

function fileErrorSummary(error: unknown, operation: ExplorerFailureOperation, fallback = operationFailureMessage(operation)): string {
  if (error instanceof ApiError && error.body && typeof error.body === "object" && !Array.isArray(error.body)) {
    const body = error.body as { name?: unknown; data?: unknown }
    const data =
      body.data && typeof body.data === "object" && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : undefined
    const summary = (key: string, field: string) => {
      const value = data?.[field]
      return typeof value === "string"
        ? t(key, { path: field === "targetDir" || (field === "path" && operation === "load") ? explorerDirectoryDisplayPath(value) : filePathLabel(value) })
        : fallback
    }
    switch (body.name) {
      case "FileConflictError":
      case "FileUploadConflictError":
        return summary("explorer.error.destination_exists", "path")
      case "FileNotFoundError":
        return summary("explorer.error.not_found", "path")
      case "FileInvalidPathError":
        return summary("explorer.error.invalid_path", "path")
      case "FileUploadInvalidTargetError":
        return summary("explorer.error.invalid_upload_target", "targetDir")
      case "FileUploadInvalidNameError":
        return summary("explorer.error.invalid_upload_name", "name")
      case "FileUploadInvalidContentError":
        return summary("explorer.error.invalid_upload_content", "name")
    }
  }
  return fallback
}

function feedbackTone(feedback: ExplorerFeedback): "neutral" | "error" | "warning" | "success" {
  if (feedback.kind !== "outcome") return "error"
  if (
    feedback.failures.some((failure) => !isStoppedFailure(failure)) ||
    feedback.refresh.some((read) => read.state.status === "failed") ||
    (feedback.postOpen?.status === "failed" && !isStoppedFailure(feedback.postOpen))
  )
    return "error"
  if (
    feedback.failures.some((failure) => !isCancelledFailure(failure)) ||
    feedback.refresh.some((read) => read.state.status === "retired") ||
    (feedback.postOpen && feedback.postOpen.status !== "opened")
  )
    return "warning"
  if (feedback.failures.some(isCancelledFailure) || isUnchangedMove(feedback)) return "neutral"
  return "success"
}

function isUnchangedMove(outcome: ExplorerOutcome): boolean {
  return Boolean(outcome.alreadyAtDestination && outcome.completed.length === 0 && outcome.failures.length === 0)
}

function alreadyAtDestinationMessage(outcome: ExplorerOutcome): string {
  const count = outcome.alreadyAtDestination ?? 0
  return tc("explorer.move_already_at_destination", count, {
    count: new Intl.NumberFormat(localeTag()).format(count),
    target: explorerDirectoryDisplayPath(outcome.target),
  })
}

function isCancelledFailure(failure: ExplorerFailure): boolean {
  return failure.error instanceof FileEditorAdmissionError && failure.error.reason === "cancelled"
}

function isStoppedFailure(failure: ExplorerFailure): boolean {
  return failure.error instanceof DOMException && failure.error.name === "AbortError"
}

function outcomeFailureMessage(outcome: ExplorerOutcome, failure: ExplorerOutcome["failures"][number]): string {
  const message = isStoppedFailure(failure)
    ? t("explorer.operation_stopped")
    : fileErrorSummary(failure.error, outcome.operation)
  return failure.path ? t("explorer.member_failure", { path: filePathLabel(failure.path), message }) : message
}

function postOpenMessage(result: NonNullable<ExplorerOutcome["postOpen"]>): string {
  const message =
    result.status === "failed" && !isStoppedFailure(result)
      ? fileErrorSummary(result.error, "open")
      : t("explorer.open_stopped")
  return t("explorer.member_failure", { path: filePathLabel(result.path), message })
}

function postOpenDetails(result: NonNullable<ExplorerOutcome["postOpen"]>): string | undefined {
  return result.status === "failed" ? formatErrorDetails(result.error) || undefined : undefined
}

function refreshFailure(read: FileRefreshReceipt): ExplorerFailure | undefined {
  return read.state.status === "failed"
    ? read.state
    : read.state.status === "retired"
      ? read.state.observedFailure
      : undefined
}

function refreshReceiptMessage(read: FileRefreshReceipt): string {
  const message =
    read.state.status === "failed"
      ? fileErrorSummary(read.state.error, read.target.kind === "directory" ? "load" : "search")
      : t("explorer.refresh_unconfirmed")
  return read.target.kind === "directory"
    ? t("explorer.directory_refresh_result", { path: explorerDirectoryDisplayPath(read.target.path), message })
    : t("explorer.search_refresh_result", { query: read.target.query, message })
}

function feedbackMessage(feedback: ExplorerFeedback): string {
  const count = (value: number) => new Intl.NumberFormat(localeTag()).format(value)
  switch (feedback.kind) {
    case "outcome": {
      const completed = feedback.completed.length
      if (feedback.operation === "refresh") {
        if (
          feedback.failures.some((failure) => !isStoppedFailure(failure)) ||
          feedback.refresh.some((read) => read.state.status === "failed")
        )
          return t("explorer.refresh_failed")
        if (feedback.failures.length > 0) return t("explorer.operation_stopped")
        if (feedback.refresh.some((read) => read.state.status === "retired")) return t("explorer.refresh_unconfirmed")
        return t("explorer.refresh_success")
      }
      if (completed === 0) {
        if (isUnchangedMove(feedback)) return alreadyAtDestinationMessage(feedback)
        if (feedback.failures.length > 0 && feedback.failures.every(isCancelledFailure) && feedback.refresh.length === 0)
          return t("explorer.operation_cancelled")
        return t("explorer.no_completed_items")
      }
      const path = filePathLabel(feedback.completed[0]!.path)
      switch (feedback.operation) {
        case "create-file":
        case "create-directory":
          return t("explorer.create_success", { path })
        case "rename":
          return t("explorer.rename_success", { path })
        case "copy":
          return completed === 1
            ? t("explorer.copy_success", { path })
            : t("explorer.copy_many_success", {
                count: count(completed),
                target: explorerDirectoryDisplayPath(feedback.target),
              })
        case "move":
          return completed === 1
            ? t("explorer.move_success", { path })
            : t("explorer.move_many_success", {
                count: count(completed),
                target: explorerDirectoryDisplayPath(feedback.target),
              })
        case "delete":
          return completed === 1
            ? t("explorer.delete_success", { path })
            : t("explorer.delete_many_success", { count: count(completed) })
        case "upload":
          return tc("explorer.upload_success", completed, {
            count: count(completed),
            target: explorerDirectoryDisplayPath(feedback.target),
          })
      }
    }
    case "failure":
      return fileErrorSummary(feedback.error, feedback.operation)
    case "validation": {
      const keys: Record<ExplorerValidation, string> = {
        selection: "explorer.select_required",
        directory: "explorer.directory_required",
        name: "explorer.name_required",
        "copy-target": "explorer.copy_invalid",
        "move-target": "explorer.drop_move_invalid",
      }
      return t(keys[feedback.reason])
    }
  }
}

function ExplorerActionFeedback(props: { feedback: ExplorerFeedback; dataUI?: string }) {
  return (
    <div class="file-explorer-action-feedback" data-ui={props.dataUI}>
      <Feedback
        class="file-explorer-feedback"
        tone={feedbackTone(props.feedback)}
        details={props.feedback.kind === "failure" ? formatErrorDetails(props.feedback.error) || undefined : undefined}
      >
        {feedbackMessage(props.feedback)}
        <Show
          when={
            props.feedback.kind === "outcome" && props.feedback.alreadyAtDestination && !isUnchangedMove(props.feedback)
              ? props.feedback
              : undefined
          }
        >
          {(outcome) => <div>{alreadyAtDestinationMessage(outcome())}</div>}
        </Show>
        <Show
          when={
            props.feedback.kind === "outcome" &&
            props.feedback.completed.length > 0 &&
            feedbackTone(props.feedback) !== "success"
              ? props.feedback
              : undefined
          }
        >
          {(outcome) => (
            <div>
              {tc("explorer.confirmed_items", outcome().completed.length, {
                count: new Intl.NumberFormat(localeTag()).format(outcome().completed.length),
              })}
            </div>
          )}
        </Show>
      </Feedback>
      <Show when={props.feedback.kind === "outcome" ? props.feedback : undefined}>
        {(outcome) => (
          <>
            <Show when={outcome().completed.length > 0 && outcome().failures.some(isCancelledFailure)}>
              <Feedback class="file-explorer-feedback" tone="neutral">
                {t("explorer.remaining_operations_cancelled")}
              </Feedback>
            </Show>
            <For each={outcome().failures.filter((failure) => !isCancelledFailure(failure))}>
              {(failure) => (
                <Feedback
                  class="file-explorer-feedback"
                  tone={isStoppedFailure(failure) ? "warning" : "error"}
                  details={formatErrorDetails(failure.error) || undefined}
                >
                  {outcomeFailureMessage(outcome(), failure)}
                </Feedback>
              )}
            </For>
            <For each={outcome().refresh.filter((read) => read.state.status !== "loaded")}>
              {(read) => (
                <Feedback
                  class="file-explorer-feedback"
                  tone={read.state.status === "failed" ? "error" : "warning"}
                  details={
                    refreshFailure(read) ? formatErrorDetails(refreshFailure(read)!.error) || undefined : undefined
                  }
                >
                  {refreshReceiptMessage(read)}
                </Feedback>
              )}
            </For>
            <Show when={outcome().postOpen?.status !== "opened" ? outcome().postOpen : undefined}>
              {(result) => (
                <Feedback
                  class="file-explorer-feedback"
                  tone={result().status === "failed" ? "error" : "warning"}
                  details={postOpenDetails(result())}
                >
                  {postOpenMessage(result())}
                </Feedback>
              )}
            </Show>
          </>
        )}
      </Show>
    </div>
  )
}

export function FileExplorerPanel(props: FileExplorerPanelProps = {}) {
  const [query, setQuery] = createSignal("")
  const deferredSearch = createDeferred(() => query().trim())
  const deferredQuery = createMemo(() => query().trim() && deferredSearch())
  const [expandedPaths, setExpandedPaths] = createSignal(new Set<string>([""]))
  const [changedOnly, setChangedOnly] = createSignal(false)
  const [childrenByPath, setChildrenByPath] = createSignal(new Map<string, FileListingNode[]>())
  const [gitStatusIndex, setGitStatusIndex] = createSignal<ProjectGitStatusIndex>(EMPTY_PROJECT_GIT_STATUS)
  const [loadingPaths, setLoadingPaths] = createSignal(new Set<string>())
  const [directoryErrors, setDirectoryErrors] = createSignal(new Map<string, ExplorerDirectoryFailure>())
  const [uploadOperation, setUploadOperation] = createSignal<{ token: number; directory: string } | null>(null)
  const [uploadFeedback, setUploadFeedback] = createSignal<ExplorerFeedback | null>(null)
  const [selectedItems, setSelectedItems] = createSignal(new Map<string, ExplorerSelection>())
  const [selectionAnchorPath, setSelectionAnchorPath] = createSignal("")
  const [draggedItems, setDraggedItems] = createSignal<ExplorerSelection[]>([])
  const [dropTargetPath, setDropTargetPath] = createSignal<string | null>(null)
  const [dropTargetRowPath, setDropTargetRowPath] = createSignal<string | null>(null)
  const [dropStatus, setDropStatus] = createSignal<ExplorerDropStatus>("move")
  const [mutationOperation, setMutationOperation] = createSignal<FileMutationOperation | null>(null)
  const [mutationFeedback, setMutationFeedback] = createSignal<ExplorerFeedback | null>(null)
  const [pathCopyState, setPathCopyState] = createSignal<PathCopyState | null>(null)
  const pathCopyFeedback = () => {
    const state = pathCopyState()
    return state?.kind === "pending" ? null : state
  }
  const active = createMemo(() => props.active?.() ?? true)
  const directory = createMemo(() => (props.directory ? props.directory().trim() : ""))
  const projectName = () => projectDisplayName({
    directory: directory(),
    customName: workLedgerProject(directory())?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project"),
  })
  const [focusedRowKey, setFocusedRowKey] = createSignal<string | null>(null)
  const rowElements = new Map<string, HTMLButtonElement>()
  let explorerElement: HTMLElement | undefined
  let listElement: HTMLDivElement | undefined
  let searchInput: HTMLInputElement | undefined
  let virtualizer: VirtualizerHandle | undefined
  let pendingFocus: { key: string; origin: Element; scope: ExplorerOperationScope; waitingForScroll: boolean } | undefined

  function focusedExplorerControl(selector: string): HTMLElement | undefined {
    const control = explorerElement?.ownerDocument.activeElement?.closest<HTMLElement>(selector)
    return control && explorerElement?.contains(control) ? control : undefined
  }

  function returnFocusFromDirectoryFailure(dismissing: (path: string) => boolean): void {
    const path = focusedExplorerControl("[data-explorer-directory-error]")?.dataset.explorerDirectoryError
    if (path !== undefined && dismissing(path)) {
      searchInput?.focus({ preventScroll: true })
    }
  }

  function settleRowFocus(): void {
    const request = pendingFocus
    if (!request) return
    const element = rowElements.get(request.key)
    if (
      !ownsExplorerOperation(request.scope) || !active() || !rowByKey().has(request.key) ||
      !listElement?.clientWidth || !listElement.clientHeight || listElement.closest('[inert], [hidden], [aria-hidden="true"]') ||
      (document.activeElement !== request.origin && document.activeElement !== document.body)
    ) {
      pendingFocus = undefined
      return
    }
    if (!element?.isConnected || getComputedStyle(element).visibility !== "visible") return
    if (request.waitingForScroll) {
      const rowRect = element.getBoundingClientRect()
      const viewport = listElement.getBoundingClientRect()
      const inView = rowRect.height <= viewport.height
        ? rowRect.top >= viewport.top && rowRect.bottom <= viewport.bottom
        : rowRect.top <= viewport.top && rowRect.bottom >= viewport.bottom
      if (!rowRect.height || !inView) return
      request.waitingForScroll = false
    }
    element.focus({ preventScroll: true })
    if (document.activeElement === element) pendingFocus = undefined
  }

  function ExplorerVirtualItem(props: CustomItemComponentProps) {
    const setRef = (node: HTMLDivElement) => {
      if (typeof props.ref === "function") props.ref(node)
    }
    createEffect(() => {
      // Virtua hides newly mounted items until their real size is measured.
      // Its style publication, not mounting alone, makes that row focusable.
      props.style
      queueMicrotask(settleRowFocus)
    })
    return (
      <div ref={setRef} class="file-explorer-virtual-item" style={props.style}>
        {props.children}
      </div>
    )
  }

  function registerRowElement(row: Accessor<ExplorerRow>, element: HTMLButtonElement): void {
    const key = untrack(row).key
    rowElements.set(key, element)
    onCleanup(() => {
      if (rowElements.get(key) === element) rowElements.delete(key)
    })
    queueMicrotask(settleRowFocus)
  }

  function focusRow(row: ExplorerRow, origin: Element): void {
    const scope = currentOperationScope()
    if (!scope) return
    const index = rowKeys().indexOf(row.key)
    if (!virtualizer || index < 0) return
    const offset = virtualizer.getItemOffset(index)
    const waitingForScroll = offset < virtualizer.scrollOffset ||
      offset + virtualizer.getItemSize(index) > virtualizer.scrollOffset + virtualizer.viewportSize
    pendingFocus = { key: row.key, origin, scope, waitingForScroll }
    setFocusedRowKey(row.key)
    if (waitingForScroll) virtualizer.scrollToIndex(index, { align: "nearest" })
    queueMicrotask(settleRowFocus)
  }

  function handleRowKeyDown(event: KeyboardEvent & { currentTarget: HTMLButtonElement }, row: ExplorerRow): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const visible = rows()
    const index = visible.findIndex((entry) => entry.key === row.key)
    if (index < 0) return
    let next: ExplorerRow | undefined
    switch (event.key) {
      case "ArrowDown": next = visible[Math.min(index + 1, visible.length - 1)]; break
      case "ArrowUp": next = visible[Math.max(index - 1, 0)]; break
      case "Home": next = visible[0]; break
      case "End": next = visible.at(-1); break
      case "PageUp":
      case "PageDown": {
        if (!virtualizer) return
        const target = virtualListPageIndex(virtualizer, index, visible.length, event.key === "PageUp" ? -1 : 1)
        if (target !== index) next = visible[target]
        break
      }
      case "Escape":
        if (row.kind !== "search" || event.target !== event.currentTarget || !searchInput?.isConnected || searchInput.disabled) {
          return
        }
        searchInput.focus({ preventScroll: true })
        break
      case "ArrowRight":
        if (row.kind !== "node") return
        if (row.node.directoryTarget) {
          if (!row.expanded) toggleDirectory(row.node.path)
          else if (visible[index + 1]?.depth > row.depth) next = visible[index + 1]
        }
        break
      case "ArrowLeft":
        if (row.kind !== "node") return
        if (row.node.directoryTarget && row.expanded) toggleDirectory(row.node.path)
        else next = visible.find((entry) => entry.kind === "node" && entry.node.path === parentPath(row.node.path))
        break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    if (next) focusRow(next, event.currentTarget)
  }

  function handleSearchKeyDown(event: KeyboardEvent & { currentTarget: HTMLInputElement }): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const search = query().trim()
    if (!search || search !== deferredQuery() || searchResults.loading || !currentSearchResult() || currentSearchFailure()) return
    const visible = rows()
    const row = event.key === "ArrowDown" ? visible[0] : visible.at(-1)
    if (!row) return
    event.preventDefault()
    event.stopPropagation()
    focusRow(row, event.currentTarget)
  }

  function normalizeExplorerPath(path: string): string {
    return normalizeProjectFilePath(path, directory())
  }

  function validateTransferDestination(path: string, scope: FileOperationScope): string | undefined {
    if (classifyProjectPathInput(path, scope.directory) === "rooted") return t("explorer.destination_relative_required")
  }

  function validateEntryName(name: string, scope: FileOperationScope): string | undefined {
    switch (classifyEntryBasename(name, isWindowsPath(scope.directory))) {
      case "empty":
      case "path":
        return t("explorer.entry_name_only")
      case "windows-invalid":
        return t("explorer.entry_name_windows_invalid")
      case "windows-reserved":
        return t("explorer.entry_name_windows_reserved")
      case "valid":
        return
    }
  }

  function joinExplorerPath(parent: string, child: string): string {
    const normalizedParent = normalizeExplorerPath(parent)
    const normalizedChild = normalizeExplorerPath(child)
    return [normalizedParent, normalizedChild].filter(Boolean).join("/")
  }

  function parentPath(path: string): string {
    return parentProjectPath(path, directory())
  }

  function parentDirectoryPaths(path: string): string[] {
    const ancestors: string[] = []
    for (let current = parentPath(path); current; current = parentPath(current)) {
      ancestors.unshift(current)
    }
    return ["", ...ancestors]
  }

  function fileName(path: string): string {
    const parts = normalizeExplorerPath(path).split("/").filter(Boolean)
    return parts.at(-1) || path
  }

  function copyNameSuggestion(path: string): string {
    const name = fileName(path)
    const extensionStart = name.lastIndexOf(".")
    if (extensionStart > 0 && extensionStart < name.length - 1) {
      return `${name.slice(0, extensionStart)}-copy${name.slice(extensionStart)}`
    }
    return `${name}-copy`
  }

  function dirname(path: string): string {
    return parentPath(path)
  }

  function isPathOrDescendant(path: string, root: string): boolean {
    const normalizedPath = normalizeExplorerPath(path)
    const normalizedRoot = normalizeExplorerPath(root)
    if (!normalizedRoot) return normalizedPath.length > 0
    return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`)
  }

  function replacePathPrefix(path: string, previousPath: string, nextPath: string): string {
    const normalizedPath = normalizeExplorerPath(path)
    const normalizedPrevious = normalizeExplorerPath(previousPath)
    const normalizedNext = normalizeExplorerPath(nextPath)
    if (normalizedPath === normalizedPrevious) return normalizedNext
    const suffix = normalizedPath.slice(normalizedPrevious.length).replace(/^\/+/, "")
    return joinExplorerPath(normalizedNext, suffix)
  }

  function selectionFromNode(node: FileNode): ExplorerSelection {
    return {
      path: normalizeExplorerPath(node.path),
      name: node.name,
      type: node.type,
      source: "listing",
    }
  }

  function selectionFromFilePath(path: string): ExplorerSelection {
    return {
      path: normalizeExplorerPath(path),
      name: fileName(path),
      type: "file",
      source: "file",
    }
  }

  function selectionFromRow(row: ExplorerRow): ExplorerSelection {
    if (row.kind === "node") return selectionFromNode(row.node)
    const { path, type } = row.entry
    return { path: normalizeExplorerPath(path), name: fileName(path), type, source: "search" }
  }

  const uploading = createMemo(() => uploadOperation()?.directory === directory())
  let disposed = false
  let gitStatusSequence = 0
  let gitStatusController: AbortController | undefined
  let gitStatusRefreshTimer: number | undefined
  function cancelGitStatusRefresh(): void {
    if (gitStatusRefreshTimer !== undefined) {
      window.clearTimeout(gitStatusRefreshTimer)
      gitStatusRefreshTimer = undefined
    }
    gitStatusController?.abort()
    gitStatusController = undefined
  }
  onCleanup(() => {
    disposed = true
    cancelGitStatusRefresh()
  })
  let uploadOperationSequence = 0
  let mutationOperationSequence = 0
  let uploadInputRef: HTMLInputElement | undefined
  let uploadInputTargetDir = ""
  let uploadInputScope: ExplorerOperationScope | null = null
  const directoryLoadTokens = new Map<string, AbortController>()
  const requiredDirectoryLoadTokens = new Map<string, AbortController>()

  function cancelDirectoryRead(reads: Map<string, AbortController>, path: string) {
    reads.get(path)?.abort()
    reads.delete(path)
  }
  function cancelDirectoryReads() {
    for (const reads of [directoryLoadTokens, requiredDirectoryLoadTokens]) {
      for (const controller of reads.values()) controller.abort()
      reads.clear()
    }
  }
  onCleanup(cancelDirectoryReads)

  createEffect(() => {
    directory()
    captureApiAuthority()
    boardStore.selectEpoch
    setQuery("")
    setChangedOnly(false)
    setExpandedPaths(new Set<string>([""]))
    setMutationOperation(null)
    setMutationFeedback(null)
    setPathCopyState(null)
    mutationOperationSequence += 1
  })

  function currentOperationScope(): ExplorerOperationScope | null {
    const projectDirectory = directory().trim()
    return projectDirectory
      ? { directory: projectDirectory, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
      : null
  }

  function ownsExplorerOperation(scope: ExplorerOperationScope): boolean {
    return (
      !disposed &&
      scope.selectionEpoch === boardStore.selectEpoch &&
      !!scope.authority &&
      isApiAuthorityCurrent(scope.authority) &&
      directory().trim() === scope.directory.trim()
    )
  }

  function loadDirectory(
    path: string,
    opts: { force?: boolean; required: true; scope?: ExplorerOperationScope },
  ): Promise<ExplorerDirectoryReadState>
  function loadDirectory(
    path: string,
    opts?: { force?: boolean; required?: boolean; scope?: ExplorerOperationScope },
  ): Promise<ExplorerDirectoryReadState | undefined>
  async function loadDirectory(
    path: string,
    opts?: { force?: boolean; required?: boolean; scope?: ExplorerOperationScope },
  ): Promise<ExplorerDirectoryReadState | undefined> {
    const scope = opts?.scope ?? currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope)) return { status: "retired", reason: "scope" }
    const normalizedPath = normalizeExplorerPath(path)
    if (!opts?.required && !opts?.force && (childrenByPath().has(normalizedPath) || loadingPaths().has(normalizedPath)))
      return
    if (!opts?.required && requiredDirectoryLoadTokens.has(normalizedPath)) return
    const token = new AbortController()
    const tokenMap = opts?.required ? requiredDirectoryLoadTokens : directoryLoadTokens
    if (opts?.required) cancelDirectoryRead(directoryLoadTokens, normalizedPath)
    cancelDirectoryRead(tokenMap, normalizedPath)
    tokenMap.set(normalizedPath, token)
    const ownsLoad = () => tokenMap.get(normalizedPath) === token
    setLoadingPaths((prev) => new Set(prev).add(normalizedPath))
    try {
      const nodes = await loadFileDirectory(normalizedPath, scope, token.signal)
      if (!ownsExplorerOperation(scope)) return { status: "retired", reason: "scope" }
      if (!ownsLoad()) return { status: "retired", reason: "superseded" }
      const normalizedNodes = nodes.map((node) => ({ ...node, path: normalizeExplorerPath(node.path) }))
      const children = new Map(normalizedNodes.map((node) => [node.path, node]))
      const previous = childrenByPath().get(normalizedPath)
      const membershipChanged = previous !== undefined && (previous.length !== children.size || previous.some((node) => {
        const current = children.get(node.path)
        return current?.type !== node.type || current.directoryTarget !== node.directoryTarget
      }))
      batch(() => {
        if (directoryErrors().has(normalizedPath)) {
          returnFocusFromDirectoryFailure((path) => path === normalizedPath)
          setDirectoryErrors((prev) => {
            const next = new Map(prev)
            next.delete(normalizedPath)
            return next
          })
        }
        setChildrenByPath((prev) => new Map(prev).set(normalizedPath, normalizedNodes))
        reconcileDirectoryBranches(normalizedPath, children)
        reconcileDirectorySelection(normalizedPath, children)
      })
      return { status: "loaded", membershipChanged }
    } catch (error) {
      if (!ownsExplorerOperation(scope)) return { status: "retired", reason: "scope", observedFailure: { error } }
      if (!ownsLoad()) return { status: "retired", reason: "superseded", observedFailure: { error } }
      if (!opts?.required) console.error("[file-explorer] list failed", normalizedPath, error)
      if (!normalizedPath) returnFocusFromDirectoryFailure((path) => path !== "")
      setDirectoryErrors((prev) => {
        const next = new Map(prev)
        const target = prev.get(normalizedPath)?.reveal?.target
        next.set(normalizedPath, target === undefined ? { error } : { error, reveal: { target } })
        return next
      })
      return { status: "failed", error }
    } finally {
      if (ownsLoad() && ownsExplorerOperation(scope)) {
        tokenMap.delete(normalizedPath)
        setLoadingPaths((prev) => {
          const next = new Set(prev)
          next.delete(normalizedPath)
          return next
        })
      }
    }
  }

  async function loadGitStatus(scope: ExplorerOperationScope): Promise<void> {
    if (!active() || !ownsExplorerOperation(scope)) return
    cancelGitStatusRefresh()
    const token = ++gitStatusSequence
    const controller = new AbortController()
    gitStatusController = controller
    try {
      const entries = await loadProjectGitStatus(scope.directory, {
        authority: scope.authority,
        signal: controller.signal,
      })
      if (token !== gitStatusSequence || controller.signal.aborted || !ownsExplorerOperation(scope)) return
      setGitStatusIndex(indexProjectGitStatus(entries, scope.directory))
    } catch (error) {
      if (
        token !== gitStatusSequence ||
        controller.signal.aborted ||
        error instanceof ApiAuthorityChangedError ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return
      }
      console.debug("[file-explorer] git status failed", error)
    } finally {
      if (gitStatusController === controller) gitStatusController = undefined
    }
  }

  function scheduleGitStatusRefresh(scope: ExplorerOperationScope): void {
    if (!active() || !ownsExplorerOperation(scope)) return
    if (gitStatusRefreshTimer !== undefined) window.clearTimeout(gitStatusRefreshTimer)
    gitStatusRefreshTimer = window.setTimeout(() => {
      gitStatusRefreshTimer = undefined
      void loadGitStatus(scope)
    }, GIT_STATUS_REFRESH_DEBOUNCE_MS)
  }

  createEffect(() => {
    const currentDirectory = directory()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const enabled = active()
    cancelGitStatusRefresh()
    gitStatusSequence += 1
    setGitStatusIndex(EMPTY_PROJECT_GIT_STATUS)
    setChildrenByPath(new Map())
    setLoadingPaths(new Set<string>())
    setDirectoryErrors(new Map())
    setSelectedItems(new Map())
    setSelectionAnchorPath("")
    clearExplorerDrag()
    uploadInputTargetDir = ""
    uploadInputScope = null
    setUploadOperation(null)
    setUploadFeedback(null)
    cancelDirectoryReads()
    if (!enabled || !currentDirectory) return
    const scope = { directory: currentDirectory, authority, selectionEpoch }
    const timer = window.setTimeout(() => {
      void loadDirectory("", { scope })
      void loadGitStatus(scope)
    }, INITIAL_DIRECTORY_LOAD_DELAY_MS)
    onCleanup(() => window.clearTimeout(timer))
  })

  createEffect(on(fileWorkbenchRevision, () => {
    const scope = currentOperationScope()
    if (active() && scope?.authority) scheduleGitStatusRefresh(scope)
  }, { defer: true }))

  async function refreshActiveDirectoryListings(
    scope: ExplorerOperationScope,
    target?: ExplorerRefreshTarget,
    poll = false,
  ): Promise<void> {
    if (!ownsExplorerOperation(scope)) return
    const changedParents = typeof target === "object" ? target : undefined
    const acceptedSearch = searchResults.loading ? undefined : currentSearchResult()
    const expanded = new Set(["", ...expandedPaths()])
    const expired = changedParents && new Set([...changedParents].filter((path) =>
      !expanded.has(path) && !requiredDirectoryLoadTokens.has(path) &&
      (childrenByPath().has(path) || directoryLoadTokens.has(path)),
    ))
    if (expired?.size) {
      for (const path of expired) cancelDirectoryRead(directoryLoadTokens, path)
      batch(() => {
        setChildrenByPath((current) => new Map([...current].filter(([path]) => !expired.has(path))))
        setLoadingPaths((current) => new Set([...current].filter((path) => !expired.has(path))))
      })
    }
    const visiblePaths = [...expanded].filter((path) =>
      (poll || !changedParents || changedParents.has(path)) &&
      (path === "" || childrenByPath().has(path) || directoryErrors().has(path) ||
        (target !== undefined && directoryLoadTokens.has(path))),
    )
    const hasUnobservedParent = changedParents && [...changedParents].some((path) =>
      !visiblePaths.includes(path) || !childrenByPath().has(path),
    )
    const reads = batch(() => visiblePaths.map((path) => loadDirectory(path, { force: true, scope })))
    void loadGitStatus(scope)
    const results = await Promise.all(reads)
    const membershipChanged = results.some((result) => result?.status === "loaded" && result.membershipChanged)
    const needsSearch = target === "project" || membershipChanged || hasUnobservedParent ||
      (changedParents && results.some((result) => result?.status !== "loaded"))
    if (!needsSearch || !acceptedSearch || acceptedSearch.error || searchResults.loading ||
      currentSearchResult() !== acceptedSearch || commandBusy() || uploading()) return
    await refreshActiveSearchResults(scope, acceptedSearch.source)
  }

  createEffect(() => {
    const scope = currentOperationScope()
    if (!active() || !scope?.authority) return
    const directoryKey = projectDirectoryKey(scope.directory)
    const [pendingRefresh, setPendingRefresh] = createSignal<ExplorerRefreshTarget>()
    const [refreshing, setRefreshing] = createSignal(false)
    const [pollDue, setPollDue] = createSignal(false)
    onCleanup(subscribeWorkLedgerChanges((event) => {
      if (!ownsExplorerOperation(scope)) return
      const projectChanged = event.type === "work-ledger.changed" && event.sourceType === "vcs.branch.updated" &&
        event.directory && projectDirectoryKey(event.directory) === directoryKey
      if (event.type === "work-ledger.connected" || projectChanged) {
        scheduleGitStatusRefresh(scope)
        setPendingRefresh("project")
        return
      }
      if (event.type !== "work-ledger.file-changed" || projectDirectoryKey(event.directory) !== directoryKey) return
      scheduleGitStatusRefresh(scope)
      const affectsMembership = event.sourceType === "file.edited" ? !event.resourceID : event.membershipChanged
      if (!affectsMembership) return
      const parent = parentProjectPath(event.path, scope.directory)
      setPendingRefresh((target) => target === "project" || target?.has(parent) ? target : new Set(target).add(parent))
    }))
    createEffect(() => {
      const target = pendingRefresh()
      const poll = pollDue()
      if ((!target && !poll) || refreshing() || commandBusy() || uploading() || searchResults.loading) return
      batch(() => {
        setRefreshing(true)
        setPendingRefresh(undefined)
        setPollDue(false)
      })
      untrack(() => void refreshActiveDirectoryListings(scope, target, poll).finally(() => setRefreshing(false)))
    })
    const interval = window.setInterval(() => {
      setPollDue(true)
    }, ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS)
    onCleanup(() => window.clearInterval(interval))
  })

  createEffect(() => {
    const currentDirectory = directory()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    if (!active() || !currentDirectory) return
    const scope = { directory: currentDirectory, authority, selectionEpoch }
    const selectedTarget = selectedFileTarget()
    if (!selectedTarget || selectedTarget.directory !== currentDirectory) return
    const selected = selectedTarget.path
    setSingleSelection(selectionFromFilePath(selected))
    const ancestors = parentDirectoryPaths(selected)
    setExpandedPaths((prev) => new Set([...prev, ...ancestors]))
    untrack(() => {
      for (const path of ancestors) void loadDirectory(path, { scope })
    })
  })

  const searchSource = createMemo(() => {
    const currentDirectory = directory()
    if (!active() || !currentDirectory) return undefined
    return {
      query: deferredQuery(),
      directory: currentDirectory,
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
    }
  })
  const [searchResults, { refetch: refetchSearch }] = createResource(searchSource, async (source) => {
    if (!source.query)
      return { source, query: source.query, entries: [] as ExplorerSearchEntry[], error: null as ExplorerFailure | null }
    try {
      const entries = await searchExplorerEntries(source.query, source)
      return { source, query: source.query, entries, error: null as ExplorerFailure | null }
    } catch (error) {
      return {
        source,
        query: source.query,
        entries: [] as ExplorerSearchEntry[],
        error: { error },
      }
    }
  })
  const currentSearchResult = createMemo(() => {
    const search = deferredQuery()
    if (!search) return undefined
    const result = searchResults()
    const latest = searchResults.latest
    const owned = (value: typeof result) =>
      value?.query === search && value.source === searchSource() && ownsExplorerOperation(value.source)
    return owned(result) ? result : owned(latest) ? latest : undefined
  })
  const currentSearchFailure = createMemo(() => currentSearchResult()?.error ?? null)
  const searchHasMore = () => (currentSearchResult()?.entries.length ?? 0) > SEARCH_LIMIT
  const rowScopeKey = createMemo(() => JSON.stringify([
    captureApiAuthority()?.revision ?? null,
    directory(),
    boardStore.selectEpoch,
  ]))

  function searchResultKey(scopeKey: string, entry: ExplorerSearchEntry): string {
    return JSON.stringify([scopeKey, "search", entry.type, entry.path])
  }

  // Return focus before the new result window can retire the focused button.
  const displayedSearchEntries = createMemo(on(currentSearchResult, (current, previous) => {
    const entries = current?.entries.slice(0, SEARCH_LIMIT) ?? []
    if (!current || !previous || current.error || current.source !== previous.source) return entries
    const key = focusedRowKey()
    const origin = key ? rowElements.get(key) : undefined
    if (origin && origin.ownerDocument.activeElement === origin) {
      const scopeKey = rowScopeKey()
      const ownsFocusedResult = (entry: ExplorerSearchEntry) => searchResultKey(scopeKey, entry) === key
      if (previous.entries.slice(0, SEARCH_LIMIT).some(ownsFocusedResult) && !entries.some(ownsFocusedResult)) {
        searchInput?.focus({ preventScroll: true })
        if (searchInput && origin.ownerDocument.activeElement === searchInput) {
          mutationOperation()?.onSearchFocusReturn?.(origin, searchInput)
        }
      }
    }
    return entries
  }))
  const searchDirectoryHints = createMemo(() => {
    const pathsByName = new Map<string, string[]>()
    for (const { path } of displayedSearchEntries()) {
      const name = fileName(path)
      const peers = pathsByName.get(name) ?? []
      peers.push(path)
      pathsByName.set(name, peers)
    }
    const hints = new Map<string, string>()
    for (const peers of pathsByName.values()) {
      if (peers.length < 2) continue
      const parents = peers.map((path) => dirname(path).split("/").filter(Boolean))
      const lengths = shortestDistinctPathSuffixLengths(parents)
      for (const [index, path] of peers.entries()) {
        const parts = parents[index]!
        const length = lengths[index]!
        const suffix = parts.slice(-length).join("/")
        hints.set(path, length < parts.length ? `…/${suffix}` : suffix)
      }
    }
    return hints
  })
  const rows = createMemo<ExplorerRow[]>(() => {
    const scopeKey = rowScopeKey()
    const search = deferredQuery()
    if (search) {
      return displayedSearchEntries().map((entry) => ({
        kind: "search",
        key: searchResultKey(scopeKey, entry),
        entry,
        depth: 0,
      }))
    }

    const expanded = expandedPaths()
    const children = childrenByPath()
    const loading = loadingPaths()
    const errors = directoryErrors()
    const filterChanged = changedOnly()
    const gitIndex = gitStatusIndex()
    const dir = directory()
    const output: ExplorerRow[] = []
    const pushChildren = (path: string, depth: number) => {
      for (const node of children.get(path) ?? []) {
        if (filterChanged && !lookupExplorerGitStatus(gitIndex, node.path, node.directoryTarget, dir)) {
          continue
        }
        const nodeExpanded = node.directoryTarget && expanded.has(node.path)
        output.push({
          kind: "node",
          key: JSON.stringify([scopeKey, "node", node.type, node.path]),
          node,
          depth,
          expanded: nodeExpanded,
          loading: loading.has(node.path),
          error: errors.get(node.path) ?? null,
          empty: nodeExpanded && children.get(node.path)?.length === 0,
        })
        if (nodeExpanded) pushChildren(node.path, depth + 1)
      }
    }
    pushChildren("", 0)
    return output
  })

  const rowByKey = createMemo(() => new Map(rows().map((row) => [row.key, row])))
  const rowKeys = createMemo(() => rows().map((row) => row.key))
  const folderRevealVisible = () => active() && (props.folderRevealVisible?.() ?? true)

  function cancelFolderReveal(event: Event): void {
    if (event.target instanceof Element && event.target.closest("[data-explorer-directory-retry]")) return
    if (folderRevealVisible()) cancelFileExplorerFolderReveal()
  }

  function ownsFolderReveal(request: FileExplorerFolderRequest): boolean {
    return fileExplorerFolderRequest() === request && folderRevealVisible() && ownsExplorerOperation(request)
  }

  function reportFolderRevealFailure(
    request: FileExplorerFolderRequest,
    path: string,
    result: { status: "failed"; error: unknown } | { status: "loaded" },
    focusOrigin: Element = request.origin,
  ): void {
    if (!ownsFolderReveal(request)) return
    const failure: ExplorerDirectoryFailure = result.status === "failed"
      ? { error: result.error, reveal: { target: request.path } }
      : { error: undefined, reveal: { target: request.path, notListed: true } }
    setDirectoryErrors((current) => new Map(current).set(path, failure))
    queueMicrotask(() => {
      if (!ownsFolderReveal(request) || directoryErrors().get(path) !== failure ||
        focusOrigin.ownerDocument.activeElement !== focusOrigin) return
      const retry = explorerElement?.querySelector<HTMLButtonElement>(
        `[data-explorer-directory-error="${CSS.escape(path)}"] [data-explorer-directory-retry]`,
      )
      retry?.focus({ preventScroll: true })
    })
  }

  async function revealFolder(request: FileExplorerFolderRequest): Promise<void> {
    if (!ownsFolderReveal(request)) return
    pendingFocus = undefined
    const origin = request.origin
    const ownerDocument = origin.ownerDocument
    const retiringSearchOrigin = origin.matches("[data-search-result]") ||
      !!origin.closest(".file-explorer-context-menu")
    setQuery("")
    // Allow the source row or menu to unmount and the destination tab to render.
    await Promise.resolve()
    if (!ownsFolderReveal(request)) return
    let focusOrigin: Element = origin
    const focused = ownerDocument.activeElement
    const retiringOrigin = retiringSearchOrigin ||
      !!origin.closest('#rightDock [data-workbench-view][data-active="false"]')
    if (searchInput && retiringOrigin &&
      (focused === origin || (request.focusWasOnOrigin && (focused === ownerDocument.body || focused === searchInput)))) {
      searchInput.focus({ preventScroll: true })
      if (ownerDocument.activeElement === searchInput) focusOrigin = searchInput
    }
    const previous = directoryErrors()
    let remaining: Map<string, ExplorerDirectoryFailure> | undefined
    for (const [path, failure] of previous) {
      if (!failure.reveal || failure.reveal.target === request.path) continue
      remaining ??= new Map(previous)
      if (failure.reveal.notListed) remaining.delete(path)
      else remaining.set(path, { error: failure.error })
    }
    if (remaining) setDirectoryErrors(remaining)
    const ancestors = [""]
    let target: FileListingNode | undefined
    const windows = isWindowsPath(request.directory)
    for (const segment of request.path.split("/").filter(Boolean)) {
      const parent = ancestors.at(-1)!
      const result = await loadDirectory(parent, { required: true, scope: request })
      if (!ownsFolderReveal(request) || result.status === "retired") return
      if (result.status === "failed") return reportFolderRevealFailure(request, parent, result, focusOrigin)
      const expected = joinExplorerPath(parent, segment)
      target = childrenByPath().get(parent)?.find((node) => node.directoryTarget &&
        (windows ? node.path.toLowerCase() === expected.toLowerCase() : node.path === expected))
      if (!target) {
        const missing = await loadDirectory(request.path, { required: true, scope: request })
        if (missing.status !== "retired") reportFolderRevealFailure(request, request.path, missing, focusOrigin)
        return
      }
      ancestors.push(target.path)
    }
    const destination = ancestors.at(-1)!
    const result = await loadDirectory(destination, { required: true, scope: request })
    if (!ownsFolderReveal(request) || result.status === "retired") return
    if (result.status === "failed") return reportFolderRevealFailure(request, destination, result, focusOrigin)
    if (target && !directoryTarget(target.path)) return reportFolderRevealFailure(request, destination, result, focusOrigin)
    batch(() => {
      setExpandedPaths((paths) => new Set([...paths, ...ancestors]))
      if (target) setSingleSelection(selectionFromNode(target))
      else clearSelection()
    })
    if (ownerDocument.activeElement !== focusOrigin) return
    const row = target && rows().find((entry) => entry.kind === "node" && entry.node.path === target.path)
    if (row) focusRow(row, focusOrigin)
    else searchInput?.focus({ preventScroll: true })
  }

  createEffect(on([fileExplorerFolderRequest, folderRevealVisible], ([request, visible]) => {
    if (!request || !visible) return
    onCleanup(() => completeFileExplorerFolderRequest(request))
    void revealFolder(request)
      .catch((error) => reportFolderRevealFailure(request, request.path, { status: "failed", error }))
      .finally(() => completeFileExplorerFolderRequest(request))
  }))

  const focusedVirtualRows = createMemo(() => {
    const index = rowKeys().indexOf(focusedRowKey() ?? "")
    return index < 0 ? [] : [index]
  })
  createEffect(() => {
    const key = focusedRowKey()
    if (!key || rowByKey().has(key)) return
    pendingFocus = undefined
    setFocusedRowKey(null)
  })

  const explorerRowItemSize = () => scaledExplorerRowHeight()
  const rootLoading = createMemo(
    () =>
      active() &&
      !!directory() &&
      !deferredQuery() &&
      !childrenByPath().has("") &&
      !directoryErrors().has(""),
  )
  const searchLoading = createMemo(() => Boolean(deferredQuery()) && searchResults.loading && !currentSearchResult())
  const rootError = createMemo(() => (!deferredQuery() ? (directoryErrors().get("") ?? null) : null))
  const searchError = createMemo(() => (deferredQuery() ? currentSearchFailure() : null))
  function directoryReadPending(path: string): boolean {
    const reveal = directoryErrors().get(path)?.reveal
    return loadingPaths().has(path) || (!!reveal && fileExplorerFolderRequest()?.path === reveal.target)
  }
  const readRetryPending = () => searchError() ? searchResults.loading : directoryReadPending("")
  // Transfer focus before the render removes this feedback and its controls.
  createComputed(on(searchError, (failure, previous) => {
    if (!failure && previous && active() && focusedExplorerControl("[data-explorer-search-error]")) {
      searchInput?.focus({ preventScroll: true })
    }
  }))
  const visibleDirectoryFailurePaths = createMemo(() => {
    if (deferredQuery() || rootError()) return []
    const visibleDirectories = new Set(
      rows().flatMap((row) => (row.kind === "node" && row.expanded ? [row.node.path] : [])),
    )
    return [...directoryErrors()].flatMap(([path, failure]) =>
      path !== "" && (failure.reveal || visibleDirectories.has(path)) ? [path] : [])
  })
  const explorerPanelStyle = () => ({
    "--file-explorer-row-height": `calc(${FILE_EXPLORER_ROW_HEIGHT_PX}px * var(--ui-scale))`,
    "--file-explorer-row-indent": `calc(${FILE_EXPLORER_ROW_INDENT_PX}px * var(--ui-scale))`,
    "--file-explorer-row-chevron-width": `calc(${FILE_EXPLORER_ROW_CHEVRON_WIDTH_PX}px * var(--ui-scale))`,
    "--file-explorer-row-icon-width": `calc(${FILE_EXPLORER_ROW_ICON_WIDTH_PX}px * var(--ui-scale))`,
    "--file-explorer-row-gap": `calc(${FILE_EXPLORER_ROW_GAP_PX}px * var(--ui-scale))`,
    "--file-explorer-row-padding-start": `calc(${FILE_EXPLORER_ROW_PADDING_START_PX}px * var(--ui-scale))`,
    "--file-explorer-row-padding-end": `calc(${FILE_EXPLORER_ROW_PADDING_END_PX}px * var(--ui-scale))`,
  })
  const selectedItemList = createMemo(() => Array.from(selectedItems().values()))
  const selectedItemPathSet = createMemo(() => new Set(selectedItems().keys()))
  const acceptedSearchPaths = createMemo(() => {
    const search = query().trim()
    if (!search || search !== deferredQuery()) return undefined
    const result = currentSearchResult()
    if (!result || result.error) return undefined
    return new Set(rows().map((row) => selectionFromRow(row).path))
  })
  const searchSelection = createMemo(() => {
    const visible = acceptedSearchPaths()
    if (!visible) return undefined
    const selected = selectedItemList()
    const outside = selected.filter((item) => !visible.has(item.path)).length
    return outside > 0 ? { total: selected.length, outside } : undefined
  })
  createComputed(on(searchSelection, (selection, previous) => {
    if (!selection && previous && active() && focusedExplorerControl(".file-explorer-search-selection")) {
      searchInput?.focus({ preventScroll: true })
    }
  }))
  const currentFilePath = createMemo(() => {
    const target = selectedFileTarget()
    return target && target.directory === directory() ? normalizeExplorerPath(target.path) : ""
  })
  const commandBusy = createMemo(() => fileEditorReserved() || mutationOperation()?.directory === directory())
  const refreshingExplorer = createMemo(() => {
    const operation = mutationOperation()
    return operation?.kind === "refresh" && operation.directory === directory()
  })
  const projectCommandsDisabled = () => !directory() || commandBusy()

  function uniquePaths(paths: string[]): string[] {
    return [...new Set(paths.map(normalizeExplorerPath))]
  }

  function setMutationValidation(reason: ExplorerValidation): void {
    setMutationFeedback({ kind: "validation", reason })
  }

  function setSingleSelection(item: ExplorerSelection): void {
    setSelectedItems(new Map([[item.path, item]]))
    setSelectionAnchorPath(item.path)
  }

  function clearSelection(): void {
    setSelectedItems(new Map())
    setSelectionAnchorPath("")
  }

  function directoryTarget(path: string): boolean {
    return (
      childrenByPath()
        .get(parentPath(path))
        ?.find((node) => node.path === path)?.directoryTarget === true
    )
  }

  function directChildPath(parent: string, path: string): string | undefined {
    if (path === parent || !isPathOrDescendant(path, parent)) return
    const name = path.slice(parent ? parent.length + 1 : 0).split("/")[0]
    if (!name || name === "..") return
    return joinExplorerPath(parent, name)
  }

  function reconcileDirectoryBranches(parent: string, children: ReadonlyMap<string, FileListingNode>): void {
    const retired = (path: string) => {
      const child = directChildPath(parent, path)
      return child !== undefined && children.get(child)?.directoryTarget !== true
    }
    const reveal = fileExplorerFolderRequest()
    const revealPath = reveal && ownsFolderReveal(reveal) ? reveal.path : undefined
    const windows = isWindowsPath(directory())
    const isRequiredRevealRead = (path: string) => {
      if (revealPath === undefined || !requiredDirectoryLoadTokens.has(path)) return false
      const requested = windows ? revealPath.toLowerCase() : revealPath
      const current = windows ? path.toLowerCase() : path
      return requested === current || isPathOrDescendant(requested, current)
    }
    // An explicit reference can still be retried when the tree has no branch for it.
    const retiredFailure = (path: string) => retired(path) && !directoryErrors().get(path)?.reveal
    returnFocusFromDirectoryFailure(retiredFailure)
    setExpandedPaths((prev) => new Set([...prev].filter((path) => !retired(path))))
    setChildrenByPath((prev) => new Map([...prev].filter(([path]) => !retired(path))))
    setDirectoryErrors((prev) => new Map([...prev].filter(([path]) => !retiredFailure(path))))
    setLoadingPaths((prev) => new Set([...prev].filter((path) => !retired(path) || isRequiredRevealRead(path))))
    for (const path of directoryLoadTokens.keys()) if (retired(path)) cancelDirectoryRead(directoryLoadTokens, path)
    for (const path of requiredDirectoryLoadTokens.keys()) {
      if (retired(path) && !isRequiredRevealRead(path)) cancelDirectoryRead(requiredDirectoryLoadTokens, path)
    }
  }

  function reconcileDirectorySelection(parent: string, children: ReadonlyMap<string, FileListingNode>): void {
    const covered = (path: string) => directChildPath(parent, path) !== undefined
    const listedChild = (path: string) => children.get(directChildPath(parent, path) ?? "")
    const currentItem = (item: ExplorerSelection): ExplorerSelection | undefined => {
      if (!covered(item.path)) return item
      const child = listedChild(item.path)
      if (!child || (child.path !== item.path && !child.directoryTarget)) return undefined
      if (child.path !== item.path) return item
      if (child.type !== item.type) return undefined
      return child.name === item.name ? item : { ...item, name: child.name }
    }
    const anchor = selectionAnchorPath()
    const anchorItem = selectedItems().get(anchor)
    setSelectedItems((previous) => {
      const next = new Map<string, ExplorerSelection>()
      let changed = false
      for (const [path, item] of previous) {
        const current = currentItem(item)
        if (current) next.set(path, current)
        if (current !== item) changed = true
      }
      return changed ? next : previous
    })
    if (anchor && covered(anchor)) {
      const child = listedChild(anchor)
      if (!child || (child.path !== anchor && !child.directoryTarget) || (anchorItem && !currentItem(anchorItem)))
        setSelectionAnchorPath("")
    }
    const dropDirectory = dropTargetPath()
    const dropChild = dropDirectory && covered(dropDirectory) ? listedChild(dropDirectory) : undefined
    if (
      draggedItems().some((item) => !currentItem(item)) ||
      (dropDirectory && covered(dropDirectory) && (!dropChild || !dropChild.directoryTarget))
    )
      clearExplorerDrag()
  }

  function isSelected(item: ExplorerSelection): boolean {
    return selectedItemPathSet().has(item.path)
  }

  function visibleSelections(): ExplorerSelection[] {
    return rows().map(selectionFromRow)
  }

  function selectRangeTo(item: ExplorerSelection): void {
    const visible = visibleSelections()
    const targetIndex = visible.findIndex((entry) => entry.path === item.path)
    const anchor = selectionAnchorPath() || item.path
    const anchorIndex = visible.findIndex((entry) => entry.path === anchor)
    if (targetIndex < 0 || anchorIndex < 0) {
      setSingleSelection(item)
      return
    }
    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    setSelectedItems(new Map(visible.slice(start, end + 1).map((entry) => [entry.path, entry])))
  }

  function toggleSelection(item: ExplorerSelection): void {
    setSelectedItems((prev) => {
      const next = new Map(prev)
      if (next.has(item.path)) next.delete(item.path)
      else next.set(item.path, item)
      return next
    })
    setSelectionAnchorPath(item.path)
  }

  function handleRowClick(event: MouseEvent, item: ExplorerSelection, activate: () => void): void {
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && item.type === "file") {
      event.preventDefault()
      setSingleSelection(item)
      openExplorerFile(item.path, { split: true })
      return
    }
    if (event.shiftKey) {
      event.preventDefault()
      selectRangeTo(item)
      return
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      toggleSelection(item)
      return
    }
    setSingleSelection(item)
    activate()
  }

  function prepareContextSelection(item: ExplorerSelection): void {
    if (selectedItemPathSet().has(item.path)) return
    setSingleSelection(item)
  }

  function contextSelectionFor(item: ExplorerSelection): ExplorerSelection[] {
    return selectedItemPathSet().has(item.path) ? selectedItemList() : [item]
  }

  function selectionCountLabel(total: number, outside: number): string {
    const numbers = new Intl.NumberFormat(localeTag())
    const count = numbers.format(total)
    return outside > 0
      ? t("explorer.selected_outside_results", { count, outside: numbers.format(outside) })
      : t("explorer.selected_count", { count })
  }

  function contextSelectionDetail(items: ExplorerSelection[]): string | undefined {
    return items.length > 1 ? selectionCountLabel(items.length, searchSelection()?.outside ?? 0) : undefined
  }

  function deselectOutsideSearchResults(): void {
    const visible = acceptedSearchPaths()
    if (!visible || searchResults.loading || commandBusy()) return
    const selection = selectedItems()
    const kept = new Map([...selection].filter(([path]) => visible.has(path)))
    if (kept.size === selection.size) return
    batch(() => {
      setSelectedItems(kept)
      if (!kept.has(selectionAnchorPath())) setSelectionAnchorPath([...kept.keys()].at(-1) ?? "")
    })
    searchInput?.focus({ preventScroll: true })
  }

  function topLevelActionSelections(items: ExplorerSelection[]): ExplorerSelection[] {
    const unique = Array.from(new Map(items.map((item) => [item.path, item])).values())
    return unique.filter(
      (item) =>
        !unique.some((candidate) => candidate.path !== item.path && isPathOrDescendant(item.path, candidate.path)),
    )
  }

  function describeBatchTransfer(action: "copy" | "move", targets: ExplorerSelection[], selectedCount: number) {
    const [first] = targets
    const count = new Intl.NumberFormat(localeTag()).format(targets.length)
    const summary = targets.length === 1 && first
      ? t(`explorer.${action}_message`, { path: filePathLabel(first.path) })
      : t(`explorer.${action}_many_message`, { count })
    return {
      message: targets.length < selectedCount ? `${summary}\n${t("explorer.transfer_includes_children")}` : summary,
      details: targets.length > 1 ? targets.map((item) => filePathLabel(item.path)).join("\n") : undefined,
    }
  }

  function contextTargetDirectory(item: ExplorerSelection | null): string {
    if (item?.source === "listing" && directoryTarget(item.path)) return item.path
    if (item?.source === "search" && item.type === "directory") return item.path
    if (item) return parentPath(item.path)
    return ""
  }

  function clearExplorerDrag(): void {
    setDraggedItems([])
    setDropTargetPath(null)
    setDropTargetRowPath(null)
    setDropStatus("move")
  }

  function canPlaceSelectionsInDirectory(targets: ExplorerSelection[], targetDir: string): boolean {
    return !targets.some(
      (item) => item.type === "directory" && (targetDir === item.path || isPathOrDescendant(targetDir, item.path)),
    )
  }

  function dragTargetStatus(event: DragEvent, targetDir: string): ExplorerDropStatus | null {
    if (dragHasFiles(event)) return "upload"
    const items = draggedItems()
    if (items.length === 0 && !Array.from(event.dataTransfer?.types ?? []).includes(EXPLORER_SELECTION_MIME))
      return null
    return canPlaceSelectionsInDirectory(items, targetDir) ? "move" : "invalid"
  }

  function beginExplorerRowDrag(event: DragEvent, item: ExplorerSelection): void {
    if (commandBusy()) {
      event.preventDefault()
      return
    }
    const targets = topLevelActionSelections(contextSelectionFor(item))
    if (!isSelected(item)) setSingleSelection(item)
    const dragTargets = targets.length > 0 ? targets : [item]
    setDraggedItems(dragTargets)
    event.dataTransfer?.setData(EXPLORER_SELECTION_MIME, JSON.stringify(dragTargets.map((entry) => entry.path)))
    event.dataTransfer?.setData("text/plain", dragTargets.map((entry) => entry.path).join("\n"))
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"
  }

  function updateExplorerDropTarget(event: DragEvent, targetDirInput: string, rowPath?: string): void {
    const targetDir = normalizeExplorerPath(targetDirInput)
    const status = dragTargetStatus(event, targetDir)
    if (!status) return
    event.preventDefault()
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = status === "upload" ? "copy" : status === "move" ? "move" : "none"
    setDropTargetPath(targetDir)
    setDropTargetRowPath(rowPath ? normalizeExplorerPath(rowPath) : null)
    setDropStatus(status)
  }

  async function moveSelectionsToDirectory(
    targets: ExplorerSelection[],
    targetDir: string,
    scope: ExplorerOperationScope,
    focus?: ReturnType<typeof capturePathMutationFocus>,
  ): Promise<void> {
    if (targets.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (!canPlaceSelectionsInDirectory(targets, targetDir)) {
      setMutationValidation("move-target")
      return
    }
    await runMutation("move", scope, async (ownsOperation, outcome) => {
      const moved: FileMoveResult[] = []
      outcome.completed = moved
      outcome.target = targetDir
      for (const item of targets) {
        if (!ownsOperation()) return
        const nextPath = joinExplorerPath(targetDir, item.name)
        if (nextPath === item.path) {
          outcome.alreadyAtDestination = (outcome.alreadyAtDestination ?? 0) + 1
          continue
        }
        try {
          moved.push(await moveFileItem(item.path, nextPath, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      const lastCompleted = moved.at(-1)
      if (lastCompleted) {
        outcome.refresh = await applyMoveResults(moved, scope, ownsOperation)
        focus?.restore(lastCompleted.path, outcome.refresh, ownsOperation)
      }
    }, focus?.onSearchFocusReturn)
  }

  async function handleExplorerDrop(event: DragEvent, targetDirInput: string): Promise<void> {
    const scope = currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope)) return
    const targetDir = normalizeExplorerPath(targetDirInput)
    const status = dragTargetStatus(event, targetDir)
    if (!status) return
    event.preventDefault()
    event.stopPropagation()
    try {
      if (status === "upload") {
        await uploadFiles(targetDir, dataTransferFiles(event.dataTransfer), scope)
        return
      }
      if (status === "invalid") {
        setMutationValidation("move-target")
        return
      }
      await moveSelectionsToDirectory(draggedItems(), targetDir, scope)
    } finally {
      if (ownsExplorerOperation(scope)) clearExplorerDrag()
    }
  }

  function openExplorerFile(path: string, options?: { split?: boolean }): void {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    if (!ownsExplorerOperation(scope)) return
    void openFileEditor(path, scope, undefined, options).catch((error) => {
      if (ownsExplorerOperation(scope)) setMutationFeedback({ kind: "failure", operation: "open", error })
    })
  }

  async function copyFullPath(item: ExplorerSelection): Promise<void> {
    const scope = currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope) || pathCopyState()?.kind === "pending") return
    const location = projectFileLocation({ directory: scope.directory, path: item.path })
    const text = isWindowsPath(scope.directory) ? location.replaceAll("/", "\\") : location
    const attempt: PathCopyState = { kind: "pending" }
    setPathCopyState(attempt)
    const ownsCopy = () => pathCopyState() === attempt && ownsExplorerOperation(scope)
    try {
      await copyText(text)
      if (ownsCopy()) setPathCopyState({ kind: "copied" })
    } catch (error) {
      if (ownsCopy()) setPathCopyState({ kind: "failure", error })
    }
  }

  async function copyRelativePath(item: ExplorerSelection): Promise<void> {
    const scope = currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope) || pathCopyState()?.kind === "pending") return
    const text = normalizeExplorerPath(item.path)
    const attempt: PathCopyState = { kind: "pending" }
    setPathCopyState(attempt)
    const ownsCopy = () => pathCopyState() === attempt && ownsExplorerOperation(scope)
    try {
      await copyText(text)
      if (ownsCopy()) setPathCopyState({ kind: "copied" })
    } catch (error) {
      if (ownsCopy()) setPathCopyState({ kind: "failure", error })
    }
  }

  async function runMutation(
    kind: Exclude<FileMutationKind, "">,
    scope: ExplorerOperationScope,
    fn: (isCurrent: () => boolean, outcome: ExplorerOutcome) => Promise<void>,
    onSearchFocusReturn?: FileMutationOperation["onSearchFocusReturn"],
  ): Promise<void> {
    if (commandBusy() || !ownsExplorerOperation(scope)) return
    const token = ++mutationOperationSequence
    setMutationOperation({ token, kind, directory: scope.directory.trim(), onSearchFocusReturn })
    setMutationFeedback(null)
    const ownsMutationOperation = () => mutationOperation()?.token === token && ownsExplorerOperation(scope)
    const outcome: ExplorerOutcome = { kind: "outcome", operation: kind, completed: [], failures: [], refresh: [] }
    try {
      await fn(ownsMutationOperation, outcome)
    } catch (error) {
      recordOperationFailure(outcome, { phase: "operation", error })
    } finally {
      if (ownsMutationOperation()) {
        if (
          outcome.completed.length > 0 || outcome.alreadyAtDestination || outcome.failures.length > 0 || outcome.refresh.length > 0
        ) {
          setMutationFeedback(outcome)
        }
        setMutationOperation(null)
      }
    }
  }

  function recordOperationFailure(outcome: ExplorerOutcome, failure: ExplorerOutcome["failures"][number]): void {
    outcome.failures.push(failure)
  }

  function clearDirectoryCaches(paths: string[], subtreeRoots: string[] = []): void {
    const normalizedPaths = uniquePaths(paths)
    const normalizedSubtreeRoots = uniquePaths(subtreeRoots).filter(Boolean)
    const keepEntry = (key: string) => {
      const normalizedKey = normalizeExplorerPath(key)
      if (normalizedPaths.includes(normalizedKey)) return false
      return !normalizedSubtreeRoots.some((root) => isPathOrDescendant(normalizedKey, root))
    }
    setChildrenByPath((prev) => {
      const next = new Map(prev)
      for (const key of prev.keys()) {
        if (!keepEntry(key)) next.delete(key)
      }
      return next
    })
    setDirectoryErrors((prev) => {
      const next = new Map(prev)
      for (const key of prev.keys()) {
        if (!keepEntry(key)) next.delete(key)
      }
      return next
    })
  }

  async function refreshFileViews(paths: string[], scope: ExplorerOperationScope): Promise<FileRefreshReceipt[]> {
    const reads: { target: FileRefreshTarget; result: Promise<FileRefreshState> }[] = uniquePaths(paths).map(
      (path) => ({
        target: { kind: "directory", path },
        result: loadDirectory(path, { required: true, scope }),
      }),
    )
    const source = searchSource()
    if (source?.query)
      reads.push({
        target: { kind: "search", query: source.query },
        result: refreshActiveSearchResults(scope, source),
      })
    return collectFileRefreshReceipts(reads)
  }

  async function refreshActiveSearchResults(
    scope: ExplorerOperationScope,
    source: NonNullable<ReturnType<typeof searchSource>>,
  ): Promise<FileRefreshState> {
    if (!ownsExplorerOperation(scope) || !ownsExplorerOperation(source)) return { status: "retired", reason: "scope" }
    if (source !== searchSource()) return { status: "retired", reason: "superseded" }
    try {
      const pending = refetchSearch()
      if (pending === undefined) return { status: "retired", reason: "not-started" }
      const result = await pending
      if (!ownsExplorerOperation(scope) || !ownsExplorerOperation(source)) return { status: "retired", reason: "scope" }
      if (source !== searchSource() || result?.source !== source)
        return { status: "retired", reason: "superseded", ...(result?.error ? { observedFailure: result.error } : {}) }
      if (result !== searchResults() || searchResults.loading)
        return { status: "retired", reason: "superseded", ...(result.error ? { observedFailure: result.error } : {}) }
      return result.error ? { status: "failed", error: result.error.error } : { status: "loaded" }
    } catch (error) {
      if (!ownsExplorerOperation(scope) || !ownsExplorerOperation(source)) return { status: "retired", reason: "scope" }
      if (source !== searchSource()) return { status: "retired", reason: "superseded", observedFailure: { error } }
      return { status: "failed", error }
    }
  }

  async function refreshVisibleDirectories(): Promise<void> {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    await runMutation("refresh", scope, async (_ownsOperation, outcome) => {
      const [refresh] = await Promise.all([
        refreshFileViews(["", ...expandedPaths()], scope),
        loadGitStatus(scope),
      ])
      outcome.refresh = refresh
    })
  }

  function retryRootDirectory(): void {
    setMutationFeedback(null)
    const scope = currentOperationScope()
    if (scope) void refreshActiveDirectoryListings(scope)
  }

  function retryReadFromFeedback(button: HTMLButtonElement, retry: () => unknown): void {
    if (document.activeElement === button) searchInput?.focus({ preventScroll: true })
    void retry()
  }

  function retryDirectoryFailure(path: string, button: HTMLButtonElement): void {
    if (directoryReadPending(path)) return
    const reveal = directoryErrors().get(path)?.reveal
    if (!reveal) {
      retryReadFromFeedback(button, path ? () => loadDirectory(path, { force: true }) : retryRootDirectory)
      return
    }
    const scope = currentOperationScope()
    const authority = scope?.authority
    if (!scope || !authority || !ownsExplorerOperation(scope) || !folderRevealVisible()) return
    const origin = document.activeElement === button ? searchInput ?? button : button
    retryReadFromFeedback(button, () => requestFileExplorerFolder({
      ...scope,
      authority,
      path: reveal.target,
      origin,
    }))
  }

  function updateExpandedPathsAfterMove(previousPath: string, nextPath: string): void {
    const normalizedPrevious = normalizeExplorerPath(previousPath)
    const normalizedNext = normalizeExplorerPath(nextPath)
    setExpandedPaths((prev) => {
      const next = new Set<string>()
      for (const path of prev) {
        if (path === normalizedPrevious || isPathOrDescendant(path, normalizedPrevious)) {
          next.add(replacePathPrefix(path, normalizedPrevious, normalizedNext))
        } else {
          next.add(path)
        }
      }
      for (const parent of parentDirectoryPaths(normalizedNext)) next.add(parent)
      return next
    })
  }

  async function applyMoveResults(
    results: FileMoveResult[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const refreshTargets: string[] = []
    const cacheTargets: string[] = []
    const subtreeTargets: string[] = []
    const nextSelection = new Map<string, ExplorerSelection>()
    for (const result of results) {
      const normalizedPrevious = normalizeExplorerPath(result.previousPath)
      const normalizedNext = normalizeExplorerPath(result.path)
      const previousParent = parentPath(normalizedPrevious)
      const nextParent = parentPath(normalizedNext)
      updateExpandedPathsAfterMove(normalizedPrevious, normalizedNext)
      refreshTargets.push(previousParent, nextParent)
      cacheTargets.push(previousParent, nextParent, normalizedPrevious, normalizedNext)
      subtreeTargets.push(normalizedPrevious)
      const selection = selectionFromNode(result.node)
      nextSelection.set(selection.path, selection)
    }
    clearDirectoryCaches(cacheTargets, subtreeTargets)
    setSelectedItems(nextSelection)
    setSelectionAnchorPath(results.at(-1)?.path ?? "")
    refreshTargets.push(...expandedPaths())
    return refreshFileViews(refreshTargets, scope)
  }

  async function applyCopyResults(
    results: FileCopyResult[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const refreshTargets: string[] = []
    const cacheTargets: string[] = []
    const nextSelection = new Map<string, ExplorerSelection>()
    const expandedParents = new Set<string>()
    for (const result of results) {
      const normalizedSource = normalizeExplorerPath(result.sourcePath)
      const normalizedNext = normalizeExplorerPath(result.path)
      const sourceParent = parentPath(normalizedSource)
      const nextParent = parentPath(normalizedNext)
      refreshTargets.push(sourceParent)
      cacheTargets.push(sourceParent, nextParent, normalizedNext)
      for (const parent of parentDirectoryPaths(normalizedNext)) expandedParents.add(parent)
      const selection = selectionFromNode(result.node)
      nextSelection.set(selection.path, selection)
    }
    setExpandedPaths((prev) => new Set([...prev, ...expandedParents]))
    clearDirectoryCaches(cacheTargets)
    setSelectedItems(nextSelection)
    setSelectionAnchorPath(results.at(-1)?.path ?? "")
    return refreshFileViews([...refreshTargets, ...expandedParents], scope)
  }

  async function createEntry(type: "file" | "directory", targetDirInput?: string): Promise<void> {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput ?? contextTargetDirectory(selectedItemList()[0] ?? null))
    const focus = type === "directory" ? capturePathMutationFocus(scope) : undefined
    const operation = type === "file" ? "create-file" : "create-directory"
    await runMutation(operation, scope, async (ownsOperation, outcome) => {
      let node: FileNode | undefined
      const result = await showAppDialog({
        kind: `file-${type}-create`,
        title: type === "file" ? t("explorer.new_file") : t("explorer.new_folder"),
        message: t("explorer.create_in", { target: explorerDirectoryDisplayPath(targetDir) }),
        input: true,
        inputLabel: type === "file" ? t("explorer.file_name") : t("explorer.folder_name"),
        inputPlaceholder: type === "file" ? t("explorer.file_name_placeholder") : t("explorer.folder_name_placeholder"),
        inputRequired: true,
        inputRequiredMessage: t("explorer.entry_name_only"),
        validateInput: (value) => validateEntryName(value, scope),
        okLabel: type === "file" ? t("explorer.create_file") : t("explorer.create_folder"),
        cancel: true,
        returnFocusTarget: focus?.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, operation),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          node = await createFileItem({
            path: joinExplorerPath(targetDir, value ?? ""),
            type,
            content: type === "file" ? "" : undefined,
          }, scope)
          outcome.completed.push(node)
        },
      })
      if (!result.confirmed || !node || !ownsOperation()) return
      const parent = parentPath(node.path)
      setExpandedPaths((prev) => new Set([...prev, parent]))
      clearDirectoryCaches([parent])
      setSingleSelection(selectionFromNode(node))
      outcome.refresh = await refreshFileViews([parent], scope)
      if (!ownsOperation()) return
      focus?.restore(node.path, outcome.refresh, ownsOperation)
      if (type === "file") {
        try {
          const opened = await openFileEditor(node.path, scope)
          outcome.postOpen = { path: node.path, status: opened ? "opened" : "stopped" }
        } catch (error) {
          outcome.postOpen = { path: node.path, status: "failed", error }
        }
      }
    }, focus?.onSearchFocusReturn)
  }

  function capturePathMutationFocus(scope: ExplorerOperationScope) {
    const openingElement = document.activeElement
    const opener = openingElement instanceof HTMLElement ? dialogOpeningFocusTarget(openingElement) : null
    const openingQuery = query().trim()
    let focusTarget = () => opener
    const returnFocusTarget = () =>
      ownsExplorerOperation(scope) && active() && query().trim() === openingQuery ? focusTarget() : null
    return {
      returnFocusTarget,
      onSearchFocusReturn(origin: HTMLElement, target: HTMLInputElement): void {
        if (
          origin !== opener || target !== searchInput || document.activeElement !== target ||
          !returnFocusTarget() || deferredQuery() !== openingQuery
        ) return
        focusTarget = () => target
      },
      restore(path: string, reads: FileRefreshReceipt[], ownsOperation: () => boolean): void {
        if (!ownsOperation() || !active() || query().trim() !== openingQuery || deferredQuery() !== openingQuery) return
        const nextPath = normalizeExplorerPath(path)
        const refreshed = reads.some(
          (read) =>
            read.state.status === "loaded" &&
            (openingQuery
              ? read.target.kind === "search" && read.target.query === openingQuery
              : read.target.kind === "directory" && read.target.path === parentPath(nextPath)),
        )
        if (
          !refreshed ||
          !listElement?.clientWidth ||
          !listElement.clientHeight ||
          listElement.closest('[inert], [hidden], [aria-hidden="true"]')
        )
          return
        const focused = document.activeElement
        if (
          !(focused instanceof HTMLElement) ||
          (focused !== document.body && dialogOpeningFocusTarget(focused) !== focusTarget())
        )
          return
        const row = rows().find((entry) => selectionFromRow(entry).path === nextPath)
        if (row) {
          focusTarget = () => rowElements.get(row.key) ?? null
          focusRow(row, focused)
        } else if (openingQuery && searchInput?.isConnected && !searchInput.disabled) {
          focusTarget = () => searchInput ?? null
          searchInput.focus({ preventScroll: true })
        }
      },
    }
  }

  async function transferItem(operation: "rename" | "move", item: ExplorerSelection | null): Promise<void> {
    if (!item) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const renaming = operation === "rename"
    await runMutation(operation, scope, async (ownsOperation, outcome) => {
      let receipt: FileMoveResult | undefined
      const result = await showAppDialog({
        kind: `file-${operation}`,
        title: t(`explorer.${operation}`),
        message: t(`explorer.${operation}_message`, { path: filePathLabel(item.path) }),
        input: true,
        inputLabel: t(renaming ? "explorer.new_name" : "explorer.destination_path"),
        inputValue: renaming ? item.name : item.path,
        inputRequired: true,
        inputRequiredMessage: t(renaming ? "explorer.entry_name_only" : "explorer.name_required"),
        validateInput: (value) => {
          if (renaming) return validateEntryName(value, scope)
          const error = validateTransferDestination(value, scope)
          if (error) return error
          if (!normalizeProjectFilePath(value, scope.directory)) return t("explorer.name_required")
        },
        okLabel: t(`explorer.${operation}`),
        cancel: true,
        returnFocusTarget: focus.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, operation),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          const input = value ?? ""
          const nextPath = renaming ? joinExplorerPath(parentPath(item.path), input) : input
          const destination = normalizeProjectFilePath(nextPath, scope.directory)
          if (destination === item.path) {
            if (!renaming) {
              outcome.target = parentPath(item.path)
              outcome.alreadyAtDestination = 1
            }
            return
          }
          try {
            receipt = await moveFileItem(item.path, renaming ? nextPath : destination, scope)
          } catch (error) {
            if (!ownsOperation()) return
            if (!(error instanceof FileEditorAdmissionError) || error.reason !== "cancelled") throw error
            recordOperationFailure(outcome, { phase: "member", path: item.path, error })
            return
          }
          outcome.completed.push(receipt)
        },
      })
      if (!result.confirmed || !receipt || !ownsOperation()) return
      outcome.refresh = await applyMoveResults([receipt], scope, ownsOperation)
      focus.restore(receipt.path, outcome.refresh, ownsOperation)
    }, focus.onSearchFocusReturn)
  }

  async function moveItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (items.length === 1) {
      await transferItem("move", items[0] ?? null)
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const targets = topLevelActionSelections(items)
    const result = await showAppDialog({
      kind: "file-move-many",
      title: t("explorer.move"),
      ...describeBatchTransfer("move", targets, items.length),
      input: true,
      inputLabel: t("explorer.destination_directory"),
      inputPlaceholder: "src",
      inputRequired: true,
      inputRequiredMessage: t("explorer.name_required"),
      validateInput: (value) => validateTransferDestination(value, scope),
      okLabel: t("explorer.move"),
      cancel: true,
      returnFocusTarget: focus.returnFocusTarget,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    const targetDirInput = String(result.value || "")
    if (!targetDirInput.trim()) {
      setMutationValidation("name")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput)
    await moveSelectionsToDirectory(targets, targetDir, scope, focus)
  }

  async function copySelectionsToDirectory(
    targets: ExplorerSelection[],
    targetDir: string,
    scope: ExplorerOperationScope,
    focus: ReturnType<typeof capturePathMutationFocus>,
  ): Promise<void> {
    if (!canPlaceSelectionsInDirectory(targets, targetDir)) {
      setMutationValidation("copy-target")
      return
    }
    await runMutation("copy", scope, async (ownsOperation, outcome) => {
      const copied: FileCopyResult[] = []
      outcome.completed = copied
      outcome.target = targetDir
      for (const item of targets) {
        if (!ownsOperation()) return
        const nextPath = joinExplorerPath(targetDir, item.name)
        try {
          copied.push(await copyFileItem(item.path, nextPath, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      const lastCompleted = copied.at(-1)
      if (lastCompleted) {
        outcome.refresh = await applyCopyResults(copied, scope, ownsOperation)
        focus.restore(lastCompleted.path, outcome.refresh, ownsOperation)
      }
    }, focus.onSearchFocusReturn)
  }

  async function copyItem(item: ExplorerSelection | null): Promise<void> {
    if (!item) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    await runMutation("copy", scope, async (ownsOperation, outcome) => {
      let receipt: FileCopyResult | undefined
      const result = await showAppDialog({
        kind: "file-copy",
        title: t("explorer.copy"),
        message: t("explorer.copy_message", { path: filePathLabel(item.path) }),
        input: true,
        inputLabel: t("explorer.destination_path"),
        inputValue: joinExplorerPath(parentPath(item.path), copyNameSuggestion(item.path)),
        inputRequired: true,
        inputRequiredMessage: t("explorer.name_required"),
        validateInput: (value) => {
          const error = validateTransferDestination(value, scope)
          if (error) return error
          const destination = normalizeProjectFilePath(value, scope.directory)
          if (!destination) return t("explorer.name_required")
          if (item.type === "directory" && isPathOrDescendant(destination, item.path)) return t("explorer.copy_invalid")
        },
        okLabel: t("explorer.copy"),
        cancel: true,
        returnFocusTarget: focus.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, "copy"),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          const destination = normalizeProjectFilePath(value ?? "", scope.directory)
          receipt = await copyFileItem(item.path, destination, scope)
          outcome.completed.push(receipt)
        },
      })
      if (!result.confirmed || !receipt || !ownsOperation()) return
      outcome.refresh = await applyCopyResults([receipt], scope, ownsOperation)
      focus.restore(receipt.path, outcome.refresh, ownsOperation)
    }, focus.onSearchFocusReturn)
  }

  async function copyItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (items.length === 1) {
      await copyItem(items[0] ?? null)
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const targets = topLevelActionSelections(items)
    const result = await showAppDialog({
      kind: "file-copy-many",
      title: t("explorer.copy"),
      ...describeBatchTransfer("copy", targets, items.length),
      input: true,
      inputLabel: t("explorer.destination_directory"),
      inputPlaceholder: "src",
      inputRequired: true,
      inputRequiredMessage: t("explorer.name_required"),
      validateInput: (value) => validateTransferDestination(value, scope),
      okLabel: t("explorer.copy"),
      cancel: true,
      returnFocusTarget: focus.returnFocusTarget,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    const targetDirInput = String(result.value || "")
    if (!targetDirInput.trim()) {
      setMutationValidation("name")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput)
    await copySelectionsToDirectory(targets, targetDir, scope, focus)
  }

  async function deleteItems(items: ExplorerSelection[], capturedScope?: ExplorerOperationScope): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    const scope = capturedScope ?? currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const targets = topLevelActionSelections(items)
    await runMutation("delete", scope, async (ownsOperation, outcome) => {
      const deleted: FileDeleteResult[] = []
      outcome.completed = deleted
      for (const item of targets) {
        if (!ownsOperation()) return
        try {
          deleted.push(await deleteFileItem(item.path, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      if (deleted.length > 0)
        outcome.refresh = await applyDeleteResults(
          deleted.map((result) => normalizeExplorerPath(result.path)),
          scope,
          ownsOperation,
        )
    })
  }

  async function applyDeleteResults(
    deletedPaths: string[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const parents = deletedPaths.map(parentPath)
    setExpandedPaths((prev) => {
      const next = new Set<string>()
      for (const path of prev) {
        if (!deletedPaths.some((deletedPath) => isPathOrDescendant(path, deletedPath))) next.add(path)
      }
      next.add("")
      return next
    })
    clearSelection()
    clearDirectoryCaches([...parents, ...deletedPaths], deletedPaths)
    return refreshFileViews(parents, scope)
  }

  async function confirmDeleteItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const result = await showAppDialog({
      kind: "file-delete",
      title: t("explorer.delete"),
      message:
        items.length === 1
          ? t("explorer.delete_message", { path: filePathLabel(items[0]?.path ?? "") })
          : t("explorer.delete_many_message", { count: items.length }),
      okLabel: t("explorer.confirm_delete"),
      okTone: "danger",
      cancel: true,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    await deleteItems(items, scope)
  }

  const toggleDirectory = (path: string) => {
    const normalizedPath = normalizeExplorerPath(path)
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(normalizedPath)) next.delete(normalizedPath)
      else next.add(normalizedPath)
      return next
    })
    void loadDirectory(normalizedPath)
  }

  function openUploadPicker(targetDirInput: string): void {
    const scope = currentOperationScope()
    if (!scope) {
      setUploadFeedback({ kind: "validation", reason: "directory" })
      return
    }
    if (!uploadInputRef) throw new Error("file upload input is not mounted")
    uploadInputTargetDir = normalizeExplorerPath(targetDirInput)
    uploadInputScope = scope
    uploadInputRef.value = ""
    uploadInputRef.click()
  }

  async function uploadFiles(
    targetDirInput: string,
    files: File[],
    capturedScope?: ExplorerOperationScope,
  ): Promise<void> {
    const scope = capturedScope ?? currentOperationScope()
    if (!scope) {
      setUploadFeedback({ kind: "validation", reason: "directory" })
      return
    }
    if (!ownsExplorerOperation(scope) || fileEditorReserved()) return
    const targetDir = normalizeExplorerPath(targetDirInput)
    if (files.length === 0) return
    const uploadToken = ++uploadOperationSequence
    const ownsUploadOperation = () => uploadOperation()?.token === uploadToken && ownsExplorerOperation(scope)
    setUploadOperation({ token: uploadToken, directory: scope.directory.trim() })
    setUploadFeedback(null)
    const outcome: ExplorerOutcome = {
      kind: "outcome",
      operation: "upload",
      completed: [],
      target: targetDir,
      failures: [],
      refresh: [],
    }
    try {
      const uploaded = await uploadDroppedFiles(targetDir, files, scope)
      outcome.completed = uploaded
      if (!ownsUploadOperation()) return
      setExpandedPaths((prev) => new Set([...prev, targetDir]))
      outcome.refresh = await refreshFileViews([targetDir], scope)
    } catch (error) {
      recordOperationFailure(outcome, { phase: "operation", error })
    } finally {
      if (ownsUploadOperation()) {
        setUploadFeedback(outcome)
        setUploadOperation(null)
      }
    }
  }

  async function handleUploadInputChange(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    const targetDir = uploadInputTargetDir
    const scope = uploadInputScope
    uploadInputTargetDir = ""
    uploadInputScope = null
    input.value = ""
    if (scope) await uploadFiles(targetDir, files, scope)
  }

  function renderItemContextMenu(
    item: Accessor<ExplorerSelection>,
    options: Accessor<{ isDirectory: boolean; expanded?: boolean; activate: () => void }>,
  ) {
    const targets = () => contextSelectionFor(item())
    const hasMultipleTargets = () => targets().length > 1
    const targetDetail = () => contextSelectionDetail(targets())
    return (
      <ContextMenu.Portal>
        <ContextMenu.Content class="file-explorer-context-menu">
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-open"
            label={
              options().isDirectory && options().expanded !== undefined
                ? options().expanded
                  ? t("explorer.collapse")
                  : t("explorer.expand")
                : t("explorer.open")
            }
            detail={targetDetail()}
            disabled={hasMultipleTargets() || commandBusy()}
            onSelect={() => {
              setSingleSelection(item())
              options().activate()
            }}
          />
          <Show when={!options().isDirectory && !hasMultipleTargets()}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-open-split"
              label={t("right_dock.split.open_to_side")}
              disabled={commandBusy()}
              onSelect={() => {
                setSingleSelection(item())
                openExplorerFile(item().path, { split: true })
              }}
            />
          </Show>
          <Show when={!hasMultipleTargets()}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-copy-relative-path"
              label={t("explorer.copy_relative_path")}
              disabled={pathCopyState()?.kind === "pending"}
              onSelect={() => void copyRelativePath(item())}
            />
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-copy-full-path"
              label={t("explorer.copy_full_path")}
              disabled={pathCopyState()?.kind === "pending"}
              onSelect={() => void copyFullPath(item())}
            />
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-reference-chat"
              label={t("explorer.reference_in_chat")}
              onSelect={() => {
                const formatted = formatFileContextForChat({ path: item().path })
                if (formatted) sendContextToChat(formatted)
              }}
            />
          </Show>
          <Show when={options().isDirectory && !hasMultipleTargets() && props.onOpenSearchInFolder}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-find-in-folder"
              label={t("explorer.find_in_folder")}
              onSelect={() => props.onOpenSearchInFolder?.(item().path)}
            />
          </Show>
          <Show when={!hasMultipleTargets() && props.onOpenInTerminal}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-open-terminal"
              label={t("explorer.open_in_terminal")}
              disabled={commandBusy()}
              onSelect={() => props.onOpenInTerminal?.(options().isDirectory ? item().path : parentPath(item().path))}
            />
          </Show>
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-upload"
            label={t("explorer.upload_files")}
            detail={targetDetail()}
            disabled={hasMultipleTargets() || commandBusy() || uploading()}
            onSelect={() => openUploadPicker(options().isDirectory ? item().path : parentPath(item().path))}
          />
          <Show when={options().isDirectory && !hasMultipleTargets()}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-new-file"
              label={t("explorer.new_file")}
              disabled={commandBusy()}
              onSelect={() => void createEntry("file", item().path)}
            />
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-new-folder"
              label={t("explorer.new_folder")}
              disabled={commandBusy()}
              onSelect={() => void createEntry("directory", item().path)}
            />
          </Show>
          <ContextMenu.Separator />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-rename"
            label={t("explorer.rename")}
            detail={targetDetail()}
            disabled={hasMultipleTargets() || commandBusy()}
            onSelect={() => void transferItem("rename", targets()[0] ?? null)}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-copy"
            label={t("explorer.copy")}
            detail={targetDetail()}
            disabled={commandBusy()}
            onSelect={() => void copyItems(targets())}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-move"
            label={t("explorer.move")}
            detail={targetDetail()}
            disabled={commandBusy()}
            onSelect={() => void moveItems(targets())}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-delete"
            label={t("explorer.delete")}
            detail={targetDetail()}
            tone="danger"
            disabled={commandBusy()}
            onSelect={() => void confirmDeleteItems(targets())}
          />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    )
  }

  function renderBackgroundContextMenu() {
    return (
      <ContextMenu.Portal>
        <ContextMenu.Content class="file-explorer-context-menu" data-scope="root">
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-upload"
            label={t("explorer.upload_files")}
            disabled={projectCommandsDisabled() || uploading()}
            onSelect={() => openUploadPicker("")}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-new-file"
            label={t("explorer.new_file")}
            disabled={projectCommandsDisabled()}
            onSelect={() => void createEntry("file", "")}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-new-folder"
            label={t("explorer.new_folder")}
            disabled={projectCommandsDisabled()}
            onSelect={() => void createEntry("directory", "")}
          />
          <Show when={props.onOpenInTerminal}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-open-terminal"
              label={t("explorer.open_in_terminal")}
              disabled={projectCommandsDisabled()}
              onSelect={() => props.onOpenInTerminal?.("")}
            />
          </Show>
          <ContextMenu.Separator />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-refresh"
            label={t("explorer.refresh")}
            disabled={projectCommandsDisabled()}
            onSelect={() => void refreshVisibleDirectories()}
          />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    )
  }

  const gitStatusTooltip = (status: ResolvedExplorerGitStatus) =>
    status.kind === "directory" ? t("vcs.dirty") : t(fileGitStatusLabelKey(status.status))

  const renderGitStatusBadge = (status: Accessor<ResolvedExplorerGitStatus | undefined>) => (
    <Show when={status()}>
      {(info) => (
        <Show
          when={info().kind === "file"}
          fallback={
            <span
              class="oc-file-row__git-dot"
              data-ui="file-explorer-git-dot"
              data-status={info().status}
              role="img"
              aria-label={t("vcs.dirty")}
              title={t("vcs.dirty")}
            />
          }
        >
          <span
            class="oc-file-row__git-status"
            data-ui="file-explorer-git-status"
            data-status={info().status}
            role="img"
            aria-label={t(fileGitStatusLabelKey(info().status))}
            title={t(fileGitStatusLabelKey(info().status))}
          >
            {fileGitStatusLetter(info().status)}
          </span>
        </Show>
      )}
    </Show>
  )

  const renderRow = (current: Accessor<ExplorerRow>) => {
    if (untrack(current).kind === "search") {
      const row = () => current() as Extract<ExplorerRow, { kind: "search" }>
      const item = () => selectionFromRow(row())
      const isDirectory = () => item().type === "directory"
      const gitStatus = () => lookupExplorerGitStatus(gitStatusIndex(), item().path, isDirectory(), directory())
      const hasGitStatus = createMemo(() => Boolean(gitStatus()))
      const activate = () => {
        if (!isDirectory()) {
          openExplorerFile(item().path)
          return
        }
        const scope = currentOperationScope()
        const trigger = rowElements.get(row().key)
        if (!scope?.authority || !trigger || !ownsExplorerOperation(scope)) return
        const document = trigger.ownerDocument
        const focused = document.activeElement
        const menuID = trigger.getAttribute("aria-controls")
        const menu = menuID ? document.getElementById(menuID) : null
        const origin = focused instanceof HTMLElement && menu?.contains(focused) ? focused : trigger
        requestFileExplorerFolder({ ...scope, authority: scope.authority, path: item().path, origin })
      }
      const directoryHint = () => searchDirectoryHints().get(row().entry.path)
      const directoryDetail = () => {
        const hint = directoryHint()
        return hint === undefined ? filePathLabel(dirname(item().path)) : explorerDirectoryDisplayPath(hint)
      }
      const isSearchRowSelected = () => isSelected(item())
      const isSearchRowCurrent = () => currentFilePath() === item().path
      const isSearchRowDragging = () => draggedItems().some((entry) => entry.path === item().path)
      const isSearchRowDropTarget = () => dropTargetRowPath() === item().path
      const rowDropDirectory = () => contextTargetDirectory(item())
      const label = () => isDirectory()
        ? t("explorer.folder_search_result", { path: filePathLabel(item().path) })
        : filePathLabel(item().path)
      return (
        <ContextMenu.Root>
          <ContextMenu.Trigger
            as={Button}
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="oc-file-row file-explorer-row"
            ref={(element: HTMLButtonElement) => registerRowElement(row, element)}
            onFocus={() => setFocusedRowKey(row().key)}
            onKeyDown={(event) => handleRowKeyDown(event, row())}
            data-ui="file-explorer-row"
            data-app-context-menu-trigger="true"
            data-kind={item().type}
            data-search-result=""
            data-distinct-location={directoryHint() !== undefined ? "" : undefined}
            data-active={isSearchRowSelected() ? "true" : "false"}
            data-selected={isSearchRowSelected() ? "true" : "false"}
            data-dragging={isSearchRowDragging() ? "true" : undefined}
            data-drop-target={isSearchRowDropTarget() ? dropStatus() : undefined}
            data-git-status={gitStatus()?.status}
            data-git-status-scope={gitStatus()?.kind}
            aria-current={isSearchRowCurrent() ? "true" : undefined}
            aria-label={isSearchRowSelected() ? t("explorer.selected_path_hint", { path: label() }) : label()}
            aria-keyshortcuts={`${EXPLORER_ROW_KEY_SHORTCUTS} Escape`}
            draggable={!commandBusy()}
            style={{ "--file-explorer-row-depth": String(row().depth) }}
            title={gitStatus() ? `${label()} · ${gitStatusTooltip(gitStatus()!)}` : label()}
            onContextMenu={() => prepareContextSelection(item())}
            onDragStart={(event) => beginExplorerRowDrag(event, item())}
            onDragEnd={clearExplorerDrag}
            onDragEnter={(event) => {
              event.stopPropagation()
              updateExplorerDropTarget(event, rowDropDirectory(), item().path)
            }}
            onDragOver={(event) => {
              event.stopPropagation()
              updateExplorerDropTarget(event, rowDropDirectory(), item().path)
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
              if (dropTargetRowPath() === item().path) {
                setDropTargetPath(null)
                setDropTargetRowPath(null)
              }
            }}
            onDrop={(event) => void handleExplorerDrop(event, rowDropDirectory())}
            onClick={(event) => handleRowClick(event, item(), activate)}
          >
            <FileRowContent
              name={filePathLabel(item().name)}
              icon={isDirectory() ? "folder" : fileIconName(item().name)}
              detail={directoryDetail()}
              trailing={hasGitStatus() ? renderGitStatusBadge(gitStatus) : undefined}
            />
          </ContextMenu.Trigger>
          {renderItemContextMenu(item, () => ({ isDirectory: isDirectory(), activate }))}
        </ContextMenu.Root>
      )
    }

    const row = () => current() as Extract<ExplorerRow, { kind: "node" }>
    const node = () => row().node
    const isDirectory = () => node().directoryTarget
    const item = () => selectionFromNode(node())
    const gitStatus = () => lookupExplorerGitStatus(gitStatusIndex(), item().path, isDirectory(), directory())
    const isNodeSelected = () => isSelected(item())
    const readStatus = () => {
      const current = row()
      if (current.loading) return t("common.loading")
      if (current.error) return t("common.error")
      return current.empty ? t("explorer.folder_empty") : undefined
    }
    const hasTrailing = createMemo(() => Boolean(readStatus() || gitStatus()))
    const selectedLabel = () => {
      if (!isNodeSelected()) return undefined
      const label = t("explorer.selected_path_hint", { path: filePathLabel(node().path) })
      const status = readStatus()
      return status ? `${label} · ${status}` : label
    }
    const isNodeCurrent = () => currentFilePath() === item().path
    const isNodeDragging = () => draggedItems().some((entry) => entry.path === item().path)
    const isNodeDropTarget = () => dropTargetRowPath() === item().path
    const rowDropDirectory = () => contextTargetDirectory(item())
    const activate = () => {
      if (isDirectory()) toggleDirectory(item().path)
      else openExplorerFile(item().path)
    }
    return (
      <ContextMenu.Root>
        <ContextMenu.Trigger
          as={Button}
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          class="oc-file-row file-explorer-row"
          ref={(element: HTMLButtonElement) => registerRowElement(row, element)}
          onFocus={() => setFocusedRowKey(row().key)}
          onKeyDown={(event) => handleRowKeyDown(event, row())}
          data-ui="file-explorer-row"
          data-app-context-menu-trigger="true"
          data-kind={node().type}
          data-active={isNodeSelected() ? "true" : "false"}
          data-selected={isNodeSelected() ? "true" : "false"}
          data-dragging={isNodeDragging() ? "true" : undefined}
          data-drop-target={isNodeDropTarget() ? dropStatus() : undefined}
          data-ignored={node().ignored ? "true" : "false"}
          data-git-status={gitStatus()?.status}
          data-git-status-scope={gitStatus()?.kind}
          aria-current={isNodeCurrent() ? "true" : undefined}
          aria-expanded={isDirectory() ? row().expanded : undefined}
          aria-label={selectedLabel()}
          aria-keyshortcuts={EXPLORER_ROW_KEY_SHORTCUTS}
          draggable={!commandBusy()}
          style={{ "--file-explorer-row-depth": String(row().depth) }}
          title={gitStatus() ? `${filePathLabel(node().path)} · ${gitStatusTooltip(gitStatus()!)}` : filePathLabel(node().path)}
          onContextMenu={() => prepareContextSelection(item())}
          onDragStart={(event) => beginExplorerRowDrag(event, item())}
          onDragEnd={clearExplorerDrag}
          onDragEnter={(event) => {
            event.stopPropagation()
            updateExplorerDropTarget(event, rowDropDirectory(), item().path)
          }}
          onDragOver={(event) => {
            event.stopPropagation()
            updateExplorerDropTarget(event, rowDropDirectory(), item().path)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            if (dropTargetRowPath() === item().path) {
              setDropTargetPath(null)
              setDropTargetRowPath(null)
            }
          }}
          onDrop={(event) => void handleExplorerDrop(event, rowDropDirectory())}
          onClick={(event) => handleRowClick(event, item(), activate)}
        >
          <FileRowContent
            name={filePathLabel(node().name)}
            icon={isDirectory() ? (row().expanded ? "folder-open" : "folder") : fileIconName(node().name)}
            expandable={isDirectory()}
            expanded={row().expanded}
            trailing={
              hasTrailing() ? (
                <>
                  <Show when={readStatus()}>{(status) => <span>{status()}</span>}</Show>
                  {renderGitStatusBadge(gitStatus)}
                </>
              ) : undefined
            }
          />
        </ContextMenu.Trigger>
        {renderItemContextMenu(item, () => ({ isDirectory: isDirectory(), expanded: row().expanded, activate }))}
      </ContextMenu.Root>
    )
  }
  const renderRowKey = (key: string) => <Show when={rowByKey().get(key)}>{renderRow}</Show>

  function collapseAllFolders(): void {
    setExpandedPaths(new Set<string>([""]))
  }

  const activeProjectFilePath = createMemo(() => {
    const dir = directory()
    const target = selectedFileTarget()
    if (!dir || !target || target.attachment || target.sourceAbsolutePath) return ""
    if (projectDirectoryKey(target.directory) !== projectDirectoryKey(dir)) return ""
    return normalizeExplorerPath(target.path)
  })

  async function locateActiveFile(origin: HTMLButtonElement): Promise<void> {
    const targetPath = activeProjectFilePath()
    const scope = currentOperationScope()
    if (!targetPath || !scope) return
    setQuery("")
    if (changedOnly() && !lookupExplorerGitStatus(gitStatusIndex(), targetPath, false, scope.directory)) {
      setChangedOnly(false)
    }
    const ancestors = parentDirectoryPaths(targetPath)
    for (const dirPath of ancestors) {
      const result = await loadDirectory(dirPath, { required: true, scope })
      if (!ownsExplorerOperation(scope) || result.status !== "loaded") return
    }
    const windows = isWindowsPath(scope.directory)
    const parent = parentPath(targetPath)
    const matchNode = childrenByPath()
      .get(parent)
      ?.find((node) => (windows ? node.path.toLowerCase() === targetPath.toLowerCase() : node.path === targetPath))
    batch(() => {
      setExpandedPaths((paths) => new Set([...paths, ...ancestors]))
      if (matchNode) setSingleSelection(selectionFromNode(matchNode))
    })
    if (!matchNode) return
    const row = rows().find((entry) => entry.kind === "node" && entry.node.path === matchNode.path)
    if (row) focusRow(row, origin)
  }

  function toggleChangedOnlyFilter(): void {
    const next = !changedOnly()
    setChangedOnly(next)
    if (next) {
      setQuery("")
      const scope = currentOperationScope()
      if (!scope) return
      const index = gitStatusIndex()
      const dirsToExpand = Array.from(index.directoryStatusByKey.keys()).slice(0, 40)
      if (dirsToExpand.length > 0) {
        void (async () => {
          const loadedDirs: string[] = [""]
          for (const dirKey of dirsToExpand) {
            const segments = dirKey.split("/").filter(Boolean)
            let parent = ""
            for (const seg of segments) {
              const res = await loadDirectory(parent, { required: true, scope })
              if (!ownsExplorerOperation(scope) || res.status !== "loaded") return
              const expected = joinExplorerPath(parent, seg)
              const windows = isWindowsPath(scope.directory)
              const match = childrenByPath()
                .get(parent)
                ?.find((n) => n.directoryTarget && (windows ? n.path.toLowerCase() === expected.toLowerCase() : n.path === expected))
              if (!match) break
              parent = match.path
              loadedDirs.push(parent)
            }
            if (parent) {
              await loadDirectory(parent, { required: true, scope })
              if (!ownsExplorerOperation(scope)) return
            }
          }
          setExpandedPaths((prev) => new Set([...prev, ...loadedDirs]))
        })()
      }
    }
  }

  const hasExpandedSubfolders = createMemo(() => expandedPaths().size > 1)

  return (
    <section
      ref={explorerElement}
      class="file-explorer-panel"
      aria-label={t("explorer.title")}
      data-uploading={uploading() ? "true" : "false"}
      style={explorerPanelStyle()}
      on:pointerdown={{ handleEvent: cancelFolderReveal, capture: true }}
      on:keydown={{ handleEvent: cancelFolderReveal, capture: true }}
    >
      <input
        ref={(node) => {
          uploadInputRef = node
        }}
        type="file"
        multiple
        class="file-explorer-upload-input"
        data-ui="file-explorer-upload-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => void handleUploadInputChange(event)}
      />
      <Show when={directory()}>
        <div class="file-explorer-project">
          <span class="file-explorer-project-label">{t("explorer.project_files")}</span>
          <strong class="file-explorer-project-name">{projectName()}</strong>
          <span class="file-explorer-project-directory" title={directory()}>{directory()}</span>
        </div>
      </Show>
      <SurfaceHeader
        variant="panel"
        data-ui="file-explorer-toolbar"
        actions={
          <>
            <SearchField
              inputRef={(element) => { searchInput = element }}
              inputDataUI="file-explorer-search-input"
              clearable
              class="file-explorer-search"
              value={query()}
              placeholder={t("explorer.search_placeholder")}
              ariaKeyShortcuts="Control+f Meta+f"
              disabled={!directory()}
              onValueChange={(value) => {
                pendingFocus = undefined
                setQuery(value)
              }}
              onKeyDown={handleSearchKeyDown}
              clearDataUI="file-explorer-search-clear"
            />
            <Show when={gitStatusIndex().totalChanged > 0 || changedOnly()}>
              <Button
                type="button"
                variant="outline"
                size="icon"
                tone={changedOnly() ? "accent" : "neutral"}
                data-ui="file-explorer-changed-only"
                aria-pressed={changedOnly()}
                disabled={!directory()}
                title={t("explorer.changed_only_hint", { count: gitStatusIndex().totalChanged })}
                aria-label={t("explorer.changed_only")}
                onClick={toggleChangedOnlyFilter}
              >
                <Icon name="git-compare" size="compact" />
              </Button>
            </Show>
            <Show when={activeProjectFilePath()}>
              <Button
                type="button"
                variant="outline"
                size="icon"
                tone="neutral"
                data-ui="file-explorer-locate-active"
                disabled={!directory() || commandBusy()}
                title={t("explorer.locate_active")}
                aria-label={t("explorer.locate_active")}
                onClick={(event) => void locateActiveFile(event.currentTarget)}
              >
                <Icon name="locate-current" size="compact" />
              </Button>
            </Show>
            <Show when={hasExpandedSubfolders()}>
              <Button
                type="button"
                variant="outline"
                size="icon"
                tone="neutral"
                data-ui="file-explorer-collapse-all"
                disabled={!directory()}
                title={t("explorer.collapse_all")}
                aria-label={t("explorer.collapse_all")}
                onClick={collapseAllFolders}
              >
                <Icon name="minimize" size="compact" />
              </Button>
            </Show>
            <Button
              type="button"
              variant="outline"
              size="icon"
              tone="neutral"
              data-ui="file-explorer-refresh"
              disabled={!directory()}
              aria-disabled={commandBusy() || undefined}
              aria-busy={refreshingExplorer() || undefined}
              title={t("explorer.refresh")}
              aria-label={t("explorer.refresh")}
              onClick={() => void refreshVisibleDirectories()}
            >
              <Icon name={refreshingExplorer() ? "loading" : "refresh"} size="compact" />
            </Button>
            <DropdownMenu.Root placement="bottom-end" fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                class="file-explorer-new"
                disabled={projectCommandsDisabled()}
                title={t("explorer.create_in", {
                  target: explorerDirectoryDisplayPath(contextTargetDirectory(selectedItemList()[0] ?? null)),
                })}
                aria-label={t("explorer.new_item")}
              >
                <Icon name="plus" size="compact" />
                {t("explorer.new_item")}
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content>
                  <DropdownMenu.Item as="button" type="button" disabled={commandBusy()}
                    onSelect={() => void createEntry("file")}>
                    <Icon name="file-document" size="compact" />
                    {t("explorer.new_file")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item as="button" type="button" disabled={commandBusy()}
                    onSelect={() => void createEntry("directory")}>
                    <Icon name="folder" size="compact" />
                    {t("explorer.new_folder")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </>
        }
      />
      <Show when={searchSelection()}>
        {(selection) => (
          <div class="file-explorer-search-selection">
            <span role="status">{selectionCountLabel(selection().total, selection().outside)}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              disabled={commandBusy()}
              aria-disabled={searchResults.loading || undefined}
              aria-busy={searchResults.loading || undefined}
              onClick={deselectOutsideSearchResults}
            >
              {t("explorer.deselect_outside_results")}
            </Button>
          </div>
        )}
      </Show>
      <Show when={uploading() || uploadFeedback() || mutationFeedback() || pathCopyFeedback() || visibleDirectoryFailurePaths().length > 0 || searchHasMore()}>
        <div class="file-explorer-feedback-stack">
          <Show when={uploading()}>
            <Feedback class="file-explorer-feedback" tone="info">
              {t("explorer.uploading")}
            </Feedback>
          </Show>
          <Show when={!uploading() && uploadFeedback()}>
            {(feedback) => <ExplorerActionFeedback feedback={feedback()} dataUI="file-explorer-upload-message" />}
          </Show>
          <Show when={mutationFeedback()}>
            {(feedback) => <ExplorerActionFeedback feedback={feedback()} dataUI="file-explorer-command-message" />}
          </Show>
          <Show when={pathCopyFeedback()} keyed>
            {(feedback) => (
              <Feedback
                class="file-explorer-feedback"
                tone={feedback.kind === "copied" ? "success" : "error"}
                details={feedback.kind === "failure" ? formatErrorDetails(feedback.error) || undefined : undefined}
              >
                {feedback.kind === "copied" ? t("explorer.full_path_copied") : t("cwd.copy_failed")}
              </Feedback>
            )}
          </Show>
          <For each={visibleDirectoryFailurePaths()}>
            {(path) => (
              <Show when={directoryErrors().get(path)}>
                {(failure) => (
                  <Feedback
                    class="file-explorer-feedback"
                    tone="error"
                    data-explorer-directory-error={path}
                    title={failure().reveal ? undefined : t("explorer.directory_load_failed", { path: explorerDirectoryDisplayPath(path) })}
                    details={formatErrorDetails(failure().error) || undefined}
                    actions={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        data-explorer-directory-retry={failure().reveal ? "" : undefined}
                        aria-disabled={directoryReadPending(path) || undefined}
                        aria-busy={directoryReadPending(path) || undefined}
                        onClick={(event) => retryDirectoryFailure(path, event.currentTarget)}
                      >
                        {t(directoryReadPending(path) ? "common.loading" : "common.retry")}
                      </Button>
                    }
                  >
                    {failure().reveal?.notListed
                      ? t("explorer.directory_not_listed", { path: explorerDirectoryDisplayPath(path) })
                      : fileErrorSummary(failure().error, "load", failure().reveal
                        ? t("explorer.directory_load_failed", { path: explorerDirectoryDisplayPath(path) })
                        : undefined)}
                  </Feedback>
                )}
              </Show>
            )}
          </For>
          <Show when={searchHasMore()}>
            <Feedback class="file-explorer-feedback" tone="info">
              {t("explorer.search_more", { count: new Intl.NumberFormat(localeTag()).format(SEARCH_LIMIT) })}
            </Feedback>
          </Show>
        </div>
      </Show>
      <ContextMenu.Root>
        <ContextMenu.Trigger
          as="div"
          ref={(element: HTMLDivElement) => { listElement = element }}
          class="file-explorer-list"
          data-app-context-menu-trigger="true"
          data-drop-target={dropTargetPath() === "" && dropTargetRowPath() === null ? dropStatus() : undefined}
          data-searching={deferredQuery() ? "true" : "false"}
          onDragEnter={(event) => updateExplorerDropTarget(event, "")}
          onDragOver={(event) => updateExplorerDropTarget(event, "")}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            setDropTargetPath(null)
            setDropTargetRowPath(null)
          }}
          onDrop={(event) => void handleExplorerDrop(event, "")}
        >
          <Show when={directory()} fallback={
            <p class="empty-hint file-explorer-empty" role="status">{t("explorer.choose_project")}</p>
          }>
          <Show
            when={!rootLoading() && !searchLoading()}
            fallback={<p class="empty-hint file-explorer-empty">{t("common.loading")}</p>}
          >
            <Show
              when={!rootError() && !searchError()}
              fallback={
                <Show when={searchError() ?? rootError()}>
                  {(failure) => (
                    <Feedback
                      class="file-explorer-feedback file-explorer-read-feedback"
                      tone="error"
                      data-explorer-directory-error={searchError() ? undefined : ""}
                      data-explorer-search-error={searchError() ? "" : undefined}
                      details={formatErrorDetails(failure().error) || undefined}
                      actions={
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          data-ui={searchError() ? "file-explorer-search-retry" : "file-explorer-retry"}
                          data-explorer-directory-retry={!searchError() && rootError()?.reveal ? "" : undefined}
                          aria-disabled={readRetryPending() || undefined}
                          aria-busy={readRetryPending() || undefined}
                          onClick={(event) => {
                            if (readRetryPending()) return
                            if (searchError()) retryReadFromFeedback(event.currentTarget, refetchSearch)
                            else retryDirectoryFailure("", event.currentTarget)
                          }}
                        >
                          {t(readRetryPending() ? (searchError() ? "common.retrying" : "common.loading") : "common.retry")}
                        </Button>
                      }
                    >
                      {fileErrorSummary(failure().error, searchError() ? "search" : "load")}
                    </Feedback>
                  )}
                </Show>
              }
            >
              <Show
                when={rows().length > 0}
                fallback={
                  <p class="empty-hint file-explorer-empty">
                    {deferredQuery() ? t("explorer.no_matches") : t("explorer.empty")}
                  </p>
                }
              >
                <Virtualizer
                  ref={(handle) => { virtualizer = handle }}
                  data={rowKeys()}
                  keepMounted={focusedVirtualRows()}
                  itemSize={explorerRowItemSize()}
                  bufferSize={explorerRowItemSize() * 12}
                  as={ExplorerVirtualWindow}
                  item={ExplorerVirtualItem}
                  onScroll={() => {
                    if (pendingFocus?.waitingForScroll) {
                      pendingFocus.waitingForScroll = false
                      queueMicrotask(settleRowFocus)
                    }
                  }}
                >
                  {renderRowKey}
                </Virtualizer>
              </Show>
            </Show>
          </Show>
          </Show>
        </ContextMenu.Trigger>
        {renderBackgroundContextMenu()}
      </ContextMenu.Root>
      <Show when={directory()}>
        <p class="file-explorer-keyboard-hint">
          {t(deferredQuery() ? "explorer.search_keyboard_hint" : "explorer.keyboard_hint")}
          <br />
          {t("explorer.selection_keyboard_hint")}
        </p>
      </Show>
    </section>
  )
}
