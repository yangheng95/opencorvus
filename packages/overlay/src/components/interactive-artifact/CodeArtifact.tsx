import { createMemo, createSignal, Show } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { CodeEditor, type CodeEditorNavigation } from "../ui/CodeEditor"
import { Button } from "../ui/Button"
import { SegmentedControl } from "../ui/SegmentedControl"
import { ArtifactFrame } from "./ArtifactFrame"
import { HtmlPreviewFrame } from "./HtmlPreviewFrame"
import { t } from "../../utils/i18n"
import { CODE_EXTENSIONS, type ArtifactExport } from "../../services/artifact-export"
import type { SourceFileRange } from "@opencorvus-ai/sdk"
import { captureApiAuthority } from "../../services/api"
import { artifactCodeSource, setArtifactCodeSource, artifactCodeReadingPosition, setArtifactCodeReadingPosition, conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../../store/conversation-ui"

type CodePayload = Extract<InteractiveArtifactPayload, { renderer: "code@1" }>
export type ArtifactCodeLanguage = CodePayload["language"]

export function artifactCodeFilename(language: ArtifactCodeLanguage): string {
  return `artifact.${CODE_EXTENSIONS[language]}`
}

export function CodeArtifact(props: {
  payload: CodePayload
  stateKey: string
  exportFiles?: () => ArtifactExport[]
  lineRange?: SourceFileRange
  revealRevision?: number
}) {
  const owner = createMemo(() => ({ id: props.stateKey, authority: captureApiAuthority() }))
  const source = createMemo(() => props.payload.editable
    ? artifactCodeSource(owner().id, props.payload.source, owner().authority)
    : props.payload.source)
  const setSource = (value: string) => {
    if (props.payload.editable) {
      setArtifactCodeSource(owner().id, props.payload.source, value, owner().authority, props.payload.language)
    }
  }
  const modified = createMemo(() => source() !== props.payload.source)
  const [navigation, setNavigation] = createSignal<CodeEditorNavigation>()
  const isHtmlPreviewable = () => props.payload.language === "html" && !props.lineRange
  const revision = createMemo(() => isHtmlPreviewable() ? { owner: owner(), source: source() } : undefined)
  const [preview, setPreview] = createSignal<ReturnType<typeof revision>>()
  const showingPreview = () => !!preview() && preview() === revision()

  return (
    <ArtifactFrame
      payload={{ ...props.payload, source: source() }}
      exportFiles={props.exportFiles}
      title={props.payload.title}
      kind="Code"
      headerActions={
        <>
          <Show when={props.payload.editable && modified()}>
            <span class="msg-artifact-code__modified-badge" data-ui="code-artifact-modified" role="status">
              {t("artifact.code.modified")}
            </span>
          </Show>
          <Show when={isHtmlPreviewable()}>
            <SegmentedControl
              size="sm"
              value={showingPreview() ? "preview" : "source"}
              onChange={(mode) => setPreview(mode === "preview" ? revision() : undefined)}
              options={[
                { value: "preview", label: t("artifact.actions.preview") },
                { value: "source", label: t("artifact.kind.code@1") },
              ]}
            />
          </Show>
          <Show when={!showingPreview()}>
            <Button variant="ghost" size="sm" tone="neutral" disabled={!navigation()}
              aria-label={`${t("code_editor.find")} (Ctrl/Cmd+F)`}
              onClick={() => navigation()?.find()}>
              {t("code_editor.find")}
            </Button>
            <Button variant="ghost" size="sm" tone="neutral" disabled={!navigation()}
              aria-label={`${t("code_editor.go_to_line")} (Ctrl/Cmd+Alt+G)`}
              onClick={() => navigation()?.goToLine()}>
              {t("code_editor.go_to_line")}
            </Button>
          </Show>
        </>
      }
    >
      <Show when={showingPreview() && preview()} keyed>
        {(selected) => <HtmlPreviewFrame stateKey={selected.owner.id} title={props.payload.title} html={selected.source} />}
      </Show>
      <Show when={!showingPreview()}>
        <div class="msg-artifact-code__toolbar">
          <div class="msg-artifact-code__details">
            <span>{props.payload.filename ?? props.payload.language}</span>
            <Show when={props.payload.editable}>
              <p class="msg-artifact-code__note">{t("artifact.code.local_edits")}</p>
            </Show>
          </div>
        </div>
        <Show when={owner()} keyed>
          {(reader) => (
            <CodeEditor
              class="msg-artifact-code"
              data-read-only={!props.payload.editable ? "true" : undefined}
              value={source()}
              path={artifactCodeFilename(props.payload.language)}
              ariaLabel={props.payload.title}
              readOnly={!props.payload.editable}
              lineRange={props.lineRange}
              revealRevision={props.revealRevision}
              onValueChange={setSource}
              onNavigationReady={setNavigation}
              initialReadingPosition={artifactCodeReadingPosition(reader.id, reader.authority)}
              onRetireReadingPosition={(position) => setArtifactCodeReadingPosition(reader.id, position, reader.authority)}
              initialSearchQuery={conversationArtifactDisplayState(reader.id)?.codeSearch}
              onSearchQueryChange={(codeSearch) => setConversationArtifactDisplayState(reader.id, { codeSearch })}
            />
          )}
        </Show>
      </Show>
    </ArtifactFrame>
  )
}
