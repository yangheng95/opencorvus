import {
  type BrowserPreviewFinalizedSidecarCapture,
  SidecarCaptureResultSchema,
  type SidecarViewportInput,
} from "./evidence-runner.schema"
import { readBrowserPreviewArtifactFile } from "./artifact-file"
import crypto from "node:crypto"
import path from "node:path"
import fs from "node:fs/promises"
import { PNG } from "pngjs"
import { pngLuminanceVariance } from "@/runtime/png-metrics"
import {
  runtimeCaptureFailedLayers,
  runtimeCaptureFailureSummary,
  type RuntimeCaptureLayers,
} from "@/runtime/capture-contract"
import z from "zod"
import { BrowserPreviewViewportID } from "./viewport"

export function capturePixelLayer(variance: number, screenshot_path: string) {
  const floor = 25
  return { passed: variance >= floor, variance, floor, screenshot_path }
}

async function finalizeBrowserPreviewSidecarCapture(input: {
  capture: unknown
  url: string
  outDir: string
  expectedScreenshotPath: string
}): Promise<BrowserPreviewFinalizedSidecarCapture> {
  const capture = SidecarCaptureResultSchema.parse(input.capture)
  if (!capture.captured) {
    return {
      capture: {
        captured: false,
        passed: false,
        url: input.url,
        requested_viewport: capture.requested_viewport,
        viewport: capture.viewport,
        capture_error: capture.capture_error,
        summary: capture.summary,
      },
      diagnostic: capture.summary,
    }
  }
  if (capture.target_url !== input.url) {
    throw new Error(`Browser Preview capture target URL does not match its request: ${capture.id}`)
  }
  if (capture.path !== input.expectedScreenshotPath) {
    throw new Error(`Browser Preview capture path does not match its requested viewport: ${capture.id}`)
  }
  const bytes = await readBrowserPreviewArtifactFile({
    filePath: capture.path,
    authorityRoot: input.outDir,
    scopedRoot: input.outDir,
  })
  const sha = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16)
  const finalPath = path.join(input.outDir, `${capture.id}-${sha}.png`)
  if (finalPath !== capture.path) {
    await fs.rename(capture.path, finalPath)
  }
  const png = PNG.sync.read(bytes)
  if (png.width !== capture.size.width || png.height !== capture.size.height) {
    throw new Error(`Browser Preview capture PNG dimensions do not match its observed page size: ${capture.id}`)
  }
  if (png.width < capture.viewport.width || png.height < capture.viewport.height) {
    throw new Error(`Browser Preview full-page capture does not cover its requested viewport: ${capture.id}`)
  }
  capture.layers.pixel = capturePixelLayer(pngLuminanceVariance(png), finalPath)
  assertRuntimeCaptureLayerSemantics(capture.layers, capture.id)
  const failedLayers = runtimeCaptureFailedLayers(capture.layers)
  const passed = failedLayers.length === 0
  const summary = passed
    ? `all runtime capture layers passed on ${input.url}`
    : runtimeCaptureFailureSummary(capture.layers)
  return {
    capture: {
      captured: true,
      passed,
      url: input.url,
      target_url: capture.target_url,
      path: finalPath,
      sha,
      bytes: bytes.length,
      size: { width: png.width, height: png.height },
      requested_viewport: capture.requested_viewport,
      viewport: capture.viewport,
      layers: capture.layers,
      dom: capture.dom,
      summary,
    },
    artifactPath: finalPath,
    diagnostic: summary,
  }
}

function assertRuntimeCaptureLayerSemantics(layers: RuntimeCaptureLayers, captureID: string): void {
  const expected = {
    http:
      layers.http.status >= 200 &&
      layers.http.status < 300 &&
      layers.http.content_type.includes("text/html") &&
      layers.http.body_length >= 200,
    asset: layers.asset.failed.length === 0,
    dom: layers.dom.body_descendants >= layers.dom.required,
    js: layers.js.console_errors.length === 0 && layers.js.page_errors.length === 0,
    glyph: layers.glyph.failed.length === 0,
    pixel: layers.pixel.variance >= layers.pixel.floor,
    expected: layers.expected.missing_selectors.length === 0 && layers.expected.missing_texts.length === 0,
  } satisfies Record<keyof RuntimeCaptureLayers, boolean>
  for (const [name, passed] of Object.entries(expected) as Array<[keyof RuntimeCaptureLayers, boolean]>) {
    if (layers[name].passed !== passed) {
      throw new Error(`Browser Preview capture layer ${name} contradicts its diagnostics: ${captureID}`)
    }
  }
}

function requireExactBrowserPreviewEvidenceCaptureSet(input: {
  viewports: SidecarViewportInput[]
  captures: z.infer<typeof SidecarCaptureResultSchema>[]
}): z.infer<typeof SidecarCaptureResultSchema>[] {
  const expected = new Map(input.viewports.map((viewport) => [viewport.id, viewport]))
  const actual = new Map<BrowserPreviewViewportID, z.infer<typeof SidecarCaptureResultSchema>>()
  for (const capture of input.captures) {
    const viewport = expected.get(capture.id)
    if (!viewport) throw new Error(`Unknown Browser Preview viewport capture: ${capture.id}`)
    if (actual.has(capture.id)) throw new Error(`Duplicate Browser Preview viewport capture: ${capture.id}`)
    if (
      capture.requested_viewport.width !== viewport.width ||
      capture.requested_viewport.height !== viewport.height ||
      capture.viewport.width !== viewport.width ||
      capture.viewport.height !== viewport.height ||
      capture.viewport.capped
    ) {
      throw new Error(`Browser Preview viewport capture does not match its request: ${capture.id}`)
    }
    if (capture.captured && capture.path !== viewport.screenshotPath) {
      throw new Error(`Browser Preview capture path does not match its requested viewport: ${capture.id}`)
    }
    actual.set(capture.id, capture)
  }
  for (const viewportID of expected.keys()) {
    if (!actual.has(viewportID)) throw new Error(`Missing Browser Preview viewport capture: ${viewportID}`)
  }
  return input.viewports.map((viewport) => actual.get(viewport.id)!)
}

export { requireExactBrowserPreviewEvidenceCaptureSet, finalizeBrowserPreviewSidecarCapture }
