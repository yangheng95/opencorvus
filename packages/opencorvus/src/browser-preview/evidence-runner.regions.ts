import {
  type BrowserPreviewRegionComparisonRunnerInput,
  type BrowserPreviewRegionComparisonCaptureResult,
  type BrowserPreviewRegionSidecarBinding,
  BrowserPreviewRegionSidecarResultSchema,
} from "./evidence-runner.schema"
import { requireBrowserEvidenceIdentity, requireRegionJobRoot } from "./evidence-runner.identity"
import { browserPreviewViewportByID } from "./viewport"
import {
  browserPreviewRegionScreenshotPath,
  requireUniqueBrowserPreviewRegionCaptureBindings,
  requireExactBrowserPreviewRegionCaptureSet,
  isSameBrowserPreviewSize,
  regionCaptureKey,
} from "./evidence-runner.match"
import fs from "node:fs/promises"
import { BrowserRuntime } from "@/browser/runtime"
import { sidecarLaunchOptions } from "@/browser/runtime/sidecar-launch"
import { runTaskBrowserNodeSidecar, BrowserNodeSidecarError } from "@/browser/runtime/node-executor"
import { BROWSER_PREVIEW_REGION_COMPARISON_SCRIPT } from "./evidence-runner.regionScript"
import { RUNTIME_CAPTURE_DEFAULTS } from "@/runtime/capture-contract"
import { readBrowserPreviewArtifactFile } from "./artifact-file"
import { assertBrowserPreviewUrlAllowed } from "./url-identity"
import { tryServerUrl } from "@/server/runtime-url"
import { PNG } from "pngjs"

export async function runBrowserPreviewRegionComparisonCapture(
  input: BrowserPreviewRegionComparisonRunnerInput,
): Promise<BrowserPreviewRegionComparisonCaptureResult> {
  requireBrowserEvidenceIdentity(input)
  const outDir = requireRegionJobRoot(input)
  input.signal?.throwIfAborted()
  const target = input.target
  const sidecarBindings: BrowserPreviewRegionSidecarBinding[] = input.bindings.map((binding) => {
    const projectedViewport = browserPreviewViewportByID(target.viewports, binding.viewport_id)
    return {
      regionID: binding.region_id,
      stateID: binding.state_id,
      viewportID: binding.viewport_id,
      route: binding.implementation.route,
      expectedURL: new URL(binding.implementation.route, target.url).toString(),
      viewport: { width: projectedViewport.width, height: projectedViewport.height },
      locator: binding.implementation.locator,
      screenshotPath: browserPreviewRegionScreenshotPath(outDir, binding),
    }
  })
  requireUniqueBrowserPreviewRegionCaptureBindings(sidecarBindings)
  const jobID = input.jobID
  await fs.mkdir(outDir, { recursive: true })

  const launchTimeoutMs = BrowserRuntime.resolveBrowserLaunchTimeoutMs(undefined)
  const selfOrigin = tryServerUrl()?.origin
  assertBrowserPreviewUrlAllowed(target.url, selfOrigin)
  const viewportIDs = Array.from(new Set(sidecarBindings.map((binding) => binding.viewportID)))
  const processIdentity = { taskID: input.taskID, cwd: input.projectRoot }
  const sidecar = await runTaskBrowserNodeSidecar<unknown>(
    processIdentity,
    {
      script: BROWSER_PREVIEW_REGION_COMPARISON_SCRIPT,
      payload: {
        url: target.url,
        selfOrigin,
        outDir,
        launchOptions: await sidecarLaunchOptions(processIdentity, launchTimeoutMs),
        navigationTimeoutMs: RUNTIME_CAPTURE_DEFAULTS.wait_timeout_ms,
        settleMs: RUNTIME_CAPTURE_DEFAULTS.settle_ms,
        viewportIDs,
        bindings: sidecarBindings.map(({ expectedURL: _expectedURL, ...binding }) => binding),
      },
      inactivityTimeoutMs:
        launchTimeoutMs + input.bindings.length * (RUNTIME_CAPTURE_DEFAULTS.wait_timeout_ms + 15_000) + 30_000,
      label: "Browser preview region comparison runner",
      signal: input.signal,
    },
  ).catch((error) => {
    if (error instanceof BrowserNodeSidecarError) throw error
    throw new Error(error instanceof Error ? error.message : String(error), { cause: error })
  })
  const sidecarResult = BrowserPreviewRegionSidecarResultSchema.parse(sidecar.result)
  if (!sidecarResult.ok) {
    throw new Error(
      `Browser preview region comparison runner failed: ${sidecarResult.message}${sidecarResult.stack ? `\n${sidecarResult.stack}` : ""}`,
    )
  }
  if (sidecar.exitCode !== 0) {
    throw new Error(
      `Browser preview region comparison runner exited with ${sidecar.signal ?? sidecar.exitCode}. ${sidecar.stderr.trim()}`,
    )
  }
  const regions = requireExactBrowserPreviewRegionCaptureSet({
    bindings: sidecarBindings,
    regions: sidecarResult.regions,
  })
  // Read only while the caller holds the shared visual comparison permit.
  const verifiedRegions = regions.map((region) => ({
    ...region,
    async readScreenshot() {
      input.signal?.throwIfAborted()
      const screenshotBytes = await readBrowserPreviewArtifactFile({
        filePath: region.screenshotPath,
        authorityRoot: input.outDir,
        scopedRoot: input.outDir,
      })
      const screenshot = PNG.sync.read(screenshotBytes)
      if (!isSameBrowserPreviewSize(region.fullpageSize, { width: screenshot.width, height: screenshot.height })) {
        throw new Error(`Browser preview region page size does not match its screenshot: ${regionCaptureKey(region)}`)
      }
      return screenshotBytes
    },
  }))
  return {
    jobID,
    outDir,
    regions: verifiedRegions,
  }
}
