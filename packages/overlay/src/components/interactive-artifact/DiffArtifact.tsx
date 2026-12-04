import { MergeView } from "@codemirror/merge"
import { getSearchQuery, openSearchPanel, SearchQuery, setSearchQuery } from "@codemirror/search"
import { Compartment } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { basicSetup } from "codemirror"
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../../store/conversation-ui"
import { t } from "../../utils/i18n"
import { editorLanguage } from "../ui/code-editor-language"
import { overlayCodeEditorExtensions } from "../ui/code-editor-theme"
import { createCodeEditorLocale } from "../ui/code-editor-locale"
import { codeEditorContent } from "../ui/code-editor-content"
import { createCodeEditorSearchFeedback } from "../ui/code-editor-search-feedback"
import { CodeEditorWrappingButton, createCodeEditorWrapping } from "../ui/CodeEditorWrapping"
import { Button } from "../ui/Button"
import { ArtifactFrame } from "./ArtifactFrame"
import { artifactCodeFilename } from "./CodeArtifact"

type DiffPayload = Extract<InteractiveArtifactPayload, { renderer: "diff@1" }>

export function DiffArtifact(props: { stateKey: string; payload: DiffPayload }) {
  let host: HTMLDivElement | undefined
  let merge: MergeView | undefined
  const wrapping = createCodeEditorWrapping(() => merge ? [merge.a, merge.b] : [])
  const localeExtension = createCodeEditorLocale(() => merge ? [merge.a, merge.b] : [])
  const languageCompartment = new Compartment()
  const originalContent = new Compartment()
  const modifiedContent = new Compartment()
  const originalSearch = createCodeEditorSearchFeedback()
  const modifiedSearch = createCodeEditorSearchFeedback()
  const retainSearch = (side: "original" | "modified") => EditorView.updateListener.of((update) => {
    const query = getSearchQuery(update.state)
    if (query.eq(getSearchQuery(update.startState))) return
    const { search, caseSensitive, literal, regexp, wholeWord } = query
    setConversationArtifactDisplayState(props.stateKey, {
      diffSearch: {
        ...conversationArtifactDisplayState(props.stateKey)?.diffSearch,
        [side]: { search, caseSensitive, literal, regexp, wholeWord },
      },
    })
  })
  const editorLabel = (side: "original" | "modified") => {
    const kind = t(`artifact.diff.${side}`)
    const authored = side === "original" ? props.payload.originalLabel : props.payload.modifiedLabel
    return authored ? `${kind}: ${authored}` : kind
  }
  const find = (side: "original" | "modified") => {
    const editor = side === "original" ? merge?.a : merge?.b
    if (editor) openSearchPanel(editor)
  }
  const language = () => editorLanguage(artifactCodeFilename(props.payload.language))
  const [languageFailed, setLanguageFailed] = createSignal(false)
  const loadLanguage = () => {
    const current = merge
    const description = language()
    if (!current || !description) return
    setLanguageFailed(false)
    void description.load().then(
      (support) => {
        if (merge !== current) return
        for (const editor of [current.a, current.b])
          editor.dispatch({ effects: languageCompartment.reconfigure(support) })
      },
      () => {
        if (merge === current) setLanguageFailed(true)
      },
    )
  }

  onMount(() => {
    if (!host) return
    const retained = conversationArtifactDisplayState(props.stateKey)?.diffSearch
    const extensions = [
      basicSetup,
      ...overlayCodeEditorExtensions(),
      localeExtension(),
      languageCompartment.of([]),
      wrapping.extension,
    ]
    merge = new MergeView({
      parent: host,
      a: {
        doc: props.payload.original,
        extensions: [...extensions, originalSearch.extensions, retainSearch("original"), originalContent.of(codeEditorContent({ readOnly: true, ariaLabel: editorLabel("original") }))],
      },
      b: {
        doc: props.payload.modified,
        extensions: [...extensions, modifiedSearch.extensions, retainSearch("modified"), modifiedContent.of(codeEditorContent({ readOnly: true, ariaLabel: editorLabel("modified") }))],
      },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 6 },
    })
    if (retained?.original) merge.a.dispatch({ effects: setSearchQuery.of(new SearchQuery(retained.original)) })
    if (retained?.modified) merge.b.dispatch({ effects: setSearchQuery.of(new SearchQuery(retained.modified)) })
    loadLanguage()
  })

  createEffect(() => {
    const original = editorLabel("original")
    const modified = editorLabel("modified")
    if (!merge) return
    merge.a.dispatch({ effects: originalContent.reconfigure(codeEditorContent({ readOnly: true, ariaLabel: original })) })
    merge.b.dispatch({ effects: modifiedContent.reconfigure(codeEditorContent({ readOnly: true, ariaLabel: modified })) })
  })

  onCleanup(() => {
    merge?.destroy()
    merge = undefined
  })

  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Diff"
      headerActions={<CodeEditorWrappingButton wrapping={wrapping} />}>
      <div class="msg-artifact-diff__labels">
        <div class="msg-artifact-diff__side">
          <span>{props.payload.originalLabel ?? t("artifact.diff.original")}</span>
          <Button type="button" variant="ghost" tone="neutral" size="sm"
            aria-label={`${t("code_editor.find")}: ${editorLabel("original")}`}
            title={`${t("code_editor.find")}: ${editorLabel("original")}`}
            onClick={() => find("original")}>
            {t("code_editor.find")}
          </Button>
        </div>
        <div class="msg-artifact-diff__side">
          <span>{props.payload.modifiedLabel ?? t("artifact.diff.modified")}</span>
          <Button type="button" variant="ghost" tone="neutral" size="sm"
            aria-label={`${t("code_editor.find")}: ${editorLabel("modified")}`}
            title={`${t("code_editor.find")}: ${editorLabel("modified")}`}
            onClick={() => find("modified")}>
            {t("code_editor.find")}
          </Button>
        </div>
      </div>
      <div
        class="msg-artifact-diff"
        ref={(element) => {
          host = element
        }}
      />
      <Show when={originalSearch.message() || modifiedSearch.message()}>
        <div class="msg-artifact-diff__search-feedback">
          <div>
            <Show when={originalSearch.message()}>
              {(message) => <span role="status" aria-live="polite" aria-label={editorLabel("original")}>
                {t("artifact.diff.original")}: {t(message())}
              </span>}
            </Show>
          </div>
          <div>
            <Show when={modifiedSearch.message()}>
              {(message) => <span role="status" aria-live="polite" aria-label={editorLabel("modified")}>
                {t("artifact.diff.modified")}: {t(message())}
              </span>}
            </Show>
          </div>
        </div>
      </Show>
      <Show when={languageFailed()}>
        <div class="file-editor-language" role="status">
          <span>{t("file_editor.highlight_failed", { language: language()?.name ?? "" })}</span>
          <Button variant="ghost" tone="neutral" size="sm" onClick={loadLanguage}>
            {t("common.retry")}
          </Button>
        </div>
      </Show>
    </ArtifactFrame>
  )
}
