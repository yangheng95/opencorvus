import { Identifier } from "@/id/id"
import { recordEngineArtifact } from "@/engine/artifact"
import {
  FactCheckIncompleteArtifactSchema,
  FactCheckReviewArtifactSchema,
  validateFactCheckReviewSemantics,
  validateFactCheckReviewTargetMatch,
  type FactCheckReview,
} from "./schema"
import type { ArtifactReadLocator, EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { exactEngineArtifactLocator } from "@/artifact-catalog"

export interface RecordFactCheckReviewInput {
  taskID: string
  targetSessionID: string
  targetAgent: string
  targetMessageID: string
  targetMessageContentHash: string
  invokedByOrchestratorSessionID: string
  factCheckSessionID: string
  observedArtifactLocators: ArtifactReadLocator[]
  sourceArtifactLocators: ArtifactReadLocator[]
  review: FactCheckReview
  now?: number
}

export function recordFactCheckReview(input: RecordFactCheckReviewInput): string {
  const id = Identifier.ascending("artifact")
  const now = input.now ?? Date.now()
  const payload = FactCheckReviewArtifactSchema.parse({
    target_session_id: input.targetSessionID,
    target_agent: input.targetAgent,
    target_message_id: input.targetMessageID,
    target_message_content_hash: input.targetMessageContentHash,
    invoked_by_orchestrator_session_id: input.invokedByOrchestratorSessionID,
    fact_check_session_id: input.factCheckSessionID,
    observed_artifact_locators: input.observedArtifactLocators,
    source_artifact_locators: input.sourceArtifactLocators,
    review: input.review,
  })
  const targetError = validateFactCheckReviewTargetMatch(payload, payload.review.scope)
  if (targetError) {
    throw new Error(`FactCheckReview failed target validation: ${targetError}`)
  }
  const semanticError = validateFactCheckReviewSemantics(payload.review)
  if (semanticError) {
    throw new Error(`FactCheckReview failed semantic validation: ${semanticError}`)
  }
  recordEngineArtifact({
    id,
    taskID: input.taskID,
    kind: "fact_check_review",
    label: `fact-check-${payload.review.overall_verdict}`,
    payload: payload as unknown as Record<string, unknown>,
    timeCreated: now,
  })
  return id
}

export interface RecordFactCheckIncompleteInput {
  taskID: string
  targetSessionID: string
  targetAgent: string
  targetMessageID: string
  targetMessageContentHash: string
  invokedByOrchestratorSessionID: string
  factCheckSessionID: string
  finalMessageID: string
  observedArtifactLocators: ArtifactReadLocator[]
  sourceArtifactLocators: ArtifactReadLocator[]
  reason: "review_not_published" | "review_scope_mismatch"
  now?: number
}

export function recordFactCheckIncomplete(input: RecordFactCheckIncompleteInput): EngineArtifactLocator {
  const payload = FactCheckIncompleteArtifactSchema.parse({
    target_session_id: input.targetSessionID,
    target_agent: input.targetAgent,
    target_message_id: input.targetMessageID,
    target_message_content_hash: input.targetMessageContentHash,
    invoked_by_orchestrator_session_id: input.invokedByOrchestratorSessionID,
    fact_check_session_id: input.factCheckSessionID,
    final_message_id: input.finalMessageID,
    reason: input.reason,
    observed_artifact_locators: input.observedArtifactLocators,
    source_artifact_locators: input.sourceArtifactLocators,
  })
  const artifactID = recordEngineArtifact({
    taskID: input.taskID,
    kind: "fact_check_incomplete",
    label: "fact-check-incomplete",
    payload: payload as unknown as Record<string, unknown>,
    timeCreated: input.now,
  })
  return exactEngineArtifactLocator({ taskID: input.taskID, artifactID })
}
