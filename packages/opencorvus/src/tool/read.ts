import z from "zod"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { ReadToolResultFacts, attachmentDownloadUrl } from "@opencorvus-ai/transport-protocol"
import * as path from "path"
import * as nativeFs from "node:fs/promises"
import { realpath } from "node:fs/promises"
import { Tool } from "./tool"
import { FileTime } from "../file/time"
import { contentRevision, createContentRevisionHasher } from "../file/content-revision"
import { File } from "../file"
import DESCRIPTION from "./read.txt"
import { Instance } from "../project/instance"
import { assertExternalDirectory, isSessionOwnedToolOutputTarget } from "./external-directory"
import type { Message } from "../session/message"
import { Filesystem } from "../util/filesystem"
import { AttachmentStore } from "../storage/attachment-store"
import { requireRuntimePackage } from "../runtime/package-require"
import { MAX_MODEL_IMAGE_INPUT_DIMENSION, modelImageInputTargetDimensions } from "../session/model-image-pixel-summary"
import { redactInlinePayloads } from "../util/inline-base64"
import {
  DEFAULT_TEXT_FILE_LIMIT,
  MAX_TEXT_FILE_PAGE_BYTES,
  readTextFilePage,
  readTextFilePageContent,
  renderTextFilePage,
  type TextFilePage,
} from "./text-file"
import { executionFiles } from "./execution-files"
import { fileSource } from "./source"
import { WORK_ARTIFACT_PROFILE_IDS, WorkArtifactProfileRegistry } from "../work-artifact/profile-registry"

const DEFAULT_READ_LIMIT = DEFAULT_TEXT_FILE_LIMIT

function renderReadTextBlock(filepath: string, page: TextFilePage): string {
  return [`<path>${filepath}</path>`, "<type>file</type>", "<content>", renderTextFilePage(page), "</content>"].join("\n")
}

async function readDirectoryPage(files: ReturnType<typeof executionFiles>, filepath: string, offset: number, limit: number) {
  const dirents = await files.readdir(filepath, { withFileTypes: true })
  const entries = await Promise.all(
    dirents.map(async (dirent) => {
      if (dirent.isDirectory()) return dirent.name + "/"
      if (dirent.isSymbolicLink()) {
        const target = await files.stat(path.join(filepath, dirent.name)).catch(() => undefined)
        if (target?.isDirectory()) return dirent.name + "/"
      }
      return dirent.name
    }),
  )
  entries.sort((a, b) => a.localeCompare(b))
  const total = entries.length
  const sliced = entries.slice(offset - 1, offset - 1 + limit)
  const last = offset - 1 + sliced.length
  const truncated = last < total
  const range = sliced.length === 0 ? "0 entries" : sliced.length === 1 ? `entry ${offset}` : `entries ${offset}-${last}`
  const next = truncated ? ` Use offset=${last + 1} to continue.` : ""
  const output = [
    `<path>${filepath}</path>`, "<type>directory</type>", "<entries>", sliced.join("\n"),
    `\n(Showing ${range} of ${total}.${next})`, "</entries>",
  ].join("\n")
  return { output, sliced, total, truncated }
}

async function readObservedTextPage(input: {
  ctx: Tool.Context
  files: ReturnType<typeof executionFiles>
  filepath: string
  offset?: number
  column?: number
  limit: number
  maxBytes?: number
  mime?: string
}): Promise<{ page: TextFilePage; revision: string }> {
  const authority = Tool.requireExecutionAuthority(input.ctx)
  const ownedToolOutput = authority.kind === "task" && (await isSessionOwnedToolOutputTarget(input.ctx, input.filepath))
  if (authority.kind !== "task" || ownedToolOutput) {
    const hasher = createContentRevisionHasher(FileTime.revisionKey(input.filepath))
    const page = await readTextFilePage(input.filepath, {
      offset: input.offset,
      column: input.column,
      limit: input.limit,
      maxBytes: input.maxBytes,
      mime: input.mime,
      signal: input.ctx.abort,
      onBytes: (chunk) => hasher.update(chunk),
    })
    return { page, revision: hasher.digest() }
  }
  const bytes = await input.files.readFile(input.filepath)
  const page = readTextFilePageContent(
    bytes,
    {
      offset: input.offset,
      column: input.column,
      limit: input.limit,
      maxBytes: input.maxBytes,
    },
    input.filepath,
    input.mime,
  )
  return { page, revision: contentRevision(FileTime.revisionKey(input.filepath), bytes) }
}

/**
 * The line range a `read` citation should carry, or undefined when there is no
 * narrower place to point at than the file itself.
 *
 * A citation range is a location, not a receipt for what was loaded. A page
 * that covered the whole file would cite lines 1..N, and the overlay would dress
 * that up as a jump that always lands on line 1 — indistinguishable from a
 * citation that failed to jump at all.
 */
export function citedReadRange(page: {
  offset: number
  column: number
  lines: number
  lastReadLine: number
  truncated: boolean
}): { range: { startLine: number; endLine: number; startColumn?: number } } | undefined {
  if (page.lines <= 0) return undefined
  if (page.column > 1) return { range: { startLine: page.offset, endLine: page.lastReadLine, startColumn: page.column } }
  if (page.offset === 1 && !page.truncated) return undefined
  return { range: { startLine: page.offset, endLine: page.lastReadLine } }
}

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT"
}

export async function taskFileStatOrMissing<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

const READ_TOOL_DESCRIPTION = DESCRIPTION
const imageEdge = z.number().int().min(0).max(1000)
const imageRegion = z.object({
  x1: imageEdge, y1: imageEdge, x2: imageEdge, y2: imageEdge,
  zoom: z.number().int().positive().max(MAX_MODEL_IMAGE_INPUT_DIMENSION).optional(),
}).describe("Detail of oriented original image, 0..1000 per axis, top-left to bottom-right. Optional integer zoom.").optional()
const BatchReadFileEntry = z.object({
  filePath: z.string().describe("File or dir path"),
  imageRegion,
  offset: z.coerce.number().int().min(1).describe("1-based start line/entry").optional(),
  column: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .describe("1-based UTF-16 column")
    .optional(),
  limit: z.coerce.number().int().min(1).describe("Max lines/entries").optional(),
})

const ReadToolParameters = z.object({
  filePath: z.string().describe("Single path (use `filePath` or `files`)").optional(),
  imageRegion,
  files: z
    .array(z.union([z.string().min(1), BatchReadFileEntry]))
    .min(1)
    .max(16)
    .describe("Batch 1..16 paths (use `filePath` or `files`)")
    .optional(),
  asAttachment: z.boolean().describe("Save as project attachment (`filePath` only)").optional(),
  offset: z.coerce.number().int().min(1).describe("1-based start line/entry (`filePath` only)").optional(),
  column: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .describe("1-based UTF-16 column (`filePath` only)")
    .optional(),
  limit: z.coerce.number().int().min(1).describe("Max lines/entries, default 2000 (`filePath` only)").optional(),
})

async function resolveThroughAncestorRealpath(target: string): Promise<string> {
  let current = path.resolve(target)
  const missingSegments: string[] = []
  while (true) {
    try {
      return path.resolve(await realpath(current), ...missingSegments)
    } catch (error) {
      const code = error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      missingSegments.unshift(path.basename(current))
      current = parent
    }
  }
}

async function assertBatchWorkspaceContained(ctx: Tool.Context, filepath: string): Promise<void> {
  const [canonicalDir, canonicalWorktree, canonicalTarget] = await Promise.all([
    resolveThroughAncestorRealpath(Instance.directory),
    resolveThroughAncestorRealpath(Instance.worktree),
    resolveThroughAncestorRealpath(filepath),
  ])
  if (Filesystem.contains(canonicalDir, canonicalTarget) || Filesystem.contains(canonicalWorktree, canonicalTarget)) {
    return
  }
  if (await isSessionOwnedToolOutputTarget(ctx, filepath)) {
    return
  }
  throw new Error(
    `Batch 'files' read is restricted to paths within the current project workspace (${filepath}). Use single 'filePath' to request an external read through permission authorization.`,
  )
}

// A blob is shared by byte identity. The name for a particular read belongs
// to the latest matching upload in this conversation. A path alone cannot
// distinguish two names for the same blob in one message.
async function readAttachmentReference(ctx: Tool.Context, location: ReturnType<typeof resolveAttachmentPath>) {
  if (!location) return
  const stored = await AttachmentStore.readReference(location.projectID, location.name)
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const { info, parts } = ctx.messages[i]!
    if (info.role !== "user" || info.sessionID !== ctx.sessionID || info.pendingDelivery) continue
    let filename: string | undefined
    for (const part of parts) {
      if (part.type !== "file" || part.presentation !== "attachment-index" || part.url !== stored.url) continue
      if (part.mime !== stored.mime || !part.filename || (filename && filename !== part.filename)) return stored
      filename = part.filename
    }
    if (!filename) continue
    // Re-publishing a snapshot must address the same original, even if a
    // supplied display name has a different extension.
    if (AttachmentStore.extensionFor(stored.mime, filename) !== path.extname(location.name).slice(1)) return stored
    return { ...stored, filename }
  }
  return stored
}

type ImageRegion = NonNullable<z.infer<typeof imageRegion>>

function checkImageRegion(input: {
  imageRegion?: ImageRegion
  asAttachment?: boolean
  offset?: number
  column?: number
  limit?: number
}) {
  const region = input.imageRegion
  if (!region) return
  if (input.asAttachment || input.offset !== undefined || input.column !== undefined || input.limit !== undefined)
    throw new Error("imageRegion requires an image read without asAttachment or text pagination.")
  if (region.x2 <= region.x1 || region.y2 <= region.y1)
    throw new Error("imageRegion requires x1 < x2 and y1 < y2 on the oriented image.")
}

async function readImageRegion(ctx: Tool.Context, source: AttachmentStore.Reference, bytes: Buffer, region: ImageRegion) {
  const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
  const image = sharp(bytes, { failOn: "error", pages: 1 })
  const { width: sourceWidth, height: sourceHeight } = (await image.metadata()).autoOrient
  const left = Math.floor(sourceWidth * region.x1 / 1000)
  const top = Math.floor(sourceHeight * region.y1 / 1000)
  const width = Math.ceil(sourceWidth * region.x2 / 1000) - left
  const height = Math.ceil(sourceHeight * region.y2 / 1000) - top
  const zoom = region.zoom ?? 1
  const target = modelImageInputTargetDimensions({ width: width * zoom, height: height * zoom })
  const view = image.autoOrient().extract({ left, top, width, height })
  if (target.width !== width || target.height !== height) {
    view.resize(target.width, target.height, {
      fit: "fill",
      kernel: target.width >= width && target.height >= height ? "nearest" : "lanczos3",
    })
  }
  const { data, info } = await view.png().toBuffer({ resolveWithObject: true })
  ctx.abort.throwIfAborted()
  const filename = path.parse(source.filename ?? AttachmentStore.displayFilename(source)).name + `.region-${left}-${top}-${width}x${height}.png`
  const detail = await AttachmentStore.write(Tool.requireExecutionAuthority(ctx).projectID, data, "image/png", filename)
  const preview = `Image region (${left},${top}) ${width}x${height} of ${sourceWidth}x${sourceHeight} oriented pixels, returned ${info.width}x${info.height}.`
  return {
    preview,
    output: `${preview} Original: ${source.url}`,
    source,
    facts: {
      source,
      imageRegion: { sourceWidth, sourceHeight, left, top, width, height, outputWidth: info.width, outputHeight: info.height, detail },
    },
    attachment: { type: "file" as const, mime: detail.mime, filename: detail.filename, url: detail.url },
  }
}

async function readSnapshot(ctx: Tool.Context, input: {
  files: ReturnType<typeof executionFiles>
  filepath: string
  size: number
  original?: AttachmentStore.Reference
  imageRegion?: ImageRegion
  column?: number
  asAttachment?: boolean
}) {
  const { files, filepath, original, asAttachment } = input
  const mime = original?.mime ?? Filesystem.mimeType(filepath)
  const mediaType = baseMediaType(mime)
  const office = WORK_ARTIFACT_PROFILE_IDS.map((id) => WorkArtifactProfileRegistry.require(id)).find((profile) =>
    profile.mimeTypes.includes(mediaType),
  )
  // SVG and FlatBuffers schemas (.fbs) retain their text windows.
  const isImage = mediaType.startsWith("image/") && mediaType !== "image/svg+xml" && mediaType !== "image/vnd.fastbidsheet"
  if (input.imageRegion && !isImage) throw new Error("imageRegion requires a raster image file.")
  if (!office && !asAttachment && !isImage && mediaType !== "application/pdf") return
  if (input.column !== undefined) throw new Error("Column is only available for text files")
  const inputLimit = office?.limits.inputBytes
  const sizeError = () => new Error(`Office source exceeds ${inputLimit} bytes: ${filepath}`)
  if (inputLimit !== undefined && input.size > inputLimit) throw sizeError()
  ctx.abort.throwIfAborted()
  const bytes = await files.readFile(filepath)
  if (inputLimit !== undefined && bytes.byteLength > inputLimit) throw sizeError()
  ctx.abort.throwIfAborted()
  const source = await AttachmentStore.write(
    Tool.requireExecutionAuthority(ctx).projectID,
    bytes,
    mime,
    original ? (original.filename ?? AttachmentStore.displayFilename(original)) : path.basename(filepath),
  )
  if (input.imageRegion) return readImageRegion(ctx, source, bytes, input.imageRegion)
  if (!office && !asAttachment) {
    const preview = `${isImage ? "Image" : "PDF"} read successfully`
    return {
      preview,
      output: preview,
      source,
      attachment: { type: "file" as const, mime, filename: source.filename, url: source.url },
    }
  }
  const preview = office
    ? "Office source snapshot saved; contents have not been decoded."
    : "File snapshot saved; contents have not been decoded."
  const facts = {
    ...(office ? { profile: office.id } : {}),
    source,
    ...(asAttachment ? { downloadUrl: attachmentDownloadUrl(source) } : {}),
  }
  return { preview, output: `${preview}\n${JSON.stringify(facts, null, 2)}`, source, facts }
}

export const ReadTool = Tool.define("read", {
  description: READ_TOOL_DESCRIPTION,
  parameters: ReadToolParameters,
  repeatCallPolicy: () => ({
    // A partial page is evidence too. Compare its observed revision and
    // content, independently of first-read directory instructions.
    comparisonOutput: ({ metadata, output }) => {
      const page = typeof metadata.instructionStart === "number" ? output.slice(0, metadata.instructionStart) : output
      return JSON.stringify([metadata.revisions, metadata.snapshots, metadata.source, page])
    },
  }),
  async execute(params, ctx) {
    const hasSingle = typeof params.filePath === "string"
    const hasBatch = Array.isArray(params.files) && params.files.length > 0
    if (hasSingle && hasBatch) {
      throw new Error("Provide either `filePath` or `files`, not both.")
    }
    if (!hasSingle && !hasBatch) {
      throw new Error("Either `filePath` or `files` (non-empty array) is required.")
    }
    if (hasBatch) {
      if (params.imageRegion) throw new Error("Specify imageRegion per entry in files.")
      if (params.asAttachment) {
        throw new Error("`asAttachment` is only supported with single `filePath`, not batch `files`.")
      }
      if (params.offset !== undefined || params.column !== undefined || params.limit !== undefined) {
        throw new Error("Top-level `offset`, `column`, and `limit` apply only to single `filePath`; specify them per entry in `files`.")
      }
      const entries = params.files!.map((entry): z.infer<typeof BatchReadFileEntry> =>
        typeof entry === "string" ? { filePath: entry } : entry,
      )
      entries.forEach(checkImageRegion)
      const fsAdapter = executionFiles(ctx)
      const sections: string[] = []
      const observations: { filepath: string; revision: string }[] = []
      const missing: { index: number; path: string }[] = []
      const previewParts: string[] = []
      const sources: ReturnType<typeof fileSource>[] = []
      const snapshots: Array<{ index: number; source: AttachmentStore.Reference; profile?: string }> = []
      const attachments: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[] = []
      let firstTitle = ""
      let remainingBytes = MAX_TEXT_FILE_PAGE_BYTES
      let remainingLines = DEFAULT_READ_LIMIT
      let totalReadLines = 0
      let totalSourceLines = 0
      let anyTruncated = false

      for (let idx = 0; idx < entries.length; idx++) {
        ctx.abort.throwIfAborted()
        const entry = entries[idx]!
        let filepath = entry.filePath
        const viaAttachment = resolveAttachmentPath(filepath)
        if (viaAttachment !== undefined) {
          if (viaAttachment.projectID !== Instance.project.id) {
            throw new Error(
              `Batch 'files' read cannot access cross-project attachment ${entry.filePath}. Use single 'filePath'.`,
            )
          }
          filepath = viaAttachment.path
        } else if (!path.isAbsolute(filepath)) {
          filepath = path.resolve(Instance.directory, filepath)
        }
        await assertBatchWorkspaceContained(ctx, filepath)
        await assertExternalDirectory(ctx, filepath)
        const ownedToolOutput = await isSessionOwnedToolOutputTarget(ctx, filepath)
        const entryFiles = ownedToolOutput
          ? (nativeFs as unknown as ReturnType<typeof executionFiles>)
          : fsAdapter
        const stat = await taskFileStatOrMissing(() => entryFiles.stat(filepath))
        if (!stat) {
          // A missing workspace entry is an observation. A missing stored
          // original or tool output is a failure to retrieve evidence.
          if (viaAttachment || ownedToolOutput) {
            throw new File.EntryNotFoundError({ path: filepath, message: `File not found: ${filepath}` })
          }
          missing.push({ index: idx, path: filepath })
          const block = `<path>${filepath}</path>\n<type>missing</type>\nRead item ${idx + 1}: File not found.`
          sections.push(block)
          remainingBytes = Math.max(1024, remainingBytes - Buffer.byteLength(block, "utf8"))
          previewParts.push(`${path.relative(Instance.worktree, filepath)} (not found)`)
          continue
        }

        const remainingCount = entries.length - idx
        const entryMaxBytes = Math.max(1024, Math.floor(remainingBytes / remainingCount))
        const entryLineBudget = Math.max(20, Math.floor(remainingLines / remainingCount))
        const effectiveLimit = entry.limit !== undefined ? Math.min(entry.limit, entryLineBudget) : entryLineBudget
        const original = await readAttachmentReference(ctx, viaAttachment)
        const entryTitle = original
          ? (original.filename ?? AttachmentStore.displayFilename(original))
          : path.relative(Instance.worktree, filepath)
        if (idx === 0) firstTitle = entryTitle

        if (stat.isDirectory()) {
          if (entry.imageRegion) throw new Error("imageRegion requires a raster image file.")
          if (entry.column !== undefined) throw new Error(`Column is only available for text files: ${filepath}`)
          const { output: block, sliced, total, truncated } = await readDirectoryPage(
            entryFiles, filepath, entry.offset ?? 1, effectiveLimit,
          )
          if (truncated) anyTruncated = true
          totalReadLines += sliced.length
          totalSourceLines += total
          remainingLines = Math.max(20, remainingLines - sliced.length)
          remainingBytes = Math.max(1024, remainingBytes - Buffer.byteLength(block, "utf8"))
          sections.push(block)
          previewParts.push(`${entryTitle}/ (${sliced.length}/${total})`)
          continue
        }

        const snapshot = await readSnapshot(ctx, {
          files: entryFiles, filepath, size: stat.size, original, column: entry.column, imageRegion: entry.imageRegion,
        })
        if (snapshot) {
          snapshots.push({ index: idx, ...(snapshot.facts ?? { source: snapshot.source }) })
          const lines = [`<path>${filepath}</path>`, "<type>binary</type>"]
          if (snapshot.attachment) {
            // Text, directory and Office entries occupy read positions but
            // do not consume an attachment in the returned media sequence.
            const ordinal = attachments.push(snapshot.attachment)
            lines.push(`Read item ${idx + 1} -> Tool attachment ${ordinal}`)
          }
          const block = [...lines, snapshot.output].join("\n")
          sections.push(block)
          remainingBytes = Math.max(1024, remainingBytes - Buffer.byteLength(block, "utf8"))
          previewParts.push(`${entryTitle} (${snapshot.source.mime})`)
          sources.push(fileSource({
            path: filepath, title: entryTitle, provider: "opencorvus-read",
            ...(viaAttachment ? { origin: "attachment" as const } : {}),
          }))
          continue
        }
        const { page, revision } = await readObservedTextPage({
          ctx,
          files: entryFiles,
          filepath,
          offset: entry.offset,
          column: entry.column,
          limit: effectiveLimit,
          maxBytes: entryMaxBytes,
          mime: original?.mime,
        })
        if (page.truncated || (entry.limit !== undefined && effectiveLimit < entry.limit && page.lastReadLine < page.totalLines)) {
          anyTruncated = true
        }
        totalReadLines += page.lines
        totalSourceLines += page.totalLines
        remainingLines = Math.max(20, remainingLines - page.lines)
        const block = renderReadTextBlock(filepath, page)
        remainingBytes = Math.max(1024, remainingBytes - Buffer.byteLength(block, "utf8"))
        sections.push(block)
        const snippet = redactInlinePayloads(page.raw.slice(0, 5).join("\n"))
        previewParts.push(`${entryTitle} (${page.lines}/${page.totalLines} lines)`)
        observations.push({ filepath, revision })
        sources.push(
          fileSource({
            path: filepath,
            title: entryTitle,
            provider: "opencorvus-read",
            ...(viaAttachment ? { origin: "attachment" as const } : {}),
            ...(citedReadRange(page) ?? {}),
            snippet,
          }),
        )
      }

      ctx.abort.throwIfAborted()
      const available = entries.length - missing.length
      if (!available) {
        throw new File.EntryNotFoundError({
          path: missing[0]!.path,
          message: missing.map((item) => `File not found: ${item.path}`).join("\n"),
        })
      }
      const title = missing.length ? `${available}/${entries.length} read, ${missing.length} not found`
        : entries.length === 1 ? firstTitle : `${entries.length} files (${firstTitle}, ...)`
      const preview = previewParts.slice(0, 10).join("\n")
      const facts = ReadToolResultFacts.parse(snapshots.length === available
        ? { readType: "binary", lines: 0, totalLines: 0 }
        : { readType: "text", offset: 1, lines: totalReadLines, totalLines: totalSourceLines })
      // A later hard failure discards the whole batch. Commit only the
      // observed revisions of a settled batch, without retaining file bytes.
      const revisions = observations.map(({ filepath, revision }) => FileTime.recordRevision(ctx.sessionID, filepath, revision))
      return {
        title,
        output: redactInlinePayloads(sections.join("\n\n")),
        observedFiles: sources.map((source) => source.path),
        metadata: {
          preview,
          truncated: anyTruncated,
          batchCount: entries.length,
          ...(missing.length ? { missingIndexes: missing.map((item) => item.index) } : {}),
          revisions,
          ...(snapshots.length ? { snapshots } : {}),
          ...facts,
        },
        ...(attachments.length ? { attachments } : {}),
        ...(sources.length > 0 ? { sources } : {}),
      }
    }

    checkImageRegion(params)
    let filepath = params.filePath!
    const viaAttachment = resolveAttachmentPath(filepath)
    if (viaAttachment !== undefined) {
      filepath = viaAttachment.path
    } else if (!path.isAbsolute(filepath)) {
      filepath = path.resolve(Instance.directory, filepath)
    }
    let title = path.relative(Instance.worktree, filepath)

    const ownedToolOutput = await isSessionOwnedToolOutputTarget(ctx, filepath)
    const files = ownedToolOutput ? (nativeFs as unknown as ReturnType<typeof executionFiles>) : executionFiles(ctx)
    await assertExternalDirectory(ctx, filepath)
    const stat = await taskFileStatOrMissing(() => files.stat(filepath))

    if (!stat) {
      const dir = path.dirname(filepath)
      const base = path.basename(filepath)

      const suggestions = await files
        .readdir(dir)
        .then((entries) =>
          entries
            .filter(
              (entry) =>
                entry.toLowerCase().includes(base.toLowerCase()) || base.toLowerCase().includes(entry.toLowerCase()),
            )
            .map((entry) => path.join(dir, entry))
            .slice(0, 3),
        )
        .catch((error) => {
          if (isMissingPathError(error)) return []
          throw error
        })

      throw new File.EntryNotFoundError({
        path: filepath,
        message: suggestions.length > 0
          ? `File not found: ${filepath}\n\nDid you mean one of these?\n${suggestions.join("\n")}`
          : `File not found: ${filepath}`,
      })
    }

    if (params.asAttachment && !stat.isFile()) {
      throw new Error(`Attachment snapshots require a regular file: ${filepath}`)
    }

    if (stat.isDirectory()) {
      if (params.imageRegion) throw new Error("imageRegion requires a raster image file.")
      if (params.column !== undefined) throw new Error("Column is only available for text files")
      const offset = params.offset ?? 1
      const { output, sliced, total, truncated } = await readDirectoryPage(files, filepath, offset, params.limit ?? DEFAULT_READ_LIMIT)

      return {
        title,
        output,
        observedFiles: [],
        metadata: {
          preview: sliced.slice(0, 20).join("\n"),
          truncated,
          ...ReadToolResultFacts.parse({ readType: "directory", offset, lines: sliced.length, totalLines: total }),
        },
      }
    }

    const original = await readAttachmentReference(ctx, viaAttachment)
    if (original) title = original.filename ?? AttachmentStore.displayFilename(original)
    const source = {
      path: filepath,
      title,
      provider: "opencorvus-read",
      ...(viaAttachment ? { origin: "attachment" as const } : {}),
    }
    const snapshot = await readSnapshot(ctx, {
      files, filepath, size: stat.size, original, column: params.column, asAttachment: params.asAttachment, imageRegion: params.imageRegion,
    })
    if (snapshot) {
      return {
        title,
        output: redactInlinePayloads(snapshot.output),
        observedFiles: [filepath],
        metadata: {
          preview: snapshot.preview,
          truncated: false,
          ...snapshot.facts,
          ...ReadToolResultFacts.parse({ readType: "binary", lines: 0, totalLines: 0 }),
        },
        ...(snapshot.attachment ? { attachments: [snapshot.attachment] } : {}),
        sources: [fileSource(source)],
      }
    }
    const { page, revision } = await readObservedTextPage({
      ctx,
      files,
      filepath,
      offset: params.offset,
      column: params.column,
      limit: params.limit ?? DEFAULT_READ_LIMIT,
      mime: original?.mime,
    })
    const preview = redactInlinePayloads(page.raw.slice(0, 20).join("\n"))

    FileTime.recordRevision(ctx.sessionID, filepath, revision)

    return {
      title,
      output: redactInlinePayloads(renderReadTextBlock(filepath, page)),
      observedFiles: [filepath],
      metadata: {
        preview,
        truncated: page.truncated,
        revisions: [revision],
        ...ReadToolResultFacts.parse({
          readType: "text", offset: page.offset, lines: page.lines, totalLines: page.totalLines,
          ...((page.lineContinues || page.column > 1) ? { startColumn: page.column, endColumn: page.lastReadColumn } : {}),
        }),
      },
      sources: [
        fileSource({
          ...source,
          ...(citedReadRange(page) ?? {}),
          snippet: preview,
        }),
      ],
    }
  },
})

/**
 * Resolve the attachment locator and physical path together. The caller reads
 * canonical metadata only after admitting the physical path's permissions.
 *
 * Accepted forms:
 *   - `/attachment/<projectID>/<sha>.<ext>`  — canonical URL emitted by
 *     AttachmentStore.write (served by AttachmentRoutes).
 *   - `attachment://<sha>.<ext>` or `attachment:<sha>.<ext>` — shorthand that
 *     resolves inside the current project, useful when agents synthesize URLs
 *     from references without carrying the project ID.
 *   - The current Project store's exact absolute or project-relative blob path.
 *
 * Returns undefined when the input is a plain file path.
 */
function resolveAttachmentPath(raw: string): { path: string; projectID: string; name: string } | undefined {
  if (!raw) return undefined
  const located = AttachmentStore.resolveReadLocator(raw, Instance.project.id)
  if (located) return located
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(Instance.directory, raw)
  const stored = AttachmentStore.nameFromAbsolutePath(Instance.project.id, absolute)
  if (!stored) return undefined
  const canonical = AttachmentStore.resolveAbsolute(stored.projectID, stored.name)
  return canonical ? { path: canonical, ...stored } : undefined
}
