import { captureApiAuthority, assertApiAuthorityCurrent } from "../services/api"
import { readZipDirectory } from "@opencorvus-ai/util/zip-archive"
import { readFileOriginal } from "../components/FileEditorPane.io"
import { boardStore } from "../store/board"
import { fileEditorRevealRevision, selectedFileTarget, openFileReference, openSourceFileEditor } from "../services/file-workbench"
import { closeArtifactWorkspace } from "../utils/top-layer"
import {
  ownsWorkspaceSelection,
  activeDirectory,
  openPathInSelectedEditor,
  openProjectFile,
} from "../services/workspace"
import { showAppDialog } from "../services/app-dialog"
import { localeTag, t } from "../utils/i18n"
import { openImagePreview } from "../services/image-preview"
import { runMainAsync } from "./diagnostics"
import { openHistoryCitation } from "../components/HistoryCitation"
import {
  FILE_REFERENCE_PATH_ATTRIBUTE,
  PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE,
  elementFileReference,
  captureFileDocumentPosition,
  fileReferenceReveal,
} from "../utils/file-reference"
import { cardTreeStore } from "../store/card-tree"
import { citedFileTargets, type CitedFileTarget } from "../utils/conversation-source"
import { resolveDocumentFilePath } from "../utils/server-path"
import { listenerOpts, moduleTeardown } from "./lifetime"
import { openAttachmentPreview } from "../services/attachment-preview"
import { getHostTransport } from "../services/host-transport-runtime"
import {
  browserPreviewNativeSurfaceAvailable,
  browserPreviewNativeUrlNavigationAvailable,
} from "../services/browser-preview-native"
import { openBrowserPreviewFromMessage } from "./dock"
import { nativeOpen } from "../utils/native"
import { reportError, formatErrorDetails } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { createRoot, createEffect } from "solid-js"
import { createClipboardCopy } from "../components/ui/clipboard-copy"

function citationLabel(target: CitedFileTarget) {
  const archive = target.archive
  if (!archive) return target.path
  const number = new Intl.NumberFormat(localeTag())
  const member = t("zip_preview.position", { position: number.format(archive.member.index + 1) })
  const source = t("chat.source_attachment_reference", { number: number.format(archive.number) })
  const excerpt = archive.excerpt?.replace(/\s+/g, " ").trim().slice(0, 55)
  return [source, member, excerpt, archive.title, archive.member.path].filter(Boolean).join(" · ")
}

async function openRenderedLink(
  element: HTMLElement,
  open: (source?: CitedFileTarget) => void | Promise<void>,
  resolve?: (authority: ReturnType<typeof captureApiAuthority>) => Promise<CitedFileTarget[]>,
): Promise<void> {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const reveal = fileEditorRevealRevision()
  // Return to the conversation before opening its file workbench or draft dialog.
  const workspace = element.closest<HTMLElement>("[data-artifact-workspace]:popover-open")
  if (workspace) closeArtifactWorkspace(workspace)
  if (document.fullscreenElement?.contains(element)) await document.exitFullscreen()
  const targets = resolve ? await resolve(authority) : undefined
  assertApiAuthorityCurrent(authority)
  if (!ownsWorkspaceSelection(epoch) || fileEditorRevealRevision() !== reveal) return
  if (targets && targets.length > 1) {
    const choice = await showAppDialog({
      title: t("file_editor.choose_source"),
      select: true,
      selectLabel: t("file_editor.source_path"),
      selectOptions: targets.map((target, index) => ({ value: String(index), label: citationLabel(target) })),
      selectValue: "0",
      cancel: true,
      okLabel: t("common.open"),
      returnFocusTarget: () => (element.isConnected ? element : null),
    })
    if (!choice.confirmed || !choice.value) return
    const selected = targets[Number(choice.value)]
    if (!selected) return
    assertApiAuthorityCurrent(authority)
    if (!ownsWorkspaceSelection(epoch) || fileEditorRevealRevision() !== reveal) return
    await open(selected)
    return
  }
  await open(targets?.[0])
}

// Delegate clicks on rendered-markdown file links (see utils/markdown.ts —
// codespans that look like file paths are emitted with data-file-path).
// A single document-level listener keeps this decoupled from the message
// rendering path, which re-runs on every stream tick.
export function installContentDelegation() {
  document.addEventListener(
    "click",
    (ev) => {
      if (ev.defaultPrevented) return
      const target = ev.target as HTMLElement | null
      if (!target) return
      const imageTrigger = target.closest<HTMLElement>("[data-image-preview-trigger]")
      if (imageTrigger) {
        const src =
          imageTrigger.getAttribute("data-image-preview-src") ||
          imageTrigger.querySelector("img")?.getAttribute("src") ||
          ""
        const alt =
          imageTrigger.getAttribute("data-image-preview-alt") ||
          imageTrigger.querySelector("img")?.getAttribute("alt") ||
          ""
        ev.preventDefault()
        openImagePreview({ src, alt, filename: imageTrigger.getAttribute("data-image-preview-filename") ?? undefined })
        return
      }
      const citation = target.closest<HTMLButtonElement>("button[data-history-citation]")
      if (citation) {
        ev.preventDefault()
        runMainAsync("conversation.history-citation", () =>
          openRenderedLink(citation, () => openHistoryCitation(citation)),
        )
        return
      }
      const link = target.closest<HTMLElement>(
        `[${FILE_REFERENCE_PATH_ATTRIBUTE}], [${PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE}]`,
      )
      if (!link) return
      const codeReference = link.hasAttribute(FILE_REFERENCE_PATH_ATTRIBUTE)
      const reference = elementFileReference(
        link,
        codeReference ? FILE_REFERENCE_PATH_ATTRIBUTE : PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE,
      )
      if (!reference) return
      ev.preventDefault()
      const preview = link.closest<HTMLElement>(".file-editor-markdown-preview")
      const documentTarget = preview ? selectedFileTarget() : null
      const documentOrigin =
        preview && documentTarget
          ? { target: documentTarget, position: captureFileDocumentPosition(preview, link, reference.path) }
          : undefined
      const owner =
        codeReference && !preview
          ? link.closest<HTMLElement>("[data-quotation-message][data-quotation-session]")
          : null
      const bubble = owner?.closest<HTMLElement>("[data-card-id]")
      const card =
        bubble?.dataset.cardId && bubble.dataset.role !== "user"
          ? cardTreeStore.cards[bubble.dataset.cardId]
          : undefined
      const directory = activeDirectory().trim()
      const sessionID = owner?.dataset.quotationSession
      const messageID = owner?.dataset.quotationMessage
      const targets =
        card && directory && sessionID && messageID
          ? (authority: ReturnType<typeof captureApiAuthority>) => citedFileTargets(
              reference, directory, card.parts, sessionID, messageID,
              async (path) => {
                const signal = moduleTeardown.signal
                const blob = await readFileOriginal({ path, directory, sourceAbsolutePath: path }, authority, signal)
                return readZipDirectory(blob, signal)
              },
            )
          : undefined
      runMainAsync(codeReference ? "workspace.open-file-link" : "workspace.open-project-file", () =>
        openRenderedLink(
          link,
          async (source) => {
            if (codeReference) {
              if (source?.archive) {
                await openSourceFileEditor(source.path, { directory }, undefined,
                  source.archive.title, { zipMember: source.archive.member })
                return
              }
              await openPathInSelectedEditor(source?.path ?? reference.path, reference, documentOrigin)
              return
            }
            if (documentOrigin) {
              const path = resolveDocumentFilePath(reference.path, documentOrigin.target)
              await openFileReference(
                path,
                { directory: documentOrigin.target.directory },
                fileReferenceReveal(reference),
                documentOrigin,
              )
            } else {
              await openProjectFile(reference.path, reference)
            }
          },
          targets,
        ),
      )
    },
    listenerOpts,
  )

  document.addEventListener(
    "click",
    (ev) => {
      const target = ev.target as HTMLElement | null
      if (!target) return
      const anchor = target.closest<HTMLAnchorElement>("a[href]")
      if (!anchor || anchor.hasAttribute(FILE_REFERENCE_PATH_ATTRIBUTE)) return
      const resourceUrl = anchor.getAttribute("data-api-resource-url")
      if (resourceUrl) {
        ev.preventDefault()
        runMainAsync("attachment.open-source", () =>
          openRenderedLink(anchor, async () => {
            openAttachmentPreview({
              url: resourceUrl,
              downloadFilename: anchor.dataset.apiResourceFilename,
              label: anchor.textContent ?? resourceUrl,
              trigger: anchor,
            })
          }),
        )
        return
      }
      const previewUrl = anchor.getAttribute("data-browser-preview-url") || ""
      const href = previewUrl || anchor.getAttribute("href") || ""
      if (!/^https?:\/\//i.test(href)) return
      const modifiedClick = ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0
      const inConversationSurface =
        Boolean(previewUrl) ||
        Boolean(
          anchor.closest(".msg-text, .md-content, .msg-sources, .side-chat-panel, .subagent-conversation-activity"),
        )
      const canOpenExternalUrl = getHostTransport().capabilities.nativeCommands["open-url"]
      const canOpenNativeBrowserPreview =
        Boolean(previewUrl) && browserPreviewNativeSurfaceAvailable() && browserPreviewNativeUrlNavigationAvailable()
      const shouldOpenInRightDock = !modifiedClick && (canOpenNativeBrowserPreview || inConversationSurface)
      if (!shouldOpenInRightDock && !canOpenExternalUrl) return
      ev.preventDefault()
      runMainAsync("browser-preview.open-url", async () => {
        try {
          if (shouldOpenInRightDock) {
            openBrowserPreviewFromMessage(href)
            return
          }
          if (!canOpenExternalUrl) return
          await nativeOpen(href)
        } catch (error) {
          console.error("[ui] Failed to open external link", error)
          reportError({
            id: "browser-preview:open-url",
            title: t("browser_preview.title"),
            message: formatErrorSummary(error),
            details: formatErrorDetails(error),
          })
        }
      })
    },
    listenerOpts,
  )

  // Code-block copy buttons rendered by utils/markdown.ts wrapCodeBlock.
  // markdown HTML lives inside innerHTML on streamed text — wiring per-button
  // click handlers in Solid would require re-binding on every stream tick,
  // so a single document-level listener keeps the renderer pure.
  document.addEventListener(
    "click",
    (ev) => {
      const target = ev.target as HTMLElement | null
      if (!target) return
      const btn = target.closest<HTMLButtonElement>("button[data-md-copy]")
      if (!btn) return
      ev.preventDefault()
      ev.stopPropagation()
      const source = btn.getAttribute("data-md-copy") || ""
      if (!source) return
      const original = btn.getAttribute("aria-label") || t("markdown.copy_code")
      if (btn.dataset.copyPending) return
      createRoot((dispose) => {
        btn.dataset.copyPending = "true"
        const copy = createClipboardCopy({ text: () => source, label: () => original, diagnosticID: "markdown" })
        const cleanup = () => {
          dispose()
          delete btn.dataset.copyPending
          delete btn.dataset.copied
          btn.setAttribute("aria-label", original)
          moduleTeardown.signal.removeEventListener("abort", cleanup)
        }
        moduleTeardown.signal.addEventListener("abort", cleanup, { once: true })
        createEffect(() => {
          if (copy.pending()) return
          if (!copy.copied()) return cleanup()
          btn.dataset.copied = "true"
          btn.setAttribute("aria-label", copy.label())
        })
        void copy.copy()
      })
    },
    listenerOpts,
  )
}
