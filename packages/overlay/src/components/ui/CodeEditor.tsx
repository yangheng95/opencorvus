import { Compartment, EditorSelection, Prec } from "@codemirror/state"
import { diff } from "@codemirror/merge"
import { gotoLine, openSearchPanel, searchKeymap, SearchQuery, setSearchQuery } from "@codemirror/search"
import { keymap, runScopeHandlers } from "@codemirror/view"
import type { SourceFileRange } from "@opencorvus-ai/sdk"
import { basicSetup, EditorView } from "codemirror"
import { createEffect, createSignal, onCleanup, onMount, Show, splitProps, type JSX } from "solid-js"
import { t } from "../../utils/i18n"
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
} from "./code-editor-line-endings"
import { createAnimationFrameScheduler, hasRunningLayoutAnimation } from "../../utils/animation-frame"
import {
  overlayCodeEditorExtensions,
  resolveRevealTarget,
  revealHighlightLines,
  revealLinesEffect,
} from "./code-editor-theme"

function focusOrOpenLinePrompt(editor: EditorView): boolean {
  const input = editor.dom.querySelector<HTMLInputElement>(".cm-dialog input[name='line']")
  if (!input) return gotoLine(editor)
  input.focus()
  return true
}

// basicSetup binds gotoLine directly. Give that same shortcut the shared prompt behavior.
const goToLineBindings = searchKeymap.filter((binding) => binding.run === gotoLine)
const lineNavigationKeymap = Prec.high(keymap.of(
  goToLineBindings.map((binding) => ({ ...binding, run: focusOrOpenLinePrompt })),
))
const filePaneLineScope = "file-pane-line-navigation"

export interface CodeEditorNavigation {
  find: () => void
  goToLine: () => void
  handleGoToLineShortcut: (event: KeyboardEvent) => boolean
}

export interface CodeEditorProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "classList" | "onChange"> {
  value: string
  path: string
  ariaLabel: string
  onValueChange: (value: string) => void
  onNavigationReady?: (navigation: CodeEditorNavigation | undefined) => void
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
    "onNavigationReady",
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
  const readOnlyExtensions = (readOnly: boolean) => codeEditorContent({ readOnly, ariaLabel: local.ariaLabel })
  const [languageName, setLanguageName] = createSignal("")
  const searchFeedback = createCodeEditorSearchFeedback()
  const [languageStatus, setLanguageStatus] = createSignal<"loading" | "ready" | "failed">("ready")
  const [languageRetry, setLanguageRetry] = createSignal(0)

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
        basicSetup,
        lineNavigationKeymap,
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
        readOnlyCompartment.of(readOnlyExtensions(!!local.readOnly)),
        EditorView.updateListener.of((update) => {
          if (applyingExternalValue) return
          if (!update.docChanged && update.startState.field(codeEditorLineEndings) === update.state.field(codeEditorLineEndings)) return
          local.onValueChange(codeEditorValue(update.state))
        }),
      ],
    })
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
      find: () => {
        if (view === editor) openSearchPanel(editor)
      },
      goToLine: () => {
        if (view === editor) focusOrOpenLinePrompt(editor)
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
    })
    applyingExternalValue = false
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
    <div {...rest} class={local.class ? `file-editor-code ${local.class}` : "file-editor-code"}>
      <div
        class="file-editor-view"
        ref={(node) => {
          host = node
        }}
      />
      <div class="file-editor-language">
        <CodeEditorWrappingButton wrapping={wrapping} />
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
