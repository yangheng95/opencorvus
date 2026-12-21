import { WebpageCaptureViewport, requireRenderableCapture } from "@opencorvus-ai/plugin"
import { dirname } from "node:path"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { BrowserRuntime } from "@/browser/runtime"
import { resolveBrowserNodeSidecarRuntime } from "@/browser/runtime/node-sidecar"
import { defaultWebpageEvidenceViewport } from "@/browser/webpage/default-viewport"
import { BrowserNodeSidecarError } from "@/browser/runtime/node-executor"
import { ExtractedPageSchema, type ExtractedPage } from "@/browser/webpage/extracted-page"
import { UrlExtractError } from "./errors"
import { ExecutionCapsuleRuntimeUnavailableError } from "@/execution-capsule/runtime"
import { resolveTaskProcessExecution } from "@/engine/task-execution-capsule-binding"
import { browserExtract, MAX_DEPTH, MAX_CHILDREN, MAX_TEXT_LEN, STYLE_PROPERTIES, SKIP_TAGS } from "./extract-dom"
import { materializeInlineExtractedPageAssets, IMAGE_DOWNLOAD_MAX_COUNT, nodeDownloadImages } from "./extract-assets"
import { extractPageViaNode } from "./extract-sidecar"

export interface ExtractPageInput {
  processIdentity: Readonly<{ taskID: string; cwd: string }>
  url: string
  viewport?: { width: number; height: number }
  browserProxy?: BrowserRuntime.BrowserProxyConfig
  /** CSS selector scoping the extraction; default body. */
  scopeSelector?: string | null
  /** Post-DOM settle wait (ms), default 2000. */
  waitMs?: number
  /** Skip the full-page + above-fold screenshots (non-deterministic). */
  noScreenshots?: boolean
  /** When provided, downloads referenced images into `<dir>/images/` and populates `assets.imageMap`. */
  outputDir?: string
  /** When provided, writes the post-load archive HTML snapshot for canonical structure IR compilation. */
  captureHtmlPath?: string
  /** When false, only screenshots and inline images are materialized under outputDir. */
  downloadImages?: boolean
  files: ToolFiles
  onProgress?: (msg: string) => void
  signal?: AbortSignal
}

/**
 * Launch a headless browser, navigate to `url`, extract the DOM + computed
 * styles + token inventory + assets into a validated `ExtractedPage`.
 *
 * @throws {UrlExtractError} when browser launch fails, navigation fails,
 * the target returns HTTP 401/403/429, or the evaluate/screenshot step
 * throws.
 */
export async function extractPage(input: ExtractPageInput): Promise<ExtractedPage> {
  const {
    url,
    viewport = defaultWebpageEvidenceViewport(),
    scopeSelector = null,
    waitMs = 2000,
    noScreenshots = false,
    outputDir,
    captureHtmlPath,
    downloadImages = true,
    onProgress,
    signal,
  } = input
  signal?.throwIfAborted()
  const browserProxy = input.browserProxy ?? BrowserRuntime.resolveBrowserProxyConfig()
  const execution = await resolveTaskProcessExecution(input.processIdentity)
  if (execution.kind === "task_capsule" && (browserProxy?.username || browserProxy?.password)) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      "Task Browser Capsule does not expose proxy credentials to model-controlled processes",
    )
  }

  onProgress?.(`Extracting URL: ${url}`)
  onProgress?.(`Viewport: ${viewport.width}x${viewport.height}`)
  if (scopeSelector) onProgress?.(`Scope: ${scopeSelector}`)

  const startTime = Date.now()

  WebpageCaptureViewport.parse(viewport)
  const chromePath = await BrowserRuntime.findBrowserExecutable()
  onProgress?.(`Browser: ${chromePath}`)

  const sidecarRuntime = await resolveBrowserNodeSidecarRuntime()
  const nodeResult = await extractPageViaNode(
    input.processIdentity,
    {
      url,
      viewport,
      scopeSelector,
      waitMs,
      noScreenshots,
      captureHtml: Boolean(captureHtmlPath),
      nodeExecutable: sidecarRuntime.nodeExecutable,
      playwrightRequirePath: sidecarRuntime.playwrightRequirePath,
      launchOptions: BrowserRuntime.launchOptions({
        executablePath: chromePath,
        headless: true,
        proxyServer: browserProxy?.server,
        args: [
          "--disable-extensions",
          "--disable-background-networking",
          `--window-size=${viewport.width},${viewport.height}`,
        ],
      }),
      navigationTimeoutMs: 60_000,
      browserProxy,
      browserExtractSource: browserExtract.toString(),
      maxDepth: MAX_DEPTH,
      maxChildren: MAX_CHILDREN,
      maxTextLen: MAX_TEXT_LEN,
      styleProps: STYLE_PROPERTIES as string[],
      skipTags: Array.from(SKIP_TAGS),
    },
    signal,
  )

  signal?.throwIfAborted()
  if (!nodeResult.ok) {
    throw new UrlExtractError(
      {
        url,
        reason: nodeResult.message,
        phase: nodeResult.phase,
        ...(nodeResult.status ? { status: nodeResult.status } : {}),
      } as never,
      { cause: nodeResult.stack ? new Error(nodeResult.stack) : undefined },
    )
  }

  requireRenderableCapture(nodeResult.result.tree.length > 0)
  if (captureHtmlPath && nodeResult.html !== undefined) {
    try {
      await input.files.mkdir(dirname(captureHtmlPath), { recursive: true })
      await input.files.writeFile(captureHtmlPath, nodeResult.html, "utf8")
      onProgress?.(`Captured HTML snapshot (${(Buffer.byteLength(nodeResult.html, "utf8") / 1024).toFixed(0)}KB)`)
    } catch (err) {
      signal?.throwIfAborted()
      throw new UrlExtractError(
        { url, reason: err instanceof Error ? err.message : String(err), phase: "evaluate" },
        { cause: err },
      )
    }
  }

  const title = nodeResult.title
  onProgress?.(`Title: ${title}`)
  const screenshotUrl = nodeResult.screenshotUrl
  const screenshotAboveFold = nodeResult.screenshotAboveFold
  const result = nodeResult.result
  const extractionTimeMs = Date.now() - startTime

  const colorEntries = Object.entries(result.colors as Record<string, number>)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
  const colors: Record<string, string> = {}
  for (const [color, count] of colorEntries) colors[color] = `${count}x`

  let imageMap: Record<string, string> | undefined
  if (outputDir && downloadImages) {
    const allImages = result.images
    const seen = new Set<string>()
    const downloadUrls: string[] = []
    for (const img of allImages) {
      if (!img.src || seen.has(img.src)) continue
      if (!img.src.startsWith("http://") && !img.src.startsWith("https://")) continue
      seen.add(img.src)
      downloadUrls.push(img.src)
      if (downloadUrls.length >= IMAGE_DOWNLOAD_MAX_COUNT) break
    }

    if (downloadUrls.length > 0) {
      onProgress?.(`Downloading ${downloadUrls.length} images (Node-side)...`)
      try {
        imageMap = await nodeDownloadImages(
          input.processIdentity,
          downloadUrls,
          outputDir,
          input.files,
          signal,
          onProgress,
        )
        onProgress?.(`Downloaded ${Object.keys(imageMap).length}/${downloadUrls.length} images`)
      } catch (err) {
        if (err instanceof BrowserNodeSidecarError && err.kind === "aborted") throw err
        signal?.throwIfAborted()
        if (UrlExtractError.isInstance(err)) throw err
        throw new UrlExtractError(
          {
            url,
            reason: err instanceof Error ? err.message : String(err),
            phase: "asset",
          },
          { cause: err },
        )
      }
    }
  }

  const extractedPage: ExtractedPage = {
    url,
    title,
    viewport,
    screenshotUrl,
    screenshotAboveFold,
    tree: result.tree,
    tokens: {
      colors,
      fonts: result.fonts,
      customProperties: result.customProperties,
    },
    assets: {
      images: result.images,
      icons: result.icons,
      imageMap,
    },
    stats: {
      totalElements: result.totalElements,
      extractedElements: result.extractedElements,
      imageCount: result.images.length,
      extractionTimeMs,
    },
  }

  signal?.throwIfAborted()
  const materializedPage = outputDir
    ? await materializeInlineExtractedPageAssets(extractedPage, outputDir, input.files, input.processIdentity)
    : extractedPage

  signal?.throwIfAborted()
  onProgress?.(`Extracted: ${result.extractedElements}/${result.totalElements} elements`)
  onProgress?.(`Colors: ${colorEntries.length}, Fonts: ${result.fonts.length}`)
  onProgress?.(`Images: ${result.images.length}, Icons: ${result.icons.length}`)
  onProgress?.(`Time: ${extractionTimeMs}ms`)

  return ExtractedPageSchema.parse(materializedPage)
}

export { materializeInlineExtractedPageAssets } from "./extract-assets"
