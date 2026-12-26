import type { ToolPart } from "@opencorvus-ai/sdk"
import { createMemo, createResource, For, onCleanup, Show } from "solid-js"
import { ChangeLineStats, DiffView, changeStatusLabel } from "./DiffView"
import { summarizeFileChanges } from "../services/diff"
import { type ToolDisplayStatus } from "../utils/tool"
import { toolAttachments } from "../utils/message-part"
import { selectedConversationDirectory } from "../store/board"
import { record as isRecord, toolMetadata, type ToolFileChange } from "../utils/tool-file-changes"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { readToolPart } from "../services/tool-part"
import type { ConversationSourcePart } from "../utils/conversation-source"
import { Button } from "./ui/Button"
import { localeTag, t, tc } from "../utils/i18n"
import { conversationDeferredToolState } from "@opencorvus-ai/transport-protocol"

// Same tool-kind sets used to drive code rendering below.
export const FILE_WRITE_TOOLS = new Set(["write", "writefile"])
export const FILE_EDIT_TOOLS = new Set(["edit", "editfile", "applypatch"])
export const FILE_READ_TOOLS = new Set(["read", "readfile"])
export const SHELL_TOOLS = new Set(["bash", "shellcommand", "runcommand"])

export function hasToolPayloadValue(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value === "string") return Boolean(value.trim())
  if (Array.isArray(value)) return value.length > 0
  if (isRecord(value)) return Object.keys(value).length > 0
  return true
}

export function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return ""
}

type ToolAttachment = {
  type: "file"
  url: string
  mime?: string
  mediaType?: string
  filename?: string
}

export function attachmentPositionLabel(index: number, name: string) {
  return t("chat.attachment.duplicate_label", { position: (index + 1).toLocaleString(localeTag()), name })
}

export function visibleToolAttachments(part: ToolPart): ToolAttachment[] {
  return toolAttachments(part).flatMap((attachment: unknown): ToolAttachment[] => {
    if (!isRecord(attachment)) return []
    const url = firstString(attachment.url)
    if (!url) return []
    const mime = firstString(attachment.mime)
    const mediaType = firstString(attachment.mediaType)
    const filename = firstString(attachment.filename, attachment.name)
    return [
      {
        type: "file",
        url,
        ...(mime ? { mime } : {}),
        ...(mediaType ? { mediaType } : {}),
        ...(filename ? { filename } : {}),
      },
    ]
  })
}

export function extractFilePath(inp: Record<string, unknown>): string {
  const path = inp.file_path ?? inp.filePath ?? inp.path ?? inp.filename
  return typeof path === "string" ? path : ""
}

export function extractCodeContent(key: string, inp: Record<string, unknown>): string {
  const content = typeof inp.content === "string" ? inp.content : ""
  if (FILE_WRITE_TOOLS.has(key)) return inp.content == null && typeof inp.text === "string" ? inp.text : content
  if (FILE_EDIT_TOOLS.has(key)) {
    const oldStr = typeof inp.old_string === "string" ? inp.old_string : ""
    const newStr = typeof inp.new_string === "string" ? inp.new_string : ""
    if (oldStr && newStr) return `--- old\n${oldStr}\n--- new\n${newStr}`
    return newStr || content
  }
  return ""
}

export function ToolDiffList(props: { items: ToolFileChange[]; status?: ToolDisplayStatus }) {
  const totals = () => summarizeFileChanges(props.items)

  return (
    <section class="msg-tool-diffs">
      <Show when={props.status === "error" || props.status === "cancelled"}>
        <div class="msg-tool-payload__label">
          {props.status === "cancelled" ? t("tool.changes_before_cancellation") : t("tool.changes_before_failure")}
        </div>
      </Show>
      <div class="msg-tool-diffs__summary">
        <span class="msg-tool-diffs__count">{tc("files.changed", props.items.length)}</span>
        <span class="msg-tool-diffs__meta">
          <ChangeLineStats {...totals()} aggregate />
        </span>
      </div>
      <For each={props.items}>
        {(item) => (
          <section class="msg-tool-diff-card">
            <header class="msg-tool-diff-card__head">
              <div class="msg-tool-diff-card__copy">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="accent"
                  data-ui="tool-diff-open-file"
                  data-file-path={item.openPath}
                >
                  {item.displayPath}
                </Button>
                <span class="change-status" data-status={item.status}>
                  {changeStatusLabel(item.status, item.previousPath)}
                </span>
              </div>
              <div class="msg-tool-diff-card__meta">
                <ChangeLineStats additions={item.additions} deletions={item.deletions} isText={item.isText} />
              </div>
            </header>
            <div class="msg-tool-diff-card__body">
              <DiffView item={item} />
            </div>
          </section>
        )}
      </For>
    </section>
  )
}

/**
 * Render a tool invocation. Three visual modes:
 *  - mode="inline" (default): single-line chip only.
 *  - mode="block":            chip + full output body.
 *  - mode="body":             output body only (used when the caller already
 *                             rendered its own header, e.g. inside a tool Card).
 */
export interface InlineToolProps {
  part: ToolPart
  sources?: readonly ConversationSourcePart[]
  mode?: "inline" | "block" | "body"
  headerDetail?: string
}

export function createPartRead(props: InlineToolProps) {
  const deferredSource = createMemo(() => {
    const deferred = conversationDeferredToolState(toolMetadata(props.part))
    if (!deferred) return null
    const sessionID = String(props.part?.sessionID || "").trim()
    const messageID = String(props.part?.messageID || "").trim()
    const partID = String(props.part?.id || "").trim()
    const directory = selectedConversationDirectory()
    if (!sessionID || !messageID || !partID || !directory) {
      throw new Error(`Deferred Tool Part ${partID || "<missing>"} has incomplete persisted identity`)
    }
    return {
      authority: captureApiAuthority(),
      sessionID,
      messageID,
      partID,
      directory,
      integrity: deferred,
    }
  })
  const [persistedPart, { refetch }] = createResource(() => {
    const owner = deferredSource()
    if (!owner) return null
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return { owner, signal: controller.signal }
  }, async ({ owner, signal }) => ({ owner, value: await readToolPart({ ...owner, signal }) }))
  const part = () => {
    const owner = deferredSource()
    if (!owner || !isApiAuthorityCurrent(owner.authority) || persistedPart.loading || persistedPart.error) return props.part
    const read = persistedPart()
    return read?.owner === owner ? read.value : props.part
  }
  return { deferredSource, persistedPart, refetch, part }
}
