import type { ToolPart, PatchPart } from "@opencorvus-ai/sdk"
import type { StoredAttachmentReference } from "../services/attachment-reference"
import type { FileChange, FileChangeReceipt } from "./file-change"
import {
  conversationAttachmentWriteChange,
  conversationDeferredToolState,
  conversationToolFileChanges,
  toolTextEvidence,
} from "@opencorvus-ai/transport-protocol"
import { relativePathFrom } from "./tool"
import { textComparisonCounts } from "./text-comparison"

export interface ToolFileChange extends FileChange {
  displayPath: string
}
export type ToolReceiptContext = Extract<FileChangeReceipt, { partID: string }>

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
export function toolMetadata(part: ToolPart | PatchPart): Record<string, unknown> | undefined {
  if (part?.type === "tool" && part.state && "metadata" in part.state && record(part.state.metadata))
    return part.state.metadata
}
export function isChangeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}
export function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}
export function displayPath(path: string, base: string): string {
  return relativePathFrom(base, path) || path
}
function identity(source: string, target: string, base: string) {
  const file =
    target !== source ? `${displayPath(source, base)} -> ${displayPath(target, base)}` : displayPath(target, base)
  return { file, openPath: target, displayPath: file, ...(target !== source ? { previousPath: source } : {}) }
}
function comparison(
  raw: Record<string, unknown>,
  base: string,
  kind: "edit" | "patch",
  receipts: FileChangeReceipt[],
): ToolFileChange | null {
  const source = text(kind === "edit" ? raw.file : raw.filePath)
  if (!source) return null
  const target = kind === "patch" ? (text(raw.movePath) ?? source) : source
  const status =
    kind === "patch"
      ? raw.type === "add"
        ? "added"
        : raw.type === "delete"
          ? "deleted"
          : raw.type === "update" || raw.type === "move"
            ? "modified"
            : undefined
      : raw.status === "added" || raw.status === "deleted" || raw.status === "modified"
        ? raw.status
        : undefined
  const change: ToolFileChange = {
    ...identity(source, target, base),
    status,
    additions: null,
    deletions: null,
    evidence: { kind: "incomplete", reason: "missing_endpoints", receipts },
  }
  const recorded = toolTextEvidence(raw)
  if (!recorded) return { ...change, isText: true }
  if (recorded.kind === "excerpt") {
    const { additions, deletions } = raw
    const exact = isChangeCount(additions) && isChangeCount(deletions)
    return {
      ...change, isText: true, excerpt: recorded.excerpt,
      additions: exact ? additions : null, deletions: exact ? deletions : null,
      evidence: { kind: "complete", receipts },
    }
  }
  return {
    ...change,
    isText: true,
    before: recorded.before,
    after: recorded.after,
    ...textComparisonCounts(recorded.before, recorded.after),
    evidence: { kind: "complete", receipts },
  }
}

function attachmentChange(meta: Record<string, unknown>, base: string, receipts: FileChangeReceipt[]): ToolFileChange | undefined {
  const change = conversationAttachmentWriteChange(meta)
  if (!change) return
  const filename = change.filePath.split(/[\\/]/).pop()!
  const endpoint = (source: unknown): StoredAttachmentReference => {
    if (!record(source) || typeof source.url !== "string" || typeof source.sha !== "string" || typeof source.size !== "number")
      throw new TypeError("Attachment change missing recorded endpoint")
    return { url: source.url, sha: source.sha, size: source.size, mime: text(source.mime) ?? "", filename }
  }
  return {
    ...identity(change.filePath, change.filePath, base),
    status: change.status,
    isText: false,
    additions: null,
    deletions: null,
    ...(change.status === "modified" ? { beforeAttachment: endpoint(meta.previousSource) } : {}),
    afterAttachment: endpoint(meta.source),
    evidence: { kind: "complete", receipts },
  }
}

/** Full and bounded transport views describe the same original Tool comparison. */
export function toolFileChangesFromState(state: unknown, base: string, context?: ToolReceiptContext): ToolFileChange[] {
  if (!record(state) || (state.status !== "completed" && state.status !== "error") || !record(state.metadata)) return []
  const receipt = (fileIndex: number): FileChangeReceipt[] => (context ? [{ ...context, fileIndex }] : [])
  const meta = state.metadata
  const attachment = attachmentChange(meta, base, receipt(0))
  if (attachment) return [attachment]
  const deferred = conversationDeferredToolState(meta)
  const observations = deferred && conversationToolFileChanges(meta)
  if (observations)
    return observations.map((row) => ({
      ...identity(row.filePath, row.movePath ?? row.filePath, base),
      status: row.status,
      isText: row.isText !== false,
      additions: row.additions,
      deletions: row.deletions,
      evidence: { kind: "complete", receipts: receipt(row.fileIndex) },
    }))
  if (Array.isArray(meta.files))
    return meta.files.flatMap((raw, index) => {
      if (!record(raw)) return []
      const receipts = receipt(index)
      const change = attachmentChange(raw, base, receipts) ?? comparison(raw, base, "patch", receipts)
      return change ? [change] : []
    })
  const change = record(meta.filediff) ? comparison(meta.filediff, base, "edit", receipt(0)) : null
  return change ? [change] : []
}
