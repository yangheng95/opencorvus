import { captureApiAuthority, assertApiAuthorityCurrent } from "../services/api"
import { boardStore } from "../store/board"
import { fileEditorRevealRevision, selectedFileTarget, openFileReference } from "../services/file-workbench"
import { closeArtifactWorkspace } from "../utils/top-layer"
import {
  ownsWorkspaceSelection,
  activeDirectory,
  openPathInSelectedEditor,
  openProjectFile,
} from "../services/workspace"
import { showAppDialog } from "../services/app-dialog"
import { t } from "../utils/i18n"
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
import { citedProjectPaths } from "../utils/conversation-source"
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
import { createRoot, createEffect } from "solid-js"
import { createClipboardCopy } from "../components/ui/clipboard-copy"

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

async function openRenderedLink(
  element: HTMLElement,
  open: (source?: string) => void | Promise<void>,
  paths?: string[],
): Promise<void> {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const reveal = fileEditorRevealRevision()
  // Return to the conversation before opening its file workbench or draft dialog.
  const workspace = element.closest<HTMLElement>("[data-artifact-workspace]:popover-open")
  if (workspace) closeArtifactWorkspace(workspace)
  if (document.fullscreenElement?.contains(element)) await document.exitFullscreen()
  assertApiAuthorityCurrent(authority)
  if (!ownsWorkspaceSelection(epoch) || fileEditorRevealRevision() !== reveal) return
  if (paths && paths.length > 1) {
    const choice = await showAppDialog({
      title: t("file_editor.choose_source"),
      select: true,
      selectLabel: t("file_editor.source_path"),
      selectOptions: paths.map((value) => ({ value, label: value })),
      selectValue: paths[0],
      cancel: true,
      okLabel: t("common.open"),
      returnFocusTarget: () => (element.isConnected ? element : null),
    })
    if (!choice.confirmed || !choice.value || !paths.includes(choice.value)) return
    assertApiAuthorityCurrent(authority)
    if (!ownsWorkspaceSelection(epoch) || fileEditorRevealRevision() !== reveal) return
    await open(choice.value)
    return
  }
  await open(paths?.[0])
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
        codeReference && !preview && reference.line
          ? link.closest<HTMLElement>("[data-quotation-message][data-quotation-session]")
          : null
      const bubble = owner?.closest<HTMLElement>("[data-card-id]")
      const card =
        bubble?.dataset.cardId && bubble.dataset.role !== "user"
          ? cardTreeStore.cards[bubble.dataset.cardId]
          : undefined
      const paths =
        card && owner?.dataset.quotationSession && owner.dataset.quotationMessage
          ? citedProjectPaths(
              reference,
              activeDirectory().trim(),
              card.parts,
              owner.dataset.quotationSession,
              owner.dataset.quotationMessage,
            )
          : undefined
      runMainAsync(codeReference ? "workspace.open-file-link" : "workspace.open-project-file", () =>
        openRenderedLink(
          link,
          async (source) => {
            if (codeReference) {
              await openPathInSelectedEditor(source ?? reference.path, reference, documentOrigin)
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
          paths,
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
            message: error instanceof Error ? error.message : String(error),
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
