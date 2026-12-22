import { ObservationGeometrySchema } from "@/computer-use/geometry"
import {
  ATTACHMENT_WRITE_URL_PATTERN,
  attachmentNameFromUrl,
  DIRECTORY_REFERENCE_MIME,
  LOCAL_DIRECTORY_REFERENCE_MIME,
  recordedAttachmentEndpoint,
  type ConversationToolFileChange,
} from "@opencorvus-ai/transport-protocol"
import { Identifier } from "@/id/id"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { inspectedImageRead } from "@/util/image-region"
import z from "zod"
import type { Message } from "./message"
import { rawToolResultOutput, SESSION_TOOL_RAW_OUTPUT_CHARS } from "./tool-result-normalization"

export const attachmentLocatorPattern = new RegExp(
  "^attachment:(" + Identifier.canonicalPattern("part").source.slice(1, -1) + ")/(file|result|before|after|original|region)/(?:0|[1-9][0-9]*)$",
)

// Accept punctuation and Markdown delimiters around a complete locator.
const embeddedLocator = new RegExp(
  String.raw`(?<![\w/-])${attachmentLocatorPattern.source.slice(1, -1)}(?![\w/?#%-]|\.\w)`, "g",
)

const importedPartIDs = "opencorvusRolloutAttachmentsV1"
type CheckpointText = Pick<Message.TextPart, "metadata" | "text">

function archivedID(part: CheckpointText, id: string) {
  const bound = part.metadata?.[importedPartIDs]?.[id]
  return typeof bound === "string" && Identifier.isCanonical("part", bound) ? bound : id
}

/** Import is a new local history, so marking every message as copied would
 * change its execution semantics. Preserve only the bindings the text uses. */
export function bindImportedAttachmentLocators(part: CheckpointText, ids: ReadonlyMap<string, string>) {
  const bindings = new Map<string, string>()
  for (const [, id] of part.text.matchAll(embeddedLocator)) {
    if (!id || bindings.has(id)) continue
    const previous = archivedID(part, id)
    const current = ids.get(previous)
    if (current) bindings.set(id, current)
    // A prior import can also be an ancestor of a copied file or tool.
    else if (previous !== id) bindings.set(id, previous)
  }
  if (bindings.size) part.metadata = { ...part.metadata, [importedPartIDs]: Object.fromEntries(bindings) }
}

/** A restored checkpoint may name uploads and tools from earlier generations.
 * Only rebind a unique occurrence of the right kind in its preceding history.
 * The resolver still checks the exact endpoint and project at read time. */
export function projectCheckpointLocators(
  summary: Message.WithParts,
  continuation: readonly Message.TextPart[],
  history: readonly Message.WithParts[],
) {
  const imported = continuation.some(part => part.metadata?.[importedPartIDs] !== undefined)
  if (!imported && !summary.info.copySources) return summary
  const uploads = new Map<string, Set<string>>()
  const tools = new Map<string, Set<string>>()
  const targetsFor = (role: string) => role === "file" ? uploads : tools
  for (const part of continuation) {
    for (const [, id, role] of part.text.matchAll(embeddedLocator)) {
      if (!id || !role) continue
      const targets = targetsFor(role)
      const ref = archivedID(part, id)
      if (!targets.has(ref)) targets.set(ref, new Set())
    }
  }
  if (!uploads.size && !tools.size) return summary
  for (const { info, parts } of history) {
    if (info.sessionID !== summary.info.sessionID || (!imported && !info.copySources)) continue
    const targets = info.role === "user" ? uploads : tools
    if (!targets.size) continue
    const kind = info.role === "user" ? "file" : "tool"
    const local = new Set(parts.filter(p => p.type === kind).map(p => p.id))
    if (imported) for (const id of local) targets.get(id)?.add(id)
    for (const entry of info.copySources ?? []) {
      if (!("partID" in entry) || !local.has(entry.partID)) continue
      for (const source of entry.sources) targets.get(source.partID)?.add(entry.partID)
    }
  }
  const body = new Set(continuation)
  const parts = summary.parts.map(part => {
    if (part.type !== "text" || !body.has(part)) return part
    const text = part.text.replace(embeddedLocator, (locator, id: string, role: string) => {
      const ids = targetsFor(role).get(archivedID(part, id))
      if (ids?.size !== 1) return locator
      return locator.replace(id, ids.values().next().value!)
    })
    return text === part.text ? part : { ...part, text }
  })
  return { ...summary, parts }
}

/** Bind an occurrence, independently of the visible list order or shared bytes. */
export function attachmentLocator(partID: string, url: string, role: string, position: number) {
  const locator = `attachment:${partID}/${role}/${position}`
  if (ATTACHMENT_WRITE_URL_PATTERN.test(url) && attachmentLocatorPattern.test(locator)) return locator
}

export function sameAttachmentFile(url: unknown, local: string) {
  const prior = typeof url === "string" ? attachmentNameFromUrl(url) : undefined
  return !!prior && prior.name === attachmentNameFromUrl(local)?.name
}

/** A copy can outlive the upload or tool that supplied its input. Use the
 * original recorded by this read, keeping ordinary filesystem labels intact. */
export function projectedReadPath(
  path: string, partID: string, index: number, url: string, role: "original" | "result" = "original",
) {
  if (!Number.isSafeInteger(index) || index < 0) return path
  if (attachmentLocatorPattern.test(path)) return attachmentLocator(partID, url, role, index) ?? path
  return sameAttachmentFile(path, url) ? url : path
}

export function isTextAttachment(part: Pick<Message.FilePart, "mime" | "filename">) {
  return mediaInputModality(part.mime) !== "image" && isDecodableText(part.mime, part.filename)
}

/** The original occurrence stays addressable across changes in model capabilities. */
export function typedFileLocator(part: Message.Part) {
  if (part.type !== "file" || part.presentation || part.mime === LOCAL_DIRECTORY_REFERENCE_MIME || isTextAttachment(part)) return
  return attachmentLocator(part.id, part.url, "file", 0)
}

export function typedFileNote(part: Message.FilePart, note?: string) {
  const locator = typedFileLocator(part)
  if (!locator) return note
  const kind = mediaInputModality(part.mime) === "image" ? "[model-image-input] Image" : `[Attached ${part.mime}]`
  const label = note ?? (part.filename ? `${kind} ${JSON.stringify(part.filename)}` : kind)
  return `${label}; read/write: ${locator}`
}

// Keep actual, oriented pixels distinct from normalized read coordinates.
const dimension = z.number().int().positive()
const recordedRegion = z.object({
  sourceWidth: dimension, sourceHeight: dimension,
  left: z.number().int().nonnegative(), top: z.number().int().nonnegative(),
  width: dimension, height: dimension,
  outputWidth: dimension, outputHeight: dimension,
  pixelRGBA: z.string().regex(/^#[0-9A-F]{8}$/).optional(),
}).refine(r => r.left + r.width <= r.sourceWidth && r.top + r.height <= r.sourceHeight &&
  (r.pixelRGBA === undefined || (r.width === 1 && r.height === 1)))
export type RecordedRegion = z.infer<typeof recordedRegion>

/** A script can mix arbitrary saved files and decoded rasters. Only the
 * producing operation or a verified crop establishes image inspection. */
export function recordedReadEvidence(tool: string, snapshot: {
  source?: { mime?: unknown }
  imageRegion?: { detail?: unknown }
  tool?: unknown
} | undefined) {
  const source = recordedAttachmentEndpoint(snapshot?.source)
  if (!source || !snapshot) return
  const detail = recordedAttachmentEndpoint(snapshot.imageRegion?.detail)
  const region = detail?.projectID === source.projectID ? recordedRegion.safeParse(snapshot.imageRegion).data : undefined
  const producer = tool === "run_script" ? snapshot.tool : tool
  const inspectedMime = (producer === "vision_inspect" || region) && typeof snapshot.source?.mime === "string"
    ? snapshot.source.mime : undefined
  return { source, detail, region, inspectedMime }
}

/** A read's input position, returned attachment and transmitted image can
 * all have different indexes. Bind attachments before any media deduplication. */
export function* recordedReadBindings(
  tool: string,
  snapshots: unknown,
  files: readonly { url?: unknown }[],
  projectID?: string,
) {
  if (tool !== "read" && tool !== "run_script" && tool !== "vision_inspect") return
  const single = tool === "read" && !Array.isArray(snapshots)
  const rows = Array.isArray(snapshots) ? snapshots :
    single && snapshots && typeof snapshots === "object" ? [{ ...snapshots, index: 0 }] : []
  const matched = new Set<number>()
  for (const snapshot of rows) {
    const fileIndex: number = snapshot?.index
    const evidence = recordedReadEvidence(tool, snapshot)
    if (!Number.isSafeInteger(fileIndex) || fileIndex < 0 || !evidence) continue
    if (projectID !== undefined && evidence.source.projectID !== projectID) continue
    const returned = evidence.detail ?? evidence.source
    // Scripts and visualizations have independent slots even for identical bytes.
    const at: number = tool === "read"
      ? files.findIndex((file, i) => !matched.has(i) && file.url === returned.url)
      : snapshot.attachmentIndex
    const delivered = Number.isSafeInteger(at) && at >= 0 && !matched.has(at) && files[at]?.url === returned.url
    if (delivered) matched.add(at)
    const role = evidence.detail ? "region" as const : single ? "result" as const : "original" as const
    yield { fileIndex, filePath: snapshot.filePath as unknown, evidence, role, attachmentIndex: delivered ? at : undefined }
  }
}

/** Only attachment inputs need a binding for the execution ledger. Avoid
 * matching snapshots and returned media for ordinary workspace reads. */
export function reusableReadPaths(
  part: Pick<Message.ToolPart, "id" | "tool">,
  state: Message.ToolStateCompleted,
  paths: readonly (string | undefined)[],
) {
  if (!paths.some(path => path && (attachmentLocatorPattern.test(path) || ATTACHMENT_WRITE_URL_PATTERN.test(path)))) return
  const bound = new Map<string, string>()
  const snapshots = state.metadata.snapshots ?? state.metadata
  for (const binding of recordedReadBindings(part.tool, snapshots, state.attachments ?? [])) {
    const { fileIndex, evidence, role, attachmentIndex } = binding
    const path = part.tool === "read" ? paths[fileIndex] : binding.filePath
    if (typeof path !== "string") continue
    const endpoint = role === "result" && attachmentIndex !== undefined ? "result" : "original"
    const local = projectedReadPath(path, part.id, fileIndex, evidence.source.url, endpoint)
    if (local !== path) bound.set(path, local)
  }
  return bound
}

const interaction = z.object({
  surface: z.enum(["browser", "computer"]),
  sessionId: z.string().optional(),
  tabId: z.string().optional(),
  snapshotId: z.string().optional(),
  attachmentIndex: z.number().int().nonnegative(),
  captureId: z.string().optional(),
  geometry: ObservationGeometrySchema.optional(),
})
export type InteractionScreenshot = z.infer<typeof interaction>

export function interactionScreenshots(tool: string, files: readonly { mime: string; url: string }[], metadata: unknown) {
  const record = metadata && typeof metadata === "object" ? metadata as Record<string, unknown> : {}
  if (tool === "run_script") {
    const entries = interaction.array().safeParse(record.interactionScreenshots).data ?? []
    return entries.filter(item => files[item.attachmentIndex]?.mime.startsWith("image/"))
  }
  const surface = tool === "computer_observe" || tool === "computer_act" ? "computer" :
    tool === "browser_observe" || tool === "browser_act" ? "browser" : undefined
  if (!surface) return []
  const facts = record[surface] as Record<string, unknown> | undefined
  const screenshot = facts?.screenshot as Record<string, unknown> | undefined
  // Older receipts can contain just the tool and its original file. They
  // still carry pixels, but cannot issue an actionable snapshot.
  return files.flatMap((file, attachmentIndex) => {
    if (mediaInputModality(file.mime) !== "image") return []
    return [interaction.parse({
      surface, attachmentIndex, sessionId: facts?.sessionId, tabId: facts?.tabId,
      snapshotId: facts?.snapshotId, captureId: screenshot?.captureId, geometry: screenshot?.geometry,
    })]
  })
}

/** Selections and diagnostic images carry coordinates even in a live result.
 * Only committed tool parts can additionally supply read/write occurrences. */
export function toolImageBindings(
  tool: string,
  files: readonly { mime: string; url: string }[],
  metadata: unknown,
  partID?: string,
) {
  // Diagnostics keep their frame without a crop. Selections also carry
  // the measured source rectangle, which belongs to the occurrence.
  const fullFrames = new Map<number, { region: RecordedRegion; source: string } | undefined>()
  const diagnostics = tool === "run_script" && metadata && typeof metadata === "object" &&
    "visionAttachmentIndexes" in metadata && Array.isArray(metadata.visionAttachmentIndexes)
    ? new Set(metadata.visionAttachmentIndexes) : undefined
  const locations = files.map((file, index): { locator: string; originalLocator?: string } | undefined => {
    if (mediaInputModality(file.mime) !== "image") return
    if (tool === "vision_inspect" || diagnostics?.has(index)) fullFrames.set(index, undefined)
    if (!partID) return
    const locator = attachmentLocator(partID, file.url, "result", index)
    if (locator) return { locator }
  })
  const snapshots = metadata && typeof metadata === "object" && "snapshots" in metadata ? metadata.snapshots : metadata
  for (const { attachmentIndex, fileIndex, role, evidence } of recordedReadBindings(tool, snapshots, files)) {
    if (attachmentIndex === undefined) continue
    if (evidence.region) fullFrames.set(attachmentIndex, { region: evidence.region, source: evidence.source.url })
    if (!partID || !locations[attachmentIndex]) continue
    const locator = attachmentLocator(partID, files[attachmentIndex]!.url, role, fileIndex)
    const originalLocator = evidence.detail && attachmentLocator(partID, evidence.source.url, "original", fileIndex)
    if (locator) locations[attachmentIndex] = { locator, originalLocator }
  }
  const interactive = new Map(interactionScreenshots(tool, files, metadata).map(shot => [shot.attachmentIndex, shot]))
  return { locations, fullFrames, interactive }
}

/** The saved report names the input at execution time. Bind the executable
 * read to the inspection that owns it here, including after a copy or import. */
export function projectInspection(partID: string, state: Message.ToolStateCompleted): Message.ToolStateCompleted | undefined {
  const { metadata, output } = state
  const saved = metadata.snapshots
  const link = metadata.action === "grid" ? "gridImageUrl" : metadata.action === "diff" ? "diffHeatmapUrl" : undefined
  if (!link && metadata.action !== "inspect") return
  if (metadata.truncated || !Array.isArray(saved) || saved.length !== (metadata.action === "diff" ? 2 : 1)) return
  const raw = rawToolResultOutput(output, metadata)
  let report
  try {
    report = JSON.parse(raw)
  } catch {
    return
  }
  if (!Array.isArray(report?.snapshots) || report.action !== metadata.action || report.snapshots.length !== saved.length) return
  const snapshots: Record<string, unknown>[] = []
  for (const [index, snapshot] of saved.entries()) {
    const row = report.snapshots[index]
    const evidence = recordedReadEvidence("vision_inspect", snapshot)
    const prior = recordedAttachmentEndpoint(row?.source)
    if (!evidence?.inspectedMime || !prior || snapshot.index !== index || row.index !== index ||
        row.filePath !== snapshot.filePath || prior.filename !== evidence.source.filename ||
        prior.bytes !== evidence.source.bytes || row.source.sha !== snapshot.source.sha ||
        row.source.mime !== evidence.inspectedMime || typeof row.read?.filePath !== "string") return
    const locator = attachmentLocator(partID, evidence.source.url, "original", index)
    if (!locator) return
    if (typeof row.filePath === "string") row.filePath = projectedReadPath(row.filePath, partID, index, evidence.source.url)
    row.read = inspectedImageRead(locator, evidence.inspectedMime)
    row.source.url = evidence.source.url
    snapshots.push({ ...snapshot, filePath: row.filePath, read: row.read })
  }
  const projected: Message.ToolStateCompleted["metadata"] = { ...metadata, snapshots }
  // A grid or heatmap is the returned file, independent of both input slots.
  if (link && typeof report[link] === "string" && report[link] === metadata[link]) {
    const file = state.attachments?.[0]
    if (file && sameAttachmentFile(report[link], file.url)) {
      projected[link] = report[link] = file.url
    }
  }
  const text = JSON.stringify(report, null, 2)
  if (raw.length !== output.length) projected[SESSION_TOOL_RAW_OUTPUT_CHARS] = text.length
  return { ...state, output: text + output.slice(raw.length), metadata: projected }
}

/** Ordinary image locators are already sufficient. An inspected generic
 * binary needs explicit whole-image coordinates to read its pixels. */
export function explicitSnapshotRead(
  partID: string,
  index: number,
  evidence: ReturnType<typeof recordedReadEvidence>,
) {
  if (!evidence?.inspectedMime) return
  const locator = attachmentLocator(partID, evidence.source.url, "original", index)
  if (!locator) return
  const read = inspectedImageRead(locator, evidence.inspectedMime)
  if (read.imageRegion) return read
}

/** Keep the newest complete rows in execution order, without renumbering
 * occurrences or cutting through either endpoint of a replacement. */
function recentFiles(
  messageID: string,
  total: number,
  maxBytes: number,
  at: (index: number) => Record<string, unknown> | undefined,
) {
  const files: Record<string, unknown>[] = []
  const receipt = () => ({ messageID, total, omittedEarlier: total - files.length, files })
  let remaining = maxBytes - Buffer.byteLength(JSON.stringify(receipt()))
  for (let i = total - 1; i >= 0; i--) {
    const item = at(i)
    if (!item) break
    remaining -= Buffer.byteLength(JSON.stringify(item)) + (files.length ? 1 : 0)
    if (remaining < 0) break
    files.push(item)
  }
  files.reverse()
  return receipt()
}

export function recordedFileChanges(
  part: Pick<Message.ToolPart, "id" | "messageID" | "tool">,
  state: Message.ToolStateCompleted | Message.ToolStateError,
  changes: readonly ConversationToolFileChange[],
  maxBytes: number,
) {
  return recentFiles(part.messageID, changes.length, maxBytes, i => {
    const { fileIndex, filePath, movePath, status, isText } = changes[i]!
    const item: Record<string, unknown> = { fileIndex, filePath, movePath, status }
    if (isText === false) {
      const write = part.tool === "write" ? state.metadata : state.metadata?.files?.[fileIndex]
      const before = recordedAttachmentEndpoint(write?.previousSource)
      const after = recordedAttachmentEndpoint(write?.source)
      if (before) item.before = attachmentLocator(part.id, before.url, "before", fileIndex)
      if (after) item.after = attachmentLocator(part.id, after.url, "after", fileIndex)
    }
    return item
  })
}

/** A delivered crop can refer to the original in its attachment slot.
 * Keep independent originals and explicit full-image read parameters. */
export function recordedReadSnapshots(
  part: Pick<Message.ToolPart, "id" | "messageID" | "tool">,
  state: Message.ToolStateCompleted,
  locations: ReturnType<typeof toolImageBindings>["locations"],
  maxBytes: number,
) {
  const snapshots = state.metadata.snapshots
  // recentFiles visits newest first and stops at the first row that cannot
  // fit. Every shared path therefore points directly to a retained literal.
  const paths = new Map<string, { filePathFromFileIndex: number }>()
  return recentFiles(part.messageID, snapshots.length, maxBytes, i => {
    const snapshot = snapshots[i]
    const evidence = recordedReadEvidence(part.tool, snapshot)
    if (!evidence || !Number.isSafeInteger(snapshot.index) || snapshot.index < 0) return
    const { source, detail, region } = evidence
    const { index, attachmentIndex, tool, profile } = snapshot
    const delivered = Number.isSafeInteger(attachmentIndex) && attachmentIndex >= 0 &&
      state.attachments?.[attachmentIndex]?.url === (detail ?? source).url
    const original = attachmentLocator(part.id, source.url, "original", index)
    const media = delivered ? locations[attachmentIndex] : undefined
    const bound = original !== undefined && (detail ? media?.originalLocator : media?.locator) === original
    // A script can read an attachment by address or occurrence. Share the
    // exact bound original before indexing literal paths for other rows.
    const filePath = bound && (snapshot.filePath === original || snapshot.filePath === source.url)
      ? undefined : snapshot.filePath
    const path = paths.get(filePath)
    if (!path && typeof filePath === "string") {
      const reference = { filePathFromFileIndex: index }
      if (Buffer.byteLength(JSON.stringify(reference)) < Buffer.byteLength(JSON.stringify({ filePath }))) {
        paths.set(filePath, reference)
      }
    }
    const item: Record<string, unknown> = { fileIndex: index, ...(path ?? { filePath }), profile }
    if (tool === "vision_inspect") item.tool = tool
    if (delivered) item.attachmentIndex = attachmentIndex
    if (detail || !delivered) {
      if (!bound) item.original = original
      item.read = explicitSnapshotRead(part.id, index, evidence)
    }
    if (region && delivered) item.imageRegion = region
    return item
  })
}

/** The same string is charged to compaction and sent during provider replay. */
export function attachmentIndexText(
  part: Message.Part | Pick<Message.FilePart, "type" | "presentation" | "mime" | "filename" | "url">,
  position?: number,
): string | undefined {
  if (part.type !== "file" || part.presentation !== "attachment-index" || !attachmentNameFromUrl(part.url)) return
  const number = position === undefined ? "" : ` ${position}`
  if (part.mime === DIRECTORY_REFERENCE_MIME) return `[Attached folder index${number}: ${part.filename ?? "folder"} — ${part.url}]`
  const locator = position !== undefined && "id" in part && attachmentLocator(part.id, part.url, "file", 0)
  const source = locator ? `read/write: ${locator} — link: ${part.url}` : part.url
  return `[Attached file index${number}: ${part.filename ?? "file"} — ${part.mime} — ${source}]`
}

/** Number manual uploads in message order, independently of later tool requests. */
export function* indexedUserParts(parts: readonly Message.Part[]) {
  let position = 1
  for (const part of parts) {
    const index = attachmentIndexText(part, position)
    if (index !== undefined) position++
    yield { part, index }
  }
}
