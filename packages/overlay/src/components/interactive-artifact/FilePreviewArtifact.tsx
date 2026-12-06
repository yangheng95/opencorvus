import { Match, Switch } from "solid-js"
import type { InteractiveArtifact, InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { PdfPreview } from "../PdfPreview"
import { createResourceTextRead, ResourceTextPreview } from "../ResourceTextPreview"
import { ArtifactFrame } from "./ArtifactFrame"

type FilePreviewPayload = Extract<InteractiveArtifactPayload, { renderer: "file-preview@1" }>

export function FilePreviewArtifact(props: {
  payload: FilePreviewPayload
  stateKey: string
  downloads?: InteractiveArtifact["downloads"]
}) {
  const textRead = createResourceTextRead(() => props.payload.kind === "text"
    ? { url: props.payload.source.url, mime: props.payload.source.mime }
    : undefined)
  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="File" downloads={props.downloads}>
      <Switch>
        <Match when={props.payload.kind === "pdf"}>
          <PdfPreview stateKey={props.stateKey} url={props.payload.source.url} label={props.payload.title} filename={props.payload.source.filename} />
        </Match>
        <Match when={props.payload.kind === "text"}>
          <ResourceTextPreview
            read={textRead}
            embeddedTable
            filename={props.payload.source.filename ?? "artifact.txt"}
            label={props.payload.title}
          />
        </Match>
      </Switch>
    </ArtifactFrame>
  )
}
