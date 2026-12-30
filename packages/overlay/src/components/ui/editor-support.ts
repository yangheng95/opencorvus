import { type MarkdownCommand } from "../../utils/markdown-edits"
import { type TaskMarker } from "../../utils/markdown-source-map"
import { closeHoverTooltips, hasHoverTooltips, hoverTooltip, keymap } from "@codemirror/view"
import { EditorView } from "codemirror"
import { createSignal, onCleanup, type JSX } from "solid-js"
import { t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { isCodeEditorHoverEligible } from "../../utils/code-editor-hover"
import { hasBlockingModalLayer } from "../../utils/top-layer"
import { lintGutter } from "@codemirror/lint"
import {
  diagnosticScope,
  editorDiagnostics,
  fetchLspDefinition,
  fetchLspHover,
  type EditorLocation,
} from "../../services/lsp"
import { type CodeEditorSearchQuery } from "../../services/code-editor-search"
import type { CodeEditorReadingPosition } from "../../services/code-editor-reading"
import { type EditorRevealRequest } from "./editor-reveal"

import { reportError, formatErrorDetails } from "../../services/diagnostics"

const CODE_EDITOR_FONT_SIZE_KEY = "opencorvus.codeEditor.fontSize"
const CODE_EDITOR_WHITESPACE_KEY = "opencorvus.codeEditor.showWhitespace"
export const DEFAULT_CODE_EDITOR_FONT_SIZE = 13
export const MIN_CODE_EDITOR_FONT_SIZE = 10
export const MAX_CODE_EDITOR_FONT_SIZE = 22

function clampCodeEditorFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_CODE_EDITOR_FONT_SIZE
  return Math.min(MAX_CODE_EDITOR_FONT_SIZE, Math.max(MIN_CODE_EDITOR_FONT_SIZE, Math.round(size)))
}

function readStoredCodeEditorFontSize(): number {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(CODE_EDITOR_FONT_SIZE_KEY) : null
    if (!raw) return DEFAULT_CODE_EDITOR_FONT_SIZE
    return clampCodeEditorFontSize(Number(raw))
  } catch {
    return DEFAULT_CODE_EDITOR_FONT_SIZE
  }
}

function readStoredCodeEditorWhitespace(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(CODE_EDITOR_WHITESPACE_KEY) === "1"
  } catch {
    return false
  }
}

const [sharedCodeEditorFontSize, setSharedCodeEditorFontSizeSignal] = createSignal<number>(
  readStoredCodeEditorFontSize(),
)
const [sharedCodeEditorWhitespace, setSharedCodeEditorWhitespaceSignal] = createSignal<boolean>(
  readStoredCodeEditorWhitespace(),
)

export { sharedCodeEditorFontSize, sharedCodeEditorWhitespace }

export function setSharedCodeEditorFontSize(size: number): void {
  const next = clampCodeEditorFontSize(size)
  setSharedCodeEditorFontSizeSignal(next)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CODE_EDITOR_FONT_SIZE_KEY, String(next))
    }
  } catch {
    // Ignore storage errors.
  }
}

export function setSharedCodeEditorWhitespace(enabled: boolean): void {
  setSharedCodeEditorWhitespaceSignal(enabled)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CODE_EDITOR_WHITESPACE_KEY, enabled ? "1" : "0")
    }
  } catch {
    // Ignore storage errors.
  }
}

export interface CodeEditorNavigation {
  history(action: "undo" | "redo"): boolean
  applyMarkdownEdit(command: MarkdownCommand | { kind: "check"; task: TaskMarker }, expected: string): boolean
  focus(): void
  selectionKey(): string
  scroller: HTMLElement
  readScroll(): { line: number; offset: number }
  lineTop(line: number): number
  setScroll(top: number): number
  find: () => void
  replace: () => void
  closeSearch: () => void
  goToLine: () => void
  revealLine: (line: number, column?: number) => void
  handleGoToLineShortcut: (event: KeyboardEvent) => boolean
}

export interface CodeEditorSelectionInfo {
  line: number
  column: number
  startLine: number
  endLine: number
  selectedChars: number
  selectedLines: number
  selectedText: string
}

export interface CodeEditorProps extends EditorRevealRequest, Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "classList" | "onChange"> {
  value: string
  ariaLabel: string
  onValueChange: (value: string) => void
  onImagePaste?: (files: File[]) => void
  onSourceActive?: () => void
  directory?: string
  savedRevision?: unknown
  onNavigateToLocation?: (location: EditorLocation) => void
  onOpenProblems?: () => void
  onNavigationReady?: (navigation: CodeEditorNavigation | undefined) => void
  onSelectionInfoChange?: (info: CodeEditorSelectionInfo) => void
  initialSearchQuery?: CodeEditorSearchQuery
  onSearchQueryChange?: (query: CodeEditorSearchQuery) => void
  onSearchOpen?: () => void
  initialReadingPosition?: CodeEditorReadingPosition
  onRetireReadingPosition?: (position: CodeEditorReadingPosition) => void
  onGoToLineShortcut?: () => void
  onAddToChatShortcut?: () => void
  shouldFocusOnMount?: () => boolean
  readOnly?: boolean
  class?: string
}

type DocumentOwner = { view: object; document: object; directory: string; path: string }

export function createLanguageRequest() {
  let active: AbortController | undefined
  function cancel() {
    active?.abort()
    active = undefined
  }
  function begin(owner: DocumentOwner, current: () => DocumentOwner | undefined) {
    cancel()
    const controller = new AbortController()
    active = controller
    const owns = () => {
      const next = current()
      return active === controller && !controller.signal.aborted && next?.view === owner.view &&
        next.document === owner.document && next.path === owner.path && next.directory === owner.directory
    }
    return { signal: controller.signal, owns }
  }
  return { begin, cancel, pending: () => !!active }
}

export function createEditorServices(
  local: Pick<CodeEditorProps, "directory" | "path" | "onNavigateToLocation">,
  currentView: () => EditorView | undefined,
) {
  function observeHover(editor: EditorView, host: HTMLElement) {
    const doc = editor.dom.ownerDocument
    const syncHoverVisibility = () => {
      if (currentView() !== editor) return
      if (!hover.pending() && !hasHoverTooltips(editor.state)) return
      if (!editorHoverEligible(editor)) dismissHoverTooltip()
    }
    const hoverVisibilityObserver = typeof ResizeObserver === "function" ? new ResizeObserver(syncHoverVisibility) : undefined
    hoverVisibilityObserver?.observe(host)
    doc.addEventListener("focusin", syncHoverVisibility, true)
    doc.addEventListener("pointerdown", syncHoverVisibility, true)
    doc.addEventListener("keydown", syncHoverVisibility, true)
    doc.addEventListener("visibilitychange", syncHoverVisibility)
    onCleanup(() => {
      hoverVisibilityObserver?.disconnect()
      doc.removeEventListener("focusin", syncHoverVisibility, true)
      doc.removeEventListener("pointerdown", syncHoverVisibility, true)
      doc.removeEventListener("keydown", syncHoverVisibility, true)
      doc.removeEventListener("visibilitychange", syncHoverVisibility)
    })
  }

  function handleEditorZoomKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) {
      return
    }
    if (event.key === "=" || event.key === "+") {
      event.preventDefault()
      event.stopPropagation()
      setSharedCodeEditorFontSize(sharedCodeEditorFontSize() + 1)
    } else if (event.key === "-") {
      event.preventDefault()
      event.stopPropagation()
      setSharedCodeEditorFontSize(sharedCodeEditorFontSize() - 1)
    } else if (event.key === "0") {
      event.preventDefault()
      event.stopPropagation()
      setSharedCodeEditorFontSize(DEFAULT_CODE_EDITOR_FONT_SIZE)
    }
  }

  const [languageError, setLanguageError] = createSignal(false)
  const diagnostics = () => local.directory ? editorDiagnostics(diagnosticScope(local.directory), local.path) : undefined
  const documentRequest = (editor: EditorView, offset: number) => {
    const doc = editor.state.doc
    const row = doc.lineAt(offset)
    return { path: local.path, line: row.number, character: offset - row.from + 1, content: doc.toString() }
  }
  const hover = createLanguageRequest()
  const navigate = createLanguageRequest()
  const identity = (view: EditorView) => ({
    view, document: view.state.doc, directory: local.directory, path: local.path,
  })
  const currentDocument = () => {
    const view = currentView()
    return view && identity(view)
  }
  function reportLanguageFailure(operation: "definition" | "hover", error: unknown) {
    reportError({
      id: `editor-${operation}:${local.path}`, title: t("common.error"),
      message: formatErrorDetails(error),
    })
  }

  function editorHoverEligible(editor: EditorView): boolean {
    const dom = editor.dom
    const doc = dom.ownerDocument
    return isCodeEditorHoverEligible({
      connected: dom.isConnected,
      hiddenOrInertAncestor: Boolean(dom.closest('[hidden], [inert], [aria-hidden="true"], [data-open="false"]')),
      hasLayoutBox: dom.getClientRects().length > 0,
      blockingModalOpen: hasBlockingModalLayer(doc),
      documentHidden: doc.visibilityState === "hidden",
    })
  }

  function dismissHoverTooltip(): void {
    hover.cancel()
    const view = currentView()
    if (view && hasHoverTooltips(view.state)) {
      view.dispatch({ effects: closeHoverTooltips })
    }
  }
  async function goToDefinition(editor: EditorView, offset: number) {
    const directory = local.directory
    if (!directory || !editor.state.wordAt(offset)) return
    const { signal, owns } = navigate.begin(identity(editor), currentDocument)
    try {
      const { locations } = await fetchLspDefinition(directory, documentRequest(editor, offset), signal)
      if (owns() && locations[0]) local.onNavigateToLocation?.(locations[0])
    } catch (error) {
      if (owns()) reportLanguageFailure("definition", error)
    }
  }
  const editorServices = [
    lintGutter(),
    keymap.of([{ key: "F12", run(editor) {
      if (!local.directory) return false
      void goToDefinition(editor, editor.state.selection.main.head)
      return true
    } }]),
    EditorView.domEventHandlers({
      mousedown(event, editor) {
        if (!(event.ctrlKey || event.metaKey) || event.button !== 0 || !local.directory) return false
        const offset = editor.posAtCoords({ x: event.clientX, y: event.clientY })
        if (offset === null || !editor.state.wordAt(offset)) return false
        event.preventDefault()
        void goToDefinition(editor, offset)
        return true
      },
    }),
    hoverTooltip(async (editor, offset) => {
      const directory = local.directory
      const word = editor.state.wordAt(offset)
      if (!directory || !word || !editorHoverEligible(editor)) return null
      const { signal, owns } = hover.begin(identity(editor), currentDocument)
      try {
        const result = await fetchLspHover(directory, documentRequest(editor, offset), signal)
        if (!owns() || !editorHoverEligible(editor) || !result.found || !result.contents) {
          return null
        }
        const contents = result.contents
        return {
          pos: word.from, end: word.to, above: true,
          create() {
            const dom = document.createElement("div")
            dom.className = "editor-type-tooltip"
            dom.textContent = contents
            return { dom }
          },
        }
      } catch (error) {
        if (owns() && editorHoverEligible(editor)) reportLanguageFailure("hover", error)
        return null
      }
    }),
  ]

  function retireRequests() {
    hover.cancel()
    navigate.cancel()
  }

  function cancelLanguageRequests() {
    navigate.cancel()
    dismissHoverTooltip()
  }

  return {
    editorServices, diagnostics, languageError, setLanguageError, observeHover,
    handleEditorZoomKeyDown, cancelLanguageRequests, dismissHoverTooltip, retireRequests,
  }
}
