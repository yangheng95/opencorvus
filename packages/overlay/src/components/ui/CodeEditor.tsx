import { markdownEdit, type MarkdownCommand } from "../../utils/markdown-edits"
import { taskChange, type TaskMarker } from "../../utils/markdown-source-map"
import { indentUnit } from "@codemirror/language"
import { Compartment, EditorSelection, EditorState } from "@codemirror/state"
import { diff } from "@codemirror/merge"
import { isolateHistory, redo, undo } from "@codemirror/commands"
import { gotoLine, openSearchPanel, searchKeymap, SearchQuery, setSearchQuery } from "@codemirror/search"
import { highlightTrailingWhitespace, highlightWhitespace, hoverTooltip, keymap, runScopeHandlers } from "@codemirror/view"
import type { SourceFileRange } from "@opencorvus-ai/sdk"
import { basicSetup, EditorView } from "codemirror"
import { createEffect, createSignal, on, onCleanup, onMount, Show, splitProps, type JSX } from "solid-js"
import { localeTag, t } from "../../utils/i18n"
import { Icon } from "./Icon"
import { lintGutter, setDiagnostics } from "@codemirror/lint"
import { claimEditorDiagnostics, diagnosticScope, editorDiagnostics, fetchLspDefinition, fetchLspDiagnostics, fetchLspHover, type EditorLocation } from "../../services/lsp"
import { lineColToOffset } from "../../utils/lsp-diagnostics"
import { problemCountLabel } from "../../utils/problem-label"
import {
  codeEditorIndentString,
  cycleCodeEditorIndent,
  detectCodeEditorIndent,
  type CodeEditorIndentConfig,
} from "../../utils/code-editor-indent"
import { codeEditorSearchMemory, type CodeEditorSearchQuery } from "../../services/code-editor-search"
import type { CodeEditorReadingPosition } from "../../services/code-editor-reading"
import { Button } from "./Button"
import { editorLanguage } from "./code-editor-language"
import { createCodeEditorLocale } from "./code-editor-locale"
import { codeEditorContent } from "./code-editor-content"
import { createCodeEditorSearchFeedback } from "./code-editor-search-feedback"
import { CodeEditorWrappingButton, createCodeEditorWrapping } from "./CodeEditorWrapping"
import {
  codeEditorLineEndings,
  codeEditorLineEndingEffects,
  codeEditorLineEndingExtensions,
  codeEditorValue,
  convertCodeEditorLineEndingEffects,
} from "./code-editor-line-endings"
import { createAnimationFrameScheduler, hasRunningLayoutAnimation } from "../../utils/animation-frame"
import {
  overlayCodeEditorExtensions,
  resolveRevealTarget,
  revealHighlightLines,
  revealLinesEffect,
} from "./code-editor-theme"

const goToLineBindings = searchKeymap.filter((binding) => binding.run === gotoLine)
const filePaneLineScope = "file-pane-line-navigation"
const CODE_EDITOR_FONT_SIZE_KEY = "opencorvus.codeEditor.fontSize"
const CODE_EDITOR_WHITESPACE_KEY = "opencorvus.codeEditor.showWhitespace"
const DEFAULT_CODE_EDITOR_FONT_SIZE = 13
const MIN_CODE_EDITOR_FONT_SIZE = 10
const MAX_CODE_EDITOR_FONT_SIZE = 22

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

function setSharedCodeEditorFontSize(size: number): void {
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

function setSharedCodeEditorWhitespace(enabled: boolean): void {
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

export interface CodeEditorProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "classList" | "onChange"> {
  value: string
  path: string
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
  initialReadingPosition?: CodeEditorReadingPosition
  onRetireReadingPosition?: (position: CodeEditorReadingPosition) => void
  onGoToLineShortcut?: () => void
  shouldFocusOnMount?: () => boolean
  lineRange?: SourceFileRange
  revealRevision?: number
  revealFocusOrigin?: Element | null
  readOnly?: boolean
  class?: string
}

export function CodeEditor(props: CodeEditorProps): JSX.Element {
  const [local, rest] = splitProps(props, [
    "value",
    "path",
    "ariaLabel",
    "onValueChange",
    "onImagePaste",
    "onSourceActive",
    "directory",
    "savedRevision",
    "onNavigateToLocation",
    "onOpenProblems",
    "onNavigationReady",
    "onSelectionInfoChange",
    "initialSearchQuery",
    "onSearchQueryChange",
    "initialReadingPosition",
    "onRetireReadingPosition",
    "onGoToLineShortcut",
    "shouldFocusOnMount",
    "lineRange",
    "revealRevision",
    "revealFocusOrigin",
    "readOnly",
    "class",
  ])
  let host: HTMLDivElement | undefined
  let view: EditorView | undefined
  const initialReadingPosition = local.initialReadingPosition
  const wrapping = createCodeEditorWrapping(() => view ? [view] : [], initialReadingPosition?.lineWrapping)
  let applyingExternalValue = false
  let revealedIdentity = ""
  let revealObserver: ResizeObserver | undefined
  const localeExtension = createCodeEditorLocale(() => view ? [view] : [])
  const languageCompartment = new Compartment()
  const readOnlyCompartment = new Compartment()
  const whitespaceCompartment = new Compartment()
  const fontSizeCompartment = new Compartment()
  const indentCompartment = new Compartment()
  const whitespaceExtensions = (show: boolean) =>
    show ? [highlightWhitespace(), highlightTrailingWhitespace()] : []
  const fontSizeExtensions = (size: number) =>
    size === DEFAULT_CODE_EDITOR_FONT_SIZE
      ? []
      : EditorView.theme({
          "&": { fontSize: `calc(${size}px * var(--ui-scale, 1))` },
        })
  const indentExtensions = (config: CodeEditorIndentConfig) => [
    EditorState.tabSize.of(config.size),
    indentUnit.of(codeEditorIndentString(config)),
  ]
  const readOnlyExtensions = (readOnly: boolean) => codeEditorContent({ readOnly, ariaLabel: local.ariaLabel })
  const [indentConfig, setIndentConfig] = createSignal<CodeEditorIndentConfig>(detectCodeEditorIndent(local.value))
  const [languageName, setLanguageName] = createSignal("")
  const searchFeedback = createCodeEditorSearchFeedback()
  const [languageStatus, setLanguageStatus] = createSignal<"loading" | "ready" | "failed">("ready")
  const [languageRetry, setLanguageRetry] = createSignal(0)
  const [cursorInfo, setCursorInfo] = createSignal<CodeEditorSelectionInfo>({
    line: 1,
    column: 1,
    startLine: 1,
    endLine: 1,
    selectedChars: 0,
    selectedLines: 0,
    selectedText: "",
  })
  const [lineEndingLabel, setLineEndingLabel] = createSignal<"LF" | "CRLF" | "CR">("LF")

  const syncSelectionAndLineEndings = (state: EditorView["state"]) => {
    const main = state.selection.main
    const headLine = state.doc.lineAt(main.head)
    const fromLine = state.doc.lineAt(main.from)
    const toLine = state.doc.lineAt(main.to)
    const selectedChars = main.to - main.from
    const selectedLines = selectedChars > 0 ? toLine.number - fromLine.number + 1 : 0
    const selectedText = selectedChars > 0 ? state.doc.sliceString(main.from, Math.min(main.to, main.from + 16_000)) : ""
    const info: CodeEditorSelectionInfo = {
      line: headLine.number,
      column: main.head - headLine.from + 1,
      startLine: fromLine.number,
      endLine: toLine.number,
      selectedChars,
      selectedLines,
      selectedText,
    }
    setCursorInfo(info)
    local.onSelectionInfoChange?.(info)
    const preferred = state.field(codeEditorLineEndings).preferred
    setLineEndingLabel(preferred === "\r\n" ? "CRLF" : preferred === "\r" ? "CR" : "LF")
  }

  const revealIdentity = () => {
    const range = local.lineRange
    return [local.path, range?.startLine ?? "", range?.endLine ?? "", range?.startColumn ?? "", local.revealRevision ?? 0].join("\0")
  }

  const focusForReveal = (editor: EditorView) => {
    const active = document.activeElement
    if (active === local.revealFocusOrigin || active === document.body || active === editor.contentDOM) editor.focus()
  }

  /**
   * Reveal an explicitly opened file, locating and banding any cited range.
   *
   * A citation names a location, not a selection. Selecting
   * `startLine`..`endLine` turned the common whole-file citation (a plain
   * `read` cites lines 1..N) into "select the entire document", which is
   * indistinguishable from no jump at all, so the cursor lands on the start
   * line (and supplied column) and the range is banded instead.
   *
   * The file pane mounts this editor after content loading completes. An old
   * citation may exceed a file's current length; its clamped location still
   * completes this navigation, allowing subsequent input to keep its cursor.
   */
  const revealLineRange = () => {
    const editor = view
    if (!editor) return
    const identity = revealIdentity()
    if (identity === revealedIdentity) return
    const range = local.lineRange
    const target = resolveRevealTarget(editor.state.doc.lines, range)
    // Explicit file opens share the same layout and keyboard handoff whether
    // or not they carry a citation. Unranged artifact mounts have no reveal revision.
    // Retained views keep the request unsettled until their Dock is visible.
    if (
      (range || local.revealRevision !== undefined) &&
      (!host?.clientWidth || !host.clientHeight || host.closest("[inert], [hidden]"))
    ) return
    if (!range || !target) {
      editor.dispatch({ effects: revealLinesEffect(null) })
      if (local.revealRevision !== undefined) focusForReveal(editor)
      revealedIdentity = range ? "" : identity
      return
    }
    const line = editor.state.doc.line(target.anchorLine)
    let column = Math.min((range.startColumn ?? 1) - 1, line.length)
    const unit = line.text.charCodeAt(column)
    const previous = line.text.charCodeAt(column - 1)
    if (unit >= 0xdc00 && unit <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) column--
    const anchor = line.from + column
    editor.dispatch({
      selection: EditorSelection.cursor(anchor),
      effects: [
        revealLinesEffect(revealHighlightLines(editor.state.doc.lines, target)),
        EditorView.scrollIntoView(anchor, { y: "center" }),
      ],
    })
    // A view mounted in this same frame has not been measured yet, so the
    // scroll effect would otherwise resolve against a zero-height scroller.
    editor.requestMeasure()
    focusForReveal(editor)
    revealedIdentity = identity
  }

  const revealAfterMeasure = createAnimationFrameScheduler(revealLineRange)
  const revealOnLayout = createAnimationFrameScheduler(() => {
    const editor = view
    if (!editor) return
    if (!local.lineRange && local.revealRevision === undefined) {
      revealLineRange()
      return
    }
    if (revealIdentity() === revealedIdentity) return
    editor.requestMeasure({
      key: revealLineRange,
      read: () => {
        if (!host?.clientWidth || !host.clientHeight || host.closest("[inert], [hidden]")) {
          return { visible: false, moving: false }
        }
        if (hasRunningLayoutAnimation(host)) return { visible: true, moving: true }
        return { visible: true, moving: false }
      },
      write: ({ visible, moving }) => {
        if (view !== editor || !visible) return
        // CodeMirror is still updating in this callback. Dispatch the reveal
        // in the next frame, after measured wrapping and Dock motion settle.
        if (moving) revealOnLayout.schedule()
        else revealAfterMeasure.schedule()
      },
    })
  })

  onMount(() => {
    if (!host) return
    const onGoToLineShortcut = local.onGoToLineShortcut
    const initialSearchQuery = local.initialSearchQuery
    const onSearchQueryChange = local.onSearchQueryChange
    view = new EditorView({
      doc: local.value,
      selection: initialReadingPosition?.selection,
      scrollTo: initialReadingPosition?.scroll,
      parent: host,
      extensions: [
        ...(local.directory ? editorServices : []),
        EditorView.domEventHandlers({
          focus() { local.onSourceActive?.() },
          pointerdown() { local.onSourceActive?.() },
          paste(event, editor) {
            if (!local.onImagePaste || local.readOnly || editor.state.readOnly || editor.composing) return false
            const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith("image/"))
            if (!images.length) return false
            event.preventDefault()
            local.onImagePaste(images)
            return true
          },
        }),
        basicSetup,
        onGoToLineShortcut ? keymap.of(goToLineBindings.map((binding) => ({
          ...binding,
          scope: filePaneLineScope,
          run: () => {
            onGoToLineShortcut()
            return true
          },
        }))) : [],
        searchFeedback.extensions,
        onSearchQueryChange ? codeEditorSearchMemory(onSearchQueryChange) : [],
        codeEditorLineEndingExtensions(local.value),
        ...overlayCodeEditorExtensions(),
        localeExtension(),
        languageCompartment.of([]),
        wrapping.extension,
        whitespaceCompartment.of(whitespaceExtensions(sharedCodeEditorWhitespace())),
        fontSizeCompartment.of(fontSizeExtensions(sharedCodeEditorFontSize())),
        indentCompartment.of(indentExtensions(indentConfig())),
        readOnlyCompartment.of(readOnlyExtensions(!!local.readOnly)),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged || update.startState.field(codeEditorLineEndings) !== update.state.field(codeEditorLineEndings)) {
            syncSelectionAndLineEndings(update.state)
          }
          if (applyingExternalValue) return
          if (!update.docChanged && update.startState.field(codeEditorLineEndings) === update.state.field(codeEditorLineEndings)) return
          local.onValueChange(codeEditorValue(update.state))
        }),
      ],
    })
    syncSelectionAndLineEndings(view.state)
    if (initialSearchQuery) view.dispatch({ effects: setSearchQuery.of(new SearchQuery(initialSearchQuery)) })
    const editor = view
    const revealPanelFocus = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (target.closest(".cm-panels")?.closest(".cm-editor") !== editor.dom) return
      target.scrollIntoView({ block: "nearest", inline: "nearest" })
    }
    editor.dom.addEventListener("focusin", revealPanelFocus)
    onCleanup(() => editor.dom.removeEventListener("focusin", revealPanelFocus))
    local.onNavigationReady?.({
      history: action => view === editor && !local.readOnly && !editor.composing &&
        (action === "undo" ? undo(editor) : redo(editor)),
      focus: () => editor.focus(),
      selectionKey: () => JSON.stringify(editor.state.selection.toJSON()),
      scroller: editor.scrollDOM,
      readScroll() {
        const offset = editor.scrollDOM.scrollTop
        const block = editor.lineBlockAtHeight(Math.max(0, offset - editor.documentPadding.top))
        return { line: editor.state.doc.lineAt(block.from).number, offset }
      },
      lineTop(line) {
        const pos = editor.state.doc.line(Math.max(1, Math.min(line, editor.state.doc.lines))).from
        return editor.lineBlockAt(pos).top + editor.documentPadding.top
      },
      setScroll(top) {
        editor.scrollDOM.scrollTop = top
        return editor.scrollDOM.scrollTop
      },
      applyMarkdownEdit(command, expected) {
        const { state } = editor
        if (view !== editor || editor.composing || editor.compositionStarted || state.readOnly || local.readOnly ||
          codeEditorValue(state) !== expected) return false
        if (command.kind === "check") {
          const change = taskChange(state.doc.toString(), command.task)
          editor.dispatch({ changes: change, userEvent: "input.markdown" })
          return true
        }
        // Translate only at the edit boundary. Existing mixed line endings travel with
        // the selected text, including after a multi-line list replacement and undo.
        const breaks = state.field(codeEditorLineEndings).entries
        const extra = [0]
        for (const entry of breaks) extra.push(extra.at(-1)! + entry.separator.length - 1)
        const raw = (pos: number) => pos + extra[state.doc.lineAt(pos).number - 1]
        const normalized = (s: string) => s.replace(/\r\n?/g, "\n")
        const edits: ReturnType<typeof markdownEdit>[] = []
        const changes = state.changeByRange(range => {
          const edit = markdownEdit(expected, raw(range.from), raw(range.to), command, t("markdown.placeholder"))
          edits.push(edit)
          const from = normalized(expected.slice(0, edit.from)).length
          const to = from + normalized(expected.slice(edit.from, edit.to)).length
          const pos = (n: number) => from + normalized(edit.insert.slice(0, n - edit.from)).length
          return {
            changes: { from, to, insert: normalized(edit.insert) },
            range: EditorSelection.range(pos(edit.anchor), pos(edit.head)),
          }
        })
        let next = expected, limit = expected.length
        for (const edit of edits.reverse()) {
          if (edit.to > limit) return false
          next = next.slice(0, edit.from) + edit.insert + next.slice(edit.to)
          limit = edit.from
        }
        editor.dispatch({ ...changes, effects: codeEditorLineEndingEffects(next), scrollIntoView: true, userEvent: "input.markdown" })
        local.onSourceActive?.()
        editor.focus()
        return true
      },
      find: () => {
        if (view === editor) openSearchPanel(editor)
      },
      replace: () => {
        if (view !== editor) return
        openSearchPanel(editor)
        queueMicrotask(() => {
          if (view !== editor) return
          const replaceInput = editor.dom.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')
          if (replaceInput && !replaceInput.disabled) {
            replaceInput.focus()
            replaceInput.select()
          }
        })
      },
      goToLine: () => {
        if (view === editor) gotoLine(editor)
      },
      revealLine: (lineNumber: number, columnNumber?: number) => {
        if (view !== editor) return
        const clampedLine = Math.max(1, Math.min(editor.state.doc.lines, Math.trunc(lineNumber)))
        const lineInfo = editor.state.doc.line(clampedLine)
        const offset = columnNumber && columnNumber > 1 ? Math.min(columnNumber - 1, lineInfo.length) : 0
        const pos = lineInfo.from + offset
        editor.dispatch({
          selection: EditorSelection.cursor(pos),
          effects: [
            EditorView.scrollIntoView(pos, { y: "center" }),
            revealLinesEffect({ fromLine: clampedLine, toLine: clampedLine }),
          ],
        })
        editor.focus()
      },
      handleGoToLineShortcut: (event) => view === editor && runScopeHandlers(editor, event, filePaneLineScope),
    })
    if (host.isConnected && !host.closest("[inert], [hidden]") && local.shouldFocusOnMount?.()) editor.focus()
    revealObserver = new ResizeObserver(revealOnLayout.schedule)
    revealObserver.observe(host)
    revealOnLayout.schedule()
  })

  createEffect(() => {
    const readOnly = !!local.readOnly
    view?.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtensions(readOnly)) })
  })

  createEffect(() => {
    const show = sharedCodeEditorWhitespace()
    view?.dispatch({ effects: whitespaceCompartment.reconfigure(whitespaceExtensions(show)) })
  })

  createEffect(() => {
    const size = sharedCodeEditorFontSize()
    view?.dispatch({ effects: fontSizeCompartment.reconfigure(fontSizeExtensions(size)) })
  })

  createEffect(
    on(
      () => local.path,
      () => {
        setIndentConfig(detectCodeEditorIndent(local.value))
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    const config = indentConfig()
    view?.dispatch({ effects: indentCompartment.reconfigure(indentExtensions(config)) })
  })

  function cycleIndent(): void {
    if (local.readOnly) return
    setIndentConfig((current) => cycleCodeEditorIndent(current))
    view?.focus()
  }

  function indentLabel(config: CodeEditorIndentConfig): string {
    return config.kind === "tabs"
      ? t("code_editor.indent_tabs", { size: config.size })
      : t("code_editor.indent_spaces", { size: config.size })
  }

  function handleEditorZoomKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) {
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

  function toggleLineEnding(): void {
    const editor = view
    if (!editor || local.readOnly) return
    const nextSep = lineEndingLabel() === "CRLF" ? "\n" : "\r\n"
    editor.dispatch({
      effects: convertCodeEditorLineEndingEffects(editor.state, nextSep),
    })
    editor.focus()
  }

  createEffect(() => {
    const path = local.path
    void languageRetry()
    const editor = view
    if (!editor) return
    let disposed = false
    onCleanup(() => {
      disposed = true
    })
    const language = editorLanguage(path)
    setLanguageName(language?.name ?? "")
    setLanguageStatus(language ? "loading" : "ready")
    editor.dispatch({ effects: languageCompartment.reconfigure([]) })
    if (!language) return
    void language.load().then(
      (support) => {
        if (disposed || view !== editor) return
        editor.dispatch({ effects: languageCompartment.reconfigure(support) })
        setLanguageStatus("ready")
      },
      () => {
        if (disposed || view !== editor) return
        setLanguageStatus("failed")
      },
    )
  })

  createEffect(() => {
    const next = local.value
    const editor = view
    if (!editor) return
    if (codeEditorValue(editor.state) === next) return
    const nextText = editor.state.toText(next)
    applyingExternalValue = true
    editor.dispatch({
      // Preserve native positions in unchanged text, including between edits.
      changes: diff(editor.state.doc.toString(), nextText.toString()).map((change) => ({
        from: change.fromA,
        to: change.toA,
        insert: nextText.slice(change.fromB, change.toB),
      })),
      effects: codeEditorLineEndingEffects(next),
      annotations: isolateHistory.of("full"),
    })
    applyingExternalValue = false
  })

  const [languageError, setLanguageError] = createSignal(false)
  const diagnostics = () => local.directory ? editorDiagnostics(diagnosticScope(local.directory), local.path) : undefined
  const documentRequest = (editor: EditorView, offset: number) => {
    const doc = editor.state.doc
    const row = doc.lineAt(offset)
    return { path: local.path, line: row.number, character: offset - row.from + 1, content: doc.toString() }
  }
  let hover: AbortController | undefined
  let navigate: AbortController | undefined
  async function goToDefinition(editor: EditorView, offset: number) {
    const directory = local.directory
    if (!directory || !editor.state.wordAt(offset)) return
    navigate?.abort()
    navigate = new AbortController()
    const { signal } = navigate
    const doc = editor.state.doc
    try {
      const { locations } = await fetchLspDefinition(directory, documentRequest(editor, offset), signal)
      if (!signal.aborted && locations[0] && editor.state.doc === doc) local.onNavigateToLocation?.(locations[0])
    } catch {
      if (!signal.aborted) setLanguageError(true)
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
      if (!directory || !word) return null
      hover?.abort()
      hover = new AbortController()
      const { signal } = hover
      const doc = editor.state.doc
      try {
        const result = await fetchLspHover(directory, documentRequest(editor, offset), signal)
        if (signal.aborted || editor.state.doc !== doc || !result.found || !result.contents) return null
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
      } catch {
        if (!signal.aborted) setLanguageError(true)
        return null
      }
    }),
  ]

  createEffect(() => {
    const directory = local.directory
    const path = local.path
    const editor = view
    if (!directory || !editor) return
    const scope = diagnosticScope(directory)
    const slot = claimEditorDiagnostics(scope, path)
    onCleanup(() => {
      hover?.abort()
      navigate?.abort()
      slot.release()
    })
    let saved: CodeEditorProps["savedRevision"]
    let initial = true
    createEffect(() => {
      const content = local.value
      const immediate = initial || saved !== local.savedRevision
      initial = false
      saved = local.savedRevision
      const controller = new AbortController()
      const timer = setTimeout(async () => {
        try {
          const result = await fetchLspDiagnostics(directory, { path, content }, controller.signal)
          if (controller.signal.aborted) return
          setLanguageError(false)
          slot.publish(result.diagnostics)
        } catch {
          if (controller.signal.aborted) return
          setLanguageError(true)
          slot.publish([])
        }
      }, immediate ? 0 : 450)
      onCleanup(() => {
        clearTimeout(timer)
        controller.abort()
      })
    })
    createEffect(() => {
      const items = editorDiagnostics(scope, path)?.diagnostics ?? []
      const doc = editor.state.doc
      editor.dispatch(setDiagnostics(editor.state, items.map(item => {
        const from = lineColToOffset(doc, item.line, item.character)
        const to = Math.max(from, lineColToOffset(doc, item.endLine, item.endCharacter))
        return { from, to, severity: item.severity, message: item.message,
          source: [item.source, item.code].filter(value => value !== undefined).join(" ") }
      })))
    })
  })

  // Apply navigation against the synchronized value. A completed reveal keeps
  // its identity through later draft edits, so typing owns the cursor again.
  createEffect(() => {
    void local.path
    void local.value
    void local.lineRange?.startLine
    void local.lineRange?.endLine
    void local.lineRange?.startColumn
    void local.revealRevision
    revealOnLayout.schedule()
  })

  onCleanup(() => {
    if (view) local.onRetireReadingPosition?.({
      selection: view.state.selection,
      scroll: view.scrollSnapshot(),
      lineWrapping: wrapping.enabled(),
    })
    local.onNavigationReady?.(undefined)
    revealOnLayout.cancel()
    revealAfterMeasure.cancel()
    revealObserver?.disconnect()
    view?.destroy()
    view = undefined
  })

  return (
    <div
      {...rest}
      class={local.class ? `file-editor-code ${local.class}` : "file-editor-code"}
      onKeyDown={(event) => {
        handleEditorZoomKeyDown(event)
        if (typeof rest.onKeyDown === "function") rest.onKeyDown(event)
      }}
    >
      <div
        class="file-editor-view"
        ref={(node) => {
          host = node
        }}
      />
      <div class="file-editor-language">
        <Show when={local.directory}>
          <button type="button" class="file-editor-status-item editor-problem-count"
            data-ui="code-editor-problems-badge" onClick={() => local.onOpenProblems?.()}
            title={languageError() ? t("problems.failed") : t("problems.title")}
            aria-label={problemCountLabel(diagnostics()?.errors ?? 0, diagnostics()?.warnings ?? 0)}>
            <Icon name="status-failed" size="compact" />
            {(diagnostics()?.errors ?? 0).toLocaleString(localeTag())}
            <Icon name="error-reason" size="compact" />
            {(diagnostics()?.warnings ?? 0).toLocaleString(localeTag())}
            <Show when={languageError()}>!</Show>
          </button>
        </Show>
        <button
          type="button"
          class="file-editor-status-item file-editor-status-cursor"
          data-ui="code-editor-cursor"
          title={`${t("code_editor.go_to_line")} (Ctrl/Cmd+Alt+G)`}
          onClick={() => {
            if (view) gotoLine(view)
          }}
        >
          {t("code_editor.cursor_position", { line: cursorInfo().line, column: cursorInfo().column })}
          <Show when={cursorInfo().selectedChars > 0}>
            <span class="file-editor-status-selection">
              {" · "}
              {cursorInfo().selectedLines > 1
                ? t("code_editor.selection_lines", {
                    lines: cursorInfo().selectedLines,
                    chars: cursorInfo().selectedChars,
                  })
                : t("code_editor.selection_chars", { chars: cursorInfo().selectedChars })}
            </span>
          </Show>
        </button>
        <button
          type="button"
          class="file-editor-status-item file-editor-status-eol"
          data-ui="code-editor-eol"
          disabled={Boolean(local.readOnly)}
          title={
            local.readOnly
              ? lineEndingLabel()
              : t("code_editor.switch_eol_hint", {
                  current: lineEndingLabel(),
                  next: lineEndingLabel() === "CRLF" ? "LF" : "CRLF",
                })
          }
          onClick={toggleLineEnding}
        >
          {lineEndingLabel()}
        </button>
        <button
          type="button"
          class="file-editor-status-item file-editor-status-indent"
          data-ui="code-editor-indent"
          disabled={Boolean(local.readOnly)}
          title={
            local.readOnly
              ? indentLabel(indentConfig())
              : t("code_editor.switch_indent_hint", {
                  current: indentLabel(indentConfig()),
                  next: indentLabel(cycleCodeEditorIndent(indentConfig())),
                })
          }
          onClick={cycleIndent}
        >
          {indentLabel(indentConfig())}
        </button>
        <CodeEditorWrappingButton wrapping={wrapping} />
        <button
          type="button"
          class="file-editor-status-item file-editor-status-toggle"
          data-ui="code-editor-whitespace"
          aria-pressed={sharedCodeEditorWhitespace()}
          title={t("code_editor.toggle_whitespace")}
          aria-label={t("code_editor.toggle_whitespace")}
          onClick={() => setSharedCodeEditorWhitespace(!sharedCodeEditorWhitespace())}
        >
          ¶
        </button>
        <div class="file-editor-font-controls" data-ui="code-editor-font-controls">
          <button
            type="button"
            class="file-editor-status-item file-editor-status-toggle"
            data-ui="code-editor-font-decrease"
            disabled={sharedCodeEditorFontSize() <= MIN_CODE_EDITOR_FONT_SIZE}
            title={t("code_editor.font_decrease")}
            aria-label={t("code_editor.font_decrease")}
            onClick={() => setSharedCodeEditorFontSize(sharedCodeEditorFontSize() - 1)}
          >
            A-
          </button>
          <Show when={sharedCodeEditorFontSize() !== DEFAULT_CODE_EDITOR_FONT_SIZE}>
            <button
              type="button"
              class="file-editor-status-item file-editor-status-toggle"
              data-ui="code-editor-font-reset"
              title={t("code_editor.font_reset", { size: DEFAULT_CODE_EDITOR_FONT_SIZE })}
              aria-label={t("code_editor.font_reset", { size: DEFAULT_CODE_EDITOR_FONT_SIZE })}
              onClick={() => setSharedCodeEditorFontSize(DEFAULT_CODE_EDITOR_FONT_SIZE)}
            >
              {`${sharedCodeEditorFontSize()}px`}
            </button>
          </Show>
          <button
            type="button"
            class="file-editor-status-item file-editor-status-toggle"
            data-ui="code-editor-font-increase"
            disabled={sharedCodeEditorFontSize() >= MAX_CODE_EDITOR_FONT_SIZE}
            title={t("code_editor.font_increase")}
            aria-label={t("code_editor.font_increase")}
            onClick={() => setSharedCodeEditorFontSize(sharedCodeEditorFontSize() + 1)}
          >
            A+
          </button>
        </div>
        <Show when={searchFeedback.replacementAnnouncement()}>
          {(announcement) => <span class="file-editor-search-feedback" aria-hidden="true">{announcement()}</span>}
        </Show>
        <Show when={searchFeedback.message()}>
          {(message) => <span class="file-editor-search-feedback" role="status" aria-live="polite">{t(message())}</span>}
        </Show>
        <span class="file-editor-language-name" role="status" aria-live="polite">
          {languageStatus() === "failed"
            ? t("file_editor.highlight_failed", { language: languageName() })
            : languageStatus() === "loading"
              ? t("file_editor.highlight_loading", { language: languageName() })
              : languageName() || t("file_editor.plain_text")}
        </span>
        <Show when={languageStatus() === "failed"}>
          <Button variant="outline" tone="neutral" size="sm" onClick={() => setLanguageRetry((value) => value + 1)}>
            {t("common.retry")}
          </Button>
        </Show>
      </div>
    </div>
  )
}
