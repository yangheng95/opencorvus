import z from "zod"
import { numericInput } from "@/util/fn"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { ReadToolResultFacts } from "@opencorvus-ai/transport-protocol"
import { binaryReadBlock, regionReceipt, savedReceipt } from "../session/read-receipt"
import * as path from "path"
import * as nativeFs from "node:fs/promises"
import { Tool } from "./tool"
import { FileTime } from "../file/time"
import { createContentRevisionHasher } from "../file/content-revision"
import { File } from "../file"
import DESCRIPTION from "./read.txt"
import { Instance } from "../project/instance"
import { assertExternalDirectory, isSessionOwnedToolOutputTarget, resolveThroughExistingAncestor } from "./external-directory"
import type { Message } from "../session/message"
import { Filesystem } from "../util/filesystem"
import { AttachmentStore } from "../storage/attachment-store"
import { requireRuntimePackage } from "../runtime/package-require"
import { MAX_MODEL_IMAGE_INPUT_DIMENSION, modelImageInputTargetDimensions } from "../session/model-image-pixel-summary"
import { IMAGE_REGION_SCALE, isRasterFormat, pixelRgbaHex, rasterSourceKind, regionEndPixel, regionStartPixel } from "../util/image-region"
import { redactInlinePayloads } from "../util/inline-base64"
import { AsyncLruCache } from "../util/lru-cache"
import { MAX_PREPARED_IMAGE_BYTES } from "../util/prepared-image-cache"
import {
  DEFAULT_TEXT_FILE_LIMIT,
  MAX_TEXT_FILE_PAGE_BYTES,
  limitTextFilePage,
  readTextFilePage,
  readTextFilePageContent,
  renderTextFilePage,
  type TextFilePage,
} from "./text-file"
import { executionFiles } from "./execution-files"
import { fileSource } from "./source"
import { WORK_ARTIFACT_PROFILE_IDS, WorkArtifactProfileRegistry } from "../work-artifact/profile-registry"

function renderReadTextBlock(filepath: string, page: TextFilePage): string {
  return [`<path>${filepath}</path>`, "<type>file</type>", "<content>", renderTextFilePage(page), "</content>"].join("\n")
}

type ReadCursor = { offset: number; column?: number }

function nextTextPage(page: TextFilePage): ReadCursor | null {
  if (!page.truncated) return null
  return page.lineContinues ? { offset: page.nextOffset, column: page.nextColumn } : { offset: page.nextOffset }
}

function pagination(nextPages: (ReadCursor | null)[]) {
  return { truncated: nextPages.some(Boolean), nextPages }
}

async function readDirectoryPage(
  files: ReturnType<typeof executionFiles>, filepath: string, offset: number, limit: number,
) {
  const dirents = await files.readdir(filepath, { withFileTypes: true })
  const entries: string[] = []
  const links: Promise<void>[] = []
  for (const entry of dirents) {
    const index = entries.length
    entries.push(entry.isDirectory() ? entry.name + "/" : entry.name)
    if (entry.isSymbolicLink()) {
      links.push(files.stat(path.join(filepath, entry.name)).then(target => {
        if (target.isDirectory()) entries[index] = entry.name + "/"
      }, () => undefined))
    }
  }
  if (links.length) await Promise.all(links)
  entries.sort((a, b) => a.localeCompare(b))
  const total = entries.length
  // A directory cursor always points to the next whole name.
  const start = offset - 1
  let last = start
  let bytes = 0
  while (last < total && last < start + limit) {
    bytes += Buffer.byteLength(entries[last], "utf8") + (last === start ? 0 : 1)
    if (bytes > MAX_TEXT_FILE_PAGE_BYTES) break
    last++
  }
  if (last < total && last === start) throw new Error(`Byte limit ${MAX_TEXT_FILE_PAGE_BYTES} cannot fit directory entry ${offset}`)
  return { filepath, offset, total, sliced: entries.slice(start, last) }
}

type DirectoryPage = Awaited<ReturnType<typeof readDirectoryPage>>

function renderDirectoryPage(page: DirectoryPage, limit = page.sliced.length) {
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

// Allocate only after every bounded page has been observed. A later short
// file, missing path or image must not strand space that earlier code needs.
function batchReadWindows(pages: string[][]) {
  const windows = pages.map(rows => ({ rows, lines: 0, bytes: 0, byteLimited: false, next: 0 }))
  let bytes = MAX_TEXT_FILE_PAGE_BYTES
  let lines = DEFAULT_TEXT_FILE_LIMIT
  const active = windows.filter(w => w.rows.length)

  // Every cursor must advance. Split a first line only when even the first
  // lines together exceed the budget. Small entries donate their unused share.
  const first = active.map(w => ({ w, size: Buffer.byteLength(w.rows[0]!) })).sort((a, b) => a.size - b.size)
  for (const [i, { w, size }] of first.entries()) {
    w.bytes = Math.min(size, Math.floor(bytes / (first.length - i)))
    w.lines = 1
    w.byteLimited = w.bytes < size
    bytes -= w.bytes
    lines--
  }

  // Give the next whole row to the least-served page across both budgets.
  // Scan at most 16 windows per row and count each UTF-8 row only once.
  while (lines > 0) {
    let chosen: typeof active[number] | undefined
    let lowest = Infinity
    for (const w of active) {
      if (w.lines === w.rows.length || w.byteLimited) continue
      if (!w.next) w.next = 1 + Buffer.byteLength(w.rows[w.lines]!)
      if (w.next > bytes) {
        w.byteLimited = true
        continue
      }
      const used = Math.max(w.lines / DEFAULT_TEXT_FILE_LIMIT, w.bytes / MAX_TEXT_FILE_PAGE_BYTES)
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
  return windows
}

async function readObservedTextPage(input: {
  ctx: Tool.Context
  files: ReturnType<typeof executionFiles>
  filepath: string
  streamText: boolean
  original?: AttachmentStore.Reference
  offset?: number
  column?: number
  limit: number
}): Promise<{ page: TextFilePage; key: string; revision: string }> {
  const { ctx, files, filepath, streamText, original, ...window } = input
  const verifier = original && AttachmentStore.createContentVerifier(original)
  const key = FileTime.revisionKey(filepath)
  const hasher = createContentRevisionHasher(key)
  function observe(chunk: Uint8Array) {
    hasher.update(chunk)
    verifier?.update(chunk)
  }
  let page: TextFilePage
  if (streamText) {
    page = await readTextFilePage(filepath, { ...window, mime: original?.mime, signal: ctx.abort, onBytes: observe })
  } else {
    const bytes = await files.readFile(filepath)
    ctx.abort.throwIfAborted()
    observe(bytes)
    page = readTextFilePageContent(bytes, window, filepath, original?.mime)
  }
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
const imageEdge = z.number().int().min(0).max(IMAGE_REGION_SCALE)
const imageZoom = z.number().int().positive().max(MAX_MODEL_IMAGE_INPUT_DIMENSION).optional()
const pixelOrigin = z.number().int().nonnegative()
const pixelSize = z.number().int().positive()
const imageRegion = z.union([
  z.strictObject({ x1: imageEdge, y1: imageEdge, x2: imageEdge, y2: imageEdge, zoom: imageZoom }),
  z.strictObject({ x: pixelOrigin, y: pixelOrigin, width: pixelSize, height: pixelSize, zoom: imageZoom }),
]).describe("Oriented original, top left. Use x1,y1,x2,y2 on 0..1000 axes or x,y,width,height in exact zero-based pixels. A 1x1 crop reports pixelRGBA (#RRGGBBAA) before optional integer zoom.").optional()
const ReadFileEntry = z.strictObject({
  filePath: z.string().describe("File or dir path"),
  imageRegion,
  offset: numericInput(z.number().int().min(1).describe("1-based start line/entry")).optional(),
  column: numericInput(z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe("1-based UTF-16 column")).optional(),
  limit: numericInput(z.number().int().min(1).describe("Max lines/entries")).optional(),
})

const ReadToolParameters = z.union([
  ReadFileEntry.extend({
    asAttachment: z.boolean().describe("Save as project attachment").optional(),
  }),
  z.strictObject({
    files: z.array(z.union([z.string().min(1), ReadFileEntry])).min(1).max(16).describe("Workspace paths in order"),
  }, {
    error: "Set offset, column, limit or imageRegion per entry in files. Only a single filePath accepts asAttachment.",
  }),
], {
  error: "Use filePath for one target or files for a batch of 1–16 targets.",
})

type ReadBatch = {
  signal: AbortSignal
  references?: AsyncLruCache<string, AttachmentStore.Reference>
}

async function resolveReadTarget(
  ctx: Tool.Context,
  raw: string,
  adapter: ReturnType<typeof executionFiles>,
  batch?: ReadBatch & { location: ReturnType<typeof resolveAttachmentPath> },
) {
  const location = batch ? batch.location : resolveAttachmentPath(raw)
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
  const files = owned ? (nativeFs as unknown as ReturnType<typeof executionFiles>) : adapter
  const stat = await taskFileStatOrMissing(() => files.stat(filepath))
  if (batch && !stat && (location || owned)) {
    throw new File.EntryNotFoundError({ path: filepath, message: `File not found: ${filepath}` })
  }
  if (location && stat && !stat.isFile()) {
    throw new Error(`attachment ${location.projectID}/${location.name} is not a file`)
  }
  const original = stat && location ? await readAttachmentReference(ctx, location, batch) : undefined
  const title = original ? original.filename ?? AttachmentStore.displayFilename(original) : path.relative(Instance.worktree, filepath)
  const streamText = owned || Tool.requireExecutionAuthority(ctx).kind !== "task"
  const attachmentLocator = location?.occurrence?.locator ?? original?.url
  return { filepath, files, stat, original, title, streamText, attachmentLocator }
}

async function* batchReadTargets(ctx: Tool.Context, entries: z.infer<typeof ReadFileEntry>[]) {
  ctx.abort.throwIfAborted()
  const adapter = executionFiles(ctx)
  const native = Tool.requireExecutionAuthority(ctx).kind !== "task"
  const stop = new AbortController()
  const batch: ReadBatch = {
    signal: AbortSignal.any([ctx.abort, stop.signal]),
    references: entries.length > 1 ? new AsyncLruCache(entries.length) : undefined,
  }
  // Overlap only immutable attachment metadata within the bounded batch.
  // Mutable workspace stats and Task file workers stay on demand.
  const uploads = new Map<string, NonNullable<ReturnType<typeof resolveAttachmentPath>>>()
  const prepared = entries.map(async ({ filePath }) => {
    try {
      // Several windows can refer to one occurrence. Equal bytes can belong to different uploads.
      const location = uploads.get(filePath) ?? resolveAttachmentPath(filePath)
      if (location?.occurrence) uploads.set(filePath, location)
      if (!location || !native) return { location }
      return { target: await resolveReadTarget(ctx, filePath, adapter, { ...batch, location }) }
    } catch (error) {
      return { error }
    }
  })
  try {
    for (const [idx, entry] of entries.entries()) {
      const result = await prepared[idx]!
      ctx.abort.throwIfAborted()
      if ("error" in result) throw result.error
      const target = result.target ?? await resolveReadTarget(ctx, entry.filePath, adapter, { ...batch, location: result.location })
      yield { idx, entry, target }
    }
  } finally {
    // A failed page must release later lock waiters before the tool settles.
    stop.abort()
    await Promise.all(prepared)
  }
}

// An explicit locator binds the recorded name even across sessions. A bare
// content address can identify an upload name only when the latest matching
// message is unambiguous.
async function readAttachmentReference(
  ctx: Tool.Context,
  location: NonNullable<ReturnType<typeof resolveAttachmentPath>>,
  batch?: ReadBatch,
) {
  // Each path has already been admitted. Share only its publication metadata,
  // never the name selected by an individual upload or a history locator.
  const load = () => AttachmentStore.readReference(location.projectID, location.name, batch?.signal ?? ctx.abort)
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
  if ("x1" in region && (region.x2 <= region.x1 || region.y2 <= region.y1))
    throw new Error("imageRegion requires x1 < x2 and y1 < y2 on the oriented image.")
}

type RegionInfo = { width: number; height: number; hasAlpha: boolean; density?: number; plain: boolean }

async function openRegionImage(bytes: Buffer, known?: RegionInfo) {
  const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
  try {
    const image = sharp(bytes, { failOn: "error", pages: 1 })
    if (known) return { sharp, image, info: known }
    const meta = await image.metadata()
    if (isRasterFormat(meta.format)) {
      const info = {
        ...meta.autoOrient, hasAlpha: meta.hasAlpha, density: meta.density,
        plain: !meta.density && meta.space === "srgb" && meta.depth === "uchar" && !meta.hasProfile,
      }
      return { sharp, image, info }
    }
  } catch (cause) {
    throw new Error("imageRegion requires a raster image file.", { cause })
  }
  throw new Error("imageRegion requires a raster image file.")
}

function regionFilename(source: AttachmentStore.Reference, box: { left: number; top: number; width: number; height: number }) {
  const stem = path.parse(source.filename ?? AttachmentStore.displayFilename(source)).name
  return `${stem}.region-${box.left}-${box.top}-${box.width}x${box.height}.png`
}

function planRegion(region: ImageRegion, info: RegionInfo) {
  const { width: sourceWidth, height: sourceHeight } = info
  const left = "x" in region ? region.x : regionStartPixel(sourceWidth, region.x1)
  const top = "y" in region ? region.y : regionStartPixel(sourceHeight, region.y1)
  const width = "width" in region ? region.width : regionEndPixel(sourceWidth, region.x2) - left
  const height = "height" in region ? region.height : regionEndPixel(sourceHeight, region.y2) - top
  if (width > sourceWidth - left || height > sourceHeight - top) {
    return { error: `imageRegion pixel rectangle (${left},${top}) ${width}x${height} exceeds the ${sourceWidth}x${sourceHeight} oriented image.` }
  }
  const zoom = region.zoom ?? 1
  const target = modelImageInputTargetDimensions({ width: width * zoom, height: height * zoom })
  const resize = target.width !== width || target.height !== height
  const enlarge = resize && target.width >= width && target.height >= height
  const singlePixel = width === 1 && height === 1
  // Zoom and point samples use oriented sRGB. Other native crops share a
  // window only when that preserves their color and density information.
  const reusable = enlarge || singlePixel || (!resize && info.plain)
  const key = JSON.stringify([left, top, width, height, target.width, target.height])
  return { pixels: { sourceWidth, sourceHeight, left, top, width, height }, target, resize, enlarge, singlePixel, reusable, key }
}

type RegionPlan = Extract<ReturnType<typeof planRegion>, { key: string }>

// Multiply before dividing so exact boundaries stay aligned when the model
// budget caps zoom. Copy straight RGBA to avoid premultiplying translucent colors.
function magnifyRgba(data: Buffer, width: number, height: number, target: { width: number; height: number }) {
  const source = new Uint32Array(data.buffer, data.byteOffset, width * height)
  const output = new Uint32Array(target.width * target.height)
  const columns = Uint32Array.from({ length: target.width }, (_, x) => Math.floor(x * width / target.width))
  let previous = -1
  for (let y = 0; y < target.height; y++) {
    const row = Math.floor(y * height / target.height) * width
    const start = y * target.width
    if (row === previous) {
      output.copyWithin(start, start - target.width, start)
    } else {
      for (let x = 0; x < target.width; x++) output[start + x] = source[row + columns[x]!]!
    }
    previous = row
  }
  return Buffer.from(output.buffer)
}

type RegionGroup = {
  info: RegionInfo
  views: Map<string, PublishedRegion>
  decoded?: { left: number; top: number; width: number; height: number; data: Buffer; channels: 1 | 2 | 3 | 4 }
}

// Charge before decoding a shared window. Concurrent batches share only the
// byte ceiling, never any file data. Reads do not wait for other batches.
let activeRegionBytes = 0
class RegionBatch {
  readonly groups = new Map<string, RegionGroup>()
  private bytes = 0

  reserve({ width, height }: { width: number; height: number }) {
    const size = width * height * 4
    if (size > MAX_PREPARED_IMAGE_BYTES - activeRegionBytes) return false
    activeRegionBytes += size
    this.bytes += size
    return true
  }

  [Symbol.dispose]() {
    this.groups.clear()
    activeRegionBytes -= this.bytes
    this.bytes = 0
  }
}

function sharedWindow(plan: RegionPlan, group: RegionGroup, later: ImageRegion[]) {
  let { left, top, width, height } = plan.pixels
  let right = left + width, bottom = top + height
  let more = false
  for (const region of later) {
    // A later read may see different bytes or dimensions. It validates its
    // own window when it runs, never against this speculative extent.
    const next = planRegion(region, group.info)
    if (!next.reusable || next.key === plan.key || group.views.has(next.key)) continue
    left = Math.min(left, next.pixels.left)
    top = Math.min(top, next.pixels.top)
    right = Math.max(right, next.pixels.left + next.pixels.width)
    bottom = Math.max(bottom, next.pixels.top + next.pixels.height)
    more = true
  }
  if (more) return { left, top, width: right - left, height: bottom - top }
}

async function renderImageRegion(
  ctx: Tool.Context,
  input: Awaited<ReturnType<typeof openRegionImage>>,
  plan: RegionPlan,
  reuse?: { batch: RegionBatch; group: RegionGroup; later: ImageRegion[] },
) {
  ctx.abort.throwIfAborted()
  const { pixels, target, resize, enlarge, singlePixel } = plan
  const { left, top, width, height } = pixels
  if (reuse && !reuse.group.decoded) {
    const bounds = sharedWindow(plan, reuse.group, reuse.later)
    if (bounds && reuse.batch.reserve(bounds)) {
      const { data, info } = await input.image.autoOrient().extract(bounds).toColourspace("srgb")
        .raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true })
      ctx.abort.throwIfAborted()
      reuse.group.decoded = { ...bounds, data, channels: info.channels }
    }
  }
  const saved = reuse?.group.decoded
  const x = left - (saved?.left ?? 0), y = top - (saved?.top ?? 0)
  let view = saved && x >= 0 && y >= 0 && x + width <= saved.width && y + height <= saved.height
    ? input.sharp(saved.data, { raw: { width: saved.width, height: saved.height, channels: saved.channels } })
      .extract({ left: x, top: y, width, height })
    : input.image.autoOrient().extract({ left, top, width, height })
  let pixelRGBA: string | undefined
  if (enlarge || singlePixel) {
    const data = await view.toColourspace("srgb").ensureAlpha().raw({ depth: "uchar" }).toBuffer()
    ctx.abort.throwIfAborted()
    if (singlePixel) pixelRGBA = pixelRgbaHex(data, 0)
    view = input.sharp(enlarge ? magnifyRgba(data, width, height, target) : data, {
      raw: { width: target.width, height: target.height, channels: 4 },
    })
    if (!input.info.hasAlpha) view.removeAlpha()
    const { density } = input.info
    if (density !== undefined && density >= 1 && density <= 100_000) view.withDensity(density)
  } else if (resize) {
    view.resize(target.width, target.height, { fit: "fill", kernel: "lanczos3" })
  }
  const { data, info } = await view.png().toBuffer({ resolveWithObject: true })
  ctx.abort.throwIfAborted()
  return { data, box: { ...pixels, outputWidth: info.width, outputHeight: info.height, ...(pixelRGBA && { pixelRGBA }) } }
}

type PublishedRegion = {
  box: Awaited<ReturnType<typeof renderImageRegion>>["box"]
  detail: AttachmentStore.Reference
}

async function readImageRegion(
  ctx: Tool.Context,
  snapshot: () => Promise<AttachmentStore.Reference>,
  bytes: Buffer,
  region: ImageRegion,
  batch?: { regions: RegionBatch; sha: string; later: ImageRegion[] },
) {
  // Retain pixels only after a second distinct view of verified content.
  const group = batch?.regions.groups.get(batch.sha)
  const input = group ?? await openRegionImage(bytes)
  const plan = planRegion(region, input.info)
  if (!plan.pixels) throw new Error(plan.error)
  const { key } = plan
  const cached = group?.views.get(key)
  const view = cached ?? await renderImageRegion(
    ctx, "image" in input ? input : await openRegionImage(bytes, input.info), plan,
    plan.reusable && group && batch ? { batch: batch.regions, group, later: batch.later } : undefined,
  )
  const source = await snapshot()
  const { box } = view
  const filename = regionFilename(source, box)
  const detail = "detail" in view
    ? { ...view.detail, filename }
    : await AttachmentStore.write(Tool.requireExecutionAuthority(ctx).projectID, view.data, "image/png", filename, ctx.abort)
  ctx.abort.throwIfAborted()
  if (batch && !cached) {
    const views = group?.views ?? new Map<string, PublishedRegion>()
    views.set(key, { box, detail })
    if (!group) batch.regions.groups.set(batch.sha, { info: input.info, views })
  }
  return {
    ...regionReceipt(box, source.url),
    source,
    facts: { source, imageRegion: { ...box, detail } },
    attachment: { type: "file" as const, mime: detail.mime, filename: detail.filename, url: detail.url },
  }
}

async function readSnapshot(ctx: Tool.Context, input: {
  files: ReturnType<typeof executionFiles>
  filepath: string
  size: number
  original?: AttachmentStore.Reference
  regions?: RegionBatch
  laterRegions?: ImageRegion[]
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
  const raster = rasterSourceKind(mediaType)
  const isImage = raster === "image"
  if (input.imageRegion && !raster) throw new Error("imageRegion requires a raster image file.")
  if (!input.imageRegion && !office && !asAttachment && !isImage && mediaType !== "application/pdf") return
  if (input.column !== undefined) throw new Error("Column is only available for text files")
  const inputLimit = office?.limits.inputBytes
  const sizeError = () => new Error(`Office source exceeds ${inputLimit} bytes: ${filepath}`)
  if (inputLimit !== undefined && input.size > inputLimit) throw sizeError()
  ctx.abort.throwIfAborted()
  const bytes = await files.readFile(filepath)
  if (inputLimit !== undefined && bytes.byteLength > inputLimit) throw sizeError()
  ctx.abort.throwIfAborted()
  const projectID = Tool.requireExecutionAuthority(ctx).projectID
  const content = await AttachmentStore.prepareContent(bytes, original, ctx.abort)
  const filename = original ? original.filename ?? AttachmentStore.displayFilename(original) : path.basename(filepath)
  const snapshot = async () => original && AttachmentStore.nameFromUrl(original.url)?.projectID === projectID
    ? { ...original, filename }
    : AttachmentStore.write(projectID, content, mime, filename, ctx.abort)
  if (input.imageRegion) {
    const batch = input.regions
      ? { regions: input.regions, later: input.laterRegions ?? [], sha: content.sha }
      : undefined
    return readImageRegion(ctx, snapshot, bytes, input.imageRegion, batch)
  }
  const source = await snapshot()
  if (!office && !asAttachment) {
    const preview = `${isImage ? "Image" : "PDF"} read successfully`
    return {
      preview,
      output: preview,
      source,
      facts: { source },
      attachment: { type: "file" as const, mime, filename: source.filename, url: source.url },
    }
  }
  return { ...savedReceipt(source, office?.id, asAttachment), attachment: undefined }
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
    if ("files" in params) {
      const entries = params.files.map((entry): z.infer<typeof ReadFileEntry> =>
        typeof entry === "string" ? { filePath: entry } : entry,
      )
      entries.forEach(checkImageRegion)
      const items: (
        | { kind: "fixed"; block: string; preview: string; source?: ReturnType<typeof fileSource> }
        | { kind: "directory"; title: string; page: DirectoryPage }
        | { kind: "text"; title: string; filepath: string; attachment: boolean; page: TextFilePage }
      )[] = []
      const observations: { key: string; revision: string }[] = []
      const missing: { index: number; path: string }[] = []
      using regions = entries.filter(entry => entry.imageRegion).length > 1 ? new RegionBatch() : undefined
      const snapshots: Array<{ index: number; attachmentIndex?: number; source: AttachmentStore.Reference; profile?: string }> = []
      const attachments: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[] = []
      let firstTitle = ""

      for await (const { idx, entry, target } of batchReadTargets(ctx, entries)) {
        const { filepath, files: entryFiles, stat, original, title: entryTitle, streamText, attachmentLocator } = target
        if (!stat) {
          missing.push({ index: idx, path: filepath })
          const block = `<path>${filepath}</path>\n<type>missing</type>\nRead item ${idx + 1}: File not found.`
          items.push({ kind: "fixed", block, preview: `${path.relative(Instance.worktree, filepath)} (not found)` })
          continue
        }

        const limit = Math.min(entry.limit ?? DEFAULT_TEXT_FILE_LIMIT, DEFAULT_TEXT_FILE_LIMIT)
        if (idx === 0) firstTitle = entryTitle

        if (stat.isDirectory()) {
          if (entry.imageRegion) throw new Error("imageRegion requires a raster image file.")
          if (entry.column !== undefined) throw new Error(`Column is only available for text files: ${filepath}`)
          const page = await readDirectoryPage(entryFiles, filepath, entry.offset ?? 1, limit)
          items.push({ kind: "directory", title: entryTitle, page })
          continue
        }

        const snapshot = await readSnapshot(ctx, {
          files: entryFiles, filepath, size: stat.size, original, regions, column: entry.column, imageRegion: entry.imageRegion,
          // A path is a reuse hint only. The next entry reads and verifies its own bytes.
          laterRegions: regions && entry.imageRegion && entries.slice(idx + 1).flatMap(next =>
            next.imageRegion && next.filePath === entry.filePath ? [next.imageRegion] : []),
        })
        if (snapshot) {
          // Text, directory and Office entries do not consume a media slot.
          const attachmentIndex = snapshot.attachment ? attachments.push(snapshot.attachment) - 1 : undefined
          snapshots.push({
            index: idx,
            ...(attachmentIndex !== undefined ? { attachmentIndex } : {}),
            ...snapshot.facts,
          })
          // The storage path cannot distinguish two uploads of identical bytes.
          items.push({
            kind: "fixed",
            block: binaryReadBlock(attachmentLocator ?? filepath, idx, attachmentIndex, snapshot.output),
            preview: `${entryTitle} (${snapshot.source.mime})`,
            source: fileSource({
              path: filepath, title: entryTitle, provider: "opencorvus-read",
              ...(original ? { origin: "attachment" as const } : {}),
            }),
          })
          continue
        }
        const { page, key, revision } = await readObservedTextPage({
          ctx,
          files: entryFiles,
          filepath,
          offset: entry.offset,
          column: entry.column,
          limit,
          original,
          streamText,
        })
        items.push({ kind: "text", title: entryTitle, filepath, attachment: !!original, page })
        observations.push({ key, revision })
      }

      ctx.abort.throwIfAborted()
      const available = entries.length - missing.length
      if (!available) {
        throw new File.EntryNotFoundError({
          path: missing[0]!.path,
          message: missing.map((item) => `File not found: ${item.path}`).join("\n"),
        })
      }
      const sections: string[] = []
      const previewParts: string[] = []
      const sources: ReturnType<typeof fileSource>[] = []
      let totalReadLines = 0
      let totalSourceLines = 0
      // A cursor belongs to the delivered window, including repeated paths.
      // Keep fixed entries in place so indices match script textPages.
      const nextPages = Array<ReadCursor | null>(items.length).fill(null)
      const windows = batchReadWindows(items.map(item =>
        item.kind === "directory" ? item.page.sliced : item.kind === "text" ? item.page.raw : [],
      ))
      for (const [idx, item] of items.entries()) {
        if (item.kind === "fixed") {
          sections.push(item.block)
          previewParts.push(item.preview)
          if (item.source) sources.push(item.source)
          continue
        }
        const window = windows[idx]!
        if (item.kind === "directory") {
          if (window.lines === 1 && Buffer.byteLength(item.page.sliced[0]!) > window.bytes) {
            throw new Error(`Byte limit ${window.bytes} cannot fit directory entry ${item.page.offset}`)
          }
          const page = renderDirectoryPage(item.page, window.lines)
          nextPages[idx] = page.nextPage
          totalReadLines += page.sliced.length
          totalSourceLines += page.total
          sections.push(page.output)
          previewParts.push(`${item.title}/ (${page.sliced.length}/${page.total})`)
          continue
        }
        const page = limitTextFilePage(item.page, window)
        nextPages[idx] = nextTextPage(page)
        totalReadLines += page.lines
        totalSourceLines += page.totalLines
        sections.push(renderReadTextBlock(item.filepath, page))
        const range = page.lineContinues || page.column > 1
          ? `L${page.offset}:${page.column}–L${page.lastReadLine}:${page.lastReadColumn}`
          : `${page.lines}/${page.totalLines} lines`
        previewParts.push(`${item.title} (${range})`)
        sources.push(fileSource({
          path: item.filepath, title: item.title, provider: "opencorvus-read",
          ...(item.attachment ? { origin: "attachment" as const } : {}),
          ...(citedReadRange(page) ?? {}),
          snippet: redactInlinePayloads(page.raw.slice(0, 5).join("\n")),
        }))
      }
      const title = missing.length ? `${available}/${entries.length} read, ${missing.length} not found`
        : entries.length === 1 ? firstTitle : `${entries.length} files (${firstTitle}, ...)`
      const preview = previewParts.slice(0, 10).join("\n")
      const facts = ReadToolResultFacts.parse(snapshots.length === available
        ? { readType: "binary", lines: 0, totalLines: 0 }
        : { readType: "text", offset: 1, lines: totalReadLines, totalLines: totalSourceLines })
      return {
        title,
        output: redactInlinePayloads(sections.join("\n\n")),
        observedFiles: sources.map((source) => source.path),
        observedRevisions: observations,
        metadata: {
          preview,
          ...pagination(nextPages),
          batchCount: entries.length,
          ...(missing.length ? { missingIndexes: missing.map((item) => item.index) } : {}),
          ...(snapshots.length ? { snapshots } : {}),
          ...facts,
        },
        ...(attachments.length ? { attachments } : {}),
        ...(sources.length > 0 ? { sources } : {}),
      }
    }

    checkImageRegion(params)
    const { filepath, files, stat, original, title, streamText } =
      await resolveReadTarget(ctx, params.filePath, executionFiles(ctx))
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
      const { output, sliced, total, nextPage } = renderDirectoryPage(
        await readDirectoryPage(files, filepath, offset, params.limit ?? DEFAULT_TEXT_FILE_LIMIT),
      )

      return {
        title,
        output,
        observedFiles: [],
        metadata: {
          preview: sliced.slice(0, 20).join("\n"),
          ...pagination([nextPage]),
          ...ReadToolResultFacts.parse({ readType: "directory", offset, lines: sliced.length, totalLines: total }),
        },
      }
    }

    const source = {
      path: filepath,
      title,
      provider: "opencorvus-read",
      ...(original ? { origin: "attachment" as const } : {}),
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
          ...pagination([null]),
          ...snapshot.facts,
          ...ReadToolResultFacts.parse({ readType: "binary", lines: 0, totalLines: 0 }),
        },
        ...(snapshot.attachment ? { attachments: [snapshot.attachment] } : {}),
        sources: [fileSource(source)],
      }
    }
    const { page, key, revision } = await readObservedTextPage({
      ctx,
      files,
      filepath,
      offset: params.offset,
      column: params.column,
      limit: params.limit ?? DEFAULT_TEXT_FILE_LIMIT,
      original,
      streamText,
    })
    const preview = redactInlinePayloads(page.raw.slice(0, 20).join("\n"))

    return {
      title,
      output: redactInlinePayloads(renderReadTextBlock(filepath, page)),
      observedFiles: [filepath],
      observedRevisions: [{ key, revision }],
      metadata: {
        preview,
        ...pagination([nextTextPage(page)]),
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
 *   - An exact project history attachmentRefs locator, resolved from its Part.
 *   - `/attachment/<projectID>/<sha>.<ext>`  — canonical URL emitted by
 *     AttachmentStore.write (served by AttachmentRoutes).
 *   - `attachment://<sha>.<ext>` or `attachment:<sha>.<ext>` — shorthand that
 *     resolves inside the current project, useful when agents synthesize URLs
 *     from references without carrying the project ID.
 *   - The current Project store's exact absolute or project-relative blob path.
 *
 * Returns undefined when the input is a plain file path.
 */
function resolveAttachmentPath(raw: string): ReturnType<typeof AttachmentStore.resolveReadLocator> {
  if (!raw) return undefined
  const located = AttachmentStore.resolveReadLocator(raw, Instance.project.id)
  if (located) return located
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(Instance.directory, raw)
  const stored = AttachmentStore.nameFromAbsolutePath(Instance.project.id, absolute)
  if (!stored) return undefined
  const canonical = AttachmentStore.resolveAbsolute(stored.projectID, stored.name)
  return canonical ? { path: canonical, ...stored } : undefined
}
