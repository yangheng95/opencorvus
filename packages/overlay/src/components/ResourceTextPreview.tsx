import { ErrorBoundary, Match, Show, Suspense, Switch, createEffect, createMemo, createResource, createSignal, lazy, onCleanup } from "solid-js"
import { decodeText, TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import {
  assertApiAuthorityCurrent,
  captureApiAuthority,
  fetchResourceAsObjectUrl,
  type ApiAuthority,
} from "../services/api"
import { formatErrorDetails } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import { delimitedArtifactTable, delimitedCellComparator, delimitedTextFormat } from "../services/delimited-text-table"
import { jsonArtifactTree } from "../services/json-artifact"
import { artifactCodeReadingPosition, setArtifactCodeReadingPosition } from "../store/conversation-ui"
import { CodeEditor, type CodeEditorNavigation } from "./ui/CodeEditor"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { Badge } from "./ui/Badge"
import { DownloadLink } from "./OriginalFileDownload"
import { SegmentedControl } from "./ui/SegmentedControl"

const TableArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TableArtifact")).TableArtifact,
}))
const TreeArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TreeArtifact")).TreeArtifact,
}))

type TextSource = { mime: string } & (
  | { url: string; authority?: ApiAuthority; blob?: never; readingKey?: never }
  | { blob: Blob; readingKey: string; url?: never; authority?: never }
)
type PreparedTextSource = TextSource & { href?: string }
type TextContent = { href: string; readingKey: string; value: string | TextDecodingError; focusOrigin?: HTMLButtonElement }

async function loadText(source: PreparedTextSource): Promise<TextContent> {
  const href = source.blob ? source.href! : await fetchResourceAsObjectUrl(source.url!, { authority: source.authority })
  const readingKey = source.blob ? source.readingKey : href
  const bytes = source.blob ? new Uint8Array(await source.blob.arrayBuffer()) : await (async () => {
    const response = await fetch(href)
    if (!response.ok) throw new Error(`Text preview failed with HTTP ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  })()
  if (source.authority) assertApiAuthorityCurrent(source.authority)
  try {
    return { href, readingKey, value: decodeText(bytes, source.mime) }
  } catch (error) {
    if (!(error instanceof TextDecodingError)) throw error
    return { href, readingKey, value: error }
  }
}

export function createResourceTextRead(source: () => TextSource | undefined) {
  const prepared = createMemo<PreparedTextSource | undefined>(() => {
    const input = source()
    if (!input) return undefined
    if (input.blob) {
      const href = URL.createObjectURL(input.blob)
      onCleanup(() => URL.revokeObjectURL(href))
      return { ...input, href }
    }
    return {
      url: input.url,
      mime: input.mime,
      authority: input.url.startsWith("/") ? (input.authority ?? captureApiAuthority()) : undefined,
    }
  })
  const [text, { refetch }] = createResource<TextContent, PreparedTextSource, HTMLButtonElement>(
    prepared,
    async (input, { refetching }) => {
      const content = await loadText(input)
      const focusOrigin =
        typeof refetching !== "boolean" && document.activeElement === refetching ? refetching : undefined
      return { ...content, focusOrigin }
    },
  )
  const content = () => (source() && text.state === "ready" ? text() : undefined)
  return {
    content,
    mime: () => source()?.mime,
    error: () => text.error,
    loading: () => text.loading,
    retry(trigger: HTMLButtonElement) {
      if (!text.loading) void refetch(trigger)
    },
    originalHref() {
      const input = prepared()
      if (input?.blob) return input.href
      const url = source()?.url
      return url?.startsWith("/") ? content()?.href : url
    },
  }
}

type TextRead = ReturnType<typeof createResourceTextRead>

export function ResourceTextDownload(props: { read: TextRead; filename: string; label?: string }) {
  return (
    <Show when={props.read.originalHref()}>
      {(href) => <DownloadLink href={href()} name={props.filename} displayLabel={props.label} />}
    </Show>
  )
}

export function ResourceTextPreview(props: { read: TextRead; filename: string; label: string; embedded?: boolean }) {
  const [navigation, setNavigation] = createSignal<CodeEditorNavigation>()
  const [view, setView] = createSignal<"source" | "table" | "tree">("source")
  createEffect(() => {
    props.read.content()?.href
    setView("source")
  })
  const decodingError = () => {
    const value = props.read.content()?.value
    return value instanceof TextDecodingError ? value : undefined
  }
  const decoded = () => {
    const content = props.read.content()
    if (content && typeof content.value === "string")
      return { href: content.href, readingKey: content.readingKey, value: content.value, focusOrigin: content.focusOrigin }
  }
  const table = createMemo(() => {
    const format = delimitedTextFormat(props.read.mime() ?? "")
    const content = decoded()
    return format && content
      ? delimitedArtifactTable(props.label, content.value, format, (position) =>
          t("artifact.table.column", { position }),
        )
      : undefined
  })
  const compareCells = createMemo(() => delimitedCellComparator(localeTag()))
  const jsonSource = () => {
    const mime = props.read.mime()
    return Boolean(mime) && baseMediaType(mime!) === "application/json"
  }
  return (
    <Show
      when={!props.read.error() && !decodingError()}
      fallback={
        <Feedback
          tone="error"
          details={decodingError() ? undefined : formatErrorDetails(props.read.error())}
          actions={
            decodingError() ? undefined : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-disabled={props.read.loading() || undefined}
                aria-busy={props.read.loading() || undefined}
                aria-label={`${t("file.retry_preview")}: ${props.label}`}
                onClick={(event) => props.read.retry(event.currentTarget)}
              >
                {t(props.read.loading() ? "common.retrying" : "file.retry_preview")}
              </Button>
            )
          }
        >
          {decodingError()
            ? t("file.text_encoding_failed", { name: props.label, encoding: decodingError()!.encoding.toUpperCase() })
            : t("file.load_failed", { name: props.label })}
        </Feedback>
      }
    >
      <Show
        when={decoded()}
        keyed
        fallback={
          <div class="msg-artifact-file__loading" role="status">
            {t("artifact.file.loading_text")}
          </div>
        }
      >
        {(content) => {
          const owner = { id: JSON.stringify(["resource-text-code", content.readingKey]), authority: captureApiAuthority() }
          const originalExport = () => [{ filename: props.filename, mime: props.read.mime()!, url: content.href }]
          return <>
            <Show when={table() || jsonSource()}>
              <SegmentedControl
                size="sm"
                value={view()}
                onChange={setView}
                ariaLabel={t("file.preview_view_named", { name: props.label })}
                options={[
                  { value: "source", label: t("file.source_view") },
                  jsonSource()
                    ? { value: "tree", label: t("file.tree_view") }
                    : { value: "table", label: t("file.table_view") },
                ]}
              />
            </Show>
            <Switch
              fallback={
                <>
                  <div class="resource-text-preview__toolbar">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      disabled={!navigation()}
                      title={`${t("code_editor.find")} (Ctrl/Cmd+F)`}
                      aria-label={`${t("code_editor.find")}: ${props.label}`}
                      onClick={() => navigation()?.find()}
                    >
                      {t("code_editor.find")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      disabled={!navigation()}
                      title={`${t("code_editor.go_to_line")} (Ctrl/Cmd+Alt+G)`}
                      aria-label={`${t("code_editor.go_to_line")}: ${props.label}`}
                      onClick={() => navigation()?.goToLine()}
                    >
                      {t("code_editor.go_to_line")}
                    </Button>
                    <Badge tone="neutral" size="sm">{t("file_editor.read_only")}</Badge>
                  </div>
                  <CodeEditor
                    class="msg-artifact-code resource-text-preview"
                    value={content.value}
                    path={props.filename}
                    ariaLabel={props.label}
                    readOnly
                    shouldFocusOnMount={() => {
                      const origin = content.focusOrigin
                      return (
                        !!origin &&
                        (document.activeElement === origin ||
                          (!origin.isConnected && document.activeElement === document.body))
                      )
                    }}
                    onValueChange={() => undefined}
                    onNavigationReady={setNavigation}
                    initialReadingPosition={artifactCodeReadingPosition(owner.id, owner.authority)}
                    onRetireReadingPosition={(position) => setArtifactCodeReadingPosition(owner.id, position, owner.authority)}
                  />
                </>
              }
            >
              <Match when={view() === "table" && table()}>{(payload) => (
                <Suspense fallback={<div role="status">{t("common.loading")}</div>}>
                  <TableArtifact
                    payload={payload()}
                    embedded={props.embedded}
                    compareCells={compareCells()}
                    stateKey={JSON.stringify(["resource-text-table", content.readingKey])}
                    exportFiles={originalExport}
                  />
                </Suspense>
              )}</Match>
              <Match when={view() === "tree" && jsonSource()}>
                <ErrorBoundary fallback={(error) => (
                  <Feedback tone="error" title={t("chat.artifacts.render_failed")} details={formatErrorDetails(error)}>
                    {t("chat.artifacts.render_failed_hint")}
                  </Feedback>
                )}>
                  <Suspense fallback={<div role="status">{t("common.loading")}</div>}>
                    <TreeArtifact
                      payload={jsonArtifactTree(props.label, content.value)}
                      embedded={props.embedded}
                      stateKey={JSON.stringify(["resource-text-tree", content.readingKey])}
                      exportFiles={originalExport}
                    />
                  </Suspense>
                </ErrorBoundary>
              </Match>
            </Switch>
          </>
        }}
      </Show>
    </Show>
  )
}
