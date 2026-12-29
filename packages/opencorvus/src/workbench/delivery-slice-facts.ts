type DeliverySliceReviewJudgment = "accepted" | "rejected" | "inconclusive"

interface DeliverySliceReviewAssociation {
  /** ID means identifier. */
  artifactID: string
  /** ID means identifier. */
  deliverySliceRevisionID: string
  judgment: DeliverySliceReviewJudgment
}

export interface DeliverySliceFactProjectionInput {
  /** ID means identifier. */
  deliverySliceRevisionID: string
  /** IDs means identifiers. */
  associatedSessionIDs: readonly string[]
  /** IDs means identifiers. */
  activeSessionIDs: readonly string[]
  /** IDs means identifiers. */
  evidenceArtifactIDs: readonly string[]
  reviewAssociations: readonly DeliverySliceReviewAssociation[]
}

export interface DeliverySliceFacts {
  activity: {
    /** IDs means identifiers. */
    sessionIDs: readonly string[]
    /** IDs means identifiers. */
    activeSessionIDs: readonly string[]
    /** IDs means identifiers. */
    evidenceArtifactIDs: readonly string[]
  }
  reviewAssociations: readonly DeliverySliceReviewAssociation[]
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

/** Projects independent read-only fact facets without synthesizing a Goal lifecycle. */
export function deriveDeliverySliceFacts(input: DeliverySliceFactProjectionInput): DeliverySliceFacts {
  const reviewsByArtifact = new Map<string, DeliverySliceReviewAssociation>()
  for (const review of input.reviewAssociations) {
    if (review.deliverySliceRevisionID === input.deliverySliceRevisionID) {
      reviewsByArtifact.set(review.artifactID, review)
    }
  }
  return {
    activity: {
      sessionIDs: unique(input.associatedSessionIDs),
      activeSessionIDs: unique(input.activeSessionIDs),
      evidenceArtifactIDs: unique(input.evidenceArtifactIDs),
    },
    reviewAssociations: [...reviewsByArtifact.values()],
  }
}
