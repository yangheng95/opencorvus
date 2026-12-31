import type { DocumentOutputSource } from "../../services/document-output"
import { DocumentOutputActions } from "../DocumentOutputActions"
import { Show, createEffect, createMemo, createSignal, For, onCleanup } from "solid-js"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { decodeText } from "@opencorvus-ai/util/text-decoding"
import type { ArtifactExport } from "../../services/artifact-export"
import { artifactExportBlob, downloadBlob } from "../../services/file-download"
import { captureApiAuthority, captureResourceAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { boardStore } from "../../store/board"
import { copyText } from "../../services/clipboard"
import { reportError } from "../../services/diagnostics"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { fileIconName } from "../../utils/file-icon"
import { t } from "../../utils/i18n"
import { useDisclosure } from "../../solid/disclosure"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { DropdownMenu } from "../ui/DropdownMenu"
import { topLayerPortalMount } from "../../utils/top-layer"

export function ArtifactActions(props: {
  files: () => ArtifactExport[]
  prepareExport?: () => Promise<void>
  hideDownload?: boolean
  singleDirectDownload?: ArtifactExport
  documentOutput?: DocumentOutputSource
  copyText?: () => string | Promise<string>
  copyLabel?: string
  disabled?: boolean
  onActionStart: () => void
  onActionError: (error: unknown) => void
}) {
  type Action = {
    controller: AbortController
    files: ArtifactExport[]
    copyAccessor: typeof props.copyText
    authority?: ApiAuthority
    selection: number
  }
  type ActionFeedback = { entry: Action; kind: "copied" | "download-started" }
  const [operation, setOperation] = createSignal<Action>()
  const [preparing, setPreparing] = createSignal(false)
  const busy = () => preparing() || Boolean(operation())
  const [feedback, setFeedback] = createSignal<ActionFeedback>()
  const [files, setFiles] = createSignal<ArtifactExport[]>([])
  const downloads = useDisclosure()
  let reset: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let trigger: HTMLButtonElement | undefined
  const matchesCurrent = (entry: Action) => {
    if (disposed || props.copyText !== entry.copyAccessor) return false
    if (entry.authority && (!isApiAuthorityCurrent(entry.authority) || boardStore.selectEpoch !== entry.selection))
      return false
    const current = props.files()
    const sameExport = (left: ArtifactExport, right: ArtifactExport) =>
      left.filename === right.filename &&
      left.mime === right.mime &&
      ("text" in left && "text" in right
        ? left.text === right.text
        : "url" in left && "url" in right
          ? left.url === right.url
          : "blob" in left && "blob" in right)
    return current.length === entry.files.length && current.every((file, index) => sameExport(file, entry.files[index]!))
  }
  const reportActionError = (error: unknown, id = "artifact-action") => {
    reportError({
      id,
      title: t("common.error"),
      message: formatErrorSummary(error),
      details: formatErrorDetails(error),
    })
    props.onActionError(error)
  }
  const owns = (entry: Action) => operation() === entry && !entry.controller.signal.aborted && matchesCurrent(entry)
  const currentFeedback = createMemo(() => {
    const value = feedback()
    try {
      return value && matchesCurrent(value.entry) ? value : undefined
    } catch {
      return undefined
    }
  })
  const showsCopied = () => currentFeedback()?.kind === "copied"
  const showFeedback = (entry: Action, kind: ActionFeedback["kind"]) => {
    const value = { entry, kind }
    setFeedback(value)
    clearTimeout(reset)
    reset = setTimeout(() => {
      if (feedback() === value) setFeedback(undefined)
    }, 2000)
  }
  const retire = (entry: Action) => {
    entry.controller.abort()
    if (operation() === entry) setOperation(undefined)
  }
  createEffect(() => {
    const entry = operation()
    if (!entry) return
    try {
      if (!owns(entry)) retire(entry)
    } catch (error) {
      reportActionError(error)
      retire(entry)
    }
  })
  onCleanup(() => {
    disposed = true
    clearTimeout(reset)
    const entry = operation()
    if (entry) retire(entry)
  })
  async function run(action: (entry: Action) => Promise<void>, selected?: ArtifactExport) {
    if (operation() || props.disabled) return
    clearTimeout(reset)
    setFeedback(undefined)
    props.onActionStart()
    let entry: Action | undefined
    try {
      const current = props.files().map(file => ({ ...file }))
      const source = selected ?? current[0]
      entry = {
        controller: new AbortController(), files: current, copyAccessor: props.copyText,
        authority: source && "url" in source ? captureResourceAuthority(source.url) : undefined,
        selection: boardStore.selectEpoch,
      }
      if (selected && !current.some(file => file.filename === selected.filename && file.mime === selected.mime &&
        ("text" in file && "text" in selected
          ? file.text === selected.text
          : "url" in file && "url" in selected
            ? file.url === selected.url
            : "blob" in file && "blob" in selected))) return
      setOperation(entry)
      await action(entry)
    } catch (error) {
      if (disposed || (entry && (operation() !== entry || entry.controller.signal.aborted))) return
      try {
        if (entry && !matchesCurrent(entry)) return
      } catch (currentError) {
        reportActionError(currentError)
        return
      }
      reportActionError(error)
    } finally {
      if (entry && operation() === entry) setOperation(undefined)
    }
  }
  const copy = () =>
    run(async (entry) => {
      const file = entry.files[0]
      const value = entry.copyAccessor
        ? await entry.copyAccessor()
        : !file
          ? ""
          : "text" in file
            ? file.text
            : "blob" in file
              ? isDecodableText(file.mime, file.filename)
                ? decodeText(new Uint8Array(await (await file.blob()).arrayBuffer()), file.mime)
                : file.filename
              : isDecodableText(file.mime, file.filename)
                ? decodeText(new Uint8Array(await (await artifactExportBlob(file, {
                  authority: entry.authority, signal: entry.controller.signal,
                })).arrayBuffer()), file.mime)
                : file.filename
      if (!owns(entry)) return
      await copyText(value)
      if (!owns(entry)) return
      showFeedback(entry, "copied")
    })
  // Finish live edits once at the point of intent. Feedback and stale-entry
  // checks must remain synchronous reads of the resulting files.
  const withPreparedFiles = async (action: () => void) => {
    if (busy() || props.disabled || disposed) return
    if (!props.prepareExport) return action()
    const owner = captureApiAuthority()
    const selection = boardStore.selectEpoch
    const current = () => !disposed && isApiAuthorityCurrent(owner) && boardStore.selectEpoch === selection
    setPreparing(true)
    props.onActionStart()
    try {
      await props.prepareExport()
    } catch (error) {
      if (current() && !(error instanceof DOMException && error.name === "AbortError")) reportActionError(error)
      return
    } finally {
      setPreparing(false)
    }
    if (current() && !props.disabled) action()
  }
  const prepareDownloads = (open: boolean) => {
    if (!open) {
      downloads.close()
      return
    }
    void withPreparedFiles(() => {
      props.onActionStart()
      try {
        setFiles(props.files())
        downloads.openIt()
      } catch (error) {
        setFiles([])
        reportActionError(error, "artifact-export")
      }
    })
  }
  const copyButtonLabel = () => props.copyLabel || t("artifact.actions.copy")
  return (
    <div class="msg-artifact__actions">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        tone="neutral"
        disabled={props.disabled}
        aria-disabled={busy() || props.disabled || undefined}
        aria-busy={busy() || undefined}
        title={copyButtonLabel()}
        aria-label={copyButtonLabel()}
        onClick={() => void withPreparedFiles(copy)}
      >
        <Icon name={showsCopied() ? "check" : "copy"} size="compact" />
      </Button>
      <Show when={!props.hideDownload}>
        <Show
          when={props.singleDirectDownload}
          fallback={
            <DropdownMenu.Root
              open={downloads.open()}
              onOpenChange={prepareDownloads}
              placement="bottom-end"
              gutter={4}
              fitViewport
            >
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                ref={trigger}
                variant="ghost"
                size="sm"
                tone="neutral"
                disabled={props.disabled}
                aria-disabled={busy() || props.disabled || undefined}
                aria-busy={busy() || undefined}
                title={t("artifact.actions.download")}
                aria-label={t("artifact.actions.download")}
              >
                <Icon name={busy() ? "loading" : currentFeedback()?.kind === "download-started" ? "check" : "download"} size="compact" />
                <span>{t("artifact.actions.download")}</span>
                <Icon name="chevron-down" size="compact" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal mount={topLayerPortalMount(trigger)}>
                <DropdownMenu.Content class="msg-artifact__download-menu">
                  <For each={files()}>
                    {(file) => (
                      <DropdownMenu.Item
                        onSelect={() => void run(async entry => {
                          const blob = await artifactExportBlob(file, { authority: entry.authority, signal: entry.controller.signal })
                          if (!owns(entry)) return
                          const saved = await downloadBlob(blob, file.filename)
                          if (saved && owns(entry)) showFeedback(entry, "download-started")
                        }, file)}
                      >
                        <Icon name={fileIconName(file.filename, file.mime)} size="compact" />
                        <span>{file.filename}</span>
                      </DropdownMenu.Item>
                    )}
                  </For>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          }
        >
          {(single) => (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              disabled={props.disabled}
              aria-disabled={Boolean(operation()) || props.disabled || undefined}
              aria-busy={Boolean(operation()) || undefined}
              title={t("artifact.actions.download")}
              aria-label={t("artifact.actions.download")}
              onClick={() =>
                void run(async (entry) => {
                  const file = single()
                  const blob = await artifactExportBlob(file, {
                    authority: entry.authority,
                    signal: entry.controller.signal,
                  })
                  if (!owns(entry)) return
                  const saved = await downloadBlob(blob, file.filename)
                  if (saved && owns(entry)) showFeedback(entry, "download-started")
                }, single())
              }
            >
              <Icon name={operation() ? "loading" : currentFeedback()?.kind === "download-started" ? "check" : "download"} size="compact" />
              <span>{t("artifact.actions.download")}</span>
            </Button>
          )}
        </Show>
      </Show>
      <Show when={props.documentOutput}>{source =>
        <DocumentOutputActions source={source()} disabled={!!props.disabled} busy={!!operation()}
          run={action => void run(entry => action(entry.controller))} />
      }</Show>
      <span class="msg-artifact__action-status" role="status">
        {currentFeedback()?.kind === "copied" ? t("artifact.actions.copied")
          : currentFeedback()?.kind === "download-started" ? t("artifact.actions.download_started") : ""}
      </span>
    </div>
  )
}
