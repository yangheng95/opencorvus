import z from "zod"
import { insertEngineArtifact } from "@/engine/artifact"
import { assertTaskAssistantProducerMessage } from "@/engine/producer-turn"
import { artifactProvenanceForAgentTurnInTransaction, completedToolIdentityForTurnInTransaction } from "@/agent/artifact-provenance-facts"
import { Database } from "@/storage/db"
import { VisualReviewSchema, type VisualReview } from "./schema"
import {
  ArtifactConsumptionProvenanceSchema,
  ArtifactReadLocatorSchema,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { artifactCatalogAuthority, readTaskArtifact } from "@/artifact-catalog"
import { assertCurrentDeliverySliceRevisionIDs, requireTask } from "@/engine/store"
import { Identifier } from "@/id/id"

export const VisualReviewArtifactPayloadSchema =
  ArtifactConsumptionProvenanceSchema.safeExtend({
    session_id: z.string().min(1),
    final_message_id: z.string().min(1),
    goal_ids: z.array(Identifier.schema("goal")),
    evidence_artifact_locators: z.array(ArtifactReadLocatorSchema),
    review: VisualReviewSchema,
    completeness_findings: z.array(z.string()),
    judgment_tool: z
      .object({
        message_id: z.string().min(1),
        part_id: z.string().min(1),
        call_id: z.string().min(1),
      })
      .strict()
      .optional(),
  })

type VisualReviewArtifactPayload = z.infer<typeof VisualReviewArtifactPayloadSchema>

export type VisualReviewArtifact = {
  id: string
  taskID: string
  payload: VisualReviewArtifactPayload
  timeCreated: number
}

export async function persistVisualReview(input: {
  taskID: string
  sessionID: string
  finalMessageID: string
  goalIDs: string[]
  review: VisualReview
  completenessFindings: string[]
  now?: number
}): Promise<string> {
  const { taskID, sessionID, finalMessageID, review } = input
  const authority = artifactCatalogAuthority(taskID)
  const { observedArtifactLocators, sourceArtifactLocators } = Database.readSnapshot(db =>
    artifactProvenanceForAgentTurnInTransaction(db, sessionID, finalMessageID),
  )
  for (const locator of sourceArtifactLocators) {
    await readTaskArtifact({ authority, read: { locator, byte_offset: 0, max_bytes: 1 } })
  }
  return Database.immediateTransaction(db => {
    assertTaskAssistantProducerMessage({
      taskID, sessionID, messageID: finalMessageID, expectedSessionKind: "visual-qa", requireCompleted: true,
    })
    if (requireTask(taskID).project_id !== authority.projectID) {
      throw new Error(`VisualReview Task ${taskID} changed project during evidence verification`)
    }
    const goalIDs = assertCurrentDeliverySliceRevisionIDs({
      taskID, deliverySliceRevisionIDs: [...new Set(input.goalIDs)], subject: "VisualReview",
    })
    const judgment = review.accepted === undefined ? undefined : completedToolIdentityForTurnInTransaction(db, {
      sessionID, finalMessageID, tool: "update_visual_qa_judgment",
      args: { accepted: review.accepted, summary: review.summary },
    })
    return insertEngineArtifact(db, {
      taskID,
      kind: "visual_review",
      label: review.accepted === undefined ? "judgment-not-recorded" : `accepted-${review.accepted}`,
      payload: {
        session_id: sessionID,
        final_message_id: finalMessageID,
        goal_ids: goalIDs,
        evidence_artifact_locators: sourceArtifactLocators,
        observed_artifact_locators: observedArtifactLocators,
        source_artifact_locators: sourceArtifactLocators,
        review,
        completeness_findings: input.completenessFindings,
        ...(judgment && { judgment_tool: judgment }),
      },
      timeCreated: input.now,
    })
  })
}
