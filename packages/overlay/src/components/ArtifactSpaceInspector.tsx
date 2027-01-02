import { Match, Show, Switch, createMemo, createResource, createSignal, lazy, onCleanup } from "solid-js"
import type { ArtifactSpaceItem } from "../services/artifact-space"
import type { InteractiveArtifactPayload } from "../services/interactive-artifact"
import type { ArtifactSpaceProps } from "./ArtifactSpace.gallery"
import type { RightDockChatContext } from "../services/right-dock-chat-bridge"
import {
  artifactSpaceCategoryIcon,
  artifactSpaceActionSubject,
  artifactSpaceForkCopyLabel,
  artifactSpaceSubtitle,
  loadArtifactSpaceTaskFile,
  taskResourceLocator,
  artifactSpaceCategoryLabelKey,
  artifactSpaceFormatBadge,
  artifactSpaceFormatBadgeRedundant,
  artifactSpaceOwnerKindLabelKey,
  artifactSpaceProjectDisplayName,
} from "../services/artifact-space"
import { captureApiAuthority, fetchResourceAsBlob, fetchResourceAsObjectUrl, isApiAuthorityCurrent } from "../services/api"
import { attachmentNameFromUrl, type ArtifactSpaceSort } from "@opencorvus-ai/transport-protocol"
import { classifyResource } from "../utils/resource-classification"
import { ZipPreview } from "./ZipPreview"
import { fullStampWithRelative } from "../utils/time"
import { useNowTick } from "../services/clock"
import { formatLocalizedSessionTitle } from "../utils/session-title"
import { t } from "../utils/i18n"
import { artifactByteCount, ConversationArtifactInspector } from "./ConversationArtifactInspector"
import {
  formatArtifactSpaceQuoteForChat,
  interactiveArtifactReaderStateKey,
  resolveArtifactSpaceDisplayedBytes,
  type WorkbookQuoteReader,
} from "../services/artifact-quote"
import { artifactCodeLocalDraft } from "../store/conversation-ui"
import { InteractiveArtifactPart } from "./InteractiveArtifactPart"
import { artifactActionFailureMessage, ArtifactExternalDownloadContext, ArtifactWorkspaceHostContext } from "./interactive-artifact/ArtifactFrame"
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
  const fileLocator = () => (props.item.locator.kind === "session_file" &&
    attachmentNameFromUrl(props.item.locator.url)?.projectID === props.item.projectID ? props.item.locator : undefined)
  const mime = () => (fileLocator()?.mime ?? "").toLowerCase()
  const filename = () => fileLocator()?.filename ?? props.item.title
  const resource = createMemo(() => classifyResource(filename(), mime()))
  const zipSource = createMemo(() => {
    const loc = fileLocator()
    if (!loc || resource().kind !== "zip") return
    const authority = captureApiAuthority()
    return { size: loc.bytes, read: (signal: AbortSignal) => fetchResourceAsBlob(loc.url, { authority, signal }) }
  })

  const mediaSource = createMemo(() => {
    const loc = fileLocator()
    if (!loc || (resource().kind !== "image" && !resource().media)) return null
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return { url: loc.url, authority: captureApiAuthority(), signal: controller.signal }
  })
  const [mediaObjectUrl] = createResource(mediaSource, source => fetchResourceAsObjectUrl(source.url, source))

  const officeSelection = createDocumentSelection(() => props.item.id)

  const officeSource = createMemo(() => {
    const loc = fileLocator()
    const format = resource().office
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
      <Match when={mediaSource() && fileLocator()}>
        {(loc) => (
          <div class="artifact-space-inspector__media">
            <Show
              when={!mediaObjectUrl.loading && !mediaObjectUrl.error && mediaObjectUrl()}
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
                <Switch>
                  <Match when={resource().kind === "image"}>
                    <PreviewableImage
                      src={src()}
                      resourceUrl={loc().url}
                      alt={props.item.title}
                      filename={loc().filename}
                      triggerClass="artifact-space-inspector__image-trigger"
                      imageClass="artifact-space-inspector__image"
                    />
                  </Match>
                  <Match when={resource().media === "audio"}>
                    <audio controls src={src()} class="artifact-space-inspector__audio" />
                  </Match>
                  <Match when={resource().media === "video"}>
                    <video controls src={src()} class="artifact-space-inspector__video" />
                  </Match>
                </Switch>
              )}
            </Show>
          </div>
        )}
      </Match>
      <Match when={officeSource()}>
        {(source) => <OfficePreview name={filename()} selection={officeSelection} source={source()} />}
      </Match>
      <Match when={zipSource()}>
        {(source) => <ZipPreview name={filename()} source={source()} />}
      </Match>
      <Match when={(resource().pdf || resource().kind === "text") && fileLocator()}>
        {(loc) => (
          <FilePreviewArtifact
            stateKey={`space:file:${captureApiAuthority().revision}:${props.item.id}`}
            payload={{
              schemaVersion: "1",
              renderer: "file-preview@1",
              kind: resource().pdf ? "pdf" : "text",
              title: props.item.title,
              source: {
                sha: loc().sha,
                url: loc().url,
                mime: loc().mime,
                size: loc().bytes,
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
  active: () => boolean
  sort?: ArtifactSpaceSort
  expanded: boolean
  pinBusy: boolean
  downloadBusy: boolean
  onToggleExpanded: () => void
  onClose: () => void
  onTogglePin: (item: ArtifactSpaceItem) => void
  onDownload: (item: ArtifactSpaceItem) => void
  onJumpToSource: (item: ArtifactSpaceItem) => void
  onQuoteInChat: ArtifactSpaceProps["onQuoteInChat"]
}

export function ArtifactSpaceInspector(props: ArtifactSpaceInspectorProps) {
  const now = useNowTick(15_000)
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

  const localCodeDraft = createMemo(() => {
    if (props.item.locator.kind !== "interactive") return undefined
    const authority = captureApiAuthority()
    const stateKey = interactiveArtifactReaderStateKey({
      authorityRevision: authority.revision,
      directory: props.item.directory,
      sessionID: props.item.locator.sessionID,
      artifactID: props.item.locator.artifactID,
    })
    return artifactCodeLocalDraft(stateKey, authority)
  })

  const displayedBytes = createMemo(() =>
    resolveArtifactSpaceDisplayedBytes({
      publishedBytes: props.item.byteSize,
      localDraftSource: localCodeDraft()?.source,
    }),
  )

  const metaSummary = () => {
    const bytes = displayedBytes()
    const sizeLabel =
      bytes !== null
        ? localCodeDraft()
          ? `${artifactByteCount(bytes)} (${t("artifact.code.modified")})`
          : artifactByteCount(bytes)
        : ""
    const parts = [
      artifactSpaceSubtitle(props.item),
      artifactSpaceProjectDisplayName(props.item.directory, props.item.projectName),
      t(artifactSpaceOwnerKindLabelKey(props.item.ownerKind)),
      formatLocalizedSessionTitle(props.item.ownerTitle),
      sizeLabel,
    ]
    return parts.filter(Boolean).join(" · ")
  }

  const categoryLabel = () => t(artifactSpaceCategoryLabelKey(props.item.category))
  const formatBadge = () => artifactSpaceFormatBadge(props.item)
  const showFormatBadge = () => !artifactSpaceFormatBadgeRedundant(props.item) && formatBadge() !== categoryLabel()
  const displayTitle = () =>
    props.item.disambiguator ? `${props.item.title} ${props.item.disambiguator}` : props.item.title
  const actionSubject = createMemo(() => artifactSpaceActionSubject(props.item))
  const [publishedReader, setPublishedReader] = createSignal<() => InteractiveArtifactPayload | undefined>()
  const registerPublished = (read: () => InteractiveArtifactPayload | undefined) => {
    setPublishedReader(() => read)
    return () => setPublishedReader((current) => current === read ? undefined : current)
  }
  const [workbookReader, setWorkbookReader] = createSignal<WorkbookQuoteReader>()
  const registerWorkbook = (read: WorkbookQuoteReader) => {
    setWorkbookReader(() => read)
    return () => setWorkbookReader((current) => current === read ? undefined : current)
  }
  const isWorkbook = () => props.item.locator.kind === "interactive" && props.item.locator.renderer === "spreadsheet@1"
  const quoteReady = () => props.item.sourceKind === "work_office" || !interactivePart() ||
    (isWorkbook() ? !!workbookReader() : !!publishedReader()?.())
  const quoteLabel = () => t(isWorkbook() ? "space.action.quote_workbook" : "space.action.quote_in_chat")
  const [quoteFailure, setQuoteFailure] = createSignal<{ cause: unknown }>()

  const [quoting, setQuoting] = createSignal(false)
  const quoteLifetime = new AbortController()
  onCleanup(() => quoteLifetime.abort())
  async function quoteInChat() {
    const read = isWorkbook() ? workbookReader() : undefined
    const item = props.item
    if (quoting() || item.archived !== null || !quoteReady()) return
    const owner = captureApiAuthority()
    const current = () => !quoteLifetime.signal.aborted && props.active() && isApiAuthorityCurrent(owner) &&
      props.item.id === item.id &&
      props.item.archived === null && (!read || read === workbookReader())
    const code = localCodeDraft()
    setQuoteFailure(undefined)
    setQuoting(true)
    let formatted: RightDockChatContext
    try {
      if (item.locator.kind === "task_resource") {
        formatted = await loadArtifactSpaceTaskFile(item, item.locator, { authority: owner, signal: quoteLifetime.signal })
      } else {
        const sheets = read ? await read() : undefined
        if (!current()) return
        formatted = formatArtifactSpaceQuoteForChat({
          item: { ...item, locator: item.locator },
          published: publishedReader()?.(),
          workbook: sheets ? { sheets, label: t("space.quote.workbook_values") } : undefined,
          localCodeDraft: code ? { ...code, modifiedLabel: t("artifact.code.modified") } : undefined,
        })
      }
      if (!current()) return
    } catch (cause) {
      if (current()) setQuoteFailure({ cause })
      return
    } finally {
      setQuoting(false)
    }
    props.onQuoteInChat(item, formatted)
  }

  return (
    <aside
      class="artifact-space-inspector"
      data-ui="artifact-space-inspector"
      data-expanded={props.expanded ? "true" : undefined}
      aria-label={t("space.inspector.aria_label")}
    >
      <div class="artifact-space-inspector__window-bar">
        <div class="artifact-space-inspector__window-badges">
          <span class="artifact-space-badge">{categoryLabel()}</span>
          <Show when={showFormatBadge()}>
            <span class="artifact-space-badge artifact-space-badge--muted">{formatBadge()}</span>
          </Show>
          <Show when={artifactSpaceForkCopyLabel(props.item)}>
            {(label) => (
              <span class="artifact-space-badge artifact-space-badge--muted" data-ui="space-fork-badge">
                {label()}
              </span>
            )}
          </Show>
          <Show when={localCodeDraft()}>
            <span class="artifact-space-badge artifact-space-badge--modified" data-ui="space-inspector-modified-badge">
              {t("artifact.code.modified")}
            </span>
          </Show>
          <Show when={props.item.archived !== null}>
            <span class="artifact-space-badge artifact-space-badge--archived" data-ui="space-inspector-archived-badge">
              {t("space.badge.archived")}
            </span>
          </Show>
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
      <div class="artifact-space-inspector__body">
        <header class="artifact-space-inspector__header">
          <div class="artifact-space-inspector__top-row">
            <div class="artifact-space-inspector__title-block">
              <span class="artifact-space-inspector__icon" aria-hidden="true">
                <Icon name={artifactSpaceCategoryIcon(props.item.category)} size="medium" />
              </span>
              <h2 title={displayTitle()}>
                <span class="artifact-space-inspector__title-base">{props.item.title}</span>
                <Show when={props.item.disambiguator}>
                  {(suffix) => (
                    <>
                      {" "}
                      <span class="artifact-space-card__title-suffix" data-ui="space-inspector-disambiguator">
                        {suffix()}
                      </span>
                    </>
                  )}
                </Show>
              </h2>
            </div>
          </div>
          <div class="artifact-space-inspector__meta" title={metaSummary()}>
            <span class="artifact-space-inspector__meta-text">{metaSummary()}</span>
            <Show
              when={props.item.timeUpdated !== props.item.timeCreated}
              fallback={
                <time datetime={new Date(props.item.timeCreated).toISOString()}>
                  {props.sort === "updated"
                    ? t("memory.updated", { value: fullStampWithRelative(props.item.timeUpdated, now()) })
                    : fullStampWithRelative(props.item.timeCreated, now())}
                </time>
              }
            >
              <Show
                when={props.sort === "updated"}
                fallback={
                  <>
                    <time datetime={new Date(props.item.timeCreated).toISOString()}>
                      {t("memory.created", { value: fullStampWithRelative(props.item.timeCreated, now()) })}
                    </time>
                    <span aria-hidden="true">·</span>
                    <time datetime={new Date(props.item.timeUpdated).toISOString()}>
                      {t("memory.updated", { value: fullStampWithRelative(props.item.timeUpdated, now()) })}
                    </time>
                  </>
                }
              >
                <time datetime={new Date(props.item.timeUpdated).toISOString()}>
                  {t("memory.updated", { value: fullStampWithRelative(props.item.timeUpdated, now()) })}
                </time>
                <span aria-hidden="true">·</span>
                <time datetime={new Date(props.item.timeCreated).toISOString()}>
                  {t("memory.created", { value: fullStampWithRelative(props.item.timeCreated, now()) })}
                </time>
              </Show>
            </Show>
          </div>
          <div class="artifact-space-inspector__actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="space-inspector-jump"
              aria-label={`${t("space.action.jump_to_source")}: ${actionSubject()}`}
              onClick={() => props.onJumpToSource(props.item)}
            >
              <Icon name="arrow-up-right" size="compact" />
              <span>{t("space.action.jump_to_source")}</span>
            </Button>
            <Show
              when={props.item.archived === null}
              fallback={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  disabled
                  data-ui="space-inspector-quote-archived"
                  title={t("space.action.quote_archived_hint")}
                  aria-label={`${t("space.action.quote_in_chat")}: ${actionSubject()}`}
                >
                  <Icon name="quotation" size="compact" />
                  <span>{t("space.action.quote_in_chat")}</span>
                </Button>
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                data-ui="space-inspector-quote"
                disabled={!quoteReady()}
                aria-busy={quoting() || undefined}
                aria-disabled={quoting() || undefined}
                title={quoteLabel()}
                aria-label={`${quoteLabel()}: ${actionSubject()}`}
                onClick={() => void quoteInChat()}
              >
                <Icon name="quotation" size="compact" />
                <span>{quoteLabel()}</span>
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
                aria-label={`${t(props.item.sourceKind === "work_office" ? "space.action.download_original" : "space.action.download")}: ${actionSubject()}`}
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
              aria-label={`${t(props.item.pinned ? "space.action.unpin" : "space.action.pin")}: ${actionSubject()}`}
              onClick={() => {
                if (!props.pinBusy) props.onTogglePin(props.item)
              }}
            >
              <Icon name="pin" size="compact" />
              <span>{t(props.item.pinned ? "space.action.unpin" : "space.action.pin")}</span>
            </Button>
          </div>
          <Show when={quoteFailure()}>
            {(failure) => (
              <Feedback tone="error" title={t("artifact.actions.failed")} details={formatErrorDetails(failure().cause)}>
                {artifactActionFailureMessage(failure().cause)}
              </Feedback>
            )}
          </Show>
        </header>
        <Show when={props.item.id} keyed>
          {(_id) => (
            <Switch>
              <Match when={interactivePart()}>
                {(part) => (
                  <div class="artifact-space-inspector__renderer">
                    <ArtifactWorkspaceHostContext.Provider value={{ registerPublished, registerWorkbook }}>
                      <ArtifactExternalDownloadContext.Provider
                        value={() =>
                          canDownload() && props.item.sourceDownload?.kind === "attachment"
                            ? props.item.sourceDownload.url
                            : undefined
                        }
                      >
                        <InteractiveArtifactPart part={part()} directory={props.item.directory} inRightDock />
                      </ArtifactExternalDownloadContext.Provider>
                    </ArtifactWorkspaceHostContext.Provider>
                  </div>
                )}
              </Match>
              <Match when={props.item.locator.kind === "task_resource" ? props.item.locator : undefined}>
                {(loc) => (
                  <div class="artifact-space-inspector__renderer">
                    <ConversationArtifactInspector
                      taskID={loc().taskID}
                      title={props.item.title}
                      locator={taskResourceLocator(props.item, loc().taskID, loc().locator)}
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
