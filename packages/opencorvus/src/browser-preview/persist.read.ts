import {
  browserPreviewVerificationLevel,
  BrowserPreviewEvidenceCorruptionError,
  PersistedBrowserPreviewEvidence,
  BROWSER_PREVIEW_EVIDENCE_KIND,
  BROWSER_PREVIEW_TARGET_KIND,
  PersistedBrowserPreviewEvidencePayload,
  StoredBrowserPreviewOperationEvidence,
  resolvePreviewResourceRoles,
  PASSED_EVIDENCE_REQUIREMENTS,
  PublicBrowserPreviewEvidence,
} from "./persist.schema"
import z from "zod"
import {
  EngineArtifactEnvelopeSchema,
  type EngineArtifactLocator,
} from "@opencorvus-ai/plugin/artifact-catalog"
import type { EngineArtifactRow } from "@/engine/artifact"
import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "@/engine/artifact-catalog-constants"
import type { TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import { Database } from "@/storage/db"
import { EngineArtifactTable, EngineArtifactVersionTable } from "@/engine/engine.sql"
import { and, eq, desc } from "drizzle-orm"
import { readTaskArtifactRef } from "@/task-artifact/store"
import { requireTask } from "@/engine/store"
import { canonicalBrowserPreviewUrl } from "./url-identity"
import { browserPreviewRegionIdentityKey } from "./region-schema"
import { BrowserPreviewViewportID } from "./viewport"

function browserPreviewEvidenceCorruption(
  input: { taskID: string; evidenceID?: string; id?: string },
  detail: {
    reason: string
    artifactPath?: string
    expectedSha?: string
    actualSha?: string
  },
): InstanceType<typeof BrowserPreviewEvidenceCorruptionError> {
  const evidenceID = input.evidenceID ?? input.id
  if (!evidenceID) throw new Error("browserPreviewEvidenceCorruption requires evidenceID or id")
  return new BrowserPreviewEvidenceCorruptionError({
    taskID: input.taskID,
    evidenceID,
    reason: detail.reason,
    message: `Browser preview evidence corrupt: ${evidenceID} (${detail.reason})`,
    ...(detail.artifactPath ? { artifactPath: detail.artifactPath } : {}),
    ...(detail.expectedSha ? { expectedSha: detail.expectedSha } : {}),
    ...(detail.actualSha ? { actualSha: detail.actualSha } : {}),
  })
}

type ParsedBrowserPreviewEvidenceRow = Readonly<{
  evidence: PersistedBrowserPreviewEvidence
  envelope: z.infer<typeof EngineArtifactEnvelopeSchema>
}>

function parseBrowserPreviewEvidenceRow(row: EngineArtifactRow): ParsedBrowserPreviewEvidenceRow {
  const input = { taskID: row.task_id, evidenceID: row.id }
  if (row.kind !== BROWSER_PREVIEW_EVIDENCE_KIND) {
    throw browserPreviewEvidenceCorruption(input, {
      reason: `unexpected Engine Artifact kind ${row.kind}`,
    })
  }
  const envelope = EngineArtifactEnvelopeSchema.safeParse(row.payload)
  if (!envelope.success || envelope.data.artifact_type !== BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE) {
    throw browserPreviewEvidenceCorruption(input, {
      reason: `transport envelope invalid: ${
        envelope.success ? `unexpected artifact_type ${envelope.data.artifact_type}` : envelope.error.message
      }`,
    })
  }
  const parsed = PersistedBrowserPreviewEvidencePayload.safeParse(envelope.data.payload)
  if (!parsed.success) {
    throw browserPreviewEvidenceCorruption(input, {
      reason: `payload schema invalid: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "payload"} ${issue.message}`)
        .join("; ")}`,
    })
  }
  const payload = parsed.data
  const producer = envelope.data.producer
  if (
    producer.owner_kind !== "core" ||
    producer.component_id !== "browser-preview" ||
    producer.operation_id !== payload.operation_kind
  ) {
    throw browserPreviewEvidenceCorruption(input, { reason: "producer differs from the Browser Preview operation" })
  }
  const operationCapture = StoredBrowserPreviewOperationEvidence.safeParse({
    operation_kind: payload.operation_kind,
    status: payload.status,
    capture: payload.capture,
  })
  if (!operationCapture.success) {
    throw browserPreviewEvidenceCorruption(input, {
      reason: `capture schema invalid: ${operationCapture.error.issues
        .map((issue) => `${issue.path.join(".") || "capture"} ${issue.message}`)
        .join("; ")}`,
    })
  }
  if (payload.operation_kind === "reference-comparison" && payload.status === "passed" && !payload.crop_intent) {
    throw browserPreviewEvidenceCorruption(input, {
      reason: "passed reference-comparison missing crop_intent",
    })
  }
  let resourceRefs: Record<string, TaskArtifactRef>
  try {
    resourceRefs = resolvePreviewResourceRoles(payload.resource_roles, envelope.data.resources)
  } catch (cause) {
    throw browserPreviewEvidenceCorruption(input, { reason: cause instanceof Error ? cause.message : String(cause) })
  }
  return {
    envelope: envelope.data,
    evidence: PersistedBrowserPreviewEvidence.parse({
      id: row.id,
      taskID: row.task_id,
      targetID: payload.target_id,
      viewportID: payload.viewport_id,
      operationKind: payload.operation_kind,
      regionID: payload.region_id,
      stateID: payload.state_id,
      cropIntent: payload.crop_intent,
      resourceRefs,
      status: payload.status,
      summary: payload.summary,
      capture: operationCapture.data.capture,
      diagnostics: payload.diagnostics,
      timeCompleted: payload.time_completed,
      timeCreated: row.time_created,
    }),
  }
}

function findBrowserPreviewEvidenceRowByID(input: {
  taskID: string
  evidenceID: string
}): EngineArtifactRow | undefined {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.evidenceID),
          eq(EngineArtifactTable.kind, BROWSER_PREVIEW_EVIDENCE_KIND),
        ),
      )
      .limit(1)
      .get(),
  )
}

type ReadableBrowserPreviewEvidence = {
  evidence: PersistedBrowserPreviewEvidence
  envelope: z.infer<typeof EngineArtifactEnvelopeSchema>
  bytesByRole: ReadonlyMap<string, Buffer>
  captureRole?: string
}

/**
 * Loads Browser Preview evidence from one already-resolved exact Engine
 * Artifact version. Callers that hold a digest locator must resolve it once
 * and pass that row here; this function never performs an ID-only current-row
 * lookup.
 */
export async function readBrowserPreviewEvidenceByRow(input: {
  projectRoot: string
  row: EngineArtifactRow
}): Promise<ReadableBrowserPreviewEvidence> {
  const { evidence, envelope } = parseBrowserPreviewEvidenceRow(input.row)
  const bytesByRole = await readBrowserPreviewEvidenceResources(input.projectRoot, evidence)
  const captureRole =
    evidence.operationKind === "preview-capture" && evidence.resourceRefs.capture ? "capture" : undefined
  return { evidence, envelope, bytesByRole, captureRole }
}

export async function readBrowserPreviewEvidenceByID(input: {
  projectRoot: string
  taskID: string
  evidenceID: string
}): Promise<ReadableBrowserPreviewEvidence | undefined> {
  const row = findBrowserPreviewEvidenceRowByID(input)
  if (!row) return undefined
  return readBrowserPreviewEvidenceByRow({ projectRoot: input.projectRoot, row })
}

export async function readBrowserPreviewEvidenceCapture(input: {
  projectRoot: string
  taskID: string
  evidenceID: string
}): Promise<Buffer | undefined> {
  const loaded = await readBrowserPreviewEvidenceByID(input)
  if (!loaded || loaded.evidence.operationKind !== "preview-capture") return undefined
  return loaded.captureRole ? loaded.bytesByRole.get(loaded.captureRole) : undefined
}

export async function readBrowserPreviewEvidenceArtifact(input: {
  projectRoot: string
  taskID: string
  evidenceID: string
  artifactName: "source" | "implementation" | "side-by-side" | "diff"
}): Promise<Buffer | undefined> {
  const loaded = await readBrowserPreviewEvidenceByID(input)
  if (!loaded) return undefined
  const keyByName: Record<typeof input.artifactName, string> = {
    source: "source_crop",
    implementation: "implementation_crop",
    "side-by-side": "side_by_side",
    diff: "diff",
  }
  // Whether the role exists is the question; which operation produced it is
  // not. This used to require `operationKind === "reference-comparison"`, so
  // the crops a `scroll-slice-comparison` writes under the very same three
  // roles — `PASSED_EVIDENCE_REQUIREMENTS` demands the identical set from both
  // — were unreachable through the only route that serves them, and the caller
  // got a 404 for bytes that were sitting on disk. An operation that did not
  // produce the requested role still misses the map and still 404s.
  return loaded.bytesByRole.get(keyByName[input.artifactName])
}

async function readBrowserPreviewEvidenceResources(
  projectRoot: string,
  evidence: PersistedBrowserPreviewEvidence,
): Promise<ReadonlyMap<string, Buffer>> {
  const bytesByRole = new Map<string, Buffer>()
  for (const [role, resource] of Object.entries(evidence.resourceRefs)) {
    try {
      const bytes = await readTaskArtifactRef({
        projectID: requireTask(evidence.taskID).project_id,
        projectDirectory: projectRoot,
        taskID: evidence.taskID,
        ref: resource,
      })
      bytesByRole.set(role, Buffer.from(bytes))
    } catch (error) {
      throw browserPreviewEvidenceCorruption(evidence, {
        reason: `resource role ${role} unreadable: ${error instanceof Error ? error.message : String(error)}`,
        artifactPath: `${resource.tree}/${resource.path}`,
      })
    }
  }
  if (evidence.status === "passed") {
    // Same table the write path checks, so a read can never demand a role the
    // writer was not required to produce.
    for (const key of PASSED_EVIDENCE_REQUIREMENTS[evidence.operationKind].artifacts) {
      if (!bytesByRole.has(key)) {
        throw browserPreviewEvidenceCorruption(evidence, {
          reason: `passed ${evidence.operationKind} missing required resource role: ${key}`,
        })
      }
    }
  }
  if (evidence.status === "passed" && bytesByRole.size === 0) {
    throw browserPreviewEvidenceCorruption(evidence, {
      reason: "passed evidence has no resources",
    })
  }
  return bytesByRole
}

export function publicBrowserPreviewEvidence(
  evidence: PersistedBrowserPreviewEvidence,
  captureAvailable: boolean,
): PublicBrowserPreviewEvidence {
  return PublicBrowserPreviewEvidence.parse({
    id: evidence.id,
    taskID: evidence.taskID,
    targetID: evidence.targetID,
    viewportID: evidence.viewportID,
    operationKind: evidence.operationKind,
    regionID: evidence.regionID,
    stateID: evidence.stateID,
    cropIntent: evidence.cropIntent,
    status: evidence.status,
    verificationLevel: browserPreviewVerificationLevel(evidence),
    captureAvailable,
    summary: evidence.summary,
    diagnostics: evidence.diagnostics,
    timeCompleted: evidence.timeCompleted,
    timeCreated: evidence.timeCreated,
  })
}

function resolveBrowserPreviewTargetCanonicalUrl(
  taskID: string,
  locator: EngineArtifactLocator,
): string | undefined {
  const payload = Database.use((db) => {
    const current = db
      .select({ payload: EngineArtifactTable.payload })
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.id, locator.artifact_id),
          eq(EngineArtifactTable.task_id, taskID),
          eq(EngineArtifactTable.kind, BROWSER_PREVIEW_TARGET_KIND),
          eq(EngineArtifactTable.catalog_revision, locator.catalog_revision),
          eq(EngineArtifactTable.payload_sha256, locator.expected_sha256),
        ),
      )
      .get()
    if (current) return current.payload
    return db
      .select({ payload: EngineArtifactVersionTable.payload })
      .from(EngineArtifactVersionTable)
      .where(
        and(
          eq(EngineArtifactVersionTable.artifact_id, locator.artifact_id),
          eq(EngineArtifactVersionTable.task_id, taskID),
          eq(EngineArtifactVersionTable.kind, BROWSER_PREVIEW_TARGET_KIND),
          eq(EngineArtifactVersionTable.catalog_revision, locator.catalog_revision),
          eq(EngineArtifactVersionTable.payload_sha256, locator.expected_sha256),
        ),
      )
      .get()?.payload
  })
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined
  return canonicalBrowserPreviewUrl((payload as Record<string, unknown>).url)
}

export const BrowserPreviewComparisonEvidence = z.strictObject({
  targetRevision: z.number().int().positive(),
  viewportID: BrowserPreviewViewportID,
  stateID: z.string().min(1),
  regionID: z.string().min(1),
  evidenceID: z.string(),
  status: z.enum(["passed", "failed"]),
})

type EvidenceScope = {
  projectRoot: string
  taskID: string
  targetID: string
  targetLocator: EngineArtifactLocator
  viewports: readonly import("./viewport").BrowserPreviewViewport[]
  signal?: AbortSignal
}

export async function latestBrowserPreviewEvidenceIDs(input: EvidenceScope): Promise<Partial<Record<string, string>>> {
  return (await latestBrowserPreviewEvidence(input, false)).latestEvidenceIDs
}

export async function latestBrowserPreviewEvidence(input: EvidenceScope, includeComparisons = true) {
  const latest: Partial<Record<string, string>> = {}
  const comparisons = new Map<string, z.infer<typeof BrowserPreviewComparisonEvidence>>()
  const currentTargetUrl = resolveBrowserPreviewTargetCanonicalUrl(input.taskID, input.targetLocator)
  if (!currentTargetUrl) return { latestEvidenceIDs: latest, latestComparisonEvidence: [] }
  const targetUrlByRevision = new Map<string, string | undefined>([
    [`${input.targetLocator.catalog_revision}:${input.targetLocator.expected_sha256}`, currentTargetUrl],
  ])
  const rows = Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(eq(EngineArtifactTable.task_id, input.taskID), eq(EngineArtifactTable.kind, BROWSER_PREVIEW_EVIDENCE_KIND)),
      )
      .orderBy(desc(EngineArtifactTable.time_created), desc(EngineArtifactTable.id))
      .all(),
  )
  for (const row of rows) {
    input.signal?.throwIfAborted()
    const meta = sqlEvidenceMeta(row.payload)
    if (meta?.targetID !== input.targetID) continue
    if (meta.operation === "reference-comparison") {
      // Comparisons describe the exact target revision. Unlike a page capture,
      // an identical URL and viewport on a later revision cannot qualify.
      if (!includeComparisons || meta.targetLocator.catalog_revision !== input.targetLocator.catalog_revision ||
          meta.targetLocator.expected_sha256 !== input.targetLocator.expected_sha256 || !meta.regionID) continue
      const viewport = input.viewports.find(item => item.id === meta.viewportID)
      if (!viewport) continue
      const stateID = meta.stateID ?? "default"
      const key = browserPreviewRegionIdentityKey({ viewport_id: viewport.id, state_id: stateID, region_id: meta.regionID })
      if (comparisons.has(key)) continue
      const { evidence } = await readBrowserPreviewEvidenceByRow({ projectRoot: input.projectRoot, row })
      if (evidence.operationKind !== "reference-comparison") continue
      comparisons.set(key, {
        targetRevision: meta.targetLocator.catalog_revision,
        viewportID: viewport.id, stateID, regionID: meta.regionID, evidenceID: row.id, status: evidence.status,
      })
      continue
    }
    if (latest[meta.viewportID]) continue
    const revisionKey = `${meta.targetLocator.catalog_revision}:${meta.targetLocator.expected_sha256}`
    let recordedTargetUrl: string | undefined
    if (targetUrlByRevision.has(revisionKey)) {
      recordedTargetUrl = targetUrlByRevision.get(revisionKey)
    } else {
      recordedTargetUrl = resolveBrowserPreviewTargetCanonicalUrl(input.taskID, meta.targetLocator)
      targetUrlByRevision.set(revisionKey, recordedTargetUrl)
    }
    if (recordedTargetUrl !== currentTargetUrl) continue
    const { evidence: readable } = await readBrowserPreviewEvidenceByRow({ projectRoot: input.projectRoot, row })
    if (readable.operationKind !== "preview-capture" || browserPreviewVerificationLevel(readable) !== "verification") continue
    // The immutable capture contract is target identity + canonical URL + named
    // viewport dimensions. Display labels and unrelated viewports do not invalidate it.
    const preset = input.viewports.find((item) => item.id === meta.viewportID)
    const { requested_viewport: requested, viewport: actual } = readable.capture
    if (
      !preset ||
      !actual ||
      actual.capped ||
      !requested ||
      requested.width !== preset.width ||
      requested.height !== preset.height ||
      actual.width !== preset.width ||
      actual.height !== preset.height
    )
      continue
    latest[meta.viewportID] = row.id
  }
  return { latestEvidenceIDs: latest, latestComparisonEvidence: [...comparisons.values()] }
}

function sqlEvidenceMeta(payload: unknown) {
  const envelope = EngineArtifactEnvelopeSchema.safeParse(payload)
  if (!envelope.success || envelope.data.artifact_type !== BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE) return undefined
  const record = envelope.data.payload as Record<string, unknown>
  const operation = record.operation_kind
  if (operation !== "preview-capture" && operation !== "reference-comparison") return undefined
  const targetID = typeof record.target_id === "string" ? record.target_id : undefined
  const viewportID = typeof record.viewport_id === "string" ? record.viewport_id : undefined
  if (!targetID || !viewportID) return undefined
  const [source] = envelope.data.source_artifact_locators
  if (source?.source !== "engine_artifact" || source.artifact_id !== targetID) return undefined
  return {
    targetID, viewportID, targetLocator: source, operation,
    regionID: typeof record.region_id === "string" ? record.region_id : undefined,
    stateID: typeof record.state_id === "string" ? record.state_id : undefined,
  }
}
