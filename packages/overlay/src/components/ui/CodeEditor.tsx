import { gotoLine } from "@codemirror/search"
import { createEffect, onCleanup, Show, type JSX } from "solid-js"
import { localeTag, t, tc } from "../../utils/i18n"
import { formatDocumentFindCount } from "../../utils/document-find"
import { Icon } from "./Icon"
import { setDiagnostics } from "@codemirror/lint"
import { claimEditorDiagnostics, diagnosticScope, editorDiagnostics, fetchLspDiagnostics } from "../../services/lsp"
import { lineColToOffset } from "../../utils/lsp-diagnostics"
import { problemCountLabel } from "../../utils/problem-label"
import { cycleCodeEditorIndent } from "../../utils/code-editor-indent"
import { Button } from "./Button"
import { CodeEditorWrappingButton } from "./CodeEditorWrapping"
import {
  createEditorCore, DEFAULT_CODE_EDITOR_FONT_SIZE, MIN_CODE_EDITOR_FONT_SIZE, MAX_CODE_EDITOR_FONT_SIZE,
  sharedCodeEditorFontSize, sharedCodeEditorWhitespace, setSharedCodeEditorFontSize, setSharedCodeEditorWhitespace,
  type CodeEditorProps,
} from "./editor-core"

export { type CodeEditorNavigation, type CodeEditorSelectionInfo, type CodeEditorProps } from "./editor-core"

export function CodeEditor(props: CodeEditorProps): JSX.Element {
  const {
    cancelLanguageRequests, disposeEditor, currentView, bindHost, local, rest, wrapping, indentConfig, languageName,
    searchFeedback, languageStatus, setLanguageRetry, cursorInfo, lineEndingLabel, revealOnLayout, cycleIndent,
    indentLabel, handleEditorZoomKeyDown, toggleLineEnding, languageError, setLanguageError, diagnostics,
  } = createEditorCore(props)

  createEffect(() => {
    const directory = local.directory
    const path = local.path
    const editor = currentView()
    if (!directory || !editor) return
    const scope = diagnosticScope(directory)
    const slot = claimEditorDiagnostics(scope, path)
    onCleanup(() => {
      cancelLanguageRequests()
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

  onCleanup(disposeEditor)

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
        ref={bindHost}
      />
      <div class="file-editor-language">
        <Show when={searchFeedback.matchCount()}>
          {(count) => (
            <span class="file-editor-search-feedback" role="status" aria-atomic="true">
              {count().total === 0
                ? t("artifact.file.find_empty")
                : count().current === 0
                  ? tc("workspace_search.match_count", count().total, { count: count().total.toLocaleString(localeTag()) })
                  : formatDocumentFindCount(count().current, count().total)}
            </span>
          )}
        </Show>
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
            const editor = currentView()
            if (editor) gotoLine(editor)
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
