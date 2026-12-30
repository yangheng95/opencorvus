import {
  type BrowserPreviewEvidenceRunnerInput,
  type BrowserPreviewEvidenceRunnerResult,
  type SidecarViewportInput,
  BrowserPreviewEvidenceSidecarResultSchema,
} from "./evidence-runner.schema"
import { requireBrowserEvidenceIdentity, requireBrowserPreviewPreparationRoot } from "./evidence-runner.identity"
import path from "node:path"
import { BrowserRuntime } from "@/browser/runtime"
import { RUNTIME_CAPTURE_DEFAULTS, type RuntimeCaptureResult } from "@/runtime/capture-contract"
import { sidecarLaunchOptions } from "@/browser/runtime/sidecar-launch"
import fs from "node:fs/promises"
import { browserPreviewViewportByID } from "./viewport"
import { runTaskBrowserNodeSidecar, BrowserNodeSidecarError } from "@/browser/runtime/node-executor"
import { BROWSER_PREVIEW_BATCH_SCRIPT } from "./evidence-runner.batchScript"
import {
  requireExactBrowserPreviewEvidenceCaptureSet,
  finalizeBrowserPreviewSidecarCapture,
} from "./evidence-runner.finalize"
import { writeBrowserEvidenceManifest } from "./evidence-runner.manifest"
import { assertBrowserPreviewUrlAllowed } from "./url-identity"
import { tryServerUrl } from "@/server/runtime-url"

export async function runBrowserPreviewEvidenceJob(
  input: BrowserPreviewEvidenceRunnerInput,
): Promise<BrowserPreviewEvidenceRunnerResult> {
  requireBrowserEvidenceIdentity(input)
  input.signal?.throwIfAborted()
  const target = input.target
  const selfOrigin = tryServerUrl()?.origin
  assertBrowserPreviewUrlAllowed(target.url, selfOrigin)
  const projectRoot = path.resolve(input.projectRoot)
  const outDir = requireBrowserPreviewPreparationRoot({
    projectRoot,
    taskID: input.taskID,
    outDir: input.outDir,
    prefix: ".browser-preview-verification-preparing-",
  })
  const launchTimeoutMs = BrowserRuntime.resolveBrowserLaunchTimeoutMs(undefined)
  const navigationTimeoutMs = RUNTIME_CAPTURE_DEFAULTS.wait_timeout_ms
  const settleMs = RUNTIME_CAPTURE_DEFAULTS.settle_ms
  await fs.mkdir(outDir, { recursive: true })

  const viewports: SidecarViewportInput[] = input.viewportIDs.map((id) => {
    const viewport = browserPreviewViewportByID(target.viewports, id)
    return {
      id,
      width: viewport.width,
      height: viewport.height,
      screenshotPath: path.join(outDir, `${id}.png`),
    }
  })

  const processIdentity = { taskID: input.taskID, cwd: input.projectRoot }
  const sidecar = await runTaskBrowserNodeSidecar<unknown>(
    processIdentity,
    {
      script: BROWSER_PREVIEW_BATCH_SCRIPT,
      payload: {
        url: target.url,
        selfOrigin,
        launchOptions: await sidecarLaunchOptions(processIdentity, launchTimeoutMs),
        navigationTimeoutMs,
        settleMs,
        minDomDescendants: RUNTIME_CAPTURE_DEFAULTS.min_dom_descendants,
        viewports,
      },
      inactivityTimeoutMs: launchTimeoutMs + viewports.length * (navigationTimeoutMs + settleMs + 15_000) + 30_000,
      label: "Browser preview evidence runner",
      signal: input.signal,
    },
  ).catch((error) => {
    if (error instanceof BrowserNodeSidecarError) throw error
    throw new Error(error instanceof Error ? error.message : String(error), { cause: error })
  })

  const sidecarResult = BrowserPreviewEvidenceSidecarResultSchema.parse(sidecar.result)
  if (!sidecarResult.ok) {
    throw new Error(
      `Browser preview evidence runner failed: ${sidecarResult.message}${sidecarResult.stack ? `\n${sidecarResult.stack}` : ""}`,
    )
  }
  if (sidecar.exitCode !== 0) {
    throw new Error(
      `Browser preview evidence runner exited with ${sidecar.signal ?? sidecar.exitCode}. ${sidecar.stderr.trim()}`,
    )
  }

  const captures: Record<string, RuntimeCaptureResult> = {}
  const artifactPaths: string[] = []
  const diagnostics: string[] = []
  const sidecarCaptures = requireExactBrowserPreviewEvidenceCaptureSet({ viewports, captures: sidecarResult.captures })
  for (const capture of sidecarCaptures) {
    input.signal?.throwIfAborted()
    const expectedScreenshotPath = viewports.find((viewport) => viewport.id === capture.id)?.screenshotPath
    if (!expectedScreenshotPath) throw new Error(`Missing requested Browser Preview viewport: ${capture.id}`)
    const finalized = await finalizeBrowserPreviewSidecarCapture({
      capture,
      url: target.url,
      outDir,
      expectedScreenshotPath,
    })
    captures[capture.id] = finalized.capture
    if (finalized.artifactPath) artifactPaths.push(finalized.artifactPath)
    diagnostics.push(finalized.diagnostic)
  }

  input.signal?.throwIfAborted()
  const manifest = await writeBrowserEvidenceManifest({
    signal: input.signal,
    outDir,
    jobID: input.jobID,
    taskID: input.taskID,
    targetID: input.targetID,
    url: target.url,
    viewportIDs: input.viewportIDs,
    artifactPaths,
    captures,
    diagnostics,
  })
  return { manifest, captures }
}
