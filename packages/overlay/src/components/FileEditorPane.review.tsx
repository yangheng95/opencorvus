import { createSignal } from "solid-js"
import { type ApiAuthority } from "../services/api"
import { type FileContent, type FileEditorTarget } from "../services/file-workbench"

export type FileEditorFailure = { messageKey: string; cause?: unknown; observationCause?: unknown }

export function isReloadFailure(failure: FileEditorFailure | null): boolean {
  return failure?.messageKey === "file_editor.reload_failed" || failure?.messageKey === "file_editor.reload_missing"
}

export type AcceptedFileContent = { value: FileContent; target: FileEditorTarget; readerAuthority: ApiAuthority }
export type FileComparison = {
  generation: number
  target: FileEditorTarget
  authority: ApiAuthority
  controller: AbortController
  observationKey: string | null
  observedDiskRevision?: string | null
} & (
  | { status: "loading" }
  | { status: "loaded"; content: FileContent | null }
  | { status: "failed"; cause: unknown }
)

export type FileEditorTextShortcuts = {
  find: () => void
  replace: () => void
  goToLine: (event: KeyboardEvent) => boolean
}

// A publication can outlive its initiating tab. Keep its receipt with the original project.
type ImageNotice = { directory: string; authority: ApiAuthority; parent: string; paths: string[]; confirmed: boolean }
export const [imageNotices, setImageNotices] = createSignal<ImageNotice[]>([])

export interface FileEditorPaneProps {
  tabID: string
  active: () => boolean
  onTextShortcutsChange: (shortcuts: FileEditorTextShortcuts | undefined) => void
  onCloseTab?: () => Promise<boolean>
  onNavigateToLocation: (location: import("../services/lsp").EditorLocation) => void
  onOpenProblems: () => void
}
