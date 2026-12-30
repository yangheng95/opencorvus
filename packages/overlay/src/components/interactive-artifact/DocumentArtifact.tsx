import { createDocumentSelection, DocumentSelectionActions, observeMarkdownSelection } from "../DocumentSelectionActions"
import { MarkdownPreviewFind } from "../MarkdownPreviewFind"
import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js"
import type { DocumentOutputSource } from "../../services/document-output"
import { t } from "../../utils/i18n"
import { isPlainEscapeKey } from "../../utils/keyboard"
import { Feedback } from "../ui/Feedback"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import type { ArtifactExport } from "../../services/artifact-export"
import { StaticTextPart, type MarkdownFileLinkHandler, type MarkdownNavigation, type MarkdownRenderedHandler } from "../TextPart"
import type { MarkdownImageReader } from "../MarkdownDocumentImages"
import { MarkdownOutline } from "../MarkdownOutline"
import { Button } from "../ui/Button"
import { ArtifactFrame } from "./ArtifactFrame"
import type { FileRevealLocation } from "../../utils/file-reference"

type DocumentPayload = Extract<InteractiveArtifactPayload, { renderer: "document@1" }>

export function DocumentArtifact(props: {
  stateKey: string
  payload: DocumentPayload
  exportFiles?: () => ArtifactExport[]
  images?: MarkdownImageReader
  onFileLink?: MarkdownFileLinkHandler
  location?: FileRevealLocation
  revealRevision?: number
}) {
  const output = createMemo<DocumentOutputSource>(() => {
    const payload = props.payload
    // The inspector supplies the identity-bound snapshot reader, when available.
    const images = props.images
    void props.stateKey
    void images?.refresh?.()
    return { title: payload.title, markdown: payload.markdown, revision: props.revealRevision ?? 0, readImage: images?.read }
  })
  const [missingSection, setMissingSection] = createSignal(false)
  const [navigation, setNavigation] = createSignal<MarkdownNavigation>()
  const [region, setRegion] = createSignal<HTMLElement>()
  const selection = createDocumentSelection(() => [props.stateKey, props.payload, navigation()])
  createEffect(() => {
    const root = region()
    if (root && navigation()) observeMarkdownSelection(root, selection, props.payload.title)
  })
  const [outlineOpen, setOutlineOpen] = createSignal(false)
  const outlineID = createUniqueId()
  let outlineTrigger: HTMLButtonElement | undefined
  createEffect(() => {
    if (!navigation()) setOutlineOpen(false)
  })
  const closeOutline = () => {
    setOutlineOpen(false)
    outlineTrigger?.focus({ preventScroll: true })
  }
  const revealSection = createMemo<MarkdownRenderedHandler>(() => {
    const location = props.location
    const fragment = location && "markdownSection" in location ? location.markdownSection : undefined
    void props.revealRevision
    let consumed = false
    setMissingSection(false)
    return (reveal) => {
      if (!fragment || consumed) return
      const result = reveal(fragment, true)
      setMissingSection(result === "missing")
      consumed = result === "found"
    }
  })
  return (
    <ArtifactFrame documentOutput={output()} payload={props.payload} exportFiles={props.exportFiles} title={props.payload.title} kind="Document"
      headerActions={<Button ref={outlineTrigger} type="button" variant="ghost" size="sm" tone="neutral"
        disabled={!navigation()?.sections.length} aria-expanded={outlineOpen()} aria-controls={outlineID}
        onKeyDown={(event) => {
          if (!outlineOpen() || event.defaultPrevented || !isPlainEscapeKey(event)) return
          event.preventDefault()
          event.stopPropagation()
          closeOutline()
        }}
        onClick={() => setOutlineOpen(!outlineOpen())}>{t("file_editor.contents")}</Button>}>
      <MarkdownPreviewFind region={region()} revision={navigation()} />
      <div class="msg-artifact-document-layout">
        <Show when={outlineOpen() && navigation()}>
          {(current) => <MarkdownOutline id={outlineID} name={props.payload.title} navigation={current()}
            onClose={closeOutline}
            onSelect={(fragment) => {
              if (navigation() === current()) current().revealSection(fragment)
            }} />}
        </Show>
        <div class="msg-artifact-document" data-document-selection-root="" data-workspace-initial-focus="" ref={setRegion} tabIndex={0}>
          <Show when={missingSection()}>
            <Feedback tone="info">{t("file_editor.linked_section_missing")}</Feedback>
          </Show>
          <StaticTextPart text={props.payload.markdown} images={props.images} onFileLink={props.onFileLink}
            onRendered={revealSection()} onNavigationReady={setNavigation} />
        </div>
      </div>
      <DocumentSelectionActions controller={selection} />
    </ArtifactFrame>
  )
}
