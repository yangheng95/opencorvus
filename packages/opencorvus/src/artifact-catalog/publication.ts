import { compareTaskArtifactPathsByUTF8, type TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import { compareCodeUnits, stableJSON } from "./model"
import { Identifier } from "@/id/id"
import { Database, eq } from "@/storage/db"
import { EngineTaskTable, EngineArtifactTable } from "@/engine/engine.sql"
import { taskDeletedInTransaction } from "@/engine/store"
import { isTaskStoppingInTransaction } from "@/engine/task-stop-fence"
import { type TaskToolExecutionScope } from "@/tool/task-tool-execution-scope"
import {
  type EngineArtifactPublishRequest,
  type EngineArtifactPublishResult,
  EngineArtifactPublishInputSchema,
  EngineArtifactEnvelopeSchema,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { assertArtifactPublicationAuthority } from "@/expert-squad/artifact-publication-authority"
import { verifyTaskArtifactRefs } from "@/task-artifact/store"
import { artifactPackageRevision } from "@/session/runtime-contract"
import { insertEngineArtifact } from "@/engine/artifact"
import { exactEngineArtifactLocator } from "./engine-read"

function compareResourcePath(
  left: Pick<TaskArtifactRef, "tree" | "path">,
  right: Pick<TaskArtifactRef, "tree" | "path">,
) {
  return compareTaskArtifactPathsByUTF8(left.tree, right.tree) || compareTaskArtifactPathsByUTF8(left.path, right.path)
}

function compareResource(left: TaskArtifactRef, right: TaskArtifactRef): number {
  return compareCodeUnits(left.snapshot.snapshot_id, right.snapshot.snapshot_id) || compareResourcePath(left, right)
}

function idempotentExpertPublicationIdentity(input: {
  taskID: string
  label: string
  envelope: import("@opencorvus-ai/plugin/artifact-catalog").EngineArtifactEnvelope
}) {
  const producer = input.envelope.producer
  if (producer.owner_kind !== "projected-scheduler" && producer.owner_kind !== "projected-worker") {
    throw new Error("idempotent package publication requires a projected scheduler or worker producer")
  }
  const semantic = {
    task_id: input.taskID,
    label: input.label,
    artifact_type: input.envelope.artifact_type,
    schema_version: input.envelope.schema_version,
    owner: {
      owner_kind: producer.owner_kind,
      expert_squad_id: producer.expert_squad_id,
      agent_id: producer.agent_id,
      projection_hash: producer.projection_hash,
    },
    payload: input.envelope.payload,
    resources: input.envelope.resources
      .map((resource) => ({
        tree: resource.tree,
        path: resource.path,
        media_type: resource.media_type,
        bytes: resource.bytes,
        sha256: resource.sha256,
      }))
      .sort((left, right) => compareResourcePath(left, right) || compareCodeUnits(stableJSON(left), stableJSON(right))),
    source_artifact_locators: input.envelope.source_artifact_locators,
  }
  const canonical = stableJSON(semantic)
  return {
    artifactID: Identifier.deterministic("artifact", canonical),
    canonical,
  }
}

export class EngineArtifactIdentityCollisionError extends Error {
  override readonly name = "EngineArtifactIdentityCollisionError"
  readonly code = "ENGINE_ARTIFACT_IDENTITY_COLLISION"

  constructor(readonly artifactID: string) {
    super(`Compact Engine Artifact identity ${artifactID} is already bound to different canonical material`)
  }
}

export class TaskArtifactPublicationClosedError extends Error {
  override readonly name = "TaskArtifactPublicationClosedError"
  readonly code = "TASK_ARTIFACT_PUBLICATION_CLOSED"

  constructor(
    readonly taskID: string,
    readonly reason: string,
  ) {
    super(`Task ${taskID} ${reason}; new expert Artifact publication is closed`)
  }
}

function assertExpertArtifactPublicationOpenInTransaction(db: Database.TxOrDb, taskID: string): void {
  const persisted = db
    .select({ id: EngineTaskTable.id })
    .from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, taskID))
    .get()
  if (!persisted) throw new Error(`engineArtifacts.publish Task ${taskID} does not exist`)
  if (taskDeletedInTransaction(db, taskID)) {
    throw new TaskArtifactPublicationClosedError(taskID, "was deleted")
  }
  if (isTaskStoppingInTransaction(db, taskID)) {
    throw new TaskArtifactPublicationClosedError(taskID, "is stopping")
  }
}

export async function publishExpertArtifact(input: {
  scope: TaskToolExecutionScope
  artifact: EngineArtifactPublishRequest
  observedArtifactLocators?: readonly import("@opencorvus-ai/plugin/artifact-catalog").ArtifactReadLocator[]
  selectedArtifactLocators?: readonly import("@opencorvus-ai/plugin/artifact-catalog").ArtifactReadLocator[]
}): Promise<EngineArtifactPublishResult> {
  const artifact = EngineArtifactPublishInputSchema.parse(input.artifact)
  if (!artifact.artifact_type.startsWith(`${input.scope.owner.expertSquadID}/`)) {
    throw new Error(`engineArtifacts.publish artifact_type must be namespaced by ${input.scope.owner.expertSquadID}/`)
  }
  await assertArtifactPublicationAuthority(input.scope, artifact.artifact_type)
  const resources = [...artifact.resources].sort(compareResource)
  const observedArtifactLocators = [...(input.observedArtifactLocators ?? [])].sort((left, right) =>
    compareCodeUnits(stableJSON(left), stableJSON(right)),
  )
  const observedKeys = new Set(observedArtifactLocators.map(stableJSON))
  const selectedKeys = new Set((input.selectedArtifactLocators ?? []).map(stableJSON))
  const sourceArtifactLocators = [...artifact.source_artifact_locators].sort((left, right) =>
    compareCodeUnits(stableJSON(left), stableJSON(right)),
  )
  for (const source of sourceArtifactLocators) {
    if (!observedKeys.has(stableJSON(source))) {
      throw new Error(
        `engineArtifacts.publish source locator was not completely read before this publication: ${stableJSON(source)}`,
      )
    }
    if (!selectedKeys.has(stableJSON(source))) {
      throw new Error(
        `engineArtifacts.publish source locator was not selected before this publication: ${stableJSON(source)}`,
      )
    }
  }
  for (const [index, resource] of resources.entries()) {
    if (resource.snapshot.task_id !== input.scope.taskID) {
      throw new Error(`engineArtifacts.publish resource ${resource.path} belongs to another Task`)
    }
    if (index > 0 && compareResource(resources[index - 1]!, resource) === 0) {
      throw new Error(`engineArtifacts.publish resource ${resource.tree}/${resource.path} is duplicated`)
    }
  }
  await verifyTaskArtifactRefs({
    projectID: input.scope.projectID,
    projectDirectory: input.scope.projectDirectory,
    taskID: input.scope.taskID,
    refs: resources,
  })
  const packageRevision = artifactPackageRevision(input.scope.owner.packageRevision)
  const envelope = EngineArtifactEnvelopeSchema.parse({
    artifact_type: artifact.artifact_type,
    schema_version: artifact.schema_version,
    producer: {
      owner_kind: input.scope.owner.kind,
      expert_squad_id: input.scope.owner.expertSquadID,
      package_revision: packageRevision,
      agent_id: input.scope.owner.agentID,
      projection_hash: input.scope.owner.projectionHash,
      session_id: input.scope.sessionID,
      message_id: input.scope.messageID,
      tool_call_id: input.scope.toolCallID,
    },
    payload: artifact.payload,
    resources,
    observed_artifact_locators: observedArtifactLocators,
    source_artifact_locators: sourceArtifactLocators,
  })
  const artifactID = Database.transaction((db) => {
    if (artifact.idempotent) {
      const identity = idempotentExpertPublicationIdentity({
        taskID: input.scope.taskID,
        label: artifact.label,
        envelope,
      })
      const existing = db
        .select()
        .from(EngineArtifactTable)
        .where(eq(EngineArtifactTable.id, identity.artifactID))
        .get()
      if (existing) {
        let exactReplay = false
        if (existing.task_id === input.scope.taskID && existing.kind === "expert_output") {
          try {
            const existingEnvelope = EngineArtifactEnvelopeSchema.parse(existing.payload)
            const existingIdentity = idempotentExpertPublicationIdentity({
              taskID: existing.task_id,
              label: existing.label,
              envelope: existingEnvelope,
            })
            exactReplay = existingIdentity.canonical === identity.canonical
          } catch {
            exactReplay = false
          }
        }
        if (!exactReplay) {
          throw new EngineArtifactIdentityCollisionError(identity.artifactID)
        }
        return existing.id
      }
      assertExpertArtifactPublicationOpenInTransaction(db, input.scope.taskID)
      return insertEngineArtifact(db, {
        id: identity.artifactID,
        taskID: input.scope.taskID,
        kind: "expert_output",
        label: artifact.label,
        payload: envelope,
      })
    }
    assertExpertArtifactPublicationOpenInTransaction(db, input.scope.taskID)
    return insertEngineArtifact(db, {
      id: Identifier.ascending("artifact"),
      taskID: input.scope.taskID,
      kind: "expert_output",
      label: artifact.label,
      payload: envelope,
    })
  })
  const locator = exactEngineArtifactLocator({ taskID: input.scope.taskID, artifactID })
  return {
    locator,
    sha256: locator.expected_sha256,
  }
}
