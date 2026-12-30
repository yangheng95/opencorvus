import { markdownEdit } from "../../utils/markdown-edits"
import { taskChange } from "../../utils/markdown-source-map"
import { indentUnit } from "@codemirror/language"
import { Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state"
import { diff } from "@codemirror/merge"
import { isolateHistory, redo, undo } from "@codemirror/commands"
import { closeSearchPanel, gotoLine, openSearchPanel, searchKeymap, searchPanelOpen, SearchQuery, setSearchQuery } from "@codemirror/search"
import { highlightTrailingWhitespace, highlightWhitespace, keymap, runScopeHandlers } from "@codemirror/view"
import { basicSetup, EditorView } from "codemirror"
import { createEffect, createSignal, on, onCleanup, onMount, splitProps } from "solid-js"
import { t } from "../../utils/i18n"
import {
  codeEditorIndentString,
  cycleCodeEditorIndent,
  detectCodeEditorIndent,
  type CodeEditorIndentConfig,
} from "../../utils/code-editor-indent"
import { codeEditorSearchMemory } from "../../services/code-editor-search"
import { editorLanguage } from "./code-editor-language"
import { createCodeEditorLocale } from "./code-editor-locale"
import { codeEditorContent } from "./code-editor-content"
import { createCodeEditorSearchFeedback } from "./code-editor-search-feedback"
import { createCodeEditorWrapping } from "./CodeEditorWrapping"
import {
  codeEditorLineEndings,
  codeEditorLineEndingEffects,
  codeEditorLineEndingExtensions,
  codeEditorValue,
  convertCodeEditorLineEndingEffects,
} from "./code-editor-line-endings"
import { createEditorReveal } from "./editor-reveal"
import { isViewportRangeVisible, shouldRevealCaretAfterResize } from "./editor-layout-preserve"
import { overlayCodeEditorExtensions, revealLinesEffect } from "./code-editor-theme"

import {
  createEditorServices, DEFAULT_CODE_EDITOR_FONT_SIZE, sharedCodeEditorFontSize, sharedCodeEditorWhitespace,
  type CodeEditorProps, type CodeEditorSelectionInfo,
} from "./editor-support"
export {
  DEFAULT_CODE_EDITOR_FONT_SIZE, MIN_CODE_EDITOR_FONT_SIZE, MAX_CODE_EDITOR_FONT_SIZE, sharedCodeEditorFontSize,
  sharedCodeEditorWhitespace, setSharedCodeEditorFontSize, setSharedCodeEditorWhitespace, type CodeEditorNavigation,
  type CodeEditorSelectionInfo, type CodeEditorProps,
} from "./editor-support"

const goToLineBindings = searchKeymap.filter((binding) => binding.run === gotoLine)
const filePaneLineScope = "file-pane-line-navigation"
export function createEditorCore(props: CodeEditorProps) {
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
    "onSearchOpen",
    "initialReadingPosition",
    "onRetireReadingPosition",
    "onGoToLineShortcut",
    "onAddToChatShortcut",
    "shouldFocusOnMount",
    "lineRange",
    "revealRevision",
    "revealFocusOrigin",
    "readOnly",
    "class",
  ])
  let host: HTMLDivElement | undefined
  let view: EditorView | undefined
  const {
    editorServices, diagnostics, languageError, setLanguageError, observeHover,
    handleEditorZoomKeyDown, cancelLanguageRequests, dismissHoverTooltip, retireRequests,
  } = createEditorServices(local, () => view)
  const initialReadingPosition = local.initialReadingPosition
  const wrapping = createCodeEditorWrapping(() => view ? [view] : [], initialReadingPosition?.lineWrapping)
  let applyingExternalValue = false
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
    const toLine = state.doc.lineAt(main.empty ? main.to : main.to - 1)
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

  const { revealOnLayout, observeReveal, disposeReveal } = createEditorReveal(local, () => view, () => host)

  onMount(() => {
    if (!host) return
    let scheduleCaretVisibilitySample: ((scrolledIntoView?: boolean) => void) | undefined
    const onGoToLineShortcut = local.onGoToLineShortcut
    const onAddToChatShortcut = local.onAddToChatShortcut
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
        onAddToChatShortcut
          ? Prec.high(
              keymap.of([
                {
                  key: "Mod-Shift-l",
                  run: () => {
                    onAddToChatShortcut()
                    return true
                  },
                },
              ]),
            )
          : [],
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
          if (!searchPanelOpen(update.startState) && searchPanelOpen(update.state)) {
            local.onSearchOpen?.()
          }
          if (update.docChanged) retireRequests()
          if (update.selectionSet || update.docChanged || update.startState.field(codeEditorLineEndings) !== update.state.field(codeEditorLineEndings)) {
            syncSelectionAndLineEndings(update.state)
          }
          if (update.selectionSet || update.docChanged) {
            const scrolledIntoView = update.transactions.some((tr) => tr.scrollIntoView)
            scheduleCaretVisibilitySample?.(scrolledIntoView)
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
    const activeScroller = () => {
      const inner = editor.scrollDOM
      if (inner.clientHeight > 0 && inner.scrollHeight > inner.clientHeight + 2) {
        const overflowY = getComputedStyle(inner).overflowY
        if (overflowY === "auto" || overflowY === "scroll") return inner
      }
      if (host && host.clientHeight > 0) {
        const overflowY = getComputedStyle(host).overflowY
        if (overflowY === "auto" || overflowY === "scroll") return host
      }
      return inner
    }
    const readViewportSize = () => {
      const scroller = activeScroller()
      return { width: scroller.clientWidth, height: scroller.clientHeight }
    }
    let lastScrollSize = readViewportSize()
    let caretWasVisible = true
    let caretSampleFrame: number | undefined
    let caretResizeFrame: number | undefined
    let caretResizeSettleFrame: number | undefined
    let pendingResize: { wasVisible: boolean; prevSize: { width: number; height: number } } | undefined
    const isCaretVisibleNow = () => {
      const scroller = activeScroller()
      if (!scroller.isConnected || scroller.clientHeight <= 0) return false
      const head = editor.state.selection.main.head
      const coords = editor.coordsAtPos(head)
      if (coords) {
        const scrollerRect = scroller.getBoundingClientRect()
        return isViewportRangeVisible({
          scrollTop: scrollerRect.top,
          clientHeight: scrollerRect.height,
          itemTop: coords.top,
          itemBottom: coords.bottom,
        })
      }
      const block = editor.lineBlockAt(head)
      const padTop = editor.documentPadding.top
      return isViewportRangeVisible({
        scrollTop: scroller.scrollTop,
        clientHeight: scroller.clientHeight,
        itemTop: block.top + padTop,
        itemBottom: block.bottom + padTop,
      })
    }
    const centerCaretInScroller = () => {
      const head = editor.state.selection.main.head
      editor.dispatch({
        effects: EditorView.scrollIntoView(head, { y: "center" }),
      })
      const scroller = activeScroller()
      if (scroller !== editor.scrollDOM && scroller.isConnected && scroller.clientHeight > 0) {
        const coords = editor.coordsAtPos(head)
        if (coords) {
          const rect = scroller.getBoundingClientRect()
          const caretOffsetInScroller = scroller.scrollTop + (coords.top - rect.top)
          const targetTop = Math.max(0, Math.round(caretOffsetInScroller - scroller.clientHeight / 2))
          scroller.scrollTop = targetTop
        }
      }
    }
    const sampleCaretVisibility = (scrolledIntoView = false) => {
      if (view !== editor) return
      if (scrolledIntoView) {
        caretWasVisible = true
      }
      if (caretSampleFrame !== undefined) cancelAnimationFrame(caretSampleFrame)
      // Sample on the next animation frame so CodeMirror's scrollIntoView and
      // panel open/close layout (e.g. Go to line) have already settled.
      caretSampleFrame = requestAnimationFrame(() => {
        caretSampleFrame = undefined
        if (view !== editor || pendingResize) return
        const size = readViewportSize()
        if (size.width <= 0 || size.height <= 0) return
        lastScrollSize = size
        caretWasVisible = scrolledIntoView || isCaretVisibleNow()
      })
    }
    scheduleCaretVisibilitySample = sampleCaretVisibility
    const onEditorScroll = () => {
      if (pendingResize) return
      const size = readViewportSize()
      if (
        lastScrollSize.width > 0 &&
        lastScrollSize.height > 0 &&
        (Math.abs(size.width - lastScrollSize.width) > 2 || Math.abs(size.height - lastScrollSize.height) > 2)
      ) {
        return
      }
      caretWasVisible = isCaretVisibleNow()
    }
    const onViewportResize = () => {
      if (view !== editor) return
      const next = readViewportSize()
      if (next.width <= 0 || next.height <= 0) return
      const prevSize = lastScrollSize
      const resized =
        prevSize.width > 0 &&
        prevSize.height > 0 &&
        (Math.abs(next.width - prevSize.width) > 2 || Math.abs(next.height - prevSize.height) > 2)
      lastScrollSize = next
      if (!resized) return
      // Preserve the pre-transition caret visibility and dimensions across
      // multi-tick ResizeObserver bursts (popover collapse + line re-wrapping).
      if (!pendingResize) {
        pendingResize = { wasVisible: caretWasVisible, prevSize }
      }
      if (caretResizeFrame !== undefined) cancelAnimationFrame(caretResizeFrame)
      if (caretResizeSettleFrame !== undefined) cancelAnimationFrame(caretResizeSettleFrame)
      caretResizeFrame = requestAnimationFrame(() => {
        caretResizeFrame = undefined
        caretResizeSettleFrame = requestAnimationFrame(() => {
          caretResizeSettleFrame = undefined
          const transition = pendingResize
          pendingResize = undefined
          if (!transition || view !== editor || !editor.scrollDOM.isConnected) return
          const settledSize = readViewportSize()
          lastScrollSize = settledSize
          const visibleNow = isCaretVisibleNow()
          if (
            shouldRevealCaretAfterResize({
              wasCaretVisible: transition.wasVisible,
              isCaretVisibleNow: visibleNow,
              previousWidth: transition.prevSize.width,
              previousHeight: transition.prevSize.height,
              nextWidth: settledSize.width,
              nextHeight: settledSize.height,
            })
          ) {
            centerCaretInScroller()
            caretWasVisible = true
          } else {
            caretWasVisible = visibleNow
          }
        })
      })
    }
    const caretResizeObserver = new ResizeObserver(onViewportResize)
    editor.scrollDOM.addEventListener("scroll", onEditorScroll, { passive: true })
    host.addEventListener("scroll", onEditorScroll, { passive: true })
    caretResizeObserver.observe(editor.scrollDOM)
    caretResizeObserver.observe(host)
    const revealPanelFocus = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (target.closest(".cm-panels")?.closest(".cm-editor") !== editor.dom) return
      target.scrollIntoView({ block: "nearest", inline: "nearest" })
    }
    editor.dom.addEventListener("focusin", revealPanelFocus)
    observeHover(editor, host)
    onCleanup(() => {
      if (caretSampleFrame !== undefined) cancelAnimationFrame(caretSampleFrame)
      if (caretResizeFrame !== undefined) cancelAnimationFrame(caretResizeFrame)
      if (caretResizeSettleFrame !== undefined) cancelAnimationFrame(caretResizeSettleFrame)
      caretResizeObserver.disconnect()
      editor.scrollDOM.removeEventListener("scroll", onEditorScroll)
      host?.removeEventListener("scroll", onEditorScroll)
      editor.dom.removeEventListener("focusin", revealPanelFocus)
    })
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
      closeSearch: () => {
        if (view === editor && searchPanelOpen(editor.state)) closeSearchPanel(editor)
      },
      replace: () => {
        if (view !== editor) return
        openSearchPanel(editor)
        queueMicrotask(() => {
          if (view !== editor) return
          const replaceInput = editor.dom.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')
          if (replaceInput && !replaceInput.disabled) {
            replaceInput.focus({ preventScroll: true })
            replaceInput.select()
            const panel = replaceInput.closest<HTMLElement>(".cm-panels")
            if (panel && panel.scrollHeight > panel.clientHeight) {
              const inputBottom = replaceInput.offsetTop + replaceInput.offsetHeight
              if (inputBottom <= panel.clientHeight) {
                panel.scrollTop = 0
              } else if (inputBottom > panel.scrollTop + panel.clientHeight) {
                panel.scrollTop = Math.max(0, inputBottom - panel.clientHeight)
              }
            }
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
    observeReveal(host)
  })

  createEffect(() => {
    const readOnly = !!local.readOnly
    view?.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtensions(readOnly)) })
  })

  createEffect(() => {
    if (rest.hidden) dismissHoverTooltip()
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

  function disposeEditor() {
    cancelLanguageRequests()
    if (view) local.onRetireReadingPosition?.({
      selection: view.state.selection,
      scroll: view.scrollSnapshot(),
      lineWrapping: wrapping.enabled(),
    })
    local.onNavigationReady?.(undefined)
    disposeReveal()
    view?.destroy()
    view = undefined
  }

  const currentView = () => view
  const bindHost = (node: HTMLDivElement) => {
    host = node
  }

  return {
    cancelLanguageRequests, disposeEditor, currentView, bindHost, local, rest, wrapping, indentConfig, languageName,
    searchFeedback, languageStatus, setLanguageRetry, cursorInfo, lineEndingLabel, revealOnLayout, cycleIndent,
    indentLabel, handleEditorZoomKeyDown, toggleLineEnding, languageError, setLanguageError, diagnostics,
  }
}
