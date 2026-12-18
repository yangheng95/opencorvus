import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import {
  DIRECTORY_REFERENCE_MIME,
  DirectoryReferenceManifestSchema,
  LOCAL_DIRECTORY_REFERENCE_MIME,
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT,
} from "@opencorvus-ai/transport-protocol"
import { createMemo, createResource, createSignal, Show, Switch, Match, lazy, Suspense, onCleanup, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import {
  captureApiAuthority,
  fetchResourceAsBlob,
  fetchResourceAsObjectUrl,
  isApiAuthorityCurrent,
  peekResourceObjectUrl,
  resolveResourceUrl,
} from "../services/api"
import { localeTag, t } from "../utils/i18n"
import { PreviewableImage } from "./ImagePreview"
import { imageSequence, type ImageSequence } from "../utils/image-sequence"
import { attachmentImagePreviewUrl, isStoredAttachmentUrl } from "../utils/attachment-resource"
import { Disclosure } from "./ui/Disclosure"
import { createResourceTextRead, ResourceTextDownload, ResourceTextPreview } from "./ResourceTextPreview"
import { DownloadLink, OriginalFileDownload } from "./OriginalFileDownload"
import { attachmentDownloadFilename } from "../services/attachment-reference"
import { openAttachmentPreview } from "../services/attachment-preview"
import { isPreviewDocument } from "../utils/office-file"
import { formatErrorDetails } from "../utils/error-details"
import { Feedback } from "./ui/Feedback"
import { Popover } from "./ui/Popover"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { fileEditorReserved, openSourceFileEditor, revealFileExplorerFolder } from "../services/file-workbench"
import { activeDirectory } from "../services/workspace"
import { boardStore, selectedConversationDirectory } from "../store/board"
import { artifactMediaPosition, setArtifactMediaPosition } from "../store/conversation-ui"
import { projectDirectoryKey } from "../utils/project-directory"
import { serverFileUrlPath } from "../utils/server-path"
import { artifactExportBlob } from "../services/file-download"
import { isZipArchive } from "../services/zip-archive"
import { ZipPreview } from "./ZipPreview"

const LazyPdfPreview = lazy(async () => ({ default: (await import("./PdfPreview")).PdfPreview }))

function PdfContent(props: { url: string; name: string }) {
  return (
    <Suspense fallback={<div role="status">{t("common.loading")}</div>}>
      <LazyPdfPreview url={props.url} label={props.name} />
    </Suspense>
  )
}

// Render a message "file" part: server-persisted attachments carry a URL that
// is either a server-relative path (/attachment/<projectID>/<sha>.<ext>) or
// an inline data URL (the composer's preview bubble before the task is
// submitted). Dropping server-relative paths into <img src> directly breaks
// under Tauri (wrong origin) and under Basic Auth (<img> cannot carry
// Authorization). This component routes through services/api so the same
// path works for every deployment:
//   - data: / blob: / http(s): URLs → used verbatim for media src attrs
//   - "/..." relative URLs → fetched via fetch() (origin + auth handled
//     centrally), converted to a blob object URL owned by the module-level
//     cache in services/api (see fetchResourceAsObjectUrl)
//
// Renderer dispatch by MIME:
//   directory references → project Explorer from user-message history
//   image/*             → <img>
//   video/*             → <video controls>
//   audio/*             → <audio controls>
//   application/pdf     → shared PDF.js preview
//   decodable text     → on-demand text review in user-message history
//   anything else       → filename chip with a download affordance
//
// Failed reads expose the original diagnostic and an explicit retry of the
// same authorized resource. The shared cache continues to own Blob lifetime.

type MediaKind = "image" | "video" | "audio" | "pdf" | "other"

export type MessageFilePart = {
  type: "file"
  displayLabel?: string
  id?: string
  messageID?: string
  url?: string
  mime?: string
  mediaType?: string
  filename?: string
  alt?: string
}

export type FilePartPresentation = "content" | "thumbnail" | "composer-thumbnail"

function isThumbnail(presentation?: FilePartPresentation) {
  return presentation === "thumbnail" || presentation === "composer-thumbnail"
}
export type FilePartMessageRole = "user" | "assistant"

type AttachmentLabelPart = { type?: string; id?: string; messageID?: string; filename?: string }

export function messageAttachmentDisplayLabel(
  part: MessageFilePart,
  parts: readonly AttachmentLabelPart[],
): string | undefined {
  if (!part.id || !part.filename) return undefined
  const files = parts.filter((entry) => entry.type === "file" && entry.messageID === part.messageID)
  return duplicateAttachmentLabel(files, files.findIndex((entry) => entry.id === part.id))
}

export function duplicateAttachmentLabel(files: readonly { filename?: string }[], position: number): string | undefined {
  const name = files[position]?.filename
  if (!name || files.filter((entry) => entry.filename === name).length < 2) return undefined
  return t("chat.attachment.duplicate_label", {
    position: new Intl.NumberFormat(localeTag()).format(position + 1),
    name,
  })
}

function mimeOf(part: MessageFilePart): string {
  return (part.mime || part.mediaType || "").split(";", 1)[0].trim().toLowerCase()
}

function kindOf(part: MessageFilePart): MediaKind {
  const mime = mimeOf(part)
  const url = part.url || ""
  if (mime.startsWith("image/")) return "image"
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("audio/")) return "audio"
  if (mime === "application/pdf") return "pdf"
  if (mime) return "other"
  // MIME-less probes on file extension. Kept narrow — unknown extensions
  // fall through to "other" rather than guess wrong and break <video>.
  if (/^data:image\//i.test(url) || /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)(\?|$)/i.test(url)) return "image"
  if (/^data:video\//i.test(url) || /\.(mp4|webm|mov|m4v|ogv)(\?|$)/i.test(url)) return "video"
  if (/^data:audio\//i.test(url) || /\.(mp3|wav|ogg|m4a|flac|aac)(\?|$)/i.test(url)) return "audio"
  if (/\.pdf(\?|$)/i.test(url)) return "pdf"
  return "other"
}

export function isImageFilePart(part: unknown): part is MessageFilePart {
  if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "file") return false
  return kindOf(part as MessageFilePart) === "image" && Boolean((part as MessageFilePart).url)
}

function needsAuthedFetch(url: string): boolean {
  // data: and blob: URLs are already bytes; absolute http(s) URLs owned by
  // third parties shouldn't receive our auth header. Only server-relative
  // paths (those `resolveResourceUrl` rewrites onto our serverUrl) need the
  // fetch → objectURL dance to carry Authorization / cross-origin.
  return url.startsWith("/")
}

export function compactFileType(name: string, mime: string): string {
  const extension = name.match(/\.([A-Za-z0-9]{1,8})$/)?.[1]
  if (extension) return extension.toUpperCase()
  return mime
}

export function storedFilePresentation(part: MessageFilePart) {
  const kind = kindOf(part)
  if (kind === "image") return "image"
  if (kind === "pdf" || isPreviewDocument(part.filename ?? part.url, mimeOf(part))) return "document"
  if (kind !== "other" || isZipArchive(mimeOf(part), part.filename ?? "")) return "content"
  return isDecodableText(mimeOf(part), part.filename) ? "text" : "download"
}

export function FilePart(props: {
  part: MessageFilePart
  imageGroup?: readonly AttachmentLabelPart[]
  presentation?: FilePartPresentation
  messageRole?: FilePartMessageRole
  displayLabel?: string
  focusOrigin?: HTMLButtonElement
  mediaReadingStateKey?: string
}) {
  const url = () => props.part.url || ""
  const name = () => props.part.filename || url() || "file"
  const label = () => props.displayLabel ?? name()
  const documentLabel = createMemo(() => {
    const value = label()
    const dot = value.lastIndexOf(".")
    return dot > 0 ? [value.slice(0, dot), value.slice(dot)] : [value, ""]
  })
  const alt = () => props.part.alt || name()
  const sequence = () => {
    const group = props.imageGroup
    if (!group) return
    return imageSequence(group.filter(isImageFilePart), props.part, file =>
      file.displayLabel ?? messageAttachmentDisplayLabel(file, group))
  }
  const kind = () => kindOf(props.part)
  const authed = () => needsAuthedFetch(url())
  const thumbnail = () => isThumbnail(props.presentation)
  const composerThumbnail = () => props.presentation === "composer-thumbnail"
  const userHistory = () => props.messageRole === "user"
  const folderReference = () => userHistory() &&
    (mimeOf(props.part) === LOCAL_DIRECTORY_REFERENCE_MIME || mimeOf(props.part) === DIRECTORY_REFERENCE_MIME)
  const historicalText = () => userHistory() && url() && kind() === "other" &&
    isDecodableText(mimeOf(props.part), props.part.filename)
  const zipSource = createMemo(() => {
    if (!url() || !isZipArchive(mimeOf(props.part), name())) return undefined
    const resource = { url: url(), filename: name(), mime: mimeOf(props.part) }
    const authority = authed() ? captureApiAuthority() : undefined
    boardStore.selectEpoch
    return { read: (signal: AbortSignal) => artifactExportBlob(resource, { authority, signal }) }
  })

  return (
    <Switch fallback={<FallbackDownload url={url()} name={name()} displayLabel={props.displayLabel} mime={mimeOf(props.part)} />}>
      <Match when={isStoredAttachmentUrl(url()) && (storedFilePresentation(props.part) === "document" || (storedFilePresentation(props.part) === "text" && !userHistory()))}>
        <div class="msg-file-chip msg-document-chip">
          <Button type="button" variant="ghost" size="sm" tone="neutral"
            aria-label={t("file_editor.open_document", { name: label() })}
            onClick={(event) => openAttachmentPreview({
              url: url(), label: label(), downloadFilename: props.part.filename, trigger: event.currentTarget,
            })}>
            <Icon name={fileIconName(name(), mimeOf(props.part))} size="compact" />
            <span class="msg-file-chip__name">{documentLabel()[0]}</span>
            <span class="msg-document-chip__ext">{documentLabel()[1]}</span>
          </Button>
          <OriginalFileDownload compact url={url()} name={name()} displayLabel={props.displayLabel} />
        </div>
      </Match>
      <Match when={zipSource()}>{(source) => (
        <div class="msg-zip-attachment">
          <ZipPreview name={label()} source={source()} />
          <div class="msg-attachment-inline-actions">
            <Show when={isStoredAttachmentUrl(url())}>
              <Button class="msg-attachment-open-right" type="button" variant="outline" size="sm" tone="neutral"
                aria-label={t("file_editor.open_document", { name: label() })}
                onClick={(event) => openAttachmentPreview({
                  url: url(), label: label(), downloadFilename: props.part.filename, trigger: event.currentTarget,
                })}>
                <Icon name="panel-right" size="compact" />
                <span>{t("artifact.dock.open")}</span>
              </Button>
            </Show>
            <OriginalFileDownload url={url()} name={name()} displayLabel={props.displayLabel} />
          </div>
        </div>
      )}</Match>
      <Match when={folderReference()}>
        <FolderReference url={url()} name={name()} label={label()} stored={mimeOf(props.part) === DIRECTORY_REFERENCE_MIME} />
      </Match>
      <Match when={historicalText() && /^file:/i.test(url())}>
        <LocalTextReference url={url()} name={name()} label={label()} />
      </Match>
      <Match when={historicalText()}>
        <TextAttachment url={url()} name={name()} displayLabel={props.displayLabel} mime={props.part.mime || props.part.mediaType || ""} />
      </Match>
      <Match when={kind() === "image" && url() && authed()}>
        <AuthedImage url={url()} name={name()} filename={props.part.filename} alt={alt()} displayLabel={props.displayLabel} presentation={props.presentation ?? "content"} focusOrigin={props.focusOrigin} sequence={sequence} />
      </Match>
      <Match when={kind() === "image" && url()}>
        <div class={composerThumbnail() ? "composer-attachment-thumbnail" : thumbnail() ? "msg-image-attachment" : "msg-img-wrap"}>
          <PreviewableImage
            src={resolveResourceUrl(url())}
            sequence={sequence}
            alt={alt()}
            filename={props.part.filename}
            displayLabel={props.displayLabel}
            focusOrigin={props.focusOrigin}
            triggerClass={composerThumbnail() ? "composer-attachment-preview-trigger" : thumbnail() ? "msg-image-attachment__trigger" : undefined}
            imageClass={composerThumbnail() ? "chat-attachment-thumb" : thumbnail() ? "msg-image-attachment__image" : undefined}
            imageDataUI={composerThumbnail() ? "composer-image-attachment-thumbnail" : thumbnail() ? "message-image-attachment-thumbnail" : undefined}
          />
        </div>
      </Match>

      <Match when={kind() === "video" && url() && authed()}>
        <AuthedVideo url={url()} name={name()} displayLabel={props.displayLabel} mime={mimeOf(props.part)} readingStateKey={props.mediaReadingStateKey} />
      </Match>
      <Match when={kind() === "video" && url()}>
        <div class="msg-video-wrap">
          <span class="msg-file-chip__name">{label()}</span>
          <MediaPlayer kind="video" src={resolveResourceUrl(url())} label={label()} readingStateKey={props.mediaReadingStateKey} />
        </div>
      </Match>

      <Match when={kind() === "audio" && url() && authed()}>
        <AuthedAudio url={url()} name={name()} displayLabel={props.displayLabel} mime={mimeOf(props.part)} readingStateKey={props.mediaReadingStateKey} />
      </Match>
      <Match when={kind() === "audio" && url()}>
        <div class="msg-audio-wrap">
          <span class="msg-file-chip__name">{label()}</span>
          <MediaPlayer kind="audio" src={resolveResourceUrl(url())} label={label()} readingStateKey={props.mediaReadingStateKey} />
        </div>
      </Match>

      <Match when={kind() === "pdf" && url()}>
        <PdfAttachment url={url()} name={name()} displayLabel={props.displayLabel} authed={authed()} compact={props.presentation === "thumbnail"} />
      </Match>
    </Switch>
  )
}

function FolderReference(props: { url: string; name: string; label: string; stored: boolean }) {
  const [opening, setOpening] = createSignal(false)
  const [failure, setFailure] = createSignal<{ kind: "outside-project" } | { kind: "read"; cause: unknown }>()
  let mounted = true
  onCleanup(() => { mounted = false })

  async function open(origin: HTMLButtonElement) {
    const directory = selectedConversationDirectory()
    if (!directory || opening()) return
    const explorerDirectory = activeDirectory().trim()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const url = props.url
    const stored = props.stored
    const ownsSource = () => mounted && props.url === url && boardStore.selectEpoch === selectionEpoch &&
      isApiAuthorityCurrent(authority)
    setFailure(undefined)
    if (projectDirectoryKey(explorerDirectory) !== projectDirectoryKey(directory)) {
      setFailure({ kind: "outside-project" })
      return
    }
    setOpening(true)
    try {
      const result = await revealFileExplorerFolder({
        directory: explorerDirectory,
        authority,
        selectionEpoch,
        origin,
      }, async () => {
        if (!stored) return serverFileUrlPath(url, directory)
        if (!isStoredAttachmentUrl(url)) throw new TypeError("Invalid stored folder reference URL")
        const blob = await fetchResourceAsBlob(url, { authority })
        const manifest = JSON.parse(await blob.text())
        return DirectoryReferenceManifestSchema.parse(manifest).path
      }, () => ownsSource() && projectDirectoryKey(activeDirectory()) === projectDirectoryKey(directory))
      if (ownsSource() && result === "outside-project") setFailure({ kind: result })
    } catch (cause) {
      if (ownsSource()) setFailure({ kind: "read", cause })
    } finally {
      if (mounted) setOpening(false)
    }
  }

  return (
    <>
      <div class="msg-file-chip msg-folder-reference">
        <span class="msg-file-chip__name">{props.label}</span>
        <div class="msg-folder-reference__actions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            disabled={!selectedConversationDirectory()}
            aria-busy={opening() || undefined}
            aria-label={t("file.open_folder_named", { name: props.label })}
            onClick={(event) => void open(event.currentTarget)}
          >
            {t("file.open_folder")}
          </Button>
          <Show when={props.stored && isStoredAttachmentUrl(props.url)}>
            <OriginalFileDownload
              url={props.url}
              name={attachmentDownloadFilename({ mime: DIRECTORY_REFERENCE_MIME, filename: props.name })}
              displayLabel={props.label}
              actionLabel={{
                text: t("file.download_folder_reference"),
                accessibleName: t("file.download_folder_reference_named", { name: props.label }),
              }}
            />
          </Show>
        </div>
      </div>
      <Show when={failure()}>
        {(error) => {
          const details = () => {
            const current = error()
            return current.kind === "read" ? formatErrorDetails(current.cause) : undefined
          }
          return (
            <Feedback tone="error" details={details()}>
              {error().kind === "outside-project"
                ? t("file.folder_outside_project")
                : t("file.load_failed", { name: props.label })}
            </Feedback>
          )
        }}
      </Show>
    </>
  )
}

function LocalTextReference(props: { url: string; name: string; label: string }) {
  const [opening, setOpening] = createSignal(false)
  const [failure, setFailure] = createSignal<{ cause: unknown }>()

  async function open() {
    const directory = selectedConversationDirectory()
    if (!directory || opening() || fileEditorReserved()) return
    const authority = captureApiAuthority()
    const epoch = boardStore.selectEpoch
    const url = props.url
    setFailure(undefined)
    setOpening(true)
    try {
      const path = serverFileUrlPath(url, directory)
      await openSourceFileEditor(path, { directory, authority }, undefined, props.name)
    } catch (cause) {
      if (isApiAuthorityCurrent(authority) && boardStore.selectEpoch === epoch && props.url === url) setFailure({ cause })
    } finally {
      setOpening(false)
    }
  }

  return (
    <>
      <div class="msg-file-chip">
        <span class="msg-file-chip__name">{props.label}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={!selectedConversationDirectory() || fileEditorReserved()}
          aria-busy={opening() || undefined}
          aria-label={`${t("chat.source_open_current_file")}: ${props.label}`}
          onClick={() => void open()}
        >
          {t("chat.source_open_current_file")}
        </Button>
      </div>
      <Show when={failure()}>
        {(error) => (
          <Feedback tone="error" details={formatErrorDetails(error().cause)}>
            {t("file.load_failed", { name: props.label })}
          </Feedback>
        )}
      </Show>
    </>
  )
}

function TextAttachment(props: { url: string; name: string; displayLabel?: string; mime: string }) {
  const [expanded, setExpanded] = createSignal(false)
  const textRead = createResourceTextRead(() => expanded() ? { url: props.url, mime: props.mime } : undefined)
  return (
    <Disclosure.Root class="msg-text-attachment" variant="surface" open={expanded()} onOpenChange={setExpanded}>
      <Disclosure.Trigger
        indicatorPosition="end"
        aria-label={t("chat.attachment.preview", { name: props.displayLabel ?? props.name })}
      >
        <span class="msg-text-attachment__type">{compactFileType(props.name, props.mime)}</span>
        <span class="msg-text-attachment__name">{props.displayLabel ?? props.name}</span>
      </Disclosure.Trigger>
      <Disclosure.Content>
        <Show when={expanded()}>
          <ResourceTextPreview read={textRead} filename={props.name} label={props.displayLabel ?? props.name} />
          <div class="msg-text-attachment__actions">
            <Show when={isStoredAttachmentUrl(props.url)}>
              <Button class="msg-attachment-open-right" type="button" variant="outline" size="sm" tone="neutral"
                aria-label={t("file_editor.open_document", { name: props.displayLabel ?? props.name })}
                onClick={(event) => openAttachmentPreview({
                  url: props.url, label: props.displayLabel ?? props.name, downloadFilename: props.name, trigger: event.currentTarget,
                })}>
                <Icon name="panel-right" size="compact" />
                <span>{t("artifact.dock.open")}</span>
              </Button>
            </Show>
            <ResourceTextDownload read={textRead} filename={props.name} label={props.displayLabel} />
          </div>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}

function PdfAttachment(props: { url: string; name: string; displayLabel?: string; authed: boolean; compact: boolean }) {
  const [expanded, setExpanded] = createSignal(false)
  const content = () => (
    <Show when={props.authed} fallback={<div class="msg-pdf-wrap"><PdfContent url={props.url} name={props.displayLabel ?? props.name} /></div>}>
      <StoredPdfPreview url={props.url} name={props.name} displayLabel={props.displayLabel} inlineDownload />
    </Show>
  )

  return (
    <Show when={props.compact} fallback={content()}>
      <Disclosure.Root class="msg-pdf-attachment" variant="surface" open={expanded()} onOpenChange={setExpanded}>
        <Disclosure.Trigger
          indicatorPosition="end"
          aria-label={t("chat.attachment.preview", { name: props.displayLabel ?? props.name })}
        >
          <span class="msg-pdf-attachment__type">PDF</span>
          <span class="msg-pdf-attachment__name">{props.displayLabel ?? props.name}</span>
        </Disclosure.Trigger>
        <Disclosure.Content>
          <Show when={expanded()}>{content()}</Show>
        </Disclosure.Content>
      </Disclosure.Root>
    </Show>
  )
}

// ── Auth-proxied media ──
// Blob lifetime is owned by the module-level cache in services/api —
// remounts do not revoke URLs, so these components do not need onCleanup.
// `initialValue` seeds the resource signal from the cache so a cache-hit
// path renders on the first tick without a spinner flash.

function AuthedImage(props: {
  url: string
  name: string
  filename?: string
  alt: string
  displayLabel?: string
  presentation: FilePartPresentation
  focusOrigin?: HTMLButtonElement
  sequence: () => ImageSequence | undefined
}) {
  const thumbnail = () => isThumbnail(props.presentation)
  const composerThumbnail = () => props.presentation === "composer-thumbnail"
  const previewUrl = () => attachmentImagePreviewUrl(props.url)
  const displayUrl = () =>
    thumbnail() ? `${props.url}?variant=${SCREENSHOT_BROWSER_THUMBNAIL_VARIANT}` : previewUrl()
  const [objectUrl, { refetch }] = createResource(
    () => ({ url: displayUrl(), authority: captureApiAuthority() }),
    (source, { refetching }) => fetchResourceAsObjectUrl(source.url, {
      authority: source.authority,
      reuseRenditionError: refetching === false,
    }),
    {
      initialValue: peekResourceObjectUrl(displayUrl()),
    },
  )

  return (
    <Show when={!objectUrl.error} fallback={
      <LoadError name={props.displayLabel ?? props.name} error={objectUrl.error} loading={objectUrl.loading}
        onRetry={() => void refetch()} presentation={props.presentation}>
        <Show when={!composerThumbnail() && isStoredAttachmentUrl(props.url)}>
          <OriginalFileDownload url={props.url} name={props.name} displayLabel={props.displayLabel} />
        </Show>
      </LoadError>
    }>
      <Show when={!objectUrl.loading && objectUrl()} fallback={composerThumbnail() ? <span class="chat-attachment-icon" aria-hidden="true"><Icon name={fileIconName(props.filename || props.alt, "image/*")} size="medium" /></span> : <div role="status">{t("common.loading")}</div>}>
        {(resolved) => (
          <div class={composerThumbnail() ? "composer-attachment-thumbnail" : thumbnail() ? "msg-image-attachment" : "msg-img-wrap"}>
            <PreviewableImage
              src={resolved()}
              resourceUrl={props.url}
              sequence={props.sequence}
              alt={props.alt}
              filename={props.filename}
              displayLabel={props.displayLabel}
              focusOrigin={props.focusOrigin}
              triggerClass={composerThumbnail() ? "composer-attachment-preview-trigger" : thumbnail() ? "msg-image-attachment__trigger" : undefined}
              imageClass={composerThumbnail() ? "chat-attachment-thumb" : thumbnail() ? "msg-image-attachment__image" : undefined}
              imageDataUI={composerThumbnail() ? "composer-image-attachment-thumbnail" : thumbnail() ? "message-image-attachment-thumbnail" : undefined}
            />
          </div>
        )}
      </Show>
    </Show>
  )
}

function AuthedVideo(props: { url: string; name: string; displayLabel?: string; mime: string; readingStateKey?: string }) {
  const [objectUrl, { refetch }] = createResource(
    () => ({ url: props.url, authority: captureApiAuthority() }),
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority }),
    {
      initialValue: peekResourceObjectUrl(props.url),
    },
  )
  return (
    <Show when={!objectUrl.error} fallback={<LoadError name={props.displayLabel ?? props.name} error={objectUrl.error} loading={objectUrl.loading} onRetry={() => void refetch()} />}>
      <Show when={!objectUrl.loading && objectUrl()} fallback={<div role="status">{t("common.loading")}</div>}>
        {(resolved) => (
          <div class="msg-video-wrap">
            <span class="msg-file-chip__name">{props.displayLabel ?? props.name}</span>
            <MediaPlayer kind="video" src={resolved()} label={props.displayLabel ?? props.name} readingStateKey={props.readingStateKey}>
              {props.mime ? <source src={resolved()} type={props.mime} /> : null}
            </MediaPlayer>
            <div class="msg-attachment-inline-actions">
              <Show when={isStoredAttachmentUrl(props.url)}>
                <Button class="msg-attachment-open-right" type="button" variant="outline" size="sm" tone="neutral"
                  aria-label={t("file_editor.open_document", { name: props.displayLabel ?? props.name })}
                  onClick={(event) => openAttachmentPreview({
                    url: props.url, label: props.displayLabel ?? props.name, downloadFilename: props.name, trigger: event.currentTarget,
                  })}>
                  <Icon name="panel-right" size="compact" />
                  <span>{t("artifact.dock.open")}</span>
                </Button>
              </Show>
              <DownloadLink href={resolved()} name={props.name} displayLabel={props.displayLabel} />
            </div>
          </div>
        )}
      </Show>
    </Show>
  )
}

function MediaPlayer(props: { kind: "audio" | "video"; src: string; label: string; readingStateKey?: string; children?: JSX.Element }) {
  const source = createMemo(() => ({
    kind: props.kind,
    src: props.src,
    owner: props.readingStateKey ? { id: props.readingStateKey, authority: captureApiAuthority() } : undefined,
  }))
  return <Show when={source()} keyed>{(current) => {
    let media: HTMLMediaElement | undefined
    const position = current.owner ? artifactMediaPosition(current.owner.id, current.owner.authority) : undefined
    onCleanup(() => {
      if (!current.owner || !media) return
      if (
        media.readyState >= HTMLMediaElement.HAVE_METADATA &&
        Number.isFinite(media.duration) && media.duration > 0 && Number.isFinite(media.currentTime)
      ) {
        setArtifactMediaPosition(current.owner.id, media.currentTime, current.owner.authority)
      }
      media.pause()
    })
    return <Dynamic
      component={current.kind}
      ref={(element: HTMLMediaElement) => { media = element }}
      class={`md-${current.kind}`}
      src={current.src}
      aria-label={props.label}
      controls
      preload="metadata"
      onLoadedMetadata={() => { if (media && position !== undefined) media.currentTime = position }}
    >{props.children}</Dynamic>
  }}</Show>
}

function AuthedAudio(props: { url: string; name: string; displayLabel?: string; mime: string; readingStateKey?: string }) {
  const [objectUrl, { refetch }] = createResource(
    () => ({ url: props.url, authority: captureApiAuthority() }),
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority }),
    {
      initialValue: peekResourceObjectUrl(props.url),
    },
  )
  return (
    <Show when={!objectUrl.error} fallback={<LoadError name={props.displayLabel ?? props.name} error={objectUrl.error} loading={objectUrl.loading} onRetry={() => void refetch()} />}>
      <Show when={!objectUrl.loading && objectUrl()} fallback={<div role="status">{t("common.loading")}</div>}>
        {(resolved) => (
          <div class="msg-audio-wrap">
            <span class="msg-file-chip__name">{props.displayLabel ?? props.name}</span>
            <MediaPlayer kind="audio" src={resolved()} label={props.displayLabel ?? props.name} readingStateKey={props.readingStateKey}>
              {props.mime ? <source src={resolved()} type={props.mime} /> : null}
            </MediaPlayer>
            <div class="msg-attachment-inline-actions">
              <Show when={isStoredAttachmentUrl(props.url)}>
                <Button class="msg-attachment-open-right" type="button" variant="outline" size="sm" tone="neutral"
                  aria-label={t("file_editor.open_document", { name: props.displayLabel ?? props.name })}
                  onClick={(event) => openAttachmentPreview({
                    url: props.url, label: props.displayLabel ?? props.name, downloadFilename: props.name, trigger: event.currentTarget,
                  })}>
                  <Icon name="panel-right" size="compact" />
                  <span>{t("artifact.dock.open")}</span>
                </Button>
              </Show>
              <DownloadLink href={resolved()} name={props.name} displayLabel={props.displayLabel} />
            </div>
          </div>
        )}
      </Show>
    </Show>
  )
}

function StoredPdfPreview(props: { url: string; name: string; displayLabel?: string; inlineDownload?: boolean }) {
  const [objectUrl, { refetch }] = createResource(
    () => ({ url: props.url, authority: captureApiAuthority() }),
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority }),
    {
      initialValue: peekResourceObjectUrl(props.url),
    },
  )
  return (
    <Show when={!objectUrl.error} fallback={<LoadError name={props.displayLabel ?? props.name} error={objectUrl.error} loading={objectUrl.loading} onRetry={() => void refetch()} />}>
      <Show when={!objectUrl.loading && objectUrl()} fallback={<div role="status">{t("common.loading")}</div>}>
        {(resolved) => (
          <div class="msg-pdf-wrap">
            <PdfContent url={resolved()} name={props.displayLabel ?? props.name} />
            <Show when={props.inlineDownload}>
              <DownloadLink href={resolved()} name={props.name} displayLabel={props.displayLabel} />
            </Show>
          </div>
        )}
      </Show>
    </Show>
  )
}

// ── Fallback + helpers ──

function FallbackDownload(props: { url: string; name: string; displayLabel?: string; mime: string }) {
  return (
    <div class="msg-file-chip">
      <Icon name={fileIconName(props.name, props.mime)} size="compact" />
      <span class="msg-file-chip__name">{props.displayLabel ?? props.name}</span>
      <Show when={props.mime}>
        <span class="msg-file-chip__mime">
          {compactFileType(props.name, props.mime)}
        </span>
      </Show>
      <OriginalFileDownload url={props.url} name={props.name} displayLabel={props.displayLabel} />
    </div>
  )
}

function LoadError(props: {
  name: string
  error: unknown
  loading: boolean
  onRetry: () => void
  presentation?: FilePartPresentation
  children?: JSX.Element
}) {
  const thumbnail = () => isThumbnail(props.presentation)
  const named = () => props.presentation === "thumbnail"
  const previewError = () => t("file.preview_unavailable_named", { name: props.name })
  const feedback = () => (
    <Feedback
      class="msg-file-error"
      tone="error"
      details={formatErrorDetails(props.error)}
      actions={
        <>
          <Show when={!thumbnail()}>{props.children}</Show>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            aria-disabled={props.loading || undefined}
            aria-label={`${t("file.retry_preview")}: ${props.name}`}
            onClick={() => { if (!props.loading) props.onRetry() }}
          >
            {t(props.loading ? "common.retrying" : "file.retry_preview")}
          </Button>
        </>
      }
    >
      {thumbnail() ? previewError() : t("file.load_failed", { name: props.name })}
    </Feedback>
  )
  const trigger = () => (
    <Popover.Trigger as={Button} type="button"
      class={named() ? "msg-preview-error-trigger" : "composer-attachment-error-trigger"}
      variant="ghost" size={named() ? "sm" : "icon"} tone="danger" data-chrome="row-action"
      aria-label={previewError()}>
      <Icon name="error-reason" size="medium" />
      <Show when={named()}><span class="msg-file-chip__name">{props.name}</span></Show>
    </Popover.Trigger>
  )
  return (
    <Show when={thumbnail()} fallback={feedback()}>
      <Popover.Root placement="top-start" gutter={6} fitViewport>
        <Show when={named()} fallback={trigger()}>
          <div class="msg-file-chip msg-preview-error">{trigger()}{props.children}</div>
        </Show>
        <Popover.Portal>
          <Popover.Content class="attachment-error-popover" aria-label={previewError()}>
            {feedback()}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </Show>
  )
}
