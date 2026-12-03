import { createMemo, createSignal, Show } from "solid-js"
import { t } from "../../utils/i18n"
import { Feedback } from "../ui/Feedback"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import type { ArtifactExport } from "../../services/artifact-export"
import { StaticTextPart, type MarkdownFileLinkHandler, type MarkdownRenderedHandler } from "../TextPart"
import type { MarkdownImageReader } from "../MarkdownDocumentImages"
import { ArtifactFrame } from "./ArtifactFrame"

type DocumentPayload = Extract<InteractiveArtifactPayload, { renderer: "document@1" }>

export function DocumentArtifact(props: {
  payload: DocumentPayload
  exportFiles?: () => ArtifactExport[]
  images?: MarkdownImageReader
  onFileLink?: MarkdownFileLinkHandler
  section?: { fragment: string }
}) {
  const [missingSection, setMissingSection] = createSignal(false)
  const revealSection = createMemo<MarkdownRenderedHandler>(() => {
    const section = props.section
    let consumed = false
    setMissingSection(false)
    return (reveal) => {
      if (!section || consumed) return
      const result = reveal(section.fragment, true)
      setMissingSection(result === "missing")
      consumed = result === "found"
    }
  })
  return (
    <ArtifactFrame payload={props.payload} exportFiles={props.exportFiles} title={props.payload.title} kind="Document">
      <div class="msg-artifact-document">
        <Show when={missingSection()}>
          <Feedback tone="info">{t("file_editor.linked_section_missing")}</Feedback>
        </Show>
        <StaticTextPart text={props.payload.markdown} images={props.images} onFileLink={props.onFileLink}
          onRendered={revealSection()} />
      </div>
    </ArtifactFrame>
  )
}
