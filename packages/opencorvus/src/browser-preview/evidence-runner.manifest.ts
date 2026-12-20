import { BrowserPreviewViewportID } from "./viewport"
import type { RuntimeCaptureResult } from "@/runtime/capture-contract"
import type { BrowserEvidenceManifestSummary } from "./evidence-runner.schema"
import { requireBrowserEvidenceIdentity } from "./evidence-runner.identity"
import fs from "node:fs/promises"
import path from "node:path"

async function writeBrowserEvidenceManifest(input: {
  signal?: AbortSignal
  outDir: string
  jobID: string
  taskID: string
  targetID: string
  url: string
  viewportIDs: BrowserPreviewViewportID[]
  artifactPaths: string[]
  captures: Record<string, RuntimeCaptureResult>
  diagnostics: string[]
}): Promise<BrowserEvidenceManifestSummary> {
  requireBrowserEvidenceIdentity(input)
  await fs.mkdir(input.outDir, { recursive: true })
  const diagnosticsPath = path.join(input.outDir, "diagnostics.json")
  const requestedCaptureComplete =
    input.viewportIDs.length > 0 &&
    input.viewportIDs.every((viewportID) => {
      const capture = input.captures[viewportID]
      return Boolean(
        capture?.captured &&
          capture.passed &&
          typeof capture.path === "string" &&
          input.artifactPaths.includes(capture.path),
      )
    })
  const manifest: BrowserEvidenceManifestSummary = {
    manifestPath: path.join(input.outDir, "manifest.json"),
    jobID: input.jobID,
    taskID: input.taskID,
    targetID: input.targetID,
    operations: [
      {
        kind: "preview-capture",
        status: requestedCaptureComplete ? "completed" : "failed",
        viewportIDs: input.viewportIDs,
        artifactPaths: input.artifactPaths,
        diagnosticsPath,
      },
    ],
  }
  await fs.writeFile(
    diagnosticsPath,
    JSON.stringify(
      {
        jobID: input.jobID,
        taskID: input.taskID,
        targetID: input.targetID,
        url: input.url,
        viewportIDs: input.viewportIDs,
        diagnostics: input.diagnostics,
      },
      null,
      2,
    ),
    { signal: input.signal },
  )
  await fs.writeFile(
    manifest.manifestPath,
    JSON.stringify(
      {
        ...manifest,
        url: input.url,
        captures: input.captures,
        diagnostics: input.diagnostics,
      },
      null,
      2,
    ),
    { signal: input.signal },
  )
  return manifest
}

export { writeBrowserEvidenceManifest }
