import { BrowserPreviewViewportID } from "./viewport"
import type { RuntimeCaptureResult } from "@/runtime/capture-contract"
import { type BrowserPreviewRegionBinding, BrowserPreviewRegionBox } from "./region-schema"
import z from "zod"

export type BrowserEvidenceManifestSummary = {
  manifestPath: string
  jobID: string
  taskID: string
  targetID: string
  operations: Array<{
    kind: "preview-capture"
    status: "completed" | "failed"
    viewportIDs: BrowserPreviewViewportID[]
    artifactPaths: string[]
    diagnosticsPath: string
  }>
}

type BrowserPreviewEvidenceRunnerResult = {
  manifest: BrowserEvidenceManifestSummary
  captures: Record<string, RuntimeCaptureResult>
}

type BrowserPreviewEvidenceRunnerInput = {
  projectRoot: string
  jobID: string
  taskID: string
  targetID: string
  target: { url: string; viewports: import("./viewport").BrowserPreviewViewport[] }
  outDir: string
  viewportIDs: BrowserPreviewViewportID[]
  signal?: AbortSignal
}

type BrowserPreviewRegionComparisonRunnerInput = {
  projectRoot: string
  taskID: string
  targetID: string
  target: { url: string; viewports: import("./viewport").BrowserPreviewViewport[] }
  jobID: string
  outDir: string
  bindings: BrowserPreviewRegionBinding[]
  signal?: AbortSignal
}

type SidecarViewportInput = {
  id: BrowserPreviewViewportID
  width: number
  height: number
  screenshotPath: string
}

const SidecarCaptureSize = z
  .object({ width: z.number().int().positive(), height: z.number().int().positive() })
  .strict()
const SidecarCaptureViewport = SidecarCaptureSize.extend({ capped: z.boolean() }).strict()
const SidecarCaptureLayers = z
  .object({
    http: z
      .object({
        passed: z.boolean(),
        status: z.number().int().nonnegative(),
        content_type: z.string(),
        body_length: z.number().int().nonnegative(),
        reason: z.string(),
      })
      .strict(),
    asset: z
      .object({
        passed: z.boolean(),
        total: z.number().int().nonnegative(),
        failed: z.array(
          z.object({ url: z.string(), status: z.number().int().nonnegative(), reason: z.string() }).strict(),
        ),
      })
      .strict(),
    dom: z
      .object({
        passed: z.boolean(),
        body_descendants: z.number().int().nonnegative(),
        required: z.number().int().nonnegative(),
      })
      .strict(),
    js: z
      .object({ passed: z.boolean(), console_errors: z.array(z.string()), page_errors: z.array(z.string()) })
      .strict(),
    glyph: z
      .object({
        passed: z.boolean(),
        checked: z.number().int().nonnegative(),
        failed: z.array(
          z
            .object({
              text: z.string(),
              font_family: z.string(),
              font_spec: z.string(),
              reason: z.string(),
              missing_chars: z.array(z.string()),
            })
            .strict(),
        ),
      })
      .strict(),
    pixel: z
      .object({
        passed: z.boolean(),
        variance: z.number().finite(),
        floor: z.number().finite(),
        screenshot_path: z.string(),
      })
      .strict(),
    expected: z
      .object({ passed: z.boolean(), missing_selectors: z.array(z.string()), missing_texts: z.array(z.string()) })
      .strict(),
  })
  .strict()
const SidecarCaptureDom = z
  .object({
    textLength: z.number().int().nonnegative(),
    nodeCount: z.number().int().nonnegative(),
    bodyDescendantCount: z.number().int().nonnegative(),
    hasBodyChildren: z.boolean(),
    isEmptyRootShell: z.boolean(),
  })
  .strict()
const SidecarCaptureIdentity = {
  id: BrowserPreviewViewportID,
  requested_viewport: SidecarCaptureSize,
  viewport: SidecarCaptureViewport,
  summary: z.string(),
}
const SidecarCaptureResultSchema = z.discriminatedUnion("captured", [
  z
    .object({
      ...SidecarCaptureIdentity,
      captured: z.literal(false),
      passed: z.literal(false),
      capture_error: z.object({ kind: z.literal("capture_failed"), message: z.string() }).strict(),
    })
    .strict(),
  z
    .object({
      ...SidecarCaptureIdentity,
      captured: z.literal(true),
      passed: z.boolean(),
      target_url: z.string(),
      size: SidecarCaptureSize,
      path: z.string().min(1),
      layers: SidecarCaptureLayers,
      dom: SidecarCaptureDom,
    })
    .strict(),
])
const BrowserPreviewEvidenceSidecarResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), captures: z.array(SidecarCaptureResultSchema) }).strict(),
  z.object({ ok: z.literal(false), message: z.string().min(1), stack: z.string().optional() }).strict(),
])

type BrowserPreviewFinalizedSidecarCapture = {
  capture: RuntimeCaptureResult
  artifactPath?: string
  diagnostic: string
}

type BrowserPreviewRegionSidecarBinding = {
  regionID: string
  stateID: string
  viewportID: BrowserPreviewViewportID
  route: string
  expectedURL: string
  viewport: { width: number; height: number }
  locator: BrowserPreviewRegionBinding["implementation"]["locator"]
  screenshotPath: string
}

const BrowserPreviewRegionImageSize = z
  .object({ width: z.number().int().positive(), height: z.number().int().positive() })
  .strict()

export const BrowserPreviewRegionRouteDiagnosticsSchema = z
  .object({
    route: z.string(),
    url: z.string().min(1),
    final_url: z.string().min(1),
    status: z.number().int().nonnegative(),
    content_type: z.string(),
    body_length: z.number().int().nonnegative(),
    title: z.string(),
    dom: z
      .object({
        text_length: z.number().int().nonnegative(),
        node_count: z.number().int().nonnegative(),
        body_descendant_count: z.number().int().nonnegative(),
      })
      .strict(),
    page_size: BrowserPreviewRegionImageSize,
    navigation_error: z.string(),
    failed_requests: z.array(
      z.object({ url: z.string(), status: z.number().int().nonnegative(), reason: z.string() }).strict(),
    ),
    console_errors: z.array(z.string()),
    page_errors: z.array(z.string()),
    valid_app_page: z.boolean(),
    reason: z.string().optional(),
    screenshot_path: z.string().min(1),
  })
  .strict()
type BrowserPreviewRegionRouteDiagnostics = z.infer<typeof BrowserPreviewRegionRouteDiagnosticsSchema>

const BrowserPreviewRegionSidecarIdentity = {
  regionID: z.string().min(1),
  stateID: z.string().min(1),
  viewportID: BrowserPreviewViewportID,
  screenshotPath: z.string().min(1),
  viewport: BrowserPreviewRegionImageSize,
  fullpageSize: BrowserPreviewRegionImageSize,
  routeDiagnostics: BrowserPreviewRegionRouteDiagnosticsSchema,
}

const BrowserPreviewRegionSidecarCapture = z.discriminatedUnion("status", [
  z
    .object({
      ...BrowserPreviewRegionSidecarIdentity,
      status: z.literal("completed"),
      bbox: BrowserPreviewRegionBox,
    })
    .strict(),
  z
    .object({
      ...BrowserPreviewRegionSidecarIdentity,
      status: z.literal("failed"),
      reason: z.string().min(1),
      bbox: BrowserPreviewRegionBox.optional(),
    })
    .strict(),
])

const BrowserPreviewRegionSidecarResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), regions: z.array(BrowserPreviewRegionSidecarCapture) }).strict(),
  z.object({ ok: z.literal(false), message: z.string().min(1), stack: z.string().optional() }).strict(),
])
type BrowserPreviewRegionComparisonCaptureResult = {
  jobID: string
  outDir: string
  regions: Array<z.infer<typeof BrowserPreviewRegionSidecarCapture> & { readScreenshot: () => Promise<Buffer> }>
}

export {
  type BrowserPreviewEvidenceRunnerInput,
  type BrowserPreviewEvidenceRunnerResult,
  type SidecarViewportInput,
  BrowserPreviewEvidenceSidecarResultSchema,
  type BrowserPreviewRegionComparisonRunnerInput,
  type BrowserPreviewRegionComparisonCaptureResult,
  type BrowserPreviewRegionSidecarBinding,
  BrowserPreviewRegionSidecarResultSchema,
  BrowserPreviewRegionSidecarCapture,
  type BrowserPreviewRegionRouteDiagnostics,
  type BrowserPreviewFinalizedSidecarCapture,
  SidecarCaptureResultSchema,
}
