import type { EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import type { BrowserPreviewCropIntent as BrowserPreviewCropIntentValue } from "./region-schema"
import z from "zod"
import { EngineArtifactEnvelopeSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import {
  publishEngineArtifactResources,
  withTaskArtifactPublication,
  discardEngineArtifactResources,
} from "@/task-artifact/store"
import { Identifier } from "@/id/id"
import { Database } from "@/storage/db"
import { insertEngineArtifact } from "@/engine/artifact"
import {
  BROWSER_PREVIEW_EVIDENCE_KIND,
  BrowserPreviewEvidenceOperationKind,
  BrowserPreviewEvidenceStatus,
  BrowserPreviewOperationEvidence,
  PASSED_EVIDENCE_REQUIREMENTS,
  resolvePreviewResourceRoles,
} from "./persist.schema"
import { EngineProtocol } from "@/engine/protocol"
import { Event } from "@/engine/model"
import { requireTask } from "@/engine/store"
import {
  toBrowserPreviewRuntimeRelativePath,
  collectRuntimePathRefs,
  resolveBrowserPreviewRuntimeRelativePath,
  stripBrowserPreviewCaptureTransport,
} from "./persist.paths"
import path from "node:path"
import { browserPreviewResourceMediaType, comparisonSourceArtifact, sameTaskArtifactRef } from "./persist.resources"
import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "@/engine/artifact-catalog-constants"

export type PersistBrowserPreviewEvidenceInput = {
  projectRoot: string
  taskID: string
  targetID: string
  targetLocator: EngineArtifactLocator
  viewportID: string
  operationKind: "preview-capture" | "reference-comparison" | "scroll-slice-comparison" | "layout-geometry"
  regionID?: string
  stateID?: string
  cropIntent?: BrowserPreviewCropIntentValue
  manifestPath: string
  artifactPaths?: Record<string, string | undefined>
  status: "passed" | "failed"
  summary: string
  capture?: unknown
  diagnostics: string[]
  now?: number
}

type PreparedBrowserPreviewEvidence = Readonly<{
  id: string
  input: PersistBrowserPreviewEvidenceInput
  now: number
  envelope: z.infer<typeof EngineArtifactEnvelopeSchema>
}>

export async function persistBrowserPreviewEvidence(
  input: PersistBrowserPreviewEvidenceInput,
  signal?: AbortSignal,
): Promise<string> {
  const id = Identifier.ascending("artifact")
  await persistBrowserPreviewEvidenceBatch([{ id, input }], signal)
  return id
}

export async function persistBrowserPreviewEvidenceBatch(
  entries: readonly { id: string; input: PersistBrowserPreviewEvidenceInput }[],
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted()
  // Only a waiting caller can retire early. Once admitted we must drain
  // preparation and compensation before the caller removes its staging tree.
  const waiting = Promise.withResolvers<void>()
  const cancelWait = () => waiting.reject(signal?.reason)
  signal?.addEventListener("abort", cancelWait, { once: true })
  const publication = withTaskArtifactPublication(
    entries.map(({ input }) => ({ projectDirectory: input.projectRoot, taskID: input.taskID })),
    () => {
      signal?.removeEventListener("abort", cancelWait)
      return commitBrowserPreviewEvidence(entries, signal)
    },
  )
  try {
    await Promise.race([publication, waiting.promise])
  } finally {
    signal?.removeEventListener("abort", cancelWait)
  }
}

type Acquisition = {
  input: PersistBrowserPreviewEvidenceInput
  resourceSnapshot: Awaited<ReturnType<typeof publishEngineArtifactResources>>
}

async function commitBrowserPreviewEvidence(
  entries: readonly { id: string; input: PersistBrowserPreviewEvidenceInput }[],
  signal?: AbortSignal,
) {
  const prepared: PreparedBrowserPreviewEvidence[] = []
  const acquired: Acquisition[] = []
  try {
    for (const entry of entries) {
      signal?.throwIfAborted()
      prepared.push(await prepareBrowserPreviewEvidence(entry.id, entry.input, acquired))
    }
    // The synchronous Engine transaction is the commit point.
    signal?.throwIfAborted()
    Database.transaction((db) => {
      const taskIDs = new Set<string>()
      for (const item of prepared) {
        const insertedID = insertEngineArtifact(db, {
          id: item.id,
          taskID: item.input.taskID,
          kind: BROWSER_PREVIEW_EVIDENCE_KIND,
          label: "capture",
          payload: item.envelope,
          timeCreated: item.now,
        })
        if (insertedID !== item.id) throw new Error("Browser preview evidence identity changed during persistence")
        taskIDs.add(item.input.taskID)
      }
      for (const taskID of taskIDs) {
        EngineProtocol.emitInTransaction(
          Event.TaskUpdated,
          {
            taskID,
            summary: "Browser preview evidence updated",
          },
          { source: "browser-preview.evidence" },
        )
      }
    })
  } catch (cause) {
    const cleanupFailures: unknown[] = []
    for (const item of acquired.toReversed()) {
      try {
        await discardEngineArtifactResources({
          projectID: requireTask(item.input.taskID).project_id,
          projectDirectory: item.input.projectRoot,
          taskID: item.input.taskID,
          snapshot: item.resourceSnapshot.snapshot,
        })
      } catch (cleanupCause) {
        cleanupFailures.push(cleanupCause)
      }
    }
    if (cleanupFailures.length > 0) {
      throw new AggregateError(
        [cause, ...cleanupFailures],
        "Browser preview evidence persistence and resource cleanup both failed",
      )
    }
    throw cause
  }
}

async function prepareBrowserPreviewEvidence(
  id: string,
  input: PersistBrowserPreviewEvidenceInput,
  acquired: Acquisition[],
): Promise<PreparedBrowserPreviewEvidence> {
  const now = input.now ?? Date.now()
  const projectRoot = input.projectRoot
  if (input.targetLocator.artifact_id !== input.targetID)
    throw new Error("Preview source locator differs from target identity")
  const operationKind = BrowserPreviewEvidenceOperationKind.parse(input.operationKind)
  const status = BrowserPreviewEvidenceStatus.parse(input.status)
  const operationCapture = BrowserPreviewOperationEvidence.parse({
    operation_kind: operationKind,
    status,
    capture: input.capture,
  })
  const artifactPaths = input.artifactPaths
    ? Object.fromEntries(
        Object.entries(input.artifactPaths)
          .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0)
          .map(([key, value]) => [
            z
              .string()
              .regex(/^[a-z][a-z0-9_]*$/)
              .parse(key),
            toBrowserPreviewRuntimeRelativePath(projectRoot, input.taskID, value),
          ]),
      )
    : undefined
  if (status === "passed") {
    const required = PASSED_EVIDENCE_REQUIREMENTS[operationKind]
    if (required.cropIntent && !input.cropIntent) {
      throw new Error(`passed ${operationKind} evidence requires cropIntent`)
    }
    const missing = required.artifacts.filter((key) => !artifactPaths?.[key])
    if (missing.length > 0) {
      throw new Error(
        `passed ${operationKind} evidence requires artifact path(s). received: ${JSON.stringify(
          Object.keys(artifactPaths ?? {}),
        )}, expected to include: ${JSON.stringify(missing)}`,
      )
    }
  }
  if (!input.manifestPath?.trim()) {
    throw new Error("Browser preview evidence requires manifestPath")
  }
  const manifestPath = toBrowserPreviewRuntimeRelativePath(projectRoot, input.taskID, input.manifestPath)
  const rolePaths = new Map<string, string>([["manifest", manifestPath]])
  for (const [role, artifactPath] of Object.entries(artifactPaths ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (role === "manifest" || role === "source_artifact" || role.startsWith("capture_aux_"))
      throw new Error(`preview_resource_role_conflict: reserved role ${role}`)
    rolePaths.set(role, artifactPath)
  }
  const capturePaths = collectRuntimePathRefs(operationCapture.capture).map((artifactPath) =>
    toBrowserPreviewRuntimeRelativePath(projectRoot, input.taskID, artifactPath),
  )
  const previewCapturePath =
    operationCapture.operation_kind === "preview-capture" && operationCapture.capture.captured
      ? toBrowserPreviewRuntimeRelativePath(projectRoot, input.taskID, operationCapture.capture.path)
      : undefined
  if (previewCapturePath) {
    if (rolePaths.has("capture") && rolePaths.get("capture") !== previewCapturePath)
      throw new Error("preview_resource_role_conflict: capture path differs from recorded capture")
    rolePaths.set("capture", previewCapturePath)
  }
  let auxiliaryIndex = 0
  for (const capturePath of capturePaths) {
    if ([...rolePaths.values()].includes(capturePath)) continue
    rolePaths.set(`capture_aux_${String(auxiliaryIndex++).padStart(4, "0")}`, capturePath)
  }
  const uniquePaths: string[] = []
  const pathIndex = new Map<string, number>()
  for (const artifactPath of rolePaths.values()) {
    if (pathIndex.has(artifactPath)) continue
    pathIndex.set(artifactPath, uniquePaths.length)
    uniquePaths.push(artifactPath)
  }
  const resourceRoles: Record<string, number> = Object.fromEntries(
    [...rolePaths].map(([role, artifactPath]) => [role, pathIndex.get(artifactPath)!]),
  )
  resolvePreviewResourceRoles(resourceRoles, uniquePaths)
  const producer = {
    owner_kind: "core" as const,
    component_id: "browser-preview",
    operation_id: operationKind,
  }
  const resourceSnapshot = await publishEngineArtifactResources({
    projectID: requireTask(input.taskID).project_id,
    projectDirectory: projectRoot,
    taskID: input.taskID,
    producer,
    files: uniquePaths.map((artifactPath, index) => ({
      sourcePath: resolveBrowserPreviewRuntimeRelativePath(projectRoot, input.taskID, artifactPath),
      resourcePath: `${String(index).padStart(4, "0")}-${path.basename(artifactPath)}`,
      mediaType: browserPreviewResourceMediaType(artifactPath),
    })),
  })
  acquired.push({ input, resourceSnapshot })
  const resources = [...resourceSnapshot.artifacts]
  const sourceArtifact = comparisonSourceArtifact(operationKind, operationCapture.capture)
  if (sourceArtifact) {
    const existingIndex = resources.findIndex((resource) => sameTaskArtifactRef(resource, sourceArtifact))
    resourceRoles.source_artifact = existingIndex >= 0 ? existingIndex : resources.push(sourceArtifact) - 1
  }
  const envelope = EngineArtifactEnvelopeSchema.parse({
    artifact_type: BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE,
    schema_version: 1,
    producer,
    payload: {
      target_id: input.targetID,
      viewport_id: input.viewportID,
      operation_kind: operationKind,
      ...(input.regionID ? { region_id: input.regionID } : {}),
      ...(input.stateID ? { state_id: input.stateID } : {}),
      ...(input.cropIntent ? { crop_intent: input.cropIntent } : {}),
      resource_roles: resourceRoles,
      status,
      summary: input.summary,
      capture: stripBrowserPreviewCaptureTransport(operationCapture.capture),
      diagnostics: input.diagnostics,
      time_completed: now,
    },
    resources,
    observed_artifact_locators: [input.targetLocator],
    source_artifact_locators: [input.targetLocator],
  })
  return { id, input, now, envelope }
}
