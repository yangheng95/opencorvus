import { imageRegion } from "./read-image-region"
import { mapBounded } from "@/util/queue"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { isZipArchive, readZipDirectory, readZipMember, ZIP_PREVIEW_LIMITS, zipMemberPreviewMime } from "@opencorvus-ai/util/zip-archive"
import * as path from "path"
import { Tool } from "./tool"
import { FileTime } from "../file/time"
import { createContentRevisionHasher } from "../file/content-revision"
import { File } from "../file"
import DESCRIPTION from "./read.txt"
import { Instance } from "../project/instance"
import {
  assertExternalDirectory, isSessionOwnedToolOutputTarget, resolveThroughExistingAncestor,
} from "./external-directory"
import { Filesystem } from "../util/filesystem"
import { AttachmentStore } from "../storage/attachment-store"
import { AsyncLruCache } from "../util/lru-cache"
import { DEFAULT_TEXT_FILE_LIMIT, MAX_TEXT_FILE_PAGE_BYTES, readTextFilePageContent, renderTextFilePage, type TextFilePage } from "./text-file"
import { executionFileBatch, executionFiles, nativeToolFiles } from "./execution-files"

export function renderReadTextBlock(filepath: string, page: TextFilePage): string {
  return [`<path>${filepath}</path>`, "<type>file</type>", "<content>", renderTextFilePage(page), "</content>"].join("\n")
}

export type ReadCursor = { offset: number; column?: number }

export function nextTextPage(page: TextFilePage): ReadCursor | null {
  if (!page.truncated) return null
  return page.lineContinues ? { offset: page.nextOffset, column: page.nextColumn } : { offset: page.nextOffset }
}

export function pagination(nextPages: (ReadCursor | null)[]) {
  return { truncated: nextPages.some(Boolean), nextPages }
}

const DIRECTORY_LINK_CONCURRENCY = 8

export async function readDirectoryPage(
  files: {
    readdir: ReturnType<typeof executionFiles>["readdir"]
    stat(file: string): Promise<{ isDirectory(): boolean }>
  }, filepath: string, offset: number, limit: number, signal?: AbortSignal,
) {
  const dirents = await files.readdir(filepath, { withFileTypes: true })
  // The marker is presentation only. Order by name before resolving links.
  dirents.sort((a, b) => a.name.localeCompare(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const total = dirents.length
  const start = offset - 1
  const entries = await mapBounded(dirents.slice(start, start + limit), DIRECTORY_LINK_CONCURRENCY, async entry => {
    signal?.throwIfAborted()
    const directory = entry.isDirectory() || (entry.isSymbolicLink() &&
      await files.stat(path.join(filepath, entry.name)).then(target => target.isDirectory(), () => false))
    signal?.throwIfAborted()
    return entry.name + (directory ? "/" : "")
  })
  let last = start
  let bytes = 0
  while (last < total && last < start + limit) {
    bytes += Buffer.byteLength(entries[last - start], "utf8") + (last === start ? 0 : 1)
    if (bytes > MAX_TEXT_FILE_PAGE_BYTES) break
    last++
  }
  if (last < total && last === start) throw new Error(`Byte limit ${MAX_TEXT_FILE_PAGE_BYTES} cannot fit directory entry ${offset}`)
  return { filepath, offset, total, sliced: entries.slice(0, last - start) }
}

export type DirectoryPage = Awaited<ReturnType<typeof readDirectoryPage>>

export function renderDirectoryPage(page: DirectoryPage, limit = page.sliced.length) {
  const { filepath, offset, total } = page
  const sliced = limit === page.sliced.length ? page.sliced : page.sliced.slice(0, limit)
  const last = offset - 1 + sliced.length
  const nextPage = last < total ? { offset: last + 1 } : null
  const range = sliced.length === 0 ? "0 entries" : sliced.length === 1 ? `entry ${offset}` : `entries ${offset}-${last}`
  const next = nextPage ? ` Use offset=${nextPage.offset} to continue.` : ""
  const output = [
    `<path>${filepath}</path>`, "<type>directory</type>", "<entries>", sliced.join("\n"),
    `\n(Showing ${range} of ${total}.${next})`, "</entries>",
  ].join("\n")
  return { output, sliced, total, nextPage }
}

export function assertBatchBudget(bytes: number) {
  if (bytes > MAX_TEXT_FILE_PAGE_BYTES) {
    throw new RangeError(`Read batch requires ${bytes} bytes, exceeding the ${MAX_TEXT_FILE_PAGE_BYTES}-byte budget`)
  }
}

// Allocate after observing all bounded pages so short reads can donate space.
export function batchReadWindows(
  entries: readonly { rows: string[]; offset: number; envelopeBytes: number; numbered: boolean }[],
  fixedBytes: number,
  separatorBytes: number,
) {
  const renderedRowBytes = (entry: (typeof entries)[number], index: number) => {
    const row = entry.rows[index]!
    return entry.numbered
      ? Buffer.byteLength(`${entry.offset + index}: `, "utf8") + Buffer.byteLength(row, "utf8")
      : Buffer.byteLength(row, "utf8")
  }
  const windows = entries.map((entry) => ({
    rows: entry.rows,
    offset: entry.offset,
    numbered: entry.numbered,
    envelopeBytes: entry.envelopeBytes,
    lines: 0,
    bytes: 0,
    renderedBudget: entry.envelopeBytes,
    byteLimited: false,
    next: 0,
  }))
  const totalEnvelope = entries.reduce((sum, entry) => sum + entry.envelopeBytes, 0)
  const reserved = fixedBytes + separatorBytes + totalEnvelope
  assertBatchBudget(reserved)
  let bytes = MAX_TEXT_FILE_PAGE_BYTES - reserved
  let lines = DEFAULT_TEXT_FILE_LIMIT
  const active = windows.filter((w) => w.rows.length)

  // Every cursor must advance. Split a first line only when even the first
  // lines together exceed the budget. Small entries donate their unused share.
  const first = active
    .map((w) => ({ w, size: renderedRowBytes(w, 0) }))
    .sort((a, b) => a.size - b.size)
  for (const [i, { w, size }] of first.entries()) {
    const share = Math.max(1, Math.floor(bytes / (first.length - i)))
    w.bytes = Math.min(size, share)
    w.lines = 1
    w.byteLimited = w.bytes < size
    bytes = Math.max(0, bytes - w.bytes)
    lines--
  }

  // Give the next whole row to the least-served page across both budgets.
  // Scan at most 16 windows per row and count each UTF-8 row only once.
  while (lines > 0 && bytes > 0) {
    let chosen: (typeof active)[number] | undefined
    let lowest = Infinity
    for (const w of active) {
      if (w.lines === w.rows.length || w.byteLimited) continue
      if (!w.next) w.next = 1 + renderedRowBytes(w, w.lines)
      if (w.next > bytes) {
        w.byteLimited = true
        continue
      }
      const used = Math.max(w.lines / DEFAULT_TEXT_FILE_LIMIT, w.bytes / Math.max(1, MAX_TEXT_FILE_PAGE_BYTES))
      if (used < lowest) {
        chosen = w
        lowest = used
      }
    }
    if (!chosen) break
    chosen.bytes += chosen.next
    bytes -= chosen.next
    chosen.next = 0
    chosen.lines++
    lines--
  }
  for (const w of active) {
    w.renderedBudget = w.envelopeBytes + w.bytes
  }
  return windows
}

export async function readObservedTextPage(input: {
  ctx: Tool.Context
  files: ReturnType<typeof executionFiles>
  filepath: string
  original?: AttachmentStore.Reference
  zipMember?: number
  offset?: number
  column?: number
  limit: number
}): Promise<{ page: TextFilePage; key: string; revision: string; archive?: { symbol?: string } }> {
  const { ctx, files, filepath, original, zipMember, ...window } = input
  const verifier = original && AttachmentStore.createContentVerifier(original)
  const key = FileTime.revisionKey(filepath)
  const hasher = createContentRevisionHasher(key)
  function observe(chunk: Uint8Array) {
    hasher.update(chunk)
    verifier?.update(chunk)
  }
  if (original && isZipArchive(original.mime, original.filename ?? filepath)) {
    const bytes = await files.readBounded(filepath, ZIP_PREVIEW_LIMITS.bytes, "ZIP attachment", ctx.abort)
    observe(bytes)
    verifier!.finish()
    const blob = new Blob([bytes])
    const { entries } = await readZipDirectory(blob, ctx.abort)
    const revision = hasher.digest()
    if (zipMember === undefined) {
      const listing = entries.map(entry => JSON.stringify({
        zipMember: entry.index + 1, path: entry.path, bytes: entry.bytes,
        readableText: zipMemberPreviewMime(entry)?.startsWith("text/") === true && entry.bytes <= ZIP_PREVIEW_LIMITS.memberBytes,
      })).join("\n")
      return { page: readTextFilePageContent(listing, window), key, revision, archive: {} }
    }
    const member = entries[zipMember - 1]
    if (!member) throw new Error(`ZIP member ${zipMember} is outside the ${entries.length}-entry archive`)
    const mime = zipMemberPreviewMime(member)
    if (!mime?.startsWith("text/")) throw new Error(`ZIP member ${zipMember} is not readable text`)
    const content = await readZipMember(blob, member, ctx.abort)
    const page = readTextFilePageContent(new Uint8Array(await content.arrayBuffer()), window, member.path, mime)
    return { page, key, revision, archive: { symbol: `${zipMember} · ${member.path}` } }
  }
  const page = await files.readTextPage(filepath, { ...window, mime: original?.mime, signal: ctx.abort, onBytes: observe })
  verifier?.finish()
  return { page, key, revision: hasher.digest() }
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

export function isMissingPathError(error: unknown): boolean {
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

export const READ_TOOL_DESCRIPTION = DESCRIPTION
export const ReadFileEntry = z.strictObject({
  filePath: z.string().describe("File or dir path"),
  htmlImage: numericInput(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional()
    .describe("Return an embedded image from an HTML attachment by 1-based img element position"),
  zipMember: numericInput(z.number().int().positive().max(ZIP_PREVIEW_LIMITS.entries)).optional()
    .describe("ZIP attachment text member number from its listing (1-based)"),
  imageRegion,
  offset: numericInput(z.number().int().min(1).describe("1-based start line/entry")).optional(),
  column: numericInput(z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe("1-based UTF-16 column")).optional(),
  limit: numericInput(z.number().int().min(1).describe("Max lines/entries")).optional(),
})

export const ReadToolParameters = z.union([
  ReadFileEntry.extend({
    asAttachment: z.boolean().describe("Save as project attachment").optional(),
  }),
  z.strictObject({
    files: z.array(z.union([z.string().min(1), ReadFileEntry])).min(1).max(16).describe("Workspace paths in order"),
  }, {
    error: "Set offset, column, limit, zipMember, htmlImage or imageRegion per entry in files. Only a single filePath accepts asAttachment.",
  }),
], {
  error: "Use filePath for one target or files for a batch of 1–16 targets.",
})

type ReadBatch = {
  references?: AsyncLruCache<string, AttachmentStore.Reference>
}

export function checkAttachmentSelection(
  input: z.infer<typeof ReadFileEntry> & { asAttachment?: boolean },
  original?: AttachmentStore.Reference,
) {
  if (input.htmlImage !== undefined) {
    if (!original || baseMediaType(original.mime) !== "text/html")
      throw new Error("htmlImage requires a stored HTML attachment")
    if (input.zipMember || input.imageRegion || input.asAttachment || input.offset || input.column || input.limit)
      throw new Error("htmlImage requires an image read without other selectors, asAttachment or pagination")
  }
  if (input.zipMember === undefined) return
  if (!original || !isZipArchive(original.mime, original.filename ?? input.filePath)) {
    throw new Error("zipMember requires a stored ZIP attachment")
  }
  if (input.imageRegion || input.asAttachment) throw new Error("zipMember requires a text read without imageRegion or asAttachment")
}

export async function resolveReadTarget(
  ctx: Tool.Context,
  raw: string,
  adapter: ReturnType<typeof executionFiles>,
  batch?: ReadBatch & { location: ReturnType<typeof AttachmentStore.resolveReadLocator> },
) {
  if (raw.includes("\0")) {
    throw new File.InvalidPathError({
      path: raw,
      message: `File path contains a null byte: ${raw}`,
    })
  }
  const location = batch ? batch.location : AttachmentStore.resolveReadLocator(raw, Instance.project.id, Instance.directory)
  if (batch && location && location.projectID !== Instance.project.id) {
    throw new Error(`Batch 'files' read cannot access cross-project attachment ${raw}. Use single 'filePath'.`)
  }
  const filepath = location?.path ?? (path.isAbsolute(raw) ? raw : path.resolve(Instance.directory, raw))
  const owned = await isSessionOwnedToolOutputTarget(ctx, filepath)
  if (batch && !owned) {
    const [directory, worktree, target] = await Promise.all([
      resolveThroughExistingAncestor(Instance.directory),
      resolveThroughExistingAncestor(Instance.worktree),
      resolveThroughExistingAncestor(filepath),
    ])
    if (!Filesystem.contains(directory, target) && !Filesystem.contains(worktree, target)) {
      throw new Error(
        `Batch 'files' read is restricted to paths within the current project workspace (${filepath}). Use single 'filePath' to request an external read through permission authorization.`,
      )
    }
  }
  await assertExternalDirectory(ctx, filepath)
  const files = owned ? nativeToolFiles : adapter
  const stat = await taskFileStatOrMissing(() => files.stat(filepath))
  if (batch && !stat && (location || owned)) {
    throw new File.EntryNotFoundError({ path: filepath, message: `File not found: ${filepath}` })
  }
  if (location && stat && !stat.isFile()) {
    throw new Error(`attachment ${location.projectID}/${location.name} is not a file`)
  }
  const original = stat && location ? await readAttachmentReference(ctx, location, batch) : undefined
  const title = original ? original.filename ?? AttachmentStore.displayFilename(original) : path.relative(Instance.worktree, filepath)
  const attachmentLocator = location?.occurrence?.locator ?? original?.url
  return { filepath, files, stat, original, title, attachmentLocator }
}

export async function readBatchTargets(
  ctx: Tool.Context,
  entries: z.infer<typeof ReadFileEntry>[],
  consume: (input: {
    index: number
    entry: z.infer<typeof ReadFileEntry>
    target: Awaited<ReturnType<typeof resolveReadTarget>>
    context: Tool.Context
  }) => Promise<void>,
) {
  const { context, files: adapter, join } = executionFileBatch(ctx)
  const references = entries.length > 1 ? new AsyncLruCache<string, AttachmentStore.Reference>(entries.length) : undefined
  const locations = AttachmentStore.resolveReadLocators(entries.map(entry => entry.filePath), Instance.project.id, Instance.directory)
  const prepared = entries.map(async ({ filePath }, index) => {
    const resolved = locations[index]!
    if ("error" in resolved) throw resolved.error
    const { location } = resolved
    if (location) return resolveReadTarget(context, filePath, adapter, { references, location })
  })

  async function readPages() {
    for (const [index, entry] of entries.entries()) {
      context.abort.throwIfAborted()
      // Mutable workspace paths are resolved only when their turn arrives.
      const target = await prepared[index]! ?? await resolveReadTarget(context, entry.filePath, adapter, { location: undefined })
      context.abort.throwIfAborted()
      await consume({ index, entry, target, context })
    }
  }
  // Observe every failure immediately, even when the ordered consumer is
  // blocked on an earlier metadata read or publication of identical bytes.
  await join([readPages(), ...prepared])
}

// An explicit locator binds the recorded name even across sessions. A bare
// content address can identify an upload name only when the latest matching
// message is unambiguous.
async function readAttachmentReference(
  ctx: Tool.Context,
  location: NonNullable<ReturnType<typeof AttachmentStore.resolveReadLocator>>,
  batch?: ReadBatch,
) {
  // Each path has already been admitted. Share only its publication metadata,
  // never the name selected by an individual upload or a history locator.
  const load = () => AttachmentStore.readReference(location.projectID, location.name, ctx.abort)
  const stored = await (batch?.references ? batch.references.load(location.path, load) : load())
  if (location.occurrence) {
    return location.occurrence.filename ? { ...stored, filename: location.occurrence.filename } : stored
  }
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
    return { ...stored, filename }
  }
  return stored
}
