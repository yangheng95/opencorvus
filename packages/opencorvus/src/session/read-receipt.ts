import {
  attachmentDownloadUrl, attachmentNameFromUrl, decodeReadOutput, parseAttachmentResourceUrl,
  recordedAttachmentEndpoint,
} from "@opencorvus-ai/transport-protocol"
import type { AttachmentStore } from "@/storage/attachment-store"
import { projectInspection, recordedReadEvidence, type RecordedRegion } from "./attachment-index"
import type { Message } from "./message"
import { rawToolResultOutput, SESSION_TOOL_RAW_OUTPUT_CHARS } from "./tool-result-normalization"

export function regionReceipt(box: RecordedRegion, url: string) {
  const { left, top, width, height, sourceWidth, sourceHeight, outputWidth, outputHeight } = box
  const preview = `Image region (${left},${top}) ${width}x${height} of ${sourceWidth}x${sourceHeight} oriented pixels, returned ${outputWidth}x${outputHeight}.`
  return { preview, output: `${preview} Original: ${url}` }
}

export function savedReceipt(source: AttachmentStore.Reference, profile?: string, download?: boolean) {
  const preview = profile
    ? "Office source snapshot saved; contents have not been decoded."
    : "File snapshot saved; contents have not been decoded."
  const facts = {
    ...(profile ? { profile } : {}),
    source,
    ...(download ? { downloadUrl: attachmentDownloadUrl(source) } : {}),
  }
  return { preview, output: `${preview}\n${JSON.stringify(facts, null, 2)}`, source, facts }
}

function readMediaLabel(index: number, attachmentIndex?: number) {
  return attachmentIndex === undefined ? "" : `Read item ${index + 1} -> Tool attachment ${attachmentIndex + 1}\n`
}

export function binaryReadBlock(path: string, index: number, attachmentIndex: number | undefined, body: string) {
  return `<path>${path}</path>\n<type>binary</type>\n${readMediaLabel(index, attachmentIndex)}${body}`
}

function sameFile(url: unknown, local: string) {
  const prior = typeof url === "string" && attachmentNameFromUrl(url)
  return prior && prior.name === attachmentNameFromUrl(local)?.name
}

/** A named download is derived from the recorded source, including its
 * occurrence name. Only the project segment can change on import. */
export function localReadDownload(metadata: Record<string, unknown>) {
  if (typeof metadata.downloadUrl !== "string") return
  const prior = parseAttachmentResourceUrl(metadata.downloadUrl)
  const source = recordedAttachmentEndpoint(metadata.source)
  if (!prior?.downloadFilename || !source || !sameFile(prior.url, source.url)) return
  if (prior.downloadFilename !== (source.filename ?? attachmentNameFromUrl(source.url)?.name)) return
  return attachmentDownloadUrl(source)
}

// Compare the complete producer receipt. In particular, never rewrite an
// attachment URL quoted inside a file, a tool hook or a session notice.
function localSnapshotBody(body: string, row: Message.ToolStateCompleted["metadata"]) {
  const evidence = recordedReadEvidence("read", row)
  if (!evidence) return body
  const { source, region } = evidence
  if (region) {
    const prefix = regionReceipt(region, "").output
    const prior = body.slice(prefix.length)
    return body.startsWith(prefix) && sameFile(prior, source.url) ? prefix + source.url : body
  }
  const download = localReadDownload(row)
  if (!download && typeof row.profile !== "string") return body
  const current = savedReceipt(row.source, row.profile, !!download)
  if (current.output === body) return body
  let prior
  try {
    prior = JSON.parse(body.slice(current.preview.length + 1))?.source?.url
  } catch {
    return body
  }
  if (!sameFile(prior, source.url)) return body
  const original = savedReceipt({ ...row.source, url: prior }, row.profile, !!download)
  return original.output === body ? current.output : body
}

function localReadOutput(raw: string, metadata: Message.ToolStateCompleted["metadata"]) {
  if (!Array.isArray(metadata.snapshots)) return localSnapshotBody(raw, metadata)
  const page = decodeReadOutput(raw, metadata)
  if (!page) return raw
  let offset = 0, output = ""
  for (const row of metadata.snapshots) {
    const section = page.sections[row?.index]
    const source = recordedAttachmentEndpoint(row?.source)
    if (!section?.binaryRange || !source) continue
    const [start, end] = section.binaryRange
    if (start < offset) return raw
    const label = readMediaLabel(row.index, row.attachmentIndex)
    if (!section.body.startsWith(label)) continue
    const original = section.body.slice(label.length)
    const body = localSnapshotBody(original, row)
    const path = sameFile(section.path, source.url) ? source.url : section.path
    if (body === original && path === section.path) continue
    output += raw.slice(offset, start) + binaryReadBlock(path, row.index, row.attachmentIndex, body)
    offset = end
  }
  return offset ? output + raw.slice(offset) : raw
}

export function projectAttachmentReceipt(partID: string, tool: string, state: Message.ToolStateCompleted) {
  if (tool === "vision_inspect") return projectInspection(partID, state)
  const { metadata, output } = state
  // A text or directory cursor sets truncated for the whole batch. Binary
  // sections in that page are complete. Only a materialized preview is external.
  if (tool !== "read" || metadata.outputPath !== undefined || (!metadata.source && !metadata.snapshots)) return
  const raw = rawToolResultOutput(output, metadata)
  const body = localReadOutput(raw, metadata)
  const downloadUrl = localReadDownload(metadata)
  if (body === raw && (!downloadUrl || downloadUrl === metadata.downloadUrl)) return
  const projected = { ...metadata }
  if (downloadUrl) projected.downloadUrl = downloadUrl
  if (raw.length !== output.length) projected[SESSION_TOOL_RAW_OUTPUT_CHARS] = body.length
  if (typeof metadata.instructionStart === "number") projected.instructionStart += body.length - raw.length
  return { ...state, metadata: projected, output: body + output.slice(raw.length) }
}
