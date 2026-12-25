import { Match, Show, Switch, createMemo, createResource, lazy, onCleanup } from "solid-js"
import type { ArtifactSpaceItem } from "../services/artifact-space"
import {
  artifactSpaceCategoryIcon,
  artifactSpaceCategoryLabelKey,
  artifactSpaceFormatBadge,
  artifactSpaceOwnerKindLabelKey,
} from "../services/artifact-space"
import { captureApiAuthority, fetchResourceAsBlob, fetchResourceAsObjectUrl } from "../services/api"
import type { ArtifactReadLocator } from "../services/conversation-artifact"
import { officeFormat } from "../utils/office-file"
import { fullStampWithRelative } from "../utils/time"
import { t } from "../utils/i18n"
import { artifactByteCount, ConversationArtifactInspector } from "./ConversationArtifactInspector"
import { InteractiveArtifactPart } from "./InteractiveArtifactPart"
import { PreviewableImage } from "./ImagePreview"
import { OfficePreview } from "./OfficePreview"
import { createDocumentSelection } from "./DocumentSelectionActions"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { formatErrorDetails } from "../utils/error-details"

const FilePreviewArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/FilePreviewArtifact")).FilePreviewArtifact,
}))

function SessionFileSpacePreview(props: { item: ArtifactSpaceItem }) {
  const fileLocator = () => (props.item.locator.kind === "session_file" ? props.item.locator : undefined)
  const mime = () => (fileLocator()?.mime ?? "").toLowerCase()
  const filename = () => fileLocator()?.filename ?? props.item.title
  const officeKind = () => officeFormat(filename(), mime())

  let abortController: AbortController | undefined
  onCleanup(() => abortController?.abort())

  const mediaSource = createMemo(() => {
    const loc = fileLocator()
    if (!loc) return null
    if (!mime().startsWith("image/") && !mime().startsWith("audio/") && !mime().startsWith("video/")) return null
    return { url: loc.url, authority: captureApiAuthority() }
  })

  const [mediaObjectUrl] = createResource(mediaSource, async (source) => {
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    return fetchResourceAsObjectUrl(source.url, { authority: source.authority, signal: controller.signal })
  })

  const officeSelection = createDocumentSelection(() => props.item.id)

  const officeSource = createMemo(() => {
    const loc = fileLocator()
    const format = officeKind()
    if (!loc || !format) return null
    const authority = captureApiAuthority()
    return {
      format,
      key: `space:office:${props.item.id}:${authority.revision}`,
      authority,
      read: (signal: AbortSignal) => fetchResourceAsBlob(loc.url, { authority, signal }),
    }
  })

  return (
    <Switch
      fallback={
        <div class="artifact-space-inspector__binary-fallback">
          <Icon name={artifactSpaceCategoryIcon(props.item.category)} size="large" />
          <strong>{filename()}</strong>
          <span>{props.item.rendererOrMime}</span>
        </div>
      }
    >
      <Match when={mime().startsWith("image/") && fileLocator()}>
        {(loc) => (
          <div class="artifact-space-inspector__media">
            <Show
              when={!mediaObjectUrl.loading && mediaObjectUrl()}
              fallback={
                <Show when={mediaObjectUrl.error} fallback={<span role="status">{t("artifact.loading")}</span>}>
                  {(err) => (
                    <Feedback tone="error" details={formatErrorDetails(err())}>
                      {t("artifact.load_failed")}
                    </Feedback>
                  )}
                </Show>
              }
            >
              {(src) => (
                <PreviewableImage
                  src={src()}
                  resourceUrl={loc().url}
                  alt={props.item.title}
                  filename={loc().filename}
                  triggerClass="artifact-space-inspector__image-trigger"
                  imageClass="artifact-space-inspector__image"
                />
              )}
            </Show>
          </div>
        )}
      </Match>
      <Match when={mime().startsWith("audio/") && fileLocator()}>
        <div class="artifact-space-inspector__media">
          <Show when={mediaObjectUrl()} fallback={<span role="status">{t("artifact.loading")}</span>}>
            {(src) => <audio controls src={src()} class="artifact-space-inspector__audio" />}
          </Show>
        </div>
      </Match>
      <Match when={mime().startsWith("video/") && fileLocator()}>
        <div class="artifact-space-inspector__media">
          <Show when={mediaObjectUrl()} fallback={<span role="status">{t("artifact.loading")}</span>}>
            {(src) => <video controls src={src()} class="artifact-space-inspector__video" />}
          </Show>
        </div>
      </Match>
      <Match when={officeSource()}>
        {(source) => (
          <div class="artifact-space-inspector__office">
            <OfficePreview name={filename()} selection={officeSelection} source={source()} />
          </div>
        )}
      </Match>
      <Match
        when={
          (mime() === "application/pdf" ||
            mime().startsWith("text/") ||
            mime() === "application/json" ||
            mime() === "application/xml" ||
            mime() === "application/javascript" ||
            mime() === "application/typescript" ||
            mime() === "application/yaml" ||
            mime() === "application/x-yaml") &&
          fileLocator()
        }
      >
        {(loc) => (
          <FilePreviewArtifact
            stateKey={`space:file:${props.item.id}`}
            payload={{
              schemaVersion: "1",
              renderer: "file-preview@1",
              kind: mime() === "application/pdf" ? "pdf" : "text",
              title: props.item.title,
              source: {
                sha: "0".repeat(64),
                url: loc().url,
                mime: loc().mime,
                size: props.item.byteSize ?? 0,
                filename: loc().filename,
              },
            }}
          />
        )}
      </Match>
    </Switch>
  )
}

export interface ArtifactSpaceInspectorProps {
  item: ArtifactSpaceItem
  expanded: boolean
  pinBusy: boolean
  downloadBusy: boolean
  onToggleExpanded: () => void
  onClose: () => void
  onTogglePin: (item: ArtifactSpaceItem) => void
  onDownload: (item: ArtifactSpaceItem) => void
  onJumpToSource: (item: ArtifactSpaceItem) => void
  onQuoteInChat: (item: ArtifactSpaceItem) => void
}

export function ArtifactSpaceInspector(props: ArtifactSpaceInspectorProps) {
  const canDownload = () =>
    Boolean(props.item.sourceDownload || props.item.locator.kind === "session_file" || props.item.locator.kind === "task_resource")

  const interactivePart = createMemo(() => {
    if (props.item.locator.kind !== "interactive") return undefined
    return {
      id: props.item.id,
      sessionID: props.item.locator.sessionID,
      messageID: props.item.locator.messageID,
      type: "interactive-artifact",
      artifactID: props.item.locator.artifactID,
    }
  })

  const metaSummary = () => {
    const parts = [
      props.item.projectName,
      t(artifactSpaceOwnerKindLabelKey(props.item.ownerKind)),
      props.item.ownerTitle,
      props.item.byteSize ? artifactByteCount(props.item.byteSize) : "",
    ]
    return parts.filter(Boolean).join(" · ")
  }

  return (
    <aside
      class="artifact-space-inspector"
      data-ui="artifact-space-inspector"
      data-expanded={props.expanded ? "true" : undefined}
      aria-label={t("space.inspector.aria_label")}
    >
      <header class="artifact-space-inspector__header">
        <div class="artifact-space-inspector__top-row">
          <div class="artifact-space-inspector__title-block">
            <span class="artifact-space-inspector__icon" aria-hidden="true">
              <Icon name={artifactSpaceCategoryIcon(props.item.category)} size="medium" />
            </span>
            <h2 title={props.item.title}>{props.item.title}</h2>
          </div>
          <div class="artifact-space-inspector__window-controls">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="space-inspector-expand"
              title={t(props.expanded ? "right_dock.restore" : "right_dock.expand")}
              aria-label={t(props.expanded ? "right_dock.restore" : "right_dock.expand")}
              onClick={props.onToggleExpanded}
            >
              <Icon name={props.expanded ? "restore" : "maximize"} size="compact" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="space-inspector-close"
              title={t("common.close")}
              aria-label={t("common.close")}
              onClick={props.onClose}
            >
              <Icon name="close" size="compact" />
            </Button>
          </div>
        </div>
        <div class="artifact-space-inspector__meta" title={metaSummary()}>
          <span class="artifact-space-badge">{t(artifactSpaceCategoryLabelKey(props.item.category))}</span>
          <span class="artifact-space-badge artifact-space-badge--muted">{artifactSpaceFormatBadge(props.item)}</span>
          <span class="artifact-space-inspector__meta-text">{metaSummary()}</span>
          <time datetime={new Date(props.item.timeCreated).toISOString()}>
            {fullStampWithRelative(props.item.timeCreated)}
          </time>
        </div>
        <div class="artifact-space-inspector__actions">
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            data-ui="space-inspector-jump"
            onClick={() => props.onJumpToSource(props.item)}
          >
            <Icon name="arrow-up-right" size="compact" />
            <span>{t("space.action.jump_to_source")}</span>
          </Button>
          <Show when={props.item.archived === null}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="space-inspector-quote"
              title={t("space.action.quote_in_chat")}
              onClick={() => props.onQuoteInChat(props.item)}
            >
              <Icon name="quotation" size="compact" />
              <span>{t("space.action.quote_in_chat")}</span>
            </Button>
          </Show>
          <Show when={canDownload()}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="space-inspector-download"
              aria-disabled={props.downloadBusy || undefined}
              aria-busy={props.downloadBusy || undefined}
              title={t(props.item.sourceKind === "work_office" ? "space.action.download_original" : "space.action.download")}
              onClick={() => {
                if (!props.downloadBusy) props.onDownload(props.item)
              }}
            >
              <Icon name={props.downloadBusy ? "loading" : "download"} size="compact" />
              <span>{t(props.item.sourceKind === "work_office" ? "space.action.download_original" : "space.action.download")}</span>
            </Button>
          </Show>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            data-ui="space-inspector-pin"
            class="artifact-space-action-pin"
            data-pinned={props.item.pinned ? "true" : undefined}
            aria-pressed={props.item.pinned}
            aria-disabled={props.pinBusy || undefined}
            title={t(props.item.pinned ? "space.action.unpin" : "space.action.pin")}
            onClick={() => {
              if (!props.pinBusy) props.onTogglePin(props.item)
            }}
          >
            <Icon name="pin" size="compact" />
            <span>{t(props.item.pinned ? "space.action.unpin" : "space.action.pin")}</span>
          </Button>
        </div>
      </header>
      <div class="artifact-space-inspector__body">
        <Show when={props.item.id} keyed>
          {(_id) => (
            <Switch>
              <Match when={interactivePart()}>
                {(part) => (
                  <div class="artifact-space-inspector__renderer">
                    <InteractiveArtifactPart part={part()} directory={props.item.directory} inRightDock />
                  </div>
                )}
              </Match>
              <Match when={props.item.locator.kind === "task_resource" ? props.item.locator : undefined}>
                {(loc) => (
                  <div class="artifact-space-inspector__renderer">
                    <ConversationArtifactInspector
                      taskID={loc().taskID}
                      title={props.item.title}
                      locator={loc().locator as ArtifactReadLocator}
                      scope={{ authority: captureApiAuthority(), directory: props.item.directory }}
                    />
                  </div>
                )}
              </Match>
              <Match when={props.item.locator.kind === "session_file"}>
                <div class="artifact-space-inspector__renderer">
                  <SessionFileSpacePreview item={props.item} />
                </div>
              </Match>
            </Switch>
          )}
        </Show>
      </div>
    </aside>
  )
}
