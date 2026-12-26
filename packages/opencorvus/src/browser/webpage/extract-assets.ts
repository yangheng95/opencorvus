import { createBrowserNetworkPolicy } from "../network-policy"
import { readImageStream } from "./image-stream"
import { dirname, resolve } from "node:path"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { runTaskBrowserNodeSidecar } from "@/browser/runtime/node-executor"
import { ExtractedPageSchema, type ExtractedPage, type ExtractedElement } from "@/browser/webpage/extracted-page"
import { UrlExtractError } from "./errors"

// ─── Image-download constants ────────────────────────────────────────────

export const IMAGE_DOWNLOAD_MAX_COUNT = 200
const IMAGE_DOWNLOAD_MAX_SIZE_BYTES = 2 * 1024 * 1024
const IMAGE_DOWNLOAD_MAX_TOTAL_BYTES = 20 * 1024 * 1024
const IMAGE_DOWNLOAD_CONCURRENCY = 6
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10_000
const INLINE_IMAGE_DATA_URL_RE = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i
const CSS_URL_RE = /url\(["']?(data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)["']?\)/

// ─── Image download ───────────────────────────────────────────────────────

function mimeToExt(mime: string): string {
  if (mime.includes("png")) return "png"
  if (mime.includes("gif")) return "gif"
  if (mime.includes("webp")) return "webp"
  if (mime.includes("svg")) return "svg"
  if (mime.includes("bmp")) return "bmp"
  if (mime.includes("ico")) return "ico"
  if (mime.includes("avif")) return "avif"
  return "jpg"
}

export async function nodeDownloadImages(
  processIdentity: Readonly<{ taskID: string; cwd: string }>,
  urls: string[],
  outputDir: string,
  files: ToolFiles,
  signal: AbortSignal | undefined,
  onProgress: ((msg: string) => void) | undefined,
): Promise<Record<string, string>> {
  const imageMap: Record<string, string> = {}
  const imagesDir = resolve(outputDir, "images")
  await files.mkdir(imagesDir, { recursive: true })

  let remaining = IMAGE_DOWNLOAD_MAX_TOTAL_BYTES
  let totalBytes = 0
  let downloaded = 0
  let skipped = 0

  for (let i = 0; i < urls.length; i += IMAGE_DOWNLOAD_CONCURRENCY) {
    if (!remaining) { skipped += urls.length - i; break }
    const batch = urls.slice(i, i + IMAGE_DOWNLOAD_CONCURRENCY)
    const sidecar = await runTaskBrowserNodeSidecar<
      { remaining: number; results: Array<{ url: string; error: string } | { url: string; bytes: string; mime: string }> }
    >(processIdentity, {
      script: String.raw`
const payload = readSidecarInput();
const { isPublicWebpageUrl } = (${createBrowserNetworkPolicy.toString()})();
const readImageStream = ${readImageStream.toString()};
const budget = { remaining: payload.remaining };
Promise.all(payload.urls.map(async (url) => {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(payload.timeoutMs)]);
  try {
    let target = url;
    for (let hop = 0; hop <= 5; hop++) {
      if (!isPublicWebpageUrl(target)) throw new Error("A public HTTP(S) image URL is required");
      const response = await fetch(target, {
        headers: { "User-Agent": payload.userAgent }, signal, redirect: "manual",
      });
      const location = response.headers.get("location");
      if (location && [301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        target = new URL(location, target).href;
        continue;
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.startsWith("image/")) throw new Error("non-image content-type " + contentType);
      const bytes = await readImageStream(response, payload.maxBytes, budget, controller);
      return { url, bytes: bytes.toString("base64"), mime: contentType.split(";")[0] };
    }
    throw new Error("image redirect limit exceeded");
  } catch (error) {
    controller.abort(error);
    return { url, error: error instanceof Error ? error.message : String(error) };
  }
})).then(results => process.stdout.write(JSON.stringify({ results, remaining: budget.remaining })));
`,
      payload: {
        urls: batch,
        remaining,
        timeoutMs: IMAGE_DOWNLOAD_TIMEOUT_MS,
        maxBytes: IMAGE_DOWNLOAD_MAX_SIZE_BYTES,
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      },
      inactivityTimeoutMs: IMAGE_DOWNLOAD_TIMEOUT_MS,
      signal,
      label: "webpage image download",
    })
    remaining = sidecar.result.remaining
    const results = sidecar.result.results.map((item) =>
      "error" in item ? item : { url: item.url, buf: Buffer.from(item.bytes, "base64"), mime: item.mime },
    )

    for (const r of results) {
      signal?.throwIfAborted()
      if ("error" in r) {
        skipped++
        onProgress?.(`skipped image ${r.url}: ${r.error}`)
        continue
      }
      const ext = mimeToExt(r.mime)
      const fileName = `img-${downloaded}.${ext}`
      await files.writeFile(resolve(imagesDir, fileName), r.buf)
      imageMap[r.url] = `images/${fileName}`
      totalBytes += r.buf.length
      downloaded++
    }
  }

  if (downloaded > 0) onProgress?.(`saved ${downloaded} images (${(totalBytes / 1024).toFixed(0)}KB)`)
  if (skipped > 0) onProgress?.(`skipped ${skipped} unavailable images`)
  return imageMap
}

// ─── Public API ──────────────────────────────────────────────────────────

function decodeInlineImageDataUrl(dataUrl: string): { mime: string; bytes: Buffer } | undefined {
  const match = INLINE_IMAGE_DATA_URL_RE.exec(dataUrl)
  if (!match) return undefined
  return { mime: match[1]!, bytes: Buffer.from(match[2]!, "base64") }
}

async function writeCategorizedInlineImage(input: {
  outputDir: string
  category: "canvas" | "background" | "inline"
  source: string
  index: number
  files: ToolFiles
}): Promise<string | undefined> {
  const decoded = decodeInlineImageDataUrl(input.source)
  if (!decoded || decoded.bytes.length === 0) return undefined
  if (decoded.bytes.length > IMAGE_DOWNLOAD_MAX_SIZE_BYTES) {
    throw new UrlExtractError({
      url: "inline-image",
      reason: `inline image size ${decoded.bytes.length} exceeds ${IMAGE_DOWNLOAD_MAX_SIZE_BYTES}`,
      phase: "asset",
    })
  }
  const ext = mimeToExt(decoded.mime)
  const dir = resolve(input.outputDir, "images", input.category)
  await input.files.mkdir(dir, { recursive: true })
  const fileName = `${input.category}-${input.index}.${ext}`
  await input.files.writeFile(resolve(dir, fileName), decoded.bytes)
  return `images/${input.category}/${fileName}`
}

function classifyInlineImage(alt?: string): "canvas" | "background" | "inline" {
  if (alt === "canvas capture") return "canvas"
  if (alt?.startsWith("bg:")) return "background"
  return "inline"
}

async function mapInlineImage(input: {
  source: string
  alt?: string
  outputDir: string
  imageMap: Record<string, string>
  counters: Record<"canvas" | "background" | "inline", number>
  files: ToolFiles
}): Promise<string | undefined> {
  if (!INLINE_IMAGE_DATA_URL_RE.test(input.source)) return undefined
  const category = classifyInlineImage(input.alt)
  const key = `${category}:${input.source}`
  if (input.imageMap[key]) return input.imageMap[key]
  const rel = await writeCategorizedInlineImage({
    outputDir: input.outputDir,
    category,
    source: input.source,
    index: input.counters[category]++,
    files: input.files,
  })
  if (rel) input.imageMap[key] = rel
  return rel
}

async function materializeScreenshot(input: {
  outputDir: string
  dataUrl: string | undefined
  relPath: string
  files: ToolFiles
}): Promise<string | undefined> {
  if (!input.dataUrl) return undefined
  const decoded = decodeInlineImageDataUrl(input.dataUrl)
  if (!decoded) return input.dataUrl
  const abs = resolve(input.outputDir, input.relPath)
  await input.files.mkdir(dirname(abs), { recursive: true })
  await input.files.writeFile(abs, decoded.bytes)
  return input.relPath.replace(/\\/g, "/")
}

async function localizeElementInlineImages(
  element: ExtractedElement,
  outputDir: string,
  imageMap: Record<string, string>,
  counters: Record<"canvas" | "background" | "inline", number>,
  files: ToolFiles,
): Promise<ExtractedElement> {
  const next: ExtractedElement = {
    ...element,
    styles: { ...element.styles },
    attrs: element.attrs ? { ...element.attrs } : undefined,
    aria: element.aria ? { ...element.aria } : undefined,
    classes: element.classes ? [...element.classes] : undefined,
  }

  if (next.imageSrc) {
    const rel = await mapInlineImage({
      source: next.imageSrc,
      alt: next.imageAlt,
      outputDir,
      imageMap,
      counters,
      files,
    })
    if (rel) next.imageSrc = rel
  }

  const bgMatch = next.styles.backgroundImage ? CSS_URL_RE.exec(next.styles.backgroundImage) : undefined
  if (bgMatch) {
    const source = bgMatch[1]!
    const rel = await mapInlineImage({
      source,
      alt: `bg: ${next.tag}`,
      outputDir,
      imageMap,
      counters,
      files,
    })
    if (rel) next.styles.backgroundImage = next.styles.backgroundImage!.replace(source, rel)
  }

  if (next.children) {
    next.children = await Promise.all(
      next.children.map((child) => localizeElementInlineImages(child, outputDir, imageMap, counters, files)),
    )
  }
  return next
}

export async function materializeInlineExtractedPageAssets(
  page: ExtractedPage,
  outputDir: string,
  files: ToolFiles,
  processIdentity: Readonly<{ taskID: string; cwd: string }>,
): Promise<ExtractedPage> {
  const imageMap: Record<string, string> = { ...(page.assets.imageMap ?? {}) }
  const counters = { canvas: 0, background: 0, inline: 0 }

  for (const image of page.assets.images) {
    await mapInlineImage({
      source: image.src,
      alt: image.alt,
      outputDir,
      imageMap,
      counters,
      files,
    })
  }

  const tree = await Promise.all(
    page.tree.map((element) => localizeElementInlineImages(element, outputDir, imageMap, counters, files)),
  )
  const images = page.assets.images.map((image) => ({
    ...image,
    src: imageMap[`${classifyInlineImage(image.alt)}:${image.src}`] ?? imageMap[image.src] ?? image.src,
  }))
  const persistedImageMap = Object.fromEntries(
    Object.entries(imageMap).filter(
      ([source, target]) => !source.includes("data:image/") && !target.includes("data:image/"),
    ),
  )

  return ExtractedPageSchema.parse({
    ...page,
    screenshotUrl:
      (await materializeScreenshot({
        outputDir,
        dataUrl: page.screenshotUrl,
        relPath: "screenshots/full.png",
        files,
      })) ?? page.screenshotUrl,
    screenshotAboveFold:
      (await materializeScreenshot({
        outputDir,
        dataUrl: page.screenshotAboveFold,
        relPath: "screenshots/above-fold.png",
        files,
      })) ?? page.screenshotAboveFold,
    tree,
    assets: {
      ...page.assets,
      images,
      imageMap: persistedImageMap,
    },
  })
}
