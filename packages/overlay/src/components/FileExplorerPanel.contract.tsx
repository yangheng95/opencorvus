import { type Accessor } from "solid-js"
import {
  type FileCopyResult, type FileDeleteResult, type FileMoveResult, type FileNode, type FileListingNode,
  type FileOperationScope, type FileRefreshReceipt, type FileRefreshState, type FileUploadResult,
} from "../services/file-workbench"

export const FILE_EXPLORER_ROW_HEIGHT_PX = 32
export const FILE_EXPLORER_ROW_INDENT_PX = 16
export const FILE_EXPLORER_ROW_CHEVRON_WIDTH_PX = 14
export const FILE_EXPLORER_ROW_ICON_WIDTH_PX = 16
export const FILE_EXPLORER_ROW_GAP_PX = 6
export const FILE_EXPLORER_ROW_PADDING_START_PX = 8
export const FILE_EXPLORER_ROW_PADDING_END_PX = 8
export const SEARCH_LIMIT = 80
export const INITIAL_DIRECTORY_LOAD_DELAY_MS = 250
export const ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS = 15_000
export const DIRECTORY_REFRESH_CONCURRENCY = 4
export const GIT_STATUS_REFRESH_DEBOUNCE_MS = 200
export const EXPLORER_SELECTION_MIME = "application/x-opencorvus-explorer-selection"
export const EXPLORER_ROW_KEY_SHORTCUTS = "PageUp PageDown Control+Space Shift+Space"

export type ExplorerRow =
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

export type ExplorerSearchEntry = FileNode

export type ExplorerSelection = Pick<FileNode, "path" | "name" | "type" | "entryKind" | "entryIdentity"> & {
  source: "listing" | "search"
}

export type FileMutationKind = "create-file" | "create-directory" | "rename" | "copy" | "move" | "delete" | "refresh" | ""
export type FileMutationOperation = {
  token: number
  kind: FileMutationKind
  directory: string
  onSearchFocusReturn?: (origin: HTMLElement, target: HTMLInputElement) => void
}
export type ExplorerOperationScope = FileOperationScope & { selectionEpoch: number }
export type ExplorerRefreshTarget = "project" | ReadonlySet<string>

export type ExplorerFailure = { error: unknown }
export type ExplorerDirectoryFailure = ExplorerFailure & { reveal?: { target: string; notListed?: true } }
export type ExplorerDirectoryReadState = Exclude<FileRefreshState, { status: "loaded" }> |
  { status: "loaded"; membershipChanged: boolean }
export type ExplorerFailureOperation = Exclude<FileMutationKind, ""> | "open" | "upload" | "load" | "search"
export type ExplorerValidation = "selection" | "directory" | "name" | "copy-target" | "move-target"
export type ExplorerOutcome = {
  kind: "outcome"
  operation: Exclude<FileMutationKind, ""> | "upload"
  completed: (FileNode | FileCopyResult | FileMoveResult | FileDeleteResult | FileUploadResult)[]
  target?: string
  alreadyAtDestination?: number
  failures: { phase: "member" | "operation"; path?: string; error: unknown }[]
  refresh: FileRefreshReceipt[]
  postOpen?: { path: string; status: "opened" | "stopped" } | { path: string; status: "failed"; error: unknown }
}
export type ExplorerFeedback =
  | ExplorerOutcome
  | { kind: "validation"; reason: ExplorerValidation }
  | { kind: "failure"; operation: ExplorerFailureOperation; error: unknown }


export type ExplorerDropStatus = "move" | "upload" | "invalid"

export interface FileExplorerPanelProps {
  active?: Accessor<boolean>
  folderRevealVisible?: Accessor<boolean>
  directory?: Accessor<string>
  onOpenSearchInFolder?: (folderPath: string) => void
  onOpenInTerminal?: (relativeDirectory: string) => void
}
