import {
  type BrowserPreviewRegionSidecarBinding,
  BrowserPreviewRegionSidecarCapture,
  type BrowserPreviewRegionRouteDiagnostics,
} from "./evidence-runner.schema"
import z from "zod"
import { type BrowserPreviewRegionBinding, browserPreviewRegionIdentityKey } from "./region-schema"
import crypto from "node:crypto"
import path from "node:path"
import { BrowserPreviewViewportID } from "./viewport"

function requireExactBrowserPreviewRegionCaptureSet(input: {
  bindings: BrowserPreviewRegionSidecarBinding[]
  regions: unknown
}): z.infer<typeof BrowserPreviewRegionSidecarCapture>[] {
  const expected = requireUniqueBrowserPreviewRegionCaptureBindings(input.bindings)
  const regions = z.array(BrowserPreviewRegionSidecarCapture).parse(input.regions)

  const actual = new Set<string>()
  for (const region of regions) {
    const key = regionCaptureKey(region)
    const binding = expected.get(key)
    if (!binding) {
      throw new Error(`Unknown browser preview region capture result: ${key}`)
    }
    if (actual.has(key)) {
      throw new Error(`Duplicate browser preview region capture result: ${key}`)
    }
    if (region.screenshotPath !== binding.screenshotPath) {
      throw new Error(`Browser preview region capture path does not match its binding: ${key}`)
    }
    if (region.routeDiagnostics.screenshot_path !== binding.screenshotPath) {
      throw new Error(`Browser preview region diagnostics path does not match its binding: ${key}`)
    }
    if (region.viewport.width !== binding.viewport.width || region.viewport.height !== binding.viewport.height) {
      throw new Error(`Browser preview region viewport does not match its binding: ${key}`)
    }
    if (region.routeDiagnostics.route !== binding.route || region.routeDiagnostics.url !== binding.expectedURL) {
      throw new Error(`Browser preview region route does not match its binding: ${key}`)
    }
    if (!isSameBrowserPreviewSize(region.fullpageSize, region.routeDiagnostics.page_size)) {
      throw new Error(`Browser preview region page size does not match its diagnostics: ${key}`)
    }
    if (!region.routeDiagnostics.valid_app_page && !region.routeDiagnostics.reason?.trim()) {
      throw new Error(`Invalid browser preview region route diagnostics have no reason: ${key}`)
    }
    const computedRouteHealth = isBrowserPreviewRegionRouteHealthy(region.routeDiagnostics)
    if (region.routeDiagnostics.valid_app_page !== computedRouteHealth) {
      throw new Error(`Browser preview region route health does not match its diagnostics: ${key}`)
    }
    if (region.routeDiagnostics.valid_app_page && region.routeDiagnostics.reason !== undefined) {
      throw new Error(`Valid browser preview region route diagnostics contain a failure reason: ${key}`)
    }
    if (region.status === "completed" && !region.routeDiagnostics.valid_app_page) {
      throw new Error(`Completed browser preview region capture has invalid route diagnostics: ${key}`)
    }
    actual.add(key)
  }
  for (const key of expected.keys()) {
    if (!actual.has(key)) {
      throw new Error(`Missing browser preview region capture result: ${key}`)
    }
  }
  return regions
}

function isSameBrowserPreviewSize(
  left: { width: number; height: number },
  right: { width: number; height: number },
): boolean {
  return left.width === right.width && left.height === right.height
}

function isBrowserPreviewRegionRouteHealthy(diagnostics: BrowserPreviewRegionRouteDiagnostics): boolean {
  return (
    !diagnostics.navigation_error &&
    diagnostics.status >= 200 &&
    diagnostics.status < 300 &&
    diagnostics.content_type.includes("text/html") &&
    diagnostics.body_length >= 200 &&
    diagnostics.dom.body_descendant_count > 0 &&
    diagnostics.failed_requests.length === 0 &&
    diagnostics.console_errors.length === 0 &&
    diagnostics.page_errors.length === 0
  )
}

function requireUniqueBrowserPreviewRegionCaptureBindings(
  bindings: BrowserPreviewRegionSidecarBinding[],
): Map<string, BrowserPreviewRegionSidecarBinding> {
  if (bindings.length === 0) {
    throw new Error("Browser preview region comparison runner requires at least one binding.")
  }
  const expected = new Map<string, BrowserPreviewRegionSidecarBinding>()
  const screenshotPaths = new Set<string>()
  for (const binding of bindings) {
    const key = regionCaptureKey(binding)
    if (expected.has(key)) {
      throw new Error(`Duplicate browser preview region capture binding: ${key}`)
    }
    if (screenshotPaths.has(binding.screenshotPath)) {
      throw new Error(`Duplicate browser preview region capture screenshot path: ${binding.screenshotPath}`)
    }
    expected.set(key, binding)
    screenshotPaths.add(binding.screenshotPath)
  }
  return expected
}

function browserPreviewRegionScreenshotPath(outDir: string, binding: BrowserPreviewRegionBinding): string {
  const identity = browserPreviewRegionIdentityKey(binding)
  const fileName = `${crypto.createHash("sha256").update(identity).digest("hex")}.png`
  return path.join(outDir, "implementation", binding.viewport_id, fileName)
}

function regionCaptureKey(input: { regionID: string; stateID: string; viewportID: BrowserPreviewViewportID }): string {
  return browserPreviewRegionIdentityKey({
    viewport_id: input.viewportID,
    state_id: input.stateID,
    region_id: input.regionID,
  })
}

export {
  browserPreviewRegionScreenshotPath,
  requireUniqueBrowserPreviewRegionCaptureBindings,
  requireExactBrowserPreviewRegionCaptureSet,
  isSameBrowserPreviewSize,
  regionCaptureKey,
}
