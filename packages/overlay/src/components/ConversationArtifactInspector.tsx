import { DeliveryRows } from "./DeliveryRows"
import { ErrorBoundary, Show, createEffect, createMemo, createSignal, untrack } from "solid-js"
import type {
  TaskArtifactRef, TaskArtifactSnapshotIdentity, TaskArtifactSnapshotManifest,
} from "@opencorvus-ai/plugin/task-artifact"
import {
  artifactReadLocatorKey, type ArtifactReadLocator as CanonicalArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-read-locator-key"
import { type ArtifactReadLocator, type ConversationArtifactContent } from "../services/conversation-artifact"
import { localeTag, t, tc } from "../utils/i18n"
import { ArtifactFrame } from "./interactive-artifact/ArtifactFrame"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { SearchField } from "./ui/SearchField"
import { resolveArtifactDocumentFileLink } from "../services/artifact-document-reference"
import { conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../store/conversation-ui"
import {
  type ResourceSelection,
  type ArtifactReadScope,
  createArtifactContentResource,
  ArtifactReadFailure,
  ArtifactRenderFailure,
  artifactByteCount,
  ArtifactFileInformation,
} from "./ConversationArtifactInspector.content"

import {
  createArtifactContentView, type ArtifactInspectorProps, type DocumentLinkIntent,
} from "./ConversationArtifactInspector.reader"
export { artifactByteCount } from "./ConversationArtifactInspector.content"

const ArtifactContentView = createArtifactContentView(ConversationArtifactInspector)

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
