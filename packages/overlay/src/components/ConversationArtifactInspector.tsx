import { createDocumentSelection, DocumentSelectionActions } from "./DocumentSelectionActions"
import { DeliveryRows } from "./DeliveryRows"
import {
  ErrorBoundary, Match, Show, Switch, createEffect, createMemo, createResource, createSignal, onCleanup,
  untrack,
} from "solid-js"
import type {
  TaskArtifactRef, TaskArtifactSnapshotIdentity, TaskArtifactSnapshotManifest,
} from "@opencorvus-ai/plugin/task-artifact"
import {
  artifactReadLocatorKey, type ArtifactReadLocator as CanonicalArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-read-locator-key"
import { type ArtifactReadLocator, type ConversationArtifactContent } from "../services/conversation-artifact"
import { localeTag, t, tc } from "../utils/i18n"
import { ArtifactFrame } from "./interactive-artifact/ArtifactFrame"
import { HtmlPreviewFrame } from "./interactive-artifact/HtmlPreviewFrame"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { Dialog } from "./ui/Dialog"
import { reportError } from "../services/diagnostics"
import { Feedback } from "./ui/Feedback"
import { downloadBlob } from "../services/file-download"
import { delimitedTextFormat } from "@opencorvus-ai/util/mime"
import { delimitedArtifactTable, delimitedCellComparator } from "../services/delimited-text-table"
import { jsonArtifactTree } from "../services/json-artifact"
import { loadArtifactDocumentImage } from "../services/artifact-document-images"
import { resolveArtifactDocumentFileLink } from "../services/artifact-document-reference"
import { closeArtifactWorkspace } from "../utils/top-layer"
import type { MarkdownFileLinkHandler } from "./TextPart"
import type { MarkdownImageReader } from "./MarkdownDocumentImages"
import { isZipArchive } from "../services/zip-archive"
import { buildSnapshotHtmlPreviewDocument } from "../services/snapshot-html"
import { officeFormat } from "../utils/office-file"
import { OfficePreview } from "./OfficePreview"
import {
  conversationArtifactDisplayState, setConversationArtifactDisplayState,
  type ConversationArtifactDisplayState,
} from "../store/conversation-ui"
import { ZipPreview, type ZipPreviewSource } from "./ZipPreview"
import {
  CodeArtifact, DocumentArtifact, MediaArtifact, FilePreviewArtifact, TreeArtifact, TableArtifact,
  type CodePayload, type DocumentPayload, type MediaPayload, type FilePreviewPayload,
  type ResourceSelection, type ArtifactReadScope, codeLanguage, createArtifactContentResource,
  ArtifactReadFailure, ArtifactRenderFailure, useObjectURL, artifactByteCount, ArtifactFileInformation,
} from "./ConversationArtifactInspector.content"
export { artifactByteCount } from "./ConversationArtifactInspector.content"

type DocumentLinkIntent = { source: TaskArtifactRef; reference: string }

type ArtifactContentViewProps = {
  taskID: string
  title: string
  content: ConversationArtifactContent
  scope: ArtifactReadScope
  insideSnapshot?: boolean
  onDocumentLink?: (intent: DocumentLinkIntent) => void
  reveal?: ConversationArtifactDisplayState["selectedResourceReveal"]
}

function ArtifactContentView(props: ArtifactContentViewProps) {
  return (
    <ErrorBoundary fallback={(error) => <ArtifactRenderFailure error={error} />}>
      <ArtifactContentRenderer {...props} />
    </ErrorBoundary>
  )
}

function ArtifactContentRenderer(props: ArtifactContentViewProps) {
  const [snapshotOpen, setSnapshotOpen] = createSignal(false)
  const [initialNavigation, setInitialNavigation] = createSignal<DocumentLinkIntent>()
  const [navigationError, setNavigationError] = createSignal<unknown>()
  const [htmlViewMode, setHtmlViewMode] = createSignal<"preview" | "source">("preview")
  const [downloading, setDownloading] = createSignal(false)
  let disposed = false
  onCleanup(() => { disposed = true })
  const openDocumentLink: MarkdownFileLinkHandler = (reference, trigger) => {
    const content = props.content
    const locator = content.locator as CanonicalArtifactReadLocator
    if (locator.source !== "task_artifact_resource") return
    const workspace = trigger.closest<HTMLElement>("[data-artifact-workspace]:popover-open")
    if (workspace) closeArtifactWorkspace(workspace)
    void (async () => {
      if (document.fullscreenElement?.contains(trigger)) await document.exitFullscreen()
      if (props.content !== content || !trigger.isConnected) return
      setNavigationError(undefined)
      const intent = { source: locator.ref, reference }
      if (props.onDocumentLink) props.onDocumentLink(intent)
      else {
        setInitialNavigation(intent)
        setSnapshotOpen(true)
      }
    })().catch((error) => { if (props.content === content) setNavigationError(error) })
  }
  const snapshotLocator = createMemo<ArtifactReadLocator | undefined>(() => {
    const locator = props.content.locator as CanonicalArtifactReadLocator
    return !props.insideSnapshot && locator.source === "task_artifact_resource"
      ? { source: "task_artifact_snapshot", snapshot: locator.ref.snapshot }
      : undefined
  })
  const readingStateKey = () => JSON.stringify([
    "artifact-reader", "resource", props.taskID,
    artifactReadLocatorKey(props.content.locator as CanonicalArtifactReadLocator),
  ])
  const sourceRange = createMemo(() => {
    const location = props.reveal?.location
    return location && "startLine" in location ? location : undefined
  })
  const compareCells = createMemo(() => delimitedCellComparator(localeTag()))
  const textTable = createMemo(() => {
    if (sourceRange()) return undefined
    const format = delimitedTextFormat(props.content.mediaType)
    return format && props.content.text !== undefined
      ? delimitedArtifactTable(props.title, props.content.text, format, (position) => t("artifact.table.column", { position }))
      : undefined
  })
  const jsonTree = createMemo(() => {
    if (sourceRange()) return undefined
    if (props.content.mediaType !== "application/json" || props.content.text === undefined) return undefined
    return jsonArtifactTree(props.title, props.content.text)
  })
  const markdownImages = createMemo<MarkdownImageReader | undefined>(() => {
    const content = props.content
    const locator = content.locator as CanonicalArtifactReadLocator
    if (content.mediaType !== "text/markdown" || locator.source !== "task_artifact_resource") return
    const scope = props.scope
    const taskID = props.taskID
    const source = locator.ref
    return { read: (reference, signal) => loadArtifactDocumentImage({ ...scope, taskID, source, reference, signal }) }
  })
  const language = createMemo(() => codeLanguage(props.content.mediaType) ??
    (sourceRange() && props.content.text !== undefined ? "plaintext" : undefined))
  const isHtmlPreviewable = createMemo(
    () => !sourceRange() && props.content.mediaType.toLowerCase() === "text/html" && props.content.text !== undefined,
  )
  const snapshotHtmlSource = createMemo(() => {
    if (!isHtmlPreviewable() || htmlViewMode() !== "preview") return undefined
    const locator = props.content.locator as CanonicalArtifactReadLocator
    if (locator.source !== "task_artifact_resource") return undefined
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return {
      signal: controller.signal,
      html: props.content.text!,
      source: locator.ref,
      taskID: props.taskID,
      directory: props.scope.directory,
      authority: props.scope.authority,
    }
  })
  const [snapshotHtmlDocument] = createResource(snapshotHtmlSource, async (input) => {
    try {
      return await buildSnapshotHtmlPreviewDocument(input)
    } catch (error) {
      if (input.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
        return undefined
      }
      throw error
    }
  })
  const missingResources = createMemo(() => {
    const missing = snapshotHtmlSource() && snapshotHtmlDocument()?.missing
    return missing?.length ? missing : undefined
  })
  const filename = () => props.content.filename ?? props.title
  const officeSelection = createDocumentSelection(() => [readingStateKey(), props.content, props.scope.authority])
  const officeSource = createMemo(() => {
    const content = props.content
    if (!content.bytes) return undefined
    const format = officeFormat(filename(), content.mediaType)
    if (!format) return undefined
    const bytes = content.bytes
    const mediaType = content.mediaType
    return {
      format,
      key: readingStateKey(),
      authority: props.scope.authority,
      read: async (signal: AbortSignal) => {
        signal.throwIfAborted()
        return new Blob([new Uint8Array(bytes).buffer], { type: mediaType })
      },
    }
  })
  const objectURL = useObjectURL(() => props.content)
  const zipSource = createMemo<ZipPreviewSource | undefined>(() => {
    const content = props.content
    const bytes = content.bytes
    if (!bytes || !isZipArchive(content.mediaType, filename())) return undefined
    return {
      size: content.totalBytes,
      async read(signal) {
        signal.throwIfAborted()
        return new Blob([new Uint8Array(bytes).buffer], { type: content.mediaType })
      },
    }
  })
  const originalExport = () => [{ filename: filename(), mime: props.content.mediaType, url: objectURL() }]
  const sharedSource = () => ({
    url: objectURL(),
    mime: props.content.mediaType,
    sha: props.content.sha256,
    size: props.content.totalBytes,
    filename: filename(),
  })

  return (
    <div class="conversation-artifact-inspector__content">
      <ArtifactFileInformation
        content={props.content}
        onBrowseSnapshot={snapshotLocator() ? () => { setInitialNavigation(undefined); setSnapshotOpen(true) } : undefined}
      />
      <Dialog
        open={snapshotOpen() && Boolean(snapshotLocator())}
        onClose={() => setSnapshotOpen(false)}
        title={t("chat.artifacts.source_snapshot_title", { name: filename() })}
        wider
        formClass="artifact-preview-dialog-form"
        headerActions={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            title={t("common.close")}
            aria-label={t("common.close")}
            onClick={() => setSnapshotOpen(false)}
          >
            <Icon name="close" />
          </Button>
        }
      >
        <Show when={snapshotOpen() && snapshotLocator()}>
          {(locator) => (
            <div class="artifact-preview-dialog-body">
              <p class="conversation-artifact-inspector__status">{t("chat.artifacts.source_snapshot_hint")}</p>
              <ConversationArtifactInspector taskID={props.taskID} title={props.title} locator={locator()} scope={props.scope}
                initialNavigation={initialNavigation()} />
            </div>
          )}
        </Show>
      </Dialog>
      <Show when={navigationError()}><ArtifactRenderFailure error={navigationError()} /></Show>
      <Show when={isHtmlPreviewable()}>
        <div class="conversation-artifact-inspector__html-toolbar">
          <SegmentedControl
            size="sm"
            value={htmlViewMode()}
            onChange={setHtmlViewMode}
            options={[
              { value: "preview", label: t("artifact.actions.preview") },
              { value: "source", label: t("artifact.kind.code@1") },
            ]}
          />
        </div>
      </Show>
      <Switch>
        <Match when={props.content.decodingError}>
          {(error) => <ArtifactRenderFailure error={error()} />}
        </Match>
        <Match when={textTable()}>
          {(payload) => (
            <TableArtifact
              stateKey={readingStateKey()}
              payload={payload()}
              exportFiles={originalExport}
              compareCells={compareCells()}
            />
          )}
        </Match>
        <Match when={jsonTree()}>
          {(payload) => <TreeArtifact stateKey={readingStateKey()} payload={payload()} exportFiles={originalExport} />}
        </Match>
        <Match when={!sourceRange() && props.content.mediaType === "text/markdown" && props.content.text !== undefined}>
          <DocumentArtifact
            stateKey={readingStateKey()}
            exportFiles={originalExport}
            images={markdownImages()}
            onFileLink={(props.content.locator as CanonicalArtifactReadLocator).source === "task_artifact_resource" ? openDocumentLink : undefined}
            location={props.reveal?.location}
            revealRevision={props.reveal?.revision}
            payload={
              {
                schemaVersion: "1",
                renderer: "document@1",
                title: props.title,
                markdown: props.content.text!,
              } satisfies DocumentPayload
            }
          />
        </Match>
        <Match when={isHtmlPreviewable() && htmlViewMode() === "preview"}>
          <ArtifactFrame
            title={props.title}
            kind="html"
            exportFiles={originalExport}
            copyText={() => props.content.text!}
          >
            <Show
              when={!snapshotHtmlSource() || !snapshotHtmlDocument.loading}
              fallback={<div class="conversation-artifact-inspector__status" role="status">{t("common.loading")}</div>}
            >
              <Show when={missingResources()}>
                {(names) => (
                  <Feedback class="file-editor-load-feedback" tone="warning" details={names().join("\n")}>
                    {names().length === 1
                      ? t("file_editor.preview_resource_failed", { name: names()[0] })
                      : t("file_editor.preview_resources_failed", { count: names().length.toLocaleString(localeTag()) })}
                  </Feedback>
                )}
              </Show>
              <HtmlPreviewFrame
                title={props.title}
                html={snapshotHtmlSource() ? (snapshotHtmlDocument()?.html ?? props.content.text!) : props.content.text!}
              />
            </Show>
          </ArtifactFrame>
        </Match>
        <Match when={language() && props.content.text !== undefined}>
          <CodeArtifact
            stateKey={readingStateKey()}
            exportFiles={originalExport}
            lineRange={sourceRange()}
            revealRevision={props.reveal?.revision}
            payload={
              {
                schemaVersion: "1",
                renderer: "code@1",
                title: props.title,
                filename: filename(),
                language: language()!,
                source: props.content.text!,
              } satisfies CodePayload
            }
          />
        </Match>
        <Match when={props.content.mediaType.startsWith("image/") && props.content.bytes}>
          <MediaArtifact
            stateKey={readingStateKey()}
            payload={
              {
                schemaVersion: "1",
                renderer: "media@1",
                title: props.title,
                kind: "image",
                alt: props.title,
                source: sharedSource(),
              } satisfies MediaPayload
            }
          />
        </Match>
        <Match when={props.content.mediaType.startsWith("audio/") && props.content.bytes}>
          <MediaArtifact
            stateKey={readingStateKey()}
            payload={
              {
                schemaVersion: "1",
                renderer: "media@1",
                title: props.title,
                kind: "audio",
                alt: props.title,
                source: sharedSource(),
              } satisfies MediaPayload
            }
          />
        </Match>
        <Match when={props.content.mediaType.startsWith("video/") && props.content.bytes}>
          <MediaArtifact
            stateKey={readingStateKey()}
            payload={
              {
                schemaVersion: "1",
                renderer: "media@1",
                title: props.title,
                kind: "video",
                alt: props.title,
                source: sharedSource(),
              } satisfies MediaPayload
            }
          />
        </Match>
        <Match when={props.content.mediaType === "application/pdf" && props.content.bytes}>
          <FilePreviewArtifact
            stateKey={readingStateKey()}
            payload={
              {
                schemaVersion: "1",
                renderer: "file-preview@1",
                title: props.title,
                kind: "pdf",
                source: sharedSource(),
              } satisfies FilePreviewPayload
            }
          />
        </Match>
        <Match when={officeSource()} keyed>
          {(source) => <>
            <OfficePreview selection={officeSelection} source={source} name={filename()} />
            <DocumentSelectionActions controller={officeSelection} />
          </>}
        </Match>
        <Match when={props.content.bytes}>
          <ArtifactFrame title={props.title} kind={t("chat.artifacts.binary_kind")} expandable={false}>
            <Show when={zipSource()}>{(source) => <ZipPreview defaultOpen name={filename()} source={source()} />}</Show>
            <div class="conversation-artifact-inspector__binary">
              <span>{props.content.mediaType}</span>
              <span>{artifactByteCount(props.content.totalBytes)}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-disabled={downloading() || undefined}
                aria-busy={downloading() || undefined}
                onClick={() => {
                  const bytes = props.content.bytes
                  if (!bytes || downloading()) return
                  setDownloading(true)
                  void downloadBlob(
                    new Blob([new Uint8Array(bytes).buffer], { type: props.content.mediaType }),
                    filename(),
                  )
                    .catch((error) => {
                      if (disposed) return
                      reportError({
                        id: "artifact-download",
                        title: t("common.error"),
                        message: error instanceof Error ? error.message : String(error),
                      })
                    })
                    .finally(() => {
                      if (!disposed) setDownloading(false)
                    })
                }}
              >
                {t(downloading() ? "file.downloading" : "chat.artifacts.download")}
              </Button>
            </div>
          </ArtifactFrame>
        </Match>
      </Switch>
    </div>
  )
}

function SnapshotArtifactView(props: {
  taskID: string
  displayTitle?: string
  locator: ArtifactReadLocator
  content: ConversationArtifactContent
  scope: ArtifactReadScope
  onContentChanged?: () => void
  initialNavigation?: DocumentLinkIntent
}) {
  const manifest = createMemo(() => JSON.parse(props.content.text ?? "") as TaskArtifactSnapshotManifest)
  const snapshot = createMemo(() => props.locator.snapshot as TaskArtifactSnapshotIdentity)
  const stateKey = () => JSON.stringify([
    "artifact-browser", props.taskID, artifactReadLocatorKey(props.locator as CanonicalArtifactReadLocator),
  ])
  const display = () => conversationArtifactDisplayState(stateKey())
  const query = () => display()?.query ?? ""
  const setQuery = (query: string) => setConversationArtifactDisplayState(stateKey(), { query })
  const resourceKey = (resource: ResourceSelection) =>
    artifactReadLocatorKey(resource.locator as CanonicalArtifactReadLocator)
  const resources = createMemo<ResourceSelection[]>(() =>
    Object.entries(manifest().trees).flatMap(([tree, value]) =>
      value.files.map((file) => ({
        tree,
        file,
        locator: {
          source: "task_artifact_resource",
          ref: { snapshot: snapshot(), tree, ...file } satisfies TaskArtifactRef,
        },
      })),
    ),
  )
  const selection = createMemo(() => {
    const key = display()?.selectedResourceKey
    return key ? resources().find((resource) => resourceKey(resource) === key) : undefined
  })
  const [navigationError, setNavigationError] = createSignal<unknown>()
  function navigateDocument(intent: DocumentLinkIntent): void {
    try {
      const target = resolveArtifactDocumentFileLink(intent.source, manifest(), intent.reference)
      const locator = { source: "task_artifact_resource" as const, ref: target.ref }
      setConversationArtifactDisplayState(stateKey(), {
        query: "",
        selectedResourceKey: artifactReadLocatorKey(locator),
        selectedResourceReveal: target.location
          ? { location: target.location, revision: (display()?.selectedResourceReveal?.revision ?? 0) + 1 } : undefined,
      })
      setNavigationError(undefined)
    } catch (error) {
      setNavigationError(error)
    }
  }
  createEffect(() => {
    const intent = props.initialNavigation
    void manifest()
    if (intent) untrack(() => navigateDocument(intent))
  })
  const filteredResources = createMemo(() => {
    const value = query().trim().toLowerCase()
    return value
      ? resources().filter((resource) =>
          `${resource.tree}/${resource.file.path} ${resource.file.media_type}`.toLowerCase().includes(value),
        )
      : resources()
  })
  const [resourceContent, readyResource, resourceError, retryResource] = createArtifactContentResource(() => {
    const selected = selection()
    return selected ? { taskID: props.taskID, title: selected.file.path, locator: selected.locator, scope: props.scope } : undefined
  })

  createEffect(() => {
    void selection()
    void readyResource()
    void resourceContent.loading
    props.onContentChanged?.()
  })

  return (
    <ArtifactFrame title={props.displayTitle ?? t("chat.artifacts.saved_files")} kind={t("chat.artifacts.snapshot_kind")} expandable={false}>
      <div class="conversation-artifact-inspector__snapshot">
        <ArtifactFileInformation content={props.content} />
        <div class="conversation-artifact-inspector__toolbar">
          <SearchField
            clearable
            value={query()}
            size="sm"
            placeholder={t("chat.artifacts.search_resources")}
            onValueChange={setQuery}
          />
          <span>
            {tc("chat.artifacts.resource_count", filteredResources().length, {
              count: filteredResources().length.toLocaleString(localeTag()),
            })}
          </span>
        </div>
        <div class="conversation-artifact-inspector__resources">
          <DeliveryRows
            each={filteredResources()}
            fallback={<div class="conversation-artifact-summary__empty">{t("chat.artifacts.no_resources")}</div>}
          >
            {(resource) => (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="conversation-artifact-inspector__resource"
                data-selected={selection()?.locator === resource.locator ? "true" : undefined}
                onClick={() => {
                  setNavigationError(undefined)
                  setConversationArtifactDisplayState(stateKey(), {
                    selectedResourceKey: resourceKey(resource), selectedResourceReveal: undefined,
                  })
                }}
              >
                <Icon name={fileIconName(resource.file.path, resource.file.media_type)} size="compact" />
                <span class="conversation-artifact-inspector__resource-copy">
                  <strong>{resource.file.path}</strong>
                  <span>
                    {resource.tree} · {resource.file.media_type}
                  </span>
                </span>
                <span>{artifactByteCount(resource.file.bytes)}</span>
              </Button>
            )}
          </DeliveryRows>
        </div>
        <Show when={navigationError()}><ArtifactRenderFailure error={navigationError()} /></Show>
        <Show when={resourceContent.loading}>
          <div class="conversation-artifact-inspector__status" role="status">
            {t("chat.artifacts.loading")}
          </div>
        </Show>
        <Show when={resourceError()}>
          <ArtifactReadFailure error={resourceError()} loading={resourceContent.loading} retry={retryResource} />
        </Show>
        <Show when={readyResource()} keyed>
          {(resolved) => <ArtifactContentView taskID={resolved.request.input.taskID} title={resolved.request.input.title} content={resolved.content} scope={resolved.request.scope} insideSnapshot
            onDocumentLink={navigateDocument} reveal={display()?.selectedResourceReveal} />}
        </Show>
      </div>
    </ArtifactFrame>
  )
}

type ArtifactInspectorProps = {
  taskID: string
  title: string
  /** Presentation only; the original title continues to own the read request. */
  displayTitle?: string
  locator: ArtifactReadLocator
  onContentChanged?: () => void
  scope?: ArtifactReadScope
  initialNavigation?: DocumentLinkIntent
}

function ArtifactInspectorContent(props: ArtifactInspectorProps) {
  const [content, ready, error, retry] = createArtifactContentResource(() => ({
    taskID: props.taskID,
    title: props.title,
    locator: props.locator,
    scope: props.scope,
  }))

  createEffect(() => {
    void ready()
    void content.loading
    props.onContentChanged?.()
  })

  return (
    <div class="conversation-artifact-inspector" data-ui="conversation-artifact-inspector">
      <Show when={content.loading}>
        <div class="conversation-artifact-inspector__status" role="status">
          {t("chat.artifacts.loading")}
        </div>
      </Show>
      <Show when={error()}>
        <ArtifactReadFailure error={error()} loading={content.loading} retry={retry} />
      </Show>
      <Show when={ready()} keyed>
        {(loaded) => (
          <Show
            when={loaded.request.input.locator.source === "task_artifact_snapshot"}
            fallback={<ArtifactContentView taskID={loaded.request.input.taskID} title={loaded.request.input.title} content={loaded.content} scope={loaded.request.scope} />}
          >
            <SnapshotArtifactView
              taskID={loaded.request.input.taskID}
              displayTitle={props.displayTitle}
              locator={loaded.request.input.locator}
              content={loaded.content}
              scope={loaded.request.scope}
              onContentChanged={props.onContentChanged}
              initialNavigation={props.initialNavigation}
            />
          </Show>
        )}
      </Show>
    </div>
  )
}

export function ConversationArtifactInspector(props: ArtifactInspectorProps) {
  return (
    <ErrorBoundary
      fallback={(error) => <ArtifactRenderFailure error={error} />}
    >
      <ArtifactInspectorContent {...props} />
    </ErrorBoundary>
  )
}
