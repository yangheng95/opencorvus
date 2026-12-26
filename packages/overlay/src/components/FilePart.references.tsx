import { previewSubscription } from "./interactive-artifact/preview-lifetime"
import { DIRECTORY_REFERENCE_MIME, DirectoryReferenceManifestSchema } from "@opencorvus-ai/transport-protocol"
import { createSignal, Show, onCleanup } from "solid-js"
import { captureApiAuthority, fetchResourceAsBlob, isApiAuthorityCurrent } from "../services/api"
import { t } from "../utils/i18n"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { OriginalFileDownload } from "./OriginalFileDownload"
import { attachmentDownloadFilename } from "../services/attachment-reference"
import { formatErrorDetails } from "../utils/error-details"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { fileEditorReserved, openSourceFileEditor, revealFileExplorerFolder } from "../services/file-workbench"
import { activeDirectory } from "../services/workspace"
import { boardStore, selectedConversationDirectory } from "../store/board"
import { projectDirectoryKey } from "../utils/project-directory"
import { serverFileUrlPath } from "../utils/server-path"

export function FolderReference(props: { url: string; name: string; label: string; stored: boolean }) {
  const [opening, setOpening] = createSignal(false)
  const [failure, setFailure] = createSignal<{ kind: "outside-project" } | { kind: "read"; cause: unknown }>()
  let mounted = true
  const subscription = previewSubscription()
  onCleanup(() => { mounted = false; subscription.retire() })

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
    const signal = subscription.replace()
    try {
      const result = await revealFileExplorerFolder({
        directory: explorerDirectory,
        authority,
        selectionEpoch,
        origin,
      }, async () => {
        if (!stored) return serverFileUrlPath(url, directory)
        if (!isStoredAttachmentUrl(url)) throw new TypeError("Invalid stored folder reference URL")
        const blob = await fetchResourceAsBlob(url, { authority, signal })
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
            aria-disabled={opening() || undefined}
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

export function LocalTextReference(props: { url: string; name: string; label: string }) {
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
          aria-disabled={opening() || undefined}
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
