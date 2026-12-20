import path from "node:path"
import { type TaskArtifactRef, TaskArtifactRefSchema } from "@opencorvus-ai/plugin/task-artifact"
import z from "zod"
import {
  BrowserPreviewEvidenceOperationKind,
  BrowserPreviewReferenceComparisonCapture,
  BrowserPreviewScrollSliceComparisonCapture,
} from "./persist.schema"

function browserPreviewResourceMediaType(artifactPath: string): string {
  const extension = path.extname(artifactPath).toLowerCase()
  if (extension === ".png") return "image/png"
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg"
  if (extension === ".webp") return "image/webp"
  if (extension === ".json") return "application/json"
  if (extension === ".html") return "text/html"
  if (extension === ".css") return "text/css"
  if (extension === ".svg") return "image/svg+xml"
  if (extension === ".txt" || extension === ".log") return "text/plain"
  return "application/octet-stream"
}

function sameTaskArtifactRef(left: TaskArtifactRef, right: TaskArtifactRef): boolean {
  return (
    left.snapshot.snapshot_id === right.snapshot.snapshot_id &&
    left.snapshot.manifest_sha256 === right.snapshot.manifest_sha256 &&
    left.tree === right.tree &&
    left.path === right.path &&
    left.sha256 === right.sha256
  )
}

function isTaskArtifactRef(input: unknown): boolean {
  return TaskArtifactRefSchema.safeParse(input).success
}

function comparisonSourceArtifact(
  operationKind: z.infer<typeof BrowserPreviewEvidenceOperationKind>,
  capture: unknown,
) {
  if (operationKind === "reference-comparison") {
    return BrowserPreviewReferenceComparisonCapture.parse(capture).region.source_artifact
  }
  if (operationKind === "scroll-slice-comparison") {
    return BrowserPreviewScrollSliceComparisonCapture.parse(capture).source_artifact
  }
  return undefined
}

export { browserPreviewResourceMediaType, comparisonSourceArtifact, sameTaskArtifactRef, isTaskArtifactRef }
