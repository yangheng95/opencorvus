import type { DocumentOutputSource } from "../../services/document-output"
import { createContext, createEffect, createSignal, on, onCleanup, onMount, Show, useContext, type JSX } from "solid-js"
import type { InteractiveArtifact, InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { artifactCopyKind, artifactExports, SpreadsheetExportLimitError, type ArtifactExport } from "../../services/artifact-export"
import { captureApiAuthority } from "../../services/api"
import { openAttachmentPreview } from "../../services/attachment-preview"
import { isStoredAttachmentUrl } from "../../utils/attachment-resource"
import { isPreviewDocument } from "../../utils/office-file"
import { fileIconName } from "../../utils/file-icon"
import { boardStore } from "../../store/board"
import { reportError } from "../../services/diagnostics"
import { getLocale, t } from "../../utils/i18n"
import { formatErrorDetails } from "../../utils/error-details"
import { closeArtifactWorkspace, openArtifactWorkspace } from "../../utils/top-layer"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { Feedback } from "../ui/Feedback"
import { isArtifactFrameExpandable } from "../../services/artifact-space"
import type { WorkbookQuoteReader } from "../../services/artifact-quote"
import { ArtifactActions } from "./ArtifactActions"

export interface InteractiveArtifactDockControl {
  artifactID: () => string
  inRightDock: () => boolean
  openInRightDock: () => void
}

export const InteractiveArtifactDockContext = createContext<InteractiveArtifactDockControl>()
export const ArtifactExternalDownloadContext = createContext<() => string | undefined>()
export const ArtifactWorkspaceHostContext = createContext<{
  registerPublished: (read: () => InteractiveArtifactPayload | undefined) => () => void
  registerWorkbook: (read: WorkbookQuoteReader) => () => void
}>()

export function artifactActionFailureMessage(cause: unknown): string {
  if (!(cause instanceof SpreadsheetExportLimitError)) return t("artifact.actions.failure_details")
  const number = new Intl.NumberFormat(getLocale())
  return t("artifact.spreadsheet.export_too_large", {
    name: cause.sheetName,
    cells: number.format(cause.cellCount),
    limit: number.format(cause.maxCells),
  })
}

export function ArtifactFrame(props: {
  title: string
  kind: string
  kindLabel?: string
  payload?: InteractiveArtifactPayload
  downloads?: InteractiveArtifact["downloads"]
  exportFiles?: () => ArtifactExport[]
  prepareExport?: () => Promise<void>
  documentOutput?: DocumentOutputSource
  copyText?: () => string | Promise<string>
  copyLabel?: string
  class?: string
  artifactID?: string
  expandable?: boolean
  elementRef?: (element: HTMLElement) => void
  onBeforeOpenWorkspace?: () => void
  headerActions?: JSX.Element
  children: JSX.Element
}) {
  let frame: HTMLElement | undefined
  let expandButton: HTMLButtonElement | undefined
  let wasImmersive = false
  let focusRestoreFrame: number | undefined
  const dock = useContext(InteractiveArtifactDockContext)
  const externalDownloadUrl = useContext(ArtifactExternalDownloadContext)
  const hostedInSpaceInspector = Boolean(useContext(ArtifactWorkspaceHostContext))
  const [immersive, setImmersive] = createSignal(false)
  const [actionError, setActionError] = createSignal<{ cause: unknown }>()
  // Read ownership metadata only; an export supplier may be expensive or fail.
  createEffect(on(
    () => [props.payload, props.downloads, props.title, captureApiAuthority().revision, boardStore.selectEpoch],
    () => setActionError(undefined),
  ))
  const expandable = () =>
    isArtifactFrameExpandable({
      propExpandable: props.expandable,
      hostedInSpaceInspector,
    })
  const files = () => (props.exportFiles ? props.exportFiles() : artifactExports(props.payload!, props.downloads))
  const directDownloadFiles = () => {
    if (props.exportFiles || !props.payload) return undefined
    const all = artifactExports(props.payload, props.downloads)
    const externalUrl = externalDownloadUrl?.()?.trim()
    return externalUrl ? all.filter((file) => !("url" in file && file.url === externalUrl)) : all
  }
  const hideDownload = () => {
    const resolved = directDownloadFiles()
    return resolved !== undefined && resolved.length === 0
  }
  const singleDirectDownload = () => {
    const resolved = directDownloadFiles()
    return resolved !== undefined && resolved.length === 1 ? resolved[0] : undefined
  }
  const original = () => props.downloads?.find((file) =>
    isStoredAttachmentUrl(file.url) && isPreviewDocument(file.filename || file.url, file.mime))
  const copiesFilename = () =>
    !props.copyText && props.payload && artifactCopyKind(props.payload, props.downloads) === "filename"

  const syncWorkspace = () => {
    if (!frame) return
    const open = frame.matches(":popover-open")
    const nextImmersive = open && frame.hasAttribute("data-artifact-workspace")
    setImmersive(nextImmersive)
    if (!open) {
      const handedOff = Boolean(frame.dataset.artifactFocusHandoff)
      closeArtifactWorkspace(frame)
      delete frame.dataset.artifactFocusHandoff
      if (wasImmersive && !handedOff) {
        const active = document.activeElement
        const shouldRestore = !active || active === document.body || frame.contains(active)
        if (shouldRestore) {
          if (focusRestoreFrame !== undefined) cancelAnimationFrame(focusRestoreFrame)
          focusRestoreFrame = requestAnimationFrame(() => {
            focusRestoreFrame = undefined
            if (!expandButton?.isConnected) return
            const currentActive = document.activeElement
            if (currentActive && currentActive !== document.body && !frame?.contains(currentActive)) return
            expandButton.scrollIntoView({ block: "nearest", inline: "nearest" })
            expandButton.focus({ preventScroll: true })
          })
        }
      }
    }
    wasImmersive = nextImmersive
  }
  const immersiveLabel = () =>
    immersive()
      ? t("artifact.workspace.close_label", { title: props.title })
      : t("artifact.workspace.open_label", { title: props.title })
  const toggleImmersive = () => {
    if (!frame) return
    if (frame.matches(":popover-open")) {
      setImmersive(false)
      closeArtifactWorkspace(frame)
      return
    }
    setImmersive(true)
    try {
      props.onBeforeOpenWorkspace?.()
      openArtifactWorkspace(frame)
    } catch (error) {
      setImmersive(false)
      closeArtifactWorkspace(frame)
      reportError({
        id: "artifact-open",
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  onMount(() => frame?.addEventListener("toggle", syncWorkspace))
  onCleanup(() => {
    if (focusRestoreFrame !== undefined) cancelAnimationFrame(focusRestoreFrame)
    frame?.removeEventListener("toggle", syncWorkspace)
    if (frame) closeArtifactWorkspace(frame)
  })

  return (
    <div class="msg-artifact-slot">
      <section
        class={props.class ? `msg-artifact ${props.class}` : "msg-artifact"}
        data-artifact-renderer={props.kind}
        data-artifact-id={dock?.artifactID() ?? props.artifactID}
        data-artifact-immersive={immersive() ? "true" : undefined}
        role={immersive() ? "dialog" : undefined}
        aria-modal={immersive() ? "true" : undefined}
        aria-label={props.title}
        ref={(element) => {
          frame = element
          props.elementRef?.(element)
        }}
      >
        <header class="msg-artifact__header">
          <div class="msg-artifact__identity">
            <span class="msg-artifact__kind">
              {props.payload ? t(`artifact.kind.${props.payload.renderer}`) : (props.kindLabel ?? props.kind)}
            </span>
            <h3 class="msg-artifact__title oc-section-heading">
              <Show
                when={!immersive() && original()}
                fallback={
                  <Show when={dock && !dock.inRightDock() && !immersive()} fallback={props.title}>
                    <Button
                      class="msg-artifact__open-document"
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      aria-label={t("artifact.dock.open_named", { title: props.title })}
                      onClick={() => dock!.openInRightDock()}
                    >
                      <span>{props.title}</span>
                    </Button>
                  </Show>
                }
              >{(file) =>
                <Button class="msg-artifact__open-document" type="button" variant="ghost" size="sm" tone="neutral"
                  aria-label={t("file_editor.open_document", { name: file().filename })}
                  onClick={(event) => openAttachmentPreview({
                    url: file().url, label: file().filename, downloadFilename: file().filename, trigger: event.currentTarget,
                  })}>
                  <Icon name={fileIconName(file().filename, file().mime)} size="compact" />
                  <span>{props.title}</span>
                </Button>
              }</Show>
            </h3>
          </div>
          <div class="msg-artifact__header-trailing">
            <Show when={props.payload || props.exportFiles}>
              <ArtifactActions
                files={files}
                prepareExport={props.prepareExport}
                hideDownload={hideDownload()}
                singleDirectDownload={singleDirectDownload()}
                documentOutput={props.documentOutput}
                onActionStart={() => setActionError(undefined)}
                onActionError={(cause) => setActionError({ cause })}
                copyText={props.copyText}
                copyLabel={
                  props.copyLabel ||
                  (props.payload?.renderer === "mcp-app@1"
                    ? t("artifact.actions.copy_result")
                    : copiesFilename()
                      ? t("artifact.actions.copy_name")
                      : undefined)
                }
                disabled={props.payload?.renderer === "mcp-app@1" && artifactExports(props.payload).length === 0}
              />
            </Show>
            {props.headerActions}
            <Show when={dock && !dock.inRightDock() && !immersive()}>
              <Button
                type="button"
                class="msg-artifact__dock-action"
                data-ui="artifact-open-right-dock"
                variant="ghost"
                size="sm"
                tone="neutral"
                title={t("artifact.dock.open_named", { title: props.title })}
                aria-label={t("artifact.dock.open_named", { title: props.title })}
                onClick={() => dock!.openInRightDock()}
              >
                <Icon name="panel-right" size="compact" />
                <span>{t("artifact.dock.open")}</span>
              </Button>
            </Show>
            {expandable() && (
              <Button
                ref={(element: HTMLButtonElement) => {
                  expandButton = element
                }}
                type="button"
                class="msg-artifact__immersive-action"
                variant="ghost"
                size="sm"
                tone="neutral"
                title={immersiveLabel()}
                aria-label={immersiveLabel()}
                aria-expanded={immersive()}
                onClick={() => void toggleImmersive()}
              >
                <Icon name={immersive() ? "restore" : "maximize"} size="compact" />
                <span>{immersive() ? t("artifact.workspace.close") : t("artifact.workspace.open")}</span>
              </Button>
            )}
          </div>
          <Show when={actionError()}>
            {(failure) => (
              <Feedback class="msg-artifact__action-feedback" tone="error" title={t("artifact.actions.failed")}
                details={formatErrorDetails(failure().cause)}>
                {artifactActionFailureMessage(failure().cause)}
              </Feedback>
            )}
          </Show>
        </header>
        <div class="msg-artifact__body">{props.children}</div>
      </section>
    </div>
  )
}
