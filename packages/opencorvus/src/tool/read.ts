import {
  type ImageRegion, checkImageRegion, openRegionImage, planRegion, RegionBatch, renderImageRegion,
} from "./read-image-region"
import z from "zod"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { ReadToolResultFacts } from "@opencorvus-ai/transport-protocol"
import { binaryReadBlock, regionReceipt, savedReceipt } from "../session/read-receipt"
import * as path from "path"
import { Tool } from "./tool"
import { File } from "../file"
import { Instance } from "../project/instance"
import type { Message } from "../session/message"
import { Filesystem } from "../util/filesystem"
import { AttachmentStore } from "../storage/attachment-store"
import { rasterSourceKind } from "../util/image-region"
import { redactInlinePayloads } from "../util/inline-base64"
import {
  DEFAULT_TEXT_FILE_LIMIT, MAX_TEXT_FILE_PAGE_BYTES, fitTextFilePageToRenderedBytes, limitTextFilePage,
  type TextFilePage,
} from "./text-file"
import { executionFiles } from "./execution-files"
import { fileSource } from "./source"
import { WORK_ARTIFACT_PROFILE_IDS, WorkArtifactProfileRegistry } from "../work-artifact/profile-registry"
import {
  renderReadTextBlock, type ReadCursor, nextTextPage, pagination, readDirectoryPage, type DirectoryPage,
  renderDirectoryPage, assertBatchBudget, batchReadWindows, readObservedTextPage, citedReadRange, isMissingPathError,
  READ_TOOL_DESCRIPTION, ReadFileEntry, ReadToolParameters, resolveReadTarget, readBatchTargets, checkAttachmentSelection,
} from "./read-targets"
export { readDirectoryPage, citedReadRange, taskFileStatOrMissing } from "./read-targets"

function regionFilename(source: AttachmentStore.Reference, box: { left: number; top: number; width: number; height: number }) {
  const stem = path.parse(source.filename ?? AttachmentStore.displayFilename(source)).name
  return `${stem}.region-${box.left}-${box.top}-${box.width}x${box.height}.png`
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
  batch?: { regions: RegionBatch<PublishedRegion>; sha: string; later: ImageRegion[] },
) {
  // Retain pixels only after a second distinct view of verified content.
  const group = batch?.regions.groups.get(batch.sha)
  const input = group ?? await openRegionImage(bytes)
  const plan = planRegion(region, input.info)
  if (!plan.pixels) throw new Error(plan.error)
  const { key } = plan
  const cached = group?.views.get(key)
  const view = cached ?? await renderImageRegion(
    ctx.abort, "image" in input ? input : await openRegionImage(bytes, input.info), plan,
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
  regions?: RegionBatch<PublishedRegion>
  laterRegions?: ImageRegion[]
  imageRegion?: ImageRegion
  htmlImage?: number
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
  if (input.htmlImage && mediaType !== "text/html") throw new Error("htmlImage requires an HTML file or attachment")
  if (input.imageRegion && !raster) throw new Error("imageRegion requires a raster image file.")
  if (!input.imageRegion && !input.htmlImage && !office && !asAttachment && !isImage && mediaType !== "application/pdf") return
  if (input.column !== undefined) throw new Error("Column is only available for text files")
  const inputLimit = office?.limits.inputBytes
  const sizeError = () => new Error(`Office source exceeds ${inputLimit} bytes: ${filepath}`)
  if (inputLimit !== undefined && input.size > inputLimit) throw sizeError()
  ctx.abort.throwIfAborted()
  const maxBytes = Math.min(inputLimit ?? Infinity, AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES)
  const label = `Local attachment ${filepath}`
  if (input.size > maxBytes) throw new RangeError(`${label} exceeds ${maxBytes} bytes`)
  const bytes = await files.readBounded(filepath, maxBytes, label, ctx.abort)
  ctx.abort.throwIfAborted()
  const projectID = Tool.requireExecutionAuthority(ctx).projectID
  const content = await AttachmentStore.prepareContent(bytes, original, ctx.abort)
  const filename = original ? original.filename ?? AttachmentStore.displayFilename(original) : path.basename(filepath)
  const snapshot = async () => original && AttachmentStore.nameFromUrl(original.url)?.projectID === projectID
    ? { ...original, filename }
    : AttachmentStore.write(projectID, content, mime, filename, ctx.abort)
  if (input.htmlImage) {
    const { embeddedHtmlImage } = await import("./read-html-image")
    const image = await embeddedHtmlImage(bytes, mime, input.htmlImage, ctx.abort)
    const name = `${path.parse(filename).name}.image-${input.htmlImage}.${image.ext}`
    const detail = await AttachmentStore.write(projectID, image.bytes, image.mime, name, ctx.abort)
    // Keep the original locator bound to the document. The extracted image
    // has its own result attachment and can be read independently.
    const source = await snapshot()
    const preview = `HTML image ${input.htmlImage} read successfully`
    return {
      preview, output: preview, source, facts: { source },
      attachment: { type: "file" as const, mime: image.mime, filename: name, url: detail.url },
    }
  }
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
        | { kind: "text"; title: string; filepath: string; attachment: boolean; page: TextFilePage; archive?: { symbol?: string } }
      )[] = []
      const observations: { key: string; revision: string }[] = []
      const missing: { index: number; path: string }[] = []
      using regions = entries.filter(entry => entry.imageRegion).length > 1 ? new RegionBatch<PublishedRegion>() : undefined
      const snapshots: Array<{ index: number; attachmentIndex?: number; source: AttachmentStore.Reference; profile?: string }> = []
      const attachments: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[] = []
      let firstTitle = ""

      await readBatchTargets(ctx, entries, async ({ index: idx, entry, target, context }) => {
        const { filepath, files: entryFiles, stat, original, title: entryTitle, attachmentLocator } = target
        if (!stat) {
          missing.push({ index: idx, path: filepath })
          const block = `<path>${filepath}</path>\n<type>missing</type>\nRead item ${idx + 1}: File not found.`
          items.push({ kind: "fixed", block, preview: `${path.relative(Instance.worktree, filepath)} (not found)` })
          return
        }

        const limit = Math.min(entry.limit ?? DEFAULT_TEXT_FILE_LIMIT, DEFAULT_TEXT_FILE_LIMIT)
        checkAttachmentSelection(entry, original, stat.isFile())
        if (idx === 0) firstTitle = entryTitle

        if (stat.isDirectory()) {
          if (entry.imageRegion) throw new Error("imageRegion requires a raster image file.")
          if (entry.column !== undefined) throw new Error(`Column is only available for text files: ${filepath}`)
          const page = await readDirectoryPage(entryFiles, filepath, entry.offset ?? 1, limit, context.abort)
          items.push({ kind: "directory", title: entryTitle, page })
          return
        }

        const snapshot = await readSnapshot(context, {
          files: entryFiles, filepath, size: stat.size, original, regions, column: entry.column,
          imageRegion: entry.imageRegion, htmlImage: entry.htmlImage,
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
          return
        }
        const { page, key, revision, archive } = await readObservedTextPage({
          ctx: context,
          files: entryFiles,
          filepath,
          zipMember: entry.zipMember,
          offset: entry.offset,
          column: entry.column,
          limit,
          original,
        })
        items.push({ kind: "text", title: entryTitle, filepath, attachment: !!original, page, archive })
        observations.push({ key, revision })
      })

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
      const fixedBytes = items.reduce(
        (sum, item) => sum + (item.kind === "fixed" ? Buffer.byteLength(item.block, "utf8") : 0),
        0,
      )
      const separatorBytes = Math.max(0, items.length - 1) * 2
      const windowSpecs = items.map((item) => {
        if (item.kind === "directory") {
          const emptyOut = renderDirectoryPage(item.page, 0).output
          return {
            rows: item.page.sliced,
            offset: item.page.offset,
            envelopeBytes: Buffer.byteLength(emptyOut, "utf8") + (item.page.sliced.length ? 48 : 0),
            numbered: false,
          }
        }
        if (item.kind === "text") {
          const envelope = Buffer.byteLength(
            [`<path>${item.filepath}</path>`, "<type>file</type>", "<content>", "", "</content>"].join("\n"),
            "utf8",
          )
          // Reserve space for the continuation footer notice.
          return {
            rows: item.page.raw,
            offset: item.page.offset,
            envelopeBytes: item.page.raw.length
              ? envelope + 120
              : Buffer.byteLength(renderReadTextBlock(item.filepath, item.page), "utf8"),
            numbered: true,
          }
        }
        return { rows: [], offset: 1, envelopeBytes: 0, numbered: false }
      })
      const windows = batchReadWindows(windowSpecs, fixedBytes, separatorBytes)
      const fittedTextPages = new Map<number, TextFilePage>()
      for (const [idx, item] of items.entries()) {
        if (item.kind === "fixed") {
          sections.push(item.block)
          previewParts.push(item.preview)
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
        const rawLimited = limitTextFilePage(item.page, window)
        const page = fitTextFilePageToRenderedBytes(
          rawLimited,
          (candidate) => renderReadTextBlock(item.filepath, candidate),
          Math.max(1, window.renderedBudget),
          window.renderedBudget,
        )
        fittedTextPages.set(idx, page)
        sections.push(renderReadTextBlock(item.filepath, page))
      }
      // Reconcile any remaining byte overshoot across the combined batch output.
      let totalBatchBytes = Buffer.byteLength(sections.join("\n\n"), "utf8")
      if (totalBatchBytes > MAX_TEXT_FILE_PAGE_BYTES && fittedTextPages.size > 0) {
        const orderedText = [...fittedTextPages.entries()].sort(
          (a, b) => Buffer.byteLength(sections[b[0]]!, "utf8") - Buffer.byteLength(sections[a[0]]!, "utf8"),
        )
        for (const [idx, currentPage] of orderedText) {
          if (totalBatchBytes <= MAX_TEXT_FILE_PAGE_BYTES) break
          const item = items[idx]!
          if (item.kind !== "text") continue
          const currentBytes = Buffer.byteLength(sections[idx]!, "utf8")
          const excess = totalBatchBytes - MAX_TEXT_FILE_PAGE_BYTES
          const targetBytes = Math.max(1, currentBytes - excess)
          const shrunk = fitTextFilePageToRenderedBytes(
            currentPage,
            (candidate) => renderReadTextBlock(item.filepath, candidate),
            targetBytes,
            targetBytes,
          )
          const nextBlock = renderReadTextBlock(item.filepath, shrunk)
          totalBatchBytes += Buffer.byteLength(nextBlock, "utf8") - currentBytes
          sections[idx] = nextBlock
          fittedTextPages.set(idx, shrunk)
        }
      }
      const output = redactInlinePayloads(sections.join("\n\n"))
      assertBatchBudget(Buffer.byteLength(output, "utf8"))
      // Publish citations in input order after all text windows are final.
      for (const [idx, item] of items.entries()) {
        if (item.kind === "fixed" && item.source) sources.push(item.source)
        if (item.kind !== "text") continue
        const page = fittedTextPages.get(idx)!
        nextPages[idx] = nextTextPage(page)
        totalReadLines += page.lines
        totalSourceLines += page.totalLines
        const range = page.lineContinues || page.column > 1
          ? `L${page.offset}:${page.column}–L${page.lastReadLine}:${page.lastReadColumn}`
          : `${page.lines}/${page.totalLines} lines`
        previewParts.push(`${item.title} (${range})`)
        sources.push(fileSource({
          path: item.filepath, title: item.title, provider: "opencorvus-read",
          ...(item.attachment ? { origin: "attachment" as const } : {}),
          ...(item.archive ?? citedReadRange(page)),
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
        output,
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
    const { filepath, files, stat, original, title } =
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

    checkAttachmentSelection(params, original, stat.isFile())
    if (params.asAttachment && !stat.isFile()) {
      throw new Error(`Attachment snapshots require a regular file: ${filepath}`)
    }

    if (stat.isDirectory()) {
      if (params.imageRegion) throw new Error("imageRegion requires a raster image file.")
      if (params.column !== undefined) throw new Error("Column is only available for text files")
      const offset = params.offset ?? 1
      const { output, sliced, total, nextPage } = renderDirectoryPage(
        await readDirectoryPage(files, filepath, offset, params.limit ?? DEFAULT_TEXT_FILE_LIMIT, ctx.abort),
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
      files, filepath, size: stat.size, original, column: params.column, asAttachment: params.asAttachment,
      imageRegion: params.imageRegion, htmlImage: params.htmlImage,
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
    const { page: observedPage, key, revision, archive } = await readObservedTextPage({
      ctx,
      files,
      filepath,
      zipMember: params.zipMember,
      offset: params.offset,
      column: params.column,
      limit: params.limit ?? DEFAULT_TEXT_FILE_LIMIT,
      original,
    })
    const page = fitTextFilePageToRenderedBytes(
      observedPage,
      (candidate) => renderReadTextBlock(filepath, candidate),
      MAX_TEXT_FILE_PAGE_BYTES,
      MAX_TEXT_FILE_PAGE_BYTES,
    )
    const preview = redactInlinePayloads(page.raw.slice(0, 20).join("\n"))

    return {
      title: archive?.symbol ? `${archive.symbol} · ${title}` : title,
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
          ...(archive ?? citedReadRange(page)),
          snippet: preview,
        }),
      ],
    }
  },
})
