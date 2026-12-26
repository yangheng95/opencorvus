import { browserPreviewVerificationLevel } from "@/browser-preview/persist.schema"
import {
  ArtifactReadLocatorSchema,
  type ArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { z } from "zod"
import { artifactCatalogAuthority, verifyArtifactLocator } from "@/artifact-catalog"
import { requireEngineArtifactByLocator } from "@/engine/engine-artifact-version-facts"
import {
  type PersistedBrowserPreviewEvidence,
  BROWSER_PREVIEW_EVIDENCE_KIND,
  readBrowserPreviewEvidenceByRow,
} from "@/browser-preview/persist"
import type { VisualReview } from "./schema"

type VisualQaEvidenceType = VisualReview["evidence"][number]["type"]

const ScreenshotBearingEvidenceType = z.enum(["screenshot", "reference_comparison", "visual_diff"])

type ScreenshotBearingEvidenceType = z.infer<typeof ScreenshotBearingEvidenceType>

const ExpectedOperations: Record<
  ScreenshotBearingEvidenceType,
  readonly PersistedBrowserPreviewEvidence["operationKind"][]
> = {
  screenshot: ["preview-capture"],
  reference_comparison: ["reference-comparison"],
  visual_diff: ["reference-comparison", "scroll-slice-comparison"],
}

const RequiredImageRoles: Record<PersistedBrowserPreviewEvidence["operationKind"], readonly string[]> = {
  "preview-capture": ["capture"],
  "reference-comparison": ["source_crop", "implementation_crop", "side_by_side"],
  "scroll-slice-comparison": ["source_crop", "implementation_crop", "side_by_side"],
  "layout-geometry": [],
}

export function visualQaArtifactLocatorKey(locator: ArtifactReadLocator): string {
  return JSON.stringify(ArtifactReadLocatorSchema.parse(locator))
}

export function formatVisualQaArtifactLocator(locator: ArtifactReadLocator): string {
  return visualQaArtifactLocatorKey(locator)
}

/**
 * Prove that one locator resolves to the exact bytes owned by the current
 * Task. The catalog reader checks Task authority, locator freshness, snapshot
 * identity, resource digest, and complete underlying bytes.
 */
export async function assertVisualQaArtifactReadable(input: {
  taskID?: string
  locator: ArtifactReadLocator
  label: string
}): Promise<void> {
  const taskID = input.taskID?.trim()
  if (!taskID) {
    throw new Error(`${input.label} cannot be verified without current Task context`)
  }
  const locator = ArtifactReadLocatorSchema.parse(input.locator)
  await verifyArtifactLocator({ authority: artifactCatalogAuthority(taskID), locator })
}

/**
 * Validate screenshot-bearing evidence as one exact Browser Preview envelope,
 * including the producer, operation, status, complete role mapping, and every
 * referenced resource digest. Other evidence types still require exact Task
 * readability but do not pretend to be Browser Preview visual proof.
 */
export async function assertVisualQaEvidence(input: {
  taskID?: string
  type: VisualQaEvidenceType
  locator: ArtifactReadLocator
  requirePassed: boolean
}): Promise<
  | {
      verificationLevel: ReturnType<typeof browserPreviewVerificationLevel>
      operationKind: PersistedBrowserPreviewEvidence["operationKind"]
      status: PersistedBrowserPreviewEvidence["status"]
      stateID?: string
      regionID?: string
      viewportID: string
    }
  | undefined
> {
  const screenshotType = ScreenshotBearingEvidenceType.safeParse(input.type)
  if (!screenshotType.success) {
    await assertVisualQaArtifactReadable({
      taskID: input.taskID,
      locator: input.locator,
      label: `visual QA ${input.type} evidence`,
    })
    return undefined
  }
  if (input.locator.source !== "engine_artifact") {
    throw new Error(`visual QA ${input.type} evidence must cite the exact Browser Preview Engine Artifact envelope`)
  }
  const taskID = input.taskID?.trim()
  if (!taskID) {
    throw new Error(`visual QA ${input.type} evidence cannot be verified without current Task context`)
  }
  const row = requireEngineArtifactByLocator({
    taskID,
    locator: input.locator,
  })
  if (row.kind !== BROWSER_PREVIEW_EVIDENCE_KIND) {
    throw new Error(
      `visual QA ${input.type} evidence resolved to Engine Artifact kind=${row.kind}; expected ${BROWSER_PREVIEW_EVIDENCE_KIND}`,
    )
  }
  const loaded = await readBrowserPreviewEvidenceByRow({
    projectRoot: artifactCatalogAuthority(taskID).projectDirectory,
    row,
  })
  const { evidence } = loaded
  const expectedOperations = ExpectedOperations[screenshotType.data]
  if (!expectedOperations.includes(evidence.operationKind)) {
    throw new Error(
      `visual QA ${input.type} evidence resolved to operation_kind=${evidence.operationKind}; expected ${expectedOperations.join(" or ")}`,
    )
  }
  if (input.requirePassed && browserPreviewVerificationLevel(evidence) === "interaction-observation") {
    throw new Error("visual QA requires page verification; this screenshot records an interaction observation")
  }
  if (input.requirePassed && evidence.status !== "passed") {
    throw new Error(
      `visual QA ${input.type} evidence status=${evidence.status}; accepted visual proof requires status=passed`,
    )
  }
  // The Browser Preview reader validates the complete role inventory before loading bytes.
  for (const role of RequiredImageRoles[evidence.operationKind]) {
    const resource = evidence.resourceRefs[role]
    if (!resource || !resource.media_type.startsWith("image/")) {
      throw new Error(`visual QA ${input.type} evidence resource role ${role} must reference an image resource`)
    }
  }
  return {
    verificationLevel: browserPreviewVerificationLevel(evidence),
    operationKind: evidence.operationKind,
    status: evidence.status,
    ...(evidence.regionID ? { regionID: evidence.regionID } : {}),
    stateID: evidence.stateID,
    viewportID: evidence.viewportID,
  }
}
