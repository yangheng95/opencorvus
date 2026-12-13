import z from "zod"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { ReadToolResultFacts, attachmentDownloadUrl } from "@opencorvus-ai/transport-protocol"
import * as path from "path"
import { realpath } from "node:fs/promises"
import { Tool } from "./tool"
import { FileTime } from "../file/time"
import { createContentRevisionHasher } from "../file/content-revision"
import { File } from "../file"
import DESCRIPTION from "./read.txt"
import { Instance } from "../project/instance"
import { assertExternalDirectory } from "./external-directory"
import { InstructionPrompt } from "../session/instruction"
import type { Message } from "../session/message"
import { Filesystem } from "../util/filesystem"
import { AttachmentStore } from "../storage/attachment-store"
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

async function readObservedTextPage(input: {
  ctx: Tool.Context
  files: ReturnType<typeof executionFiles>
  filepath: string
  offset?: number
  column?: number
  limit: number
  maxBytes?: number
  mime?: string
}): Promise<{ page: TextFilePage; recordFileTime: () => void }> {
  const authority = Tool.requireExecutionAuthority(input.ctx)
  if (authority.kind !== "task") {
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
    const revision = hasher.digest()
    return {
      page,
      recordFileTime: () => FileTime.recordRevision(input.ctx.sessionID, input.filepath, revision),
    }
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
  return {
    page,
    recordFileTime: () => FileTime.read(input.ctx.sessionID, input.filepath, bytes),
  }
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
const BatchReadFileEntry = z.object({
  filePath: z
    .string()
    .describe("Workspace-relative or absolute path"),
  offset: z.coerce
    .number()
    .int()
    .min(1)
    .describe("1-based start line or entry")
    .optional(),
  column: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .describe("1-based UTF-16 column (text only)")
    .optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .describe("Max lines or entries")
    .optional(),
})

const ReadToolParameters = z.object({
  filePath: z
    .string()
    .describe("File or directory path (provide `filePath` or `files`)")
    .optional(),
  files: z
    .array(z.union([z.string().min(1), BatchReadFileEntry]))
    .min(1)
    .max(16)
    .describe("Batch read 1..16 workspace paths (provide `filePath` or `files`)")
    .optional(),
  asAttachment: z
    .boolean()
    .describe("Store raw file as project attachment and return downloadUrl (single `filePath` only)")
    .optional(),
  offset: z.coerce.number().int().min(1).describe("1-based start line or entry (`filePath` only)").optional(),
  column: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .describe("1-based UTF-16 column in offset line (text only)")
    .optional(),
  limit: z.coerce.number().int().min(1).describe("Max lines or entries, default 2000 (`filePath` only)").optional(),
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

async function assertBatchWorkspaceContained(filepath: string): Promise<void> {
  const [canonicalDir, canonicalWorktree, canonicalTarget] = await Promise.all([
    resolveThroughAncestorRealpath(Instance.directory),
    resolveThroughAncestorRealpath(Instance.worktree),
    resolveThroughAncestorRealpath(filepath),
  ])
  if (!Filesystem.contains(canonicalDir, canonicalTarget) && !Filesystem.contains(canonicalWorktree, canonicalTarget)) {
    throw new Error(
      `Batch 'files' read is restricted to paths within the current project workspace (${filepath}). Use single 'filePath' to request an external read through permission authorization.`,
    )
  }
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

async function readSnapshot(ctx: Tool.Context, input: {
  files: ReturnType<typeof executionFiles>
  filepath: string
  size: number
  original?: AttachmentStore.Reference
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
    // A newly loaded instruction can change the rendered result of an unchanged file.
    comparisonOutput: ({ metadata, output }) =>
      (metadata.readType === "text" || metadata.readType === "directory") &&
      metadata.snapshots === undefined && metadata.truncated === false &&
      Array.isArray(metadata.loaded) && metadata.loaded.length === 0
        ? output
        : undefined,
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
      if (params.asAttachment) {
        throw new Error("`asAttachment` is only supported with single `filePath`, not batch `files`.")
      }
      if (params.offset !== undefined || params.column !== undefined || params.limit !== undefined) {
        throw new Error("Top-level `offset`, `column`, and `limit` apply only to single `filePath`; specify them per entry in `files`.")
      }
      const entries = params.files!.map((entry): z.infer<typeof BatchReadFileEntry> =>
        typeof entry === "string" ? { filePath: entry } : entry,
      )
      const fsAdapter = executionFiles(ctx)
      const sections: string[] = []
      const previewParts: string[] = []
      const loadedPaths = new Set<string>()
      const loadedContents: string[] = []
      const sources: ReturnType<typeof fileSource>[] = []
      const snapshots: Array<{ index: number; source: AttachmentStore.Reference; profile?: string }> = []
      const attachments: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[] = []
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
        await assertBatchWorkspaceContained(filepath)
        const stat = await taskFileStatOrMissing(() => fsAdapter.stat(filepath))
        await assertExternalDirectory(ctx, filepath, {
          bypass: Boolean(ctx.extra?.["bypassCwdCheck"]),
          kind: stat?.isDirectory() ? "directory" : "file",
        })
        if (!stat) {
          throw new File.EntryNotFoundError({
            path: filepath,
            message: `File not found: ${filepath}`,
          })
        }

        const remainingCount = entries.length - idx
        const entryMaxBytes = Math.max(1024, Math.floor(remainingBytes / remainingCount))
        const entryLineBudget = Math.max(20, Math.floor(remainingLines / remainingCount))
        const effectiveLimit = entry.limit !== undefined ? Math.min(entry.limit, entryLineBudget) : entryLineBudget

        if (stat.isDirectory()) {
          if (entry.column !== undefined) throw new Error(`Column is only available for text files: ${filepath}`)
          const dirents = await fsAdapter.readdir(filepath, { withFileTypes: true })
          const dirEntries = await Promise.all(
            dirents.map(async (dirent) => {
              if (dirent.isDirectory()) return dirent.name + "/"
              if (dirent.isSymbolicLink()) {
                const target = await fsAdapter.stat(path.join(filepath, dirent.name)).catch(() => undefined)
                if (target?.isDirectory()) return dirent.name + "/"
              }
              return dirent.name
            }),
          )
          dirEntries.sort((a, b) => a.localeCompare(b))
          const offset = entry.offset ?? 1
          const start = offset - 1
          const sliced = dirEntries.slice(start, start + effectiveLimit)
          const truncated = start + sliced.length < dirEntries.length
          if (truncated) anyTruncated = true
          totalReadLines += sliced.length
          totalSourceLines += dirEntries.length
          remainingLines = Math.max(20, remainingLines - sliced.length)
          const block = [
            `<path>${filepath}</path>`,
            `<type>directory</type>`,
            `<entries>`,
            sliced.join("\n"),
            truncated
              ? `\n(Showing ${sliced.length} of ${dirEntries.length} entries. Use 'offset' parameter to read beyond entry ${offset + sliced.length})`
              : `\n(${dirEntries.length} entries)`,
            `</entries>`,
          ].join("\n")
          remainingBytes = Math.max(1024, remainingBytes - Buffer.byteLength(block, "utf8"))
          sections.push(block)
          previewParts.push(`${path.relative(Instance.worktree, filepath)}/ (${sliced.length}/${dirEntries.length})`)
          continue
        }

        const original = await readAttachmentReference(ctx, viaAttachment)
        const entryTitle = original
          ? (original.filename ?? AttachmentStore.displayFilename(original))
          : path.relative(Instance.worktree, filepath)
        const instructions = await InstructionPrompt.resolve(ctx.messages, filepath, ctx.messageID)
        for (const inst of instructions) {
          if (!loadedPaths.has(inst.filepath)) {
            loadedPaths.add(inst.filepath)
            loadedContents.push(inst.content)
          }
        }
        const snapshot = await readSnapshot(ctx, {
          files: fsAdapter, filepath, size: stat.size, original, column: entry.column,
        })
        if (snapshot) {
          snapshots.push({ index: idx, ...(snapshot.facts ?? { source: snapshot.source }) })
          if (snapshot.attachment) attachments.push(snapshot.attachment)
          const block = [`<path>${filepath}</path>`, "<type>binary</type>", snapshot.output].join("\n")
          sections.push(block)
          remainingBytes = Math.max(1024, remainingBytes - Buffer.byteLength(block, "utf8"))
          previewParts.push(`${entryTitle} (${snapshot.source.mime})`)
          sources.push(fileSource({
            path: filepath, title: entryTitle, provider: "opencorvus-read",
            ...(viaAttachment ? { origin: "attachment" as const } : {}),
          }))
          continue
        }
        const { page, recordFileTime } = await readObservedTextPage({
          ctx,
          files: fsAdapter,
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
        recordFileTime()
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

      let output = sections.join("\n\n")
      if (loadedContents.length > 0) {
        output += `\n\n<system-reminder>\n${loadedContents.join("\n\n")}\n</system-reminder>`
      }
      output = redactInlinePayloads(output)
      const firstRel = path.relative(Instance.worktree, path.isAbsolute(entries[0]!.filePath) ? entries[0]!.filePath : path.resolve(Instance.directory, entries[0]!.filePath))
      const title = entries.length === 1 ? firstRel : `${entries.length} files (${firstRel}, ...)`
      const preview = previewParts.slice(0, 10).join("\n")
      return {
        title,
        output,
        metadata: {
          preview,
          truncated: anyTruncated,
          batchCount: entries.length,
          loaded: [...loadedPaths],
          ...(snapshots.length ? { snapshots } : {}),
          ...ReadToolResultFacts.parse(snapshots.length === entries.length
            ? { readType: "binary", lines: 0, totalLines: 0 }
            : { readType: "text", offset: 1, lines: totalReadLines, totalLines: totalSourceLines }),
        },
        ...(attachments.length ? { attachments } : {}),
        ...(sources.length > 0 ? { sources } : {}),
      }
    }

    let filepath = params.filePath!
    const viaAttachment = resolveAttachmentPath(filepath)
    if (viaAttachment !== undefined) {
      filepath = viaAttachment.path
    } else if (!path.isAbsolute(filepath)) {
      filepath = path.resolve(Instance.directory, filepath)
    }
    let title = path.relative(Instance.worktree, filepath)

    const files = executionFiles(ctx)
    const stat = await taskFileStatOrMissing(() => files.stat(filepath))

    await assertExternalDirectory(ctx, filepath, {
      bypass: Boolean(ctx.extra?.["bypassCwdCheck"]),
      kind: stat?.isDirectory() ? "directory" : "file",
    })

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
      if (params.column !== undefined) throw new Error("Column is only available for text files")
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

      const limit = params.limit ?? DEFAULT_READ_LIMIT
      const offset = params.offset ?? 1
      const start = offset - 1
      const sliced = entries.slice(start, start + limit)
      const truncated = start + sliced.length < entries.length

      const output = [
        `<path>${filepath}</path>`,
        `<type>directory</type>`,
        `<entries>`,
        sliced.join("\n"),
        truncated
          ? `\n(Showing ${sliced.length} of ${entries.length} entries. Use 'offset' parameter to read beyond entry ${offset + sliced.length})`
          : `\n(${entries.length} entries)`,
        `</entries>`,
      ].join("\n")

      return {
        title,
        output,
        metadata: {
          preview: sliced.slice(0, 20).join("\n"),
          truncated,
          loaded: [] as string[],
          ...ReadToolResultFacts.parse({ readType: "directory", offset, lines: sliced.length, totalLines: entries.length }),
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
    const instructions = await InstructionPrompt.resolve(ctx.messages, filepath, ctx.messageID)

    const snapshot = await readSnapshot(ctx, {
      files, filepath, size: stat.size, original, column: params.column, asAttachment: params.asAttachment,
    })
    if (snapshot) {
      return {
        title,
        output: snapshot.output,
        metadata: {
          preview: snapshot.preview,
          truncated: false,
          loaded: instructions.map((i) => i.filepath),
          ...snapshot.facts,
          ...ReadToolResultFacts.parse({ readType: "binary", lines: 0, totalLines: 0 }),
        },
        ...(snapshot.attachment ? { attachments: [snapshot.attachment] } : {}),
        sources: [fileSource(source)],
      }
    }
    const { page, recordFileTime } = await readObservedTextPage({
      ctx,
      files,
      filepath,
      offset: params.offset,
      column: params.column,
      limit: params.limit ?? DEFAULT_READ_LIMIT,
      mime: original?.mime,
    })
    const preview = redactInlinePayloads(page.raw.slice(0, 20).join("\n"))

    let output = renderReadTextBlock(filepath, page)

    if (instructions.length > 0) {
      output += `\n\n<system-reminder>\n${instructions.map((i) => i.content).join("\n\n")}\n</system-reminder>`
    }
    output = redactInlinePayloads(output)
    recordFileTime()

    return {
      title,
      output,
      metadata: {
        preview,
        truncated: page.truncated,
        loaded: instructions.map((i) => i.filepath),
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
  const trimmed = raw.trim()
  const located = AttachmentStore.nameFromUrl(trimmed)
  if (located) {
    const abs = AttachmentStore.resolveAbsolute(located.projectID, located.name)
    if (!abs) throw new Error(`attachment ${trimmed} not found in project ${located.projectID}`)
    return { path: abs, projectID: located.projectID, name: located.name }
  }
  const schemeMatch = trimmed.match(/^attachment:(?:\/\/)?(.+)$/i)
  if (schemeMatch) {
    const name = schemeMatch[1].replace(/^\/+/, "")
    if (!name || name.includes("/") || name.includes("\\")) {
      throw new Error(`attachment shorthand must be 'attachment:<sha>.<ext>' without directory parts: ${trimmed}`)
    }
    const abs = AttachmentStore.resolveAbsolute(Instance.project.id, name)
    if (!abs) throw new Error(`attachment ${name} not resolvable in current project`)
    return { path: abs, projectID: Instance.project.id, name }
  }
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(Instance.directory, raw)
  const stored = AttachmentStore.nameFromAbsolutePath(Instance.project.id, absolute)
  if (!stored) return undefined
  const canonical = AttachmentStore.resolveAbsolute(stored.projectID, stored.name)
  return canonical ? { path: canonical, ...stored } : undefined
}
