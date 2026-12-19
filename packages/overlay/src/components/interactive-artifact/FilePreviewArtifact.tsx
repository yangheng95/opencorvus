import { createDocumentSelection, DocumentSelectionActions } from "../DocumentSelectionActions"
import { Match, Show, Switch, createEffect, createMemo, createSignal } from "solid-js"
import type { InteractiveArtifact, InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { t } from "../../utils/i18n"
import { PdfPreview } from "../PdfPreview"
import { createResourceTextRead, ResourceTextPreview } from "../ResourceTextPreview"
import { SegmentedControl } from "../ui/SegmentedControl"
import { ArtifactFrame } from "./ArtifactFrame"

type FilePreviewPayload = Extract<InteractiveArtifactPayload, { renderer: "file-preview@1" }>

function isHtmlPreviewSource(payload: FilePreviewPayload): boolean {
  if (payload.kind !== "text") return false
  const mime = payload.source.mime.toLowerCase()
  if (mime === "text/html") return true
  const filename = payload.source.filename ?? ""
  return /\.html?$/i.test(filename)
}

export function FilePreviewArtifact(props: {
  payload: FilePreviewPayload
  stateKey: string
  downloads?: InteractiveArtifact["downloads"]
}) {
  const selection = createDocumentSelection(() => [props.stateKey, props.payload.source.url])
  const [htmlViewMode, setHtmlViewMode] = createSignal<"preview" | "source">("preview")
  createEffect(() => {
    props.payload.source.url
    setHtmlViewMode("preview")
  })
  const textRead = createResourceTextRead(() =>
    props.payload.kind === "text" ? { url: props.payload.source.url, mime: props.payload.source.mime } : undefined,
  )
  const htmlDocument = createMemo(() => {
    if (!isHtmlPreviewSource(props.payload)) return undefined
    const value = textRead.content()?.value
    return typeof value === "string" ? value : undefined
  })
  const headerActions = () => (
    <Show when={htmlDocument() !== undefined}>
      <SegmentedControl
        size="sm"
        value={htmlViewMode()}
        onChange={setHtmlViewMode}
        options={[
          { value: "preview", label: t("artifact.actions.preview") },
          { value: "source", label: t("artifact.kind.code@1") },
        ]}
      />
    </Show>
  )
  return (
    <ArtifactFrame
      payload={props.payload}
      title={props.payload.title}
      kind="File"
      downloads={props.downloads}
      headerActions={headerActions()}
    >
      <Switch>
        <Match when={props.payload.kind === "pdf"}>
          <PdfPreview selection={selection}
            stateKey={props.stateKey}
            url={props.payload.source.url}
            label={props.payload.title}
            filename={props.payload.source.filename}
          />
          <DocumentSelectionActions controller={selection} />
        </Match>
        <Match when={htmlDocument() !== undefined && htmlViewMode() === "preview"}>
          <iframe
            class="conversation-artifact-inspector__html-frame"
            title={props.payload.title}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            srcdoc={htmlDocument()!}
          />
        </Match>
        <Match when={props.payload.kind === "text"}>
          <ResourceTextPreview
            read={textRead}
            embedded
            filename={props.payload.source.filename ?? "artifact.txt"}
            label={props.payload.title}
          />
        </Match>
      </Switch>
    </ArtifactFrame>
  )
}
