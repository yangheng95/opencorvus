import { Show, createEffect, createMemo, createResource, createSignal, lazy, onCleanup } from "solid-js"
import type { TaskArtifactSnapshotFile } from "@opencorvus-ai/plugin/task-artifact"
import {
  artifactReadLocatorKey, type ArtifactReadLocator as CanonicalArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-read-locator-key"
import type { InteractiveArtifactPayload } from "../services/interactive-artifact"
import {
  loadConversationArtifactContent, type ArtifactReadLocator, type ConversationArtifactContent,
} from "../services/conversation-artifact"
import { localeTag, t } from "../utils/i18n"
import type { ArtifactCodeLanguage } from "./interactive-artifact/CodeArtifact"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"
import { formatErrorDetails } from "../utils/error-details"
import { captureApiAuthority, type ApiAuthority } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"

// Loaded with the artifact the inspector is actually opening; keeping these
// static held CodeMirror and its grammars in the startup bundle.
export const CodeArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/CodeArtifact")).CodeArtifact,
}))
export const DocumentArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/DocumentArtifact")).DocumentArtifact,
}))
export const MediaArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/MediaArtifact")).MediaArtifact,
}))
export const FilePreviewArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/FilePreviewArtifact")).FilePreviewArtifact,
}))
export const TreeArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TreeArtifact")).TreeArtifact,
}))
export const TableArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TableArtifact")).TableArtifact,
}))

export type CodePayload = Extract<InteractiveArtifactPayload, { renderer: "code@1" }>
export type DocumentPayload = Extract<InteractiveArtifactPayload, { renderer: "document@1" }>
export type MediaPayload = Extract<InteractiveArtifactPayload, { renderer: "media@1" }>
export type FilePreviewPayload = Extract<InteractiveArtifactPayload, { renderer: "file-preview@1" }>

export type ResourceSelection = {
  tree: string
  file: TaskArtifactSnapshotFile
  locator: ArtifactReadLocator
}

type ArtifactContentRequest = {
  taskID: string
  title: string
  locator: ArtifactReadLocator
  scope?: ArtifactReadScope
}

export type ArtifactReadScope = { authority: ApiAuthority; directory: string }

export function codeLanguage(mediaType: string): ArtifactCodeLanguage | undefined {
  const normalized = mediaType.toLowerCase()
  if (normalized === "text/css") return "css"
  if (normalized === "text/html") return "html"
  if (normalized === "text/javascript" || normalized === "application/javascript") return "javascript"
  if (normalized === "text/typescript" || normalized === "application/typescript") return "typescript"
  if (normalized === "text/x-python") return "python"
  if (normalized.startsWith("text/")) return "plaintext"
  return undefined
}

export function createArtifactContentResource(source: () => ArtifactContentRequest | undefined) {
  const request = createMemo(
    () => {
      const input = source()
      if (!input) return undefined
      const scope = input.scope ?? { authority: captureApiAuthority(), directory: activeProjectDirectory() }
      const locatorKey = artifactReadLocatorKey(input.locator as CanonicalArtifactReadLocator)
      return {
        key: JSON.stringify([scope.authority.revision, scope.directory, input.taskID, locatorKey, input.title]),
        input: { ...input, locator: JSON.parse(locatorKey) as ArtifactReadLocator },
        scope,
      }
    },
    undefined,
    { equals: (previous, current) => previous?.key === current?.key },
  )
  let activeController: AbortController | undefined
  const [resource, { refetch }] = createResource(request, async (current) => {
    activeController?.abort()
    const controller = new AbortController()
    activeController = controller
    try {
      const content = await loadConversationArtifactContent({
        taskID: current.input.taskID,
        locator: current.input.locator,
        ...current.scope,
        signal: controller.signal,
      })
      return { request: current, content }
    } finally {
      if (activeController === controller) activeController = undefined
    }
  })
  const ready = createMemo(() => {
    const current = request()
    if (!current || resource.loading || resource.error) return undefined
    const resolved = resource()
    return resolved?.request.key === current.key ? resolved : undefined
  })
  const error = createMemo(() => (request() && !resource.loading ? resource.error : undefined))
  createEffect(() => {
    if (!request()) activeController?.abort()
  })
  onCleanup(() => activeController?.abort())
  return [resource, ready, error, refetch] as const
}

export function ArtifactReadFailure(props: { error: unknown; loading?: boolean; retry: () => unknown }) {
  return (
    <Feedback
      tone="error"
      title={t("chat.artifacts.read_failed")}
      details={formatErrorDetails(props.error)}
      actions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          aria-disabled={props.loading || undefined}
          aria-busy={props.loading || undefined}
          onClick={() => {
            if (!props.loading) void props.retry()
          }}
        >
          {t(props.loading ? "common.retrying" : "common.retry")}
        </Button>
      }
    >
      {t("chat.artifacts.read_failed_hint")}
    </Feedback>
  )
}

export function ArtifactRenderFailure(props: { error: unknown }) {
  return (
    <Feedback tone="error" title={t("chat.artifacts.render_failed")} details={formatErrorDetails(props.error)}>
      {t("chat.artifacts.render_failed_hint")}
    </Feedback>
  )
}

export function useObjectURL(content: () => ConversationArtifactContent): () => string {
  const [url, setURL] = createSignal("")
  createEffect(() => {
    const value = content()
    const next = URL.createObjectURL(new Blob([new Uint8Array(value.bytes).buffer], { type: value.mediaType }))
    setURL(next)
    onCleanup(() => URL.revokeObjectURL(next))
  })
  return url
}

export function artifactByteCount(bytes: number): string {
  return t("chat.artifacts.byte_count", { count: new Intl.NumberFormat(localeTag()).format(bytes) })
}

export function ArtifactFileInformation(props: { content: ConversationArtifactContent; onBrowseSnapshot?: () => void }) {
  const snapshotID = () => {
    const locator = props.content.locator as CanonicalArtifactReadLocator
    if (locator.source === "task_artifact_resource") return locator.ref.snapshot.snapshot_id
    if (locator.source === "task_artifact_snapshot") return locator.snapshot.snapshot_id
    return undefined
  }
  return (
    <Disclosure.Root class="conversation-artifact-inspector__file-information" size="sm">
      <Disclosure.Trigger>{t("chat.artifacts.file_information")}</Disclosure.Trigger>
      <Disclosure.Content>
        <dl class="conversation-artifact-inspector__file-facts">
          <Show when={snapshotID()}>
            {(snapshotID) => (
              <div>
                <dt>{t("chat.artifacts.snapshot_id")}</dt>
                <dd><code>{snapshotID()}</code></dd>
              </div>
            )}
          </Show>
          <div>
            <dt>{t("chat.artifacts.media_type")}</dt>
            <dd>{props.content.mediaType}</dd>
          </div>
          <div>
            <dt>{t("chat.artifacts.file_size")}</dt>
            <dd>{artifactByteCount(props.content.totalBytes)}</dd>
          </div>
          <div>
            <dt>{t("chat.artifacts.checksum")}</dt>
            <dd><code>{props.content.sha256}</code></dd>
          </div>
        </dl>
        <Show when={props.onBrowseSnapshot}>
          <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => props.onBrowseSnapshot?.()}>
            {t("chat.artifacts.browse_snapshot")}
          </Button>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}
