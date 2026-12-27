import { Identifier } from "@/id/id"
import { isDeepStrictEqual } from "node:util"
import { Database, eq } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import { insertEngineArtifact, recordEngineArtifact } from "./artifact"
import { assertEngineArtifactPayloadIdentity } from "./artifact-catalog-metadata"
import { findGoal } from "./store"
import {
  ResearchBriefSchema,
  validateResearchBriefIntegrity,
  validateResearchBriefTaskBoundary,
  type ResearchBrief,
} from "@/research/schema"
import { ResearchPartialDraftSchema, type ResearchPartialDraft } from "@/research/output-tools"
import { ArtifactConsumptionProvenanceSchema, EngineArtifactEnvelopeSchema, type ArtifactReadLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import type { TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import { FRONTEND_RESEARCH_BRIEF_ARTIFACT_TYPE, FRONTEND_RESEARCH_BRIEF_PRODUCER } from "./artifact-catalog-constants"
import {
  FrontendResearchBriefArtifactPayloadSchema,
  parseFrontendResearchBriefArtifactEnvelope,
  type FrontendResearchVisualEvidence,
} from "@/research/frontend-research-artifact"

export function artifactConsumptionProvenance(input: {
  observedArtifactLocators?: readonly ArtifactReadLocator[]
  sourceArtifactLocators?: readonly ArtifactReadLocator[]
}) {
  return ArtifactConsumptionProvenanceSchema.parse({
    observed_artifact_locators: input.observedArtifactLocators ?? [],
    source_artifact_locators: input.sourceArtifactLocators ?? [],
  })
}

function persistResearchBrief(
  db: Database.TxOrDb,
  input: {
    taskID: string
    goalID?: string
    dispatchID?: string
    brief: ResearchBrief
    observedArtifactLocators?: ArtifactReadLocator[]
    sourceArtifactLocators?: ArtifactReadLocator[]
    now: number
  },
) {
  return persistResearchBriefArtifact(db, {
    ...input,
    kind: "research_brief",
  })
}

function persistFrontendResearchBrief(
  db: Database.TxOrDb,
  input: {
    taskID: string
    goalID?: string
    dispatchID?: string
    brief: ResearchBrief
    observedArtifactLocators?: ArtifactReadLocator[]
    sourceArtifactLocators?: ArtifactReadLocator[]
    artifactResources: {
      resources: readonly TaskArtifactRef[]
      resourceRoles: {
        full_markdown: number
        evidence_json: number
        citation_map: number
      }
      visualEvidence: readonly FrontendResearchVisualEvidence[]
    }
    now: number
  },
) {
  return persistResearchBriefArtifact(db, {
    ...input,
    kind: "frontend_research_brief",
  })
}

export class ResearchArtifactContractError extends Error {
  readonly issues: readonly {
    code: "research_brief_integrity" | "research_brief_task_boundary"
    path: readonly (string | number)[]
    message: string
  }[]

  constructor(input: {
    artifactKind: "research_brief" | "frontend_research_brief"
    code: "research_brief_integrity" | "research_brief_task_boundary"
    path: readonly (string | number)[]
    message: string
  }) {
    super(`${input.artifactKind}: ${input.message}`)
    this.name = "ResearchArtifactContractError"
    this.issues = [
      {
        code: input.code,
        path: [...input.path],
        message: input.message,
      },
    ]
  }
}

type ResearchBriefArtifactPersistenceInput = {
  taskID: string
  goalID?: string
  dispatchID?: string
  brief: ResearchBrief
  observedArtifactLocators?: ArtifactReadLocator[]
  sourceArtifactLocators?: ArtifactReadLocator[]
  now: number
} & (
  | {
      kind: "research_brief"
      artifactResources?: never
    }
  | {
      kind: "frontend_research_brief"
      artifactResources: {
        resources: readonly TaskArtifactRef[]
        resourceRoles: {
          full_markdown: number
          evidence_json: number
          citation_map: number
        }
        visualEvidence: readonly FrontendResearchVisualEvidence[]
      }
    }
)

function persistResearchBriefArtifact(db: Database.TxOrDb, input: ResearchBriefArtifactPersistenceInput) {
  if (input.goalID) {
    const goal = findGoal(input.goalID)
    if (!goal || goal.task_id !== input.taskID) {
      throw new ResearchArtifactContractError({
        artifactKind: input.kind,
        code: "research_brief_task_boundary",
        path: ["goal_id"],
        message: `Goal ${input.goalID} is missing or belongs to another Task`,
      })
    }
  }
  const brief = ResearchBriefSchema.parse(input.brief)
  const integrityError = validateResearchBriefIntegrity(brief)
  if (integrityError) {
    throw new ResearchArtifactContractError({
      artifactKind: input.kind,
      code: "research_brief_integrity",
      path: [],
      message: integrityError,
    })
  }
  const boundaryError = validateResearchBriefTaskBoundary(brief, input.taskID)
  if (boundaryError) {
    throw new ResearchArtifactContractError({
      artifactKind: input.kind,
      code: "research_brief_task_boundary",
      path: ["bundle"],
      message: boundaryError,
    })
  }
  const id = Identifier.deterministic(
    "artifact",
    `opencorvus.research-brief.publication.v1\0${input.taskID}\0${input.kind}\0${input.dispatchID ?? ""}\0${brief.metadata.research_session_id}\0${brief.metadata.created_for_message_id}`,
  )
  const provenance = artifactConsumptionProvenance(input)
  const payload =
    input.kind === "frontend_research_brief"
      ? parseFrontendResearchBriefArtifactEnvelope(
          EngineArtifactEnvelopeSchema.parse({
            artifact_type: FRONTEND_RESEARCH_BRIEF_ARTIFACT_TYPE,
            schema_version: 1,
            producer: FRONTEND_RESEARCH_BRIEF_PRODUCER,
            payload: FrontendResearchBriefArtifactPayloadSchema.parse({
              goal_id: input.goalID ?? null,
              brief,
              resource_roles: input.artifactResources.resourceRoles,
              visual_evidence: input.artifactResources.visualEvidence,
            }),
            resources: input.artifactResources.resources,
            ...provenance,
          }),
        ).envelope
      : {
          goal_id: input.goalID ?? null,
          ...brief,
          ...provenance,
        }
  return insertOrReuseExactEngineArtifact(db, {
    id,
    taskID: input.taskID,
    kind: input.kind,
    label: input.kind === "research_brief" ? "ResearchBrief" : "FrontendResearchBrief",
    payload,
    timeCreated: input.now,
  }).id
}

export function persistTaskResearchBrief(input: {
  taskID: string
  goalID?: string
  dispatchID?: string
  brief: ResearchBrief
  observedArtifactLocators?: ArtifactReadLocator[]
  sourceArtifactLocators?: ArtifactReadLocator[]
  now?: number
}) {
  return Database.use((db) =>
    persistResearchBrief(db, {
      taskID: input.taskID,
      goalID: input.goalID,
      dispatchID: input.dispatchID,
      brief: input.brief,
      observedArtifactLocators: input.observedArtifactLocators,
      sourceArtifactLocators: input.sourceArtifactLocators,
      now: input.now ?? Date.now(),
    }),
  )
}

export function persistTaskFrontendResearchBrief(input: {
  taskID: string
  goalID?: string
  dispatchID?: string
  brief: ResearchBrief
  observedArtifactLocators?: ArtifactReadLocator[]
  sourceArtifactLocators?: ArtifactReadLocator[]
  artifactResources: {
    resources: readonly TaskArtifactRef[]
    resourceRoles: {
      full_markdown: number
      evidence_json: number
      citation_map: number
    }
    visualEvidence: readonly FrontendResearchVisualEvidence[]
  }
  now?: number
}) {
  return Database.use((db) =>
    persistFrontendResearchBrief(db, {
      taskID: input.taskID,
      goalID: input.goalID,
      dispatchID: input.dispatchID,
      brief: input.brief,
      observedArtifactLocators: input.observedArtifactLocators,
      sourceArtifactLocators: input.sourceArtifactLocators,
      artifactResources: input.artifactResources,
      now: input.now ?? Date.now(),
    }),
  )
}

export function persistTaskResearchPartial(input: {
  taskID: string
  goalID?: string
  kind: "research_brief" | "frontend_research_brief"
  sessionID: string
  finalMessageID: string
  missing: string[]
  draft: ResearchPartialDraft
  observedArtifactLocators?: ArtifactReadLocator[]
  sourceArtifactLocators?: ArtifactReadLocator[]
  now?: number
}) {
  if (input.goalID) {
    const goal = findGoal(input.goalID)
    if (!goal || goal.task_id !== input.taskID) {
      throw new ResearchArtifactContractError({
        artifactKind: input.kind,
        code: "research_brief_task_boundary",
        path: ["goal_id"],
        message: `Goal ${input.goalID} is missing or belongs to another Task`,
      })
    }
  }
  const draft = ResearchPartialDraftSchema.parse(input.draft)
  const provenance = artifactConsumptionProvenance(input)
  return recordEngineArtifact({
    taskID: input.taskID,
    kind: input.kind,
    label: "partial",
    payload: {
      status: "partial",
      goal_id: input.goalID ?? null,
      session_id: input.sessionID,
      final_message_id: input.finalMessageID,
      ...provenance,
      missing: [...input.missing],
      draft,
    },
    timeCreated: input.now ?? Date.now(),
  })
}

export function insertOrReuseExactEngineArtifact(
  db: Database.TxOrDb,
  input: Parameters<typeof insertEngineArtifact>[1] & { id: string },
): { id: string; inserted: boolean } {
  const existing = db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, input.id)).get()
  if (!existing) return { id: insertEngineArtifact(db, input), inserted: true }
  assertEngineArtifactPayloadIdentity({
    id: existing.id,
    kind: existing.kind,
    payload: existing.payload,
    payloadSHA256: existing.payload_sha256,
    payloadBytes: existing.payload_bytes,
  })
  if (
    existing.task_id !== input.taskID ||
    existing.kind !== input.kind ||
    existing.label !== input.label ||
    !isDeepStrictEqual(existing.payload, JSON.parse(JSON.stringify(input.payload)))
  ) {
    throw new Error(`Engine Artifact ${input.id} exact publication identity drift`)
  }
  return { id: existing.id, inserted: false }
}
