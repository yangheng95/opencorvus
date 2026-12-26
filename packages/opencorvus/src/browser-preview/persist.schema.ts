import { EngineArtifactLocatorSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import z from "zod"
import { BrowserPreviewSourceImageArtifactRef, BrowserPreviewCropIntent } from "./region-schema"
import { NamedError } from "@opencorvus-ai/util/error"
import { BrowserPreviewViewportList } from "./viewport"
import { TaskArtifactRefSchema } from "@opencorvus-ai/plugin/task-artifact"

const BROWSER_PREVIEW_TARGET_KIND = "browser_preview_target" as const
export const BROWSER_PREVIEW_EVIDENCE_KIND = "browser_preview_evidence" as const
const BrowserPreviewEvidenceOperationKind = z.enum([
  "preview-capture",
  "reference-comparison",
  "scroll-slice-comparison",
  "layout-geometry",
])
const BrowserPreviewEvidenceStatus = z.enum(["passed", "failed"])
/**
 * What a passed operation of each kind must carry.
 *
 * These used to be two `if (operationKind === ... && status === "passed")`
 * blocks inside the single persist entry, so a fifth operation meant another
 * branch in code shared by all of them. Stated as data, adding one is a row.
 */
const PASSED_EVIDENCE_REQUIREMENTS = {
  "preview-capture": { artifacts: [], cropIntent: false },
  "reference-comparison": {
    artifacts: ["source_crop", "implementation_crop", "side_by_side"],
    cropIntent: true,
  },
  "scroll-slice-comparison": {
    artifacts: ["source_crop", "implementation_crop", "side_by_side"],
    cropIntent: false,
  },
  "layout-geometry": { artifacts: [], cropIntent: false },
} as const satisfies Record<string, { artifacts: readonly string[]; cropIntent: boolean }>

/** Image aliases can identify the same capture. Distinct comparison inputs,
 * outputs and the manifest must each identify their own resource. */
export function resolvePreviewResourceRoles<T>(roles: Record<string, number>, resources: readonly T[]) {
  const exclusiveRoles = new Set([
    "manifest",
    "source_crop",
    "implementation_crop",
    "side_by_side",
    "diff",
    "source_artifact",
  ])
  const byIndex = new Map<number, string>()
  const entries = Object.entries(roles).map(([role, index]) => {
    if (!Number.isInteger(index) || index < 0 || index >= resources.length)
      throw new Error(`resource role ${role} references missing envelope resource ${index}`)
    const prior = byIndex.get(index)
    if (prior && (exclusiveRoles.has(prior) || exclusiveRoles.has(role)))
      throw new Error(`preview_resource_role_conflict: ${prior} and ${role} share resource ${index}`)
    byIndex.set(index, role)
    return [role, resources[index]!] as const
  })
  if (!Object.hasOwn(roles, "manifest")) throw new Error("transport envelope is missing manifest resource role")
  if (byIndex.size !== resources.length) throw new Error("transport envelope contains an unregistered resource")
  return Object.fromEntries(entries)
}

const BrowserPreviewReferenceComparisonCapture = z
  .object({
    operation: z.literal("reference-comparison"),
    manifest_path: z.string(),
    region: z.object({ source_artifact: BrowserPreviewSourceImageArtifactRef }).passthrough(),
  })
  .strict()
const BrowserPreviewScrollSliceComparisonCapture = z
  .object({
    operation: z.literal("scroll-slice-comparison"),
    source_artifact: BrowserPreviewSourceImageArtifactRef,
  })
  .strict()
const BrowserPreviewCaptureFailure = z
  .object({
    captured: z.literal(false),
    passed: z.literal(false),
    url: z.string().optional(),
    requested_viewport: z.object({ width: z.number(), height: z.number() }).strict().optional(),
    viewport: z.object({ width: z.number(), height: z.number(), capped: z.boolean() }).strict().optional(),
    capture_error: z
      .object({ kind: z.literal("capture_failed"), message: z.string() })
      .strict()
      .optional(),
    summary: z.string().optional(),
  })
  .strict()
const BrowserPreviewCaptureSuccess = z
  .object({
    captured: z.literal(true),
    passed: z.boolean(),
    path: z.string().min(1),
    sha: z.string().regex(/^[a-f0-9]{16}$/),
    url: z.string().optional(),
    target_url: z.string().optional(),
    bytes: z.number().int().nonnegative().optional(),
    size: z.object({ width: z.number(), height: z.number() }).strict().optional(),
    requested_viewport: z.object({ width: z.number(), height: z.number() }).strict().optional(),
    viewport: z.object({ width: z.number(), height: z.number(), capped: z.boolean() }).strict().optional(),
    layers: z.unknown().optional(),
    dom: z.unknown().optional(),
    interaction: z.object({
      state_id: z.string().min(1),
      source_tool_part_id: z.string().min(1),
      source_tool_ref: z.string().min(1),
      source_url: z.string().min(1),
    }).strict().optional(),
    summary: z.string().optional(),
  })
  .strict()
const BrowserPreviewPassedCapture = BrowserPreviewCaptureSuccess.extend({ passed: z.literal(true) })
const BrowserPreviewFailedCaptured = BrowserPreviewCaptureSuccess.extend({ passed: z.literal(false) })
const BrowserPreviewLayoutGeometryCapture = z
  .object({
    operation: z.literal("layout-geometry"),
    status: BrowserPreviewEvidenceStatus,
    taskID: z.string(),
    targetID: z.string(),
    viewportID: z.string(),
    route: z.string(),
    jobID: z.string(),
    samples: z.array(z.unknown()),
    widthBehavior: z.array(z.unknown()),
    alignmentGroups: z.array(z.unknown()),
    diagnostics: z.array(z.string()),
  })
  .strict()
const BrowserPreviewPassedLayoutGeometryCapture = BrowserPreviewLayoutGeometryCapture.extend({
  status: z.literal("passed"),
})
const BrowserPreviewFailedLayoutGeometryCapture = BrowserPreviewLayoutGeometryCapture.extend({
  status: z.literal("failed"),
})

const BrowserPreviewOperationEvidence = z.union([
  z
    .object({
      operation_kind: z.literal("preview-capture"),
      status: z.literal("passed"),
      capture: BrowserPreviewPassedCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("preview-capture"),
      status: z.literal("failed"),
      capture: z.union([BrowserPreviewCaptureFailure, BrowserPreviewFailedCaptured]),
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("reference-comparison"),
      status: BrowserPreviewEvidenceStatus,
      capture: BrowserPreviewReferenceComparisonCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("scroll-slice-comparison"),
      status: BrowserPreviewEvidenceStatus,
      capture: BrowserPreviewScrollSliceComparisonCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("layout-geometry"),
      status: z.literal("passed"),
      capture: BrowserPreviewPassedLayoutGeometryCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("layout-geometry"),
      status: z.literal("failed"),
      capture: BrowserPreviewFailedLayoutGeometryCapture,
    })
    .strict(),
])

function storedCaptureWithoutPath<T extends z.ZodType>(schema: T) {
  return schema.superRefine((capture, context) => {
    if (capture && typeof capture === "object" && "path" in capture) {
      context.addIssue({ code: "custom", path: ["path"], message: "stored capture must use resource roles" })
    }
  })
}
const storedViewportFacts = {
  requested_viewport: BrowserPreviewCaptureSuccess.shape.requested_viewport,
  viewport: BrowserPreviewCaptureSuccess.shape.viewport,
}
const StoredBrowserPreviewPassedCapture = storedCaptureWithoutPath(
  z.object({ ...storedViewportFacts, captured: z.literal(true), passed: z.literal(true) }).passthrough(),
)
const StoredBrowserPreviewFailedCaptured = storedCaptureWithoutPath(
  z.object({ ...storedViewportFacts, captured: z.literal(true), passed: z.literal(false) }).passthrough(),
)
const StoredBrowserPreviewReferenceComparisonCapture = z
  .object({
    operation: z.literal("reference-comparison"),
    region: z.object({}).passthrough(),
  })
  .strict()
const StoredBrowserPreviewScrollSliceComparisonCapture = z
  .object({
    operation: z.literal("scroll-slice-comparison"),
  })
  .passthrough()
const StoredBrowserPreviewOperationEvidence = z.union([
  z
    .object({
      operation_kind: z.literal("preview-capture"),
      status: z.literal("passed"),
      capture: StoredBrowserPreviewPassedCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("preview-capture"),
      status: z.literal("failed"),
      capture: z.union([BrowserPreviewCaptureFailure, StoredBrowserPreviewFailedCaptured]),
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("reference-comparison"),
      status: BrowserPreviewEvidenceStatus,
      capture: StoredBrowserPreviewReferenceComparisonCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("scroll-slice-comparison"),
      status: BrowserPreviewEvidenceStatus,
      capture: StoredBrowserPreviewScrollSliceComparisonCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("layout-geometry"),
      status: z.literal("passed"),
      capture: BrowserPreviewPassedLayoutGeometryCapture,
    })
    .strict(),
  z
    .object({
      operation_kind: z.literal("layout-geometry"),
      status: z.literal("failed"),
      capture: BrowserPreviewFailedLayoutGeometryCapture,
    })
    .strict(),
])

export const BrowserPreviewEvidenceCorruptionError = NamedError.create(
  "BrowserPreviewEvidenceCorruptionError",
  z.object({
    message: z.string(),
    taskID: z.string(),
    evidenceID: z.string(),
    reason: z.string(),
    artifactPath: z.string().optional(),
    expectedSha: z.string().optional(),
    actualSha: z.string().optional(),
  }),
)

export const BrowserPreviewTargetCorruptionError = NamedError.create(
  "BrowserPreviewTargetCorruptionError",
  z.object({
    message: z.string(),
    taskID: z.string(),
    targetID: z.string(),
    reason: z.string(),
  }),
)

export const PersistedBrowserPreviewTarget = z.object({
  locator: EngineArtifactLocatorSchema,
  id: z.string(),
  taskID: z.string(),
  url: z.string(),
  source: z.literal("engine-artifact"),
  viewports: BrowserPreviewViewportList,
  timeCreated: z.number(),
  timeUpdated: z.number(),
})
export type PersistedBrowserPreviewTarget = z.infer<typeof PersistedBrowserPreviewTarget>

const PersistedBrowserPreviewEvidenceFields = {
  id: z.string(),
  taskID: z.string(),
  targetID: z.string(),
  viewportID: z.string(),
  regionID: z.string().optional(),
  stateID: z.string().optional(),
  cropIntent: BrowserPreviewCropIntent.optional(),
  resourceRefs: z.record(z.string(), TaskArtifactRefSchema),
  summary: z.string(),
  diagnostics: z.string().array(),
  timeCompleted: z.number(),
  timeCreated: z.number(),
}
export const PersistedBrowserPreviewEvidence = z.union([
  z
    .object({
      ...PersistedBrowserPreviewEvidenceFields,
      operationKind: z.literal("preview-capture"),
      status: z.literal("passed"),
      capture: StoredBrowserPreviewPassedCapture,
    })
    .strict(),
  z
    .object({
      ...PersistedBrowserPreviewEvidenceFields,
      operationKind: z.literal("preview-capture"),
      status: z.literal("failed"),
      capture: z.union([BrowserPreviewCaptureFailure, StoredBrowserPreviewFailedCaptured]),
    })
    .strict(),
  z
    .object({
      ...PersistedBrowserPreviewEvidenceFields,
      operationKind: z.literal("reference-comparison"),
      status: BrowserPreviewEvidenceStatus,
      capture: StoredBrowserPreviewReferenceComparisonCapture,
    })
    .strict(),
  z
    .object({
      ...PersistedBrowserPreviewEvidenceFields,
      operationKind: z.literal("scroll-slice-comparison"),
      status: BrowserPreviewEvidenceStatus,
      capture: StoredBrowserPreviewScrollSliceComparisonCapture,
    })
    .strict(),
  z
    .object({
      ...PersistedBrowserPreviewEvidenceFields,
      operationKind: z.literal("layout-geometry"),
      status: z.literal("passed"),
      capture: BrowserPreviewPassedLayoutGeometryCapture,
    })
    .strict(),
  z
    .object({
      ...PersistedBrowserPreviewEvidenceFields,
      operationKind: z.literal("layout-geometry"),
      status: z.literal("failed"),
      capture: BrowserPreviewFailedLayoutGeometryCapture,
    })
    .strict(),
])
export type PersistedBrowserPreviewEvidence = z.infer<typeof PersistedBrowserPreviewEvidence>

// Interaction provenance survives path stripping and is intrinsic to the
// capture, including envelopes recorded before this projection was added.
export function browserPreviewVerificationLevel(evidence: Pick<PersistedBrowserPreviewEvidence, "operationKind" | "capture">) {
  return evidence.operationKind === "preview-capture" && "interaction" in evidence.capture
    ? "interaction-observation" as const
    : "verification" as const
}

export const PublicBrowserPreviewEvidence = z
  .object({
    id: z.string(),
    taskID: z.string(),
    targetID: z.string(),
    viewportID: z.string(),
    operationKind: BrowserPreviewEvidenceOperationKind,
    regionID: z.string().optional(),
    stateID: z.string().optional(),
    cropIntent: BrowserPreviewCropIntent.optional(),
    status: BrowserPreviewEvidenceStatus,
    verificationLevel: z.enum(["verification", "interaction-observation"]),
    captureAvailable: z.boolean(),
    summary: z.string(),
    diagnostics: z.string().array(),
    timeCompleted: z.number(),
    timeCreated: z.number(),
  })
  .strict()
export type PublicBrowserPreviewEvidence = z.infer<typeof PublicBrowserPreviewEvidence>

const PersistedBrowserPreviewEvidencePayload = z
  .object({
    target_id: z.string().min(1),
    viewport_id: z.string().min(1),
    operation_kind: BrowserPreviewEvidenceOperationKind,
    region_id: z.string().optional(),
    state_id: z.string().optional(),
    crop_intent: BrowserPreviewCropIntent.optional(),
    resource_roles: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.number().int().nonnegative()),
    status: BrowserPreviewEvidenceStatus,
    summary: z.string().min(1),
    capture: z.unknown(),
    diagnostics: z.string().array(),
    time_completed: z.number(),
  })
  .strict()

export {
  BROWSER_PREVIEW_TARGET_KIND,
  PersistedBrowserPreviewEvidencePayload,
  StoredBrowserPreviewOperationEvidence,
  PASSED_EVIDENCE_REQUIREMENTS,
  BrowserPreviewEvidenceOperationKind,
  BrowserPreviewEvidenceStatus,
  BrowserPreviewOperationEvidence,
  BrowserPreviewReferenceComparisonCapture,
  BrowserPreviewScrollSliceComparisonCapture,
}
