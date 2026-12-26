import { Identifier } from "@/id/id"
import { assertControlLeaseInTransaction, releaseControlLeaseInTransaction } from "./control-lease"
import { Database, and, eq, sql } from "@/storage/db"
import {
  EngineArtifactTable,
  EngineBuildObservationCleanupTable,
  EngineBuildObservationCleanupReceiptTable,
  EngineTaskTable,
} from "./engine.sql"
import { createIntegrityReviewArtifactPayload } from "@/integrity/review-artifact"
import type { IntegrityReview } from "@/integrity/team-schema"
import { insertEngineArtifact } from "./artifact"
import { assertCurrentDeliverySliceRevisionIDs } from "./store"
import type { BuildFileObservation } from "@/snapshot/types"
import { assertTaskAssistantProducerMessage } from "./producer-turn"
import { type ArtifactReadLocator, type EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { requireEngineArtifactByLocator } from "./engine-artifact-version-facts"
import { artifactProvenanceForAgentTurn } from "@/agent/artifact-read-facts"
import { artifactConsumptionProvenance, insertOrReuseExactEngineArtifact } from "./persist-research"

export function recordTaskLevelBuildHostObservation(input: {
  id: string
  taskID: string
  sessionID?: string | null
  finalMessageID?: string | null
  contributionCommitRef?: string | null
  publishedCommitRef?: string | null
  executionMode: "current_project" | "managed_worktree"
  primaryBaseCommitRef?: string | null
  primaryTerminalCommitRef?: string | null
  diffBaseRef?: string | null
  diffHeadRef?: string | null
  diffs?: BuildFileObservation[]
  observedArtifactLocators?: ArtifactReadLocator[]
  sourceArtifactLocators?: ArtifactReadLocator[]
  /**
   * The caller's build-cleanup activation, if it holds one. The `retained`
   * receipt written here is terminal for that cleanup, so the activation ends
   * with it — but only the exact activation the caller holds.
   */
  cleanupActivation?: { leaseID: string; ownerOccurrenceID: string }
  now?: number
}): string {
  const now = input.now ?? Date.now()
  if (input.executionMode === "current_project" && input.publishedCommitRef && !input.contributionCommitRef) {
    throw new Error(
      `recordTaskLevelBuildHostObservation: current_project Build cannot publish commit ${input.publishedCommitRef} without the same contribution commit.`,
    )
  }
  if (
    input.executionMode === "current_project" &&
    input.contributionCommitRef &&
    input.publishedCommitRef &&
    input.contributionCommitRef !== input.publishedCommitRef
  ) {
    throw new Error(
      `recordTaskLevelBuildHostObservation: current_project Build cannot publish commit ${input.publishedCommitRef} different from contribution ${input.contributionCommitRef}.`,
    )
  }
  const publishedCommitRef =
    input.executionMode === "current_project" ? input.contributionCommitRef : input.publishedCommitRef
  const observationID = Identifier.schema("artifact").parse(input.id)
  const provenance = artifactConsumptionProvenance(input)
  const payload = {
      task_id: input.taskID,
      session_id: input.sessionID ?? null,
      final_message_id: input.finalMessageID ?? null,
      execution_mode: input.executionMode,
      contribution_commit_ref: input.contributionCommitRef ?? null,
      published_commit_ref: publishedCommitRef ?? null,
      primary_base_commit_ref: input.primaryBaseCommitRef ?? null,
      primary_terminal_commit_ref: input.primaryTerminalCommitRef ?? null,
      diff_base_ref: input.diffBaseRef ?? null,
      diff_head_ref: input.diffHeadRef ?? null,
      diffs: input.diffs ?? [],
      ...provenance,
    }
  Database.immediateTransaction((db) => {
    const fence = input.cleanupActivation && {
      target: "build_cleanup" as const,
      targetID: observationID,
      leaseID: input.cleanupActivation.leaseID,
      ownerOccurrenceID: input.cleanupActivation.ownerOccurrenceID,
      now: Date.now(),
    }
    if (fence) assertControlLeaseInTransaction(db, fence)
    insertOrReuseExactEngineArtifact(db, {
      id: observationID,
      taskID: input.taskID,
      kind: "build_host_observation",
      label: "git-workspace",
      payload,
      timeCreated: now,
    })
    const cleanup = db
      .select({ id: EngineBuildObservationCleanupTable.observation_id })
      .from(EngineBuildObservationCleanupTable)
      .where(and(eq(EngineBuildObservationCleanupTable.observation_id, observationID), eq(EngineBuildObservationCleanupTable.task_id, input.taskID)))
      .get()
    if (!cleanup) {
      throw new Error(`Build observation cleanup owner ${observationID} is missing for durable observation publication`)
    }
    db.insert(EngineBuildObservationCleanupReceiptTable).values({
      id: Identifier.deterministic("artifact", `build-cleanup-retained\0${observationID}`),
      observation_id: observationID,
      outcome: "retained",
      error: null,
      time_created: now,
    }).onConflictDoNothing().run()
    // `retained` is terminal for this cleanup, so the caller's activation is
    // done. Only the caller's own activation may be ended here: reading the
    // current lease and releasing it with its own id and owner would end
    // whoever happens to hold it, which is a steal rather than a handback.
    if (fence) releaseControlLeaseInTransaction(db, fence)
  })
  return observationID
}

/**
 * Record an IntegrityReview as an append-only domain artifact.
 */
export function recordIntegrityReview(input: {
  taskID: string
  /** The projected Integrity review session identifier used by durable evidence and Overlay projection. */
  sessionID: string
  /** Exact final assistant message that produced this review. */
  finalMessageID: string
  goalIDs: readonly string[]
  review: IntegrityReview
  /** Structural gaps the Host found while snapshotting this review. */
  completenessFindings: string[]
  now?: number
}): string {
  const id = Identifier.ascending("artifact")
  const now = input.now ?? Date.now()
  return Database.immediateTransaction((db) => {
    assertTaskAssistantProducerMessage({
      taskID: input.taskID,
      sessionID: input.sessionID,
      messageID: input.finalMessageID,
      expectedSessionKind: "integrity",
      requireCompleted: true,
    })
    // Validate the original selection. Intersecting it with the latest graph
    // would silently turn a superseded review into an unscoped one.
    const goalIDs = assertCurrentDeliverySliceRevisionIDs({
      taskID: input.taskID,
      deliverySliceRevisionIDs: [...new Set(input.goalIDs)],
      subject: "IntegrityReview",
    })
    const { observedArtifactLocators, sourceArtifactLocators } =
      artifactProvenanceForAgentTurn(input.sessionID, input.finalMessageID)
    const requirementSetArtifactLocators: EngineArtifactLocator[] = []
    const contractGraphArtifactLocators: EngineArtifactLocator[] = []
    let phase: "pre_build" | "post_build" = "pre_build"
    const taskProjectID = db
      .select({ projectID: EngineTaskTable.project_id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, input.taskID))
      .get()?.projectID
    if (!taskProjectID) throw new Error(`IntegrityReview Task not found: ${input.taskID}`)
    for (const locator of sourceArtifactLocators) {
      if (locator.source === "engine_artifact") {
        const row = requireEngineArtifactByLocator({ db, taskID: input.taskID, locator })
        if (row.kind === "requirement_set") requirementSetArtifactLocators.push(locator)
        if (row.kind === "architect_contract_graph") contractGraphArtifactLocators.push(locator)
        if (row.kind === "build_host_observation") phase = "post_build"
        continue
      }
      const snapshot = locator.source === "task_artifact_snapshot" ? locator.snapshot : locator.ref.snapshot
      if (snapshot.task_id !== input.taskID || snapshot.project_id !== taskProjectID) {
        throw new Error(
          `IntegrityReview evidence locator belongs to Task ${snapshot.task_id} project ${snapshot.project_id}, ` +
            `not Task ${input.taskID} project ${taskProjectID}`,
        )
      }
    }
    const reviewNumber = db
      .select({ next: sql<number>`count(*) + 1` })
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, input.taskID), eq(EngineArtifactTable.kind, "integrity_review")))
      .get()!.next
    const payload = createIntegrityReviewArtifactPayload({
      goalIDs,
      requirementSetArtifactLocators,
      contractGraphArtifactLocators,
      evidenceArtifactLocators: sourceArtifactLocators,
      observedArtifactLocators,
      sourceArtifactLocators,
      sessionID: input.sessionID,
      finalMessageID: input.finalMessageID,
      phase,
      reviewNumber,
      review: input.review,
      timeRecorded: now,
      completenessFindings: input.completenessFindings,
    })
    insertEngineArtifact(db, {
      id,
      taskID: input.taskID,
      kind: "integrity_review",
      label: input.review.verdict ? `verdict-${input.review.verdict}` : "judgment-not-recorded",
      payload,
      timeCreated: now,
    })
    return id
  })
}
