import { createMemo } from "solid-js"
import type { FilePartInput } from "@opencorvus-ai/sdk"
import type { StoredAttachmentReference } from "../services/attachment-reference"
import { openAttachmentPreview } from "../services/attachment-preview"
import { messageStore } from "../store/messages"
import { duplicateAttachmentLabel } from "./FilePart"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"

type AttachmentNameProps = { displayLabel: string; siblings: readonly { filename?: string }[] }

export function ComposerAttachmentName(props: AttachmentNameProps) {
  const pieces = createMemo(() => {
    const label = props.displayLabel
    const dot = label.lastIndexOf(".")
    const end = dot > 0 ? dot : label.length
    let shared = 0
    for (const { filename } of props.siblings) {
      if (!filename || filename === label) continue
      let i = 0
      while (i < end && label[i] === filename[i]) i++
      shared = Math.max(shared, i)
    }
    // A shared prefix may end inside a combined accent or emoji.
    if (shared && shared < end) {
      shared = new Intl.Segmenter(localeTag(), { granularity: "grapheme" }).segment(label).containing(shared)!.index
    }
    return { prefix: label.slice(0, shared), stem: label.slice(shared, end), extension: label.slice(end) }
  })
  return (
    <span class="chat-attachment-name">
      <span class="chat-attachment-base">
        <span>{pieces().prefix}</span>
        <span>{pieces().stem}</span>
      </span>
      <span class="chat-attachment-extension">{pieces().extension}</span>
    </span>
  )
}

// A file tab may outlive its composer row. Keep only the selected reference,
// and leave the original filename intact once that row leaves the draft.
function draftPreviewLabel(attachment: StoredAttachmentReference) {
  return () => {
    const files = messageStore.chatAttachments
    const position = files.findIndex((file) => file === attachment)
    return duplicateAttachmentLabel(files, position) ?? attachment.filename
  }
}

export function ComposerAttachmentPreview(props: AttachmentNameProps & { attachment: StoredAttachmentReference | FilePartInput }) {
  function preview(trigger: HTMLButtonElement) {
    const file = props.attachment
    // An inbox part identifies the file, but the reader still needs to verify its reference.
    if ("type" in file) {
      openAttachmentPreview({ url: file.url, downloadFilename: file.filename, label: props.displayLabel, trigger })
      return
    }
    openAttachmentPreview({ url: file.url, reference: file, label: draftPreviewLabel(file), trigger })
  }

  return (
    <Button
      class="composer-attachment-file-trigger"
      type="button"
      variant="ghost"
      size="sm"
      tone="neutral"
      data-ui="composer-attachment-preview"
      title={t("chat.attachment.preview", { name: props.displayLabel })}
      aria-label={t("chat.attachment.preview", { name: props.displayLabel })}
      onClick={(event) => preview(event.currentTarget)}
    >
      <span class="chat-attachment-icon" aria-hidden="true">
        <Icon name={fileIconName(props.attachment.filename, props.attachment.mime)} size="medium" />
      </span>
      <ComposerAttachmentName displayLabel={props.displayLabel} siblings={props.siblings} />
    </Button>
  )
}
