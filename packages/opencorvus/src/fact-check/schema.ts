/**
 * Fact-check domain schemas.
 *
 * Per fact-check agent contract §6.1.1 and codex round 4 §C-2,
 * this file MUST stay pure zod with zero runtime imports (no Session,
 * orchestrator, build, persist, tools dependencies). Otherwise it would
 * make a fact-check agent runtime into a project-wide low-level
 * dependency, which is the wrong direction.
 *
 * Consumers:
 *   - fact-check/tools.ts (domain artifact tool schema)
 *   - fact-check/persist.ts (artifact schema)
 *   - domain artifacts that expose factual claims for independent review
 *   - orchestrator/tools.ts (fact_check input/output)
 */

import { z } from "zod"
import {
  ArtifactConsumptionProvenanceSchema,
  ArtifactReadLocatorSchema,
} from "@opencorvus-ai/plugin/artifact-catalog"

/**
 * Fact-Check Item (FCI, Fact-Check Item): a factual claim exposed by a
 * domain artifact for independent review.
 */
export const FactCheckItemSchema = z
  .object({
    /** Full standalone assertion. min/max enforced to push the agent toward
     *  specific claims; generic words ("tbd", "unknown") are flagged at
     *  fact-check time as ambiguous, not rejected here (rule 20: no host
     *  keyword regex). */
    claim: z
      .string()
      .min(20)
      .max(280)
      .refine((value) => value.trim().length >= 20, "Claim must contain at least 20 non-whitespace characters"),
    /** Agent self-assessment. Honest "low" is rewarded; over-claiming
     *  "high" surfaces as a verifier finding. */
    /**
     * Self-reported by the reviewing model. Shares its spelling with the
     * Evolution Lab comparison's `confidence`, which is derived from an
     * interval width — the two are not comparable and must never be merged.
     */
    confidence: z.enum(["low", "medium", "high"]),
    /** Routes the verifier toward the right retrieval modality. */
    category: z.enum(["api", "library", "number", "history", "path", "protocol", "other"]),
    /** Where the worker got the claim from. Empty string forbidden by
     *  min(3). Conventional values: "assumed", "model prior", "<url>",
     *  "<file:line>", "user-said:<short>". */
    source: z
      .string()
      .min(3)
      .refine((value) => value.trim().length >= 3, "Source must contain at least 3 non-whitespace characters"),
  })
  .strict()
  .meta({ ref: "FactCheckItem" })
export type FactCheckItem = z.infer<typeof FactCheckItemSchema>

/**
 * A list of factual claims exposed by a domain artifact.
 */
export const FactCheckItemListSchema = z.array(FactCheckItemSchema)

/** Evidence pointer for a verified or corrected claim. */
const FactCheckEvidenceSchema = z
  .object({
    kind: z.enum(["web", "code", "memory"]),
    pointer: z.string().trim().min(1),
    excerpt: z.string().trim().min(1).max(800),
  })
  .meta({ ref: "FactCheckEvidence" })
type FactCheckEvidence = z.infer<typeof FactCheckEvidenceSchema>

/** Verified item — claim was accurate; evidence supports it. */
const FactCheckVerifiedItemSchema = z.object({
  claim: z.string().trim().min(1),
  evidence: z.array(FactCheckEvidenceSchema).min(1),
})

/** Corrected item — claim was wrong; correction + evidence + affected surface. */
const FactCheckCorrectedItemSchema = z
  .object({
    claim: z.string().trim().min(1),
    correction: z.string().trim().min(1),
    severity: z.enum(["minor", "material", "blocking"]),
    evidence: z.array(FactCheckEvidenceSchema).min(1),
    impact: z
      .string()
      .trim()
      .min(1)
      .max(800)
      .describe(
        "What delivered claim, behavior, contract, or evidence is affected; do not prescribe a scheduler tool.",
      ),
  })
  .strict()
type FactCheckCorrectedItem = z.infer<typeof FactCheckCorrectedItemSchema>

/** Unresolved item — couldn't reach a confident verdict. */
const FactCheckUnresolvedItemSchema = z.object({
  claim: z.string().trim().min(1),
  why_unresolved: z
    .enum(["no_network", "rate_limited", "ambiguous", "out_of_scope", "tool_failed"])
    .describe(
      "Why this verifier could not judge the claim. out_of_scope means the claim is outside this verifier's assigned role or available tools; it does not refute the claim or declare it outside the Task.",
    ),
  severity: z
    .enum(["minor", "material", "blocking"])
    .describe(
      "Impact on the delivered contract if this claim is false or remains unproved; this is evidence for scheduler judgment, not a Task lifecycle command.",
    ),
})
type FactCheckUnresolvedItem = z.infer<typeof FactCheckUnresolvedItemSchema>

/**
 * Fact-check review. This is a domain artifact, not a session-completion
 * signal. It intentionally has no `fact_check_items` field because the
 * review records judgments about the input claims.
 */
export const FactCheckReviewSchema = z
  .object({
    scope: z.object({
      target_session_id: z.string(),
      target_agent: z.string(),
      target_message_id: z.string(),
      target_message_content_hash: z.string(),
      items_total: z.number().int().nonnegative(),
      items_inspected: z.number().int().nonnegative(),
    }),
    verified: z.array(FactCheckVerifiedItemSchema),
    corrected: z.array(FactCheckCorrectedItemSchema),
    unresolved: z.array(FactCheckUnresolvedItemSchema),
    overall_verdict: z.enum(["clean", "minor_corrections", "needs_orchestrator_action", "inconclusive"]),
  })
  .meta({ ref: "FactCheckReview" })
export type FactCheckReview = z.infer<typeof FactCheckReviewSchema>

/** Durable FactCheckReview artifact with host-owned target references. */
export const FactCheckReviewArtifactSchema = ArtifactConsumptionProvenanceSchema.safeExtend({
  target_session_id: z.string(),
  target_agent: z.string(),
  target_message_id: z.string(),
  target_message_content_hash: z.string(),
  invoked_by_orchestrator_session_id: z.string(),
  fact_check_session_id: z.string(),
  review: FactCheckReviewSchema,
})

/** Durable evidence that a physical Fact Check Turn did not publish its required review. */
export const FactCheckIncompleteArtifactSchema = ArtifactConsumptionProvenanceSchema.safeExtend({
  target_session_id: z.string(),
  target_agent: z.string(),
  target_message_id: z.string(),
  target_message_content_hash: z.string(),
  invoked_by_orchestrator_session_id: z.string(),
  fact_check_session_id: z.string(),
  final_message_id: z.string(),
  reason: z.enum(["review_not_published", "review_scope_mismatch"]),
})

/**
 * Apply the verdict decision tree from spec §3.3 to a partial report.
 * Pure function; lives here so worker code, fact-check tooling, and tests
 * share one implementation (rule 8 single source).
 */
function deriveFactCheckVerdict(input: {
  items_total: number
  items_inspected: number
  corrected: FactCheckCorrectedItem[]
  unresolved: FactCheckUnresolvedItem[]
}): FactCheckReview["overall_verdict"] {
  // Explicit boundary: empty registration = clean, no claims to check.
  if (input.items_total === 0) return "clean"

  const hasBlocking =
    input.corrected.some((c) => c.severity === "material" || c.severity === "blocking") ||
    input.unresolved.some((u) => u.severity === "material" || u.severity === "blocking")
  if (hasBlocking) return "needs_orchestrator_action"

  const correctedCount = input.corrected.length
  // Inconclusive when fewer than half inspected AND no minor-or-higher corrections.
  if (input.items_inspected < input.items_total / 2 && correctedCount === 0) {
    return "inconclusive"
  }

  if (correctedCount > 0 || input.unresolved.length > 0) return "minor_corrections"
  return "clean"
}

export interface FactCheckTargetIdentity {
  target_session_id: string
  target_agent: string
  target_message_id: string
  target_message_content_hash: string
}

export function validateFactCheckReviewTargetMatch(
  target: FactCheckTargetIdentity,
  scope: FactCheckReview["scope"],
): string | undefined {
  const mismatches: string[] = []
  if (scope.target_session_id !== target.target_session_id) {
    mismatches.push(`target_session_id (${scope.target_session_id} !== ${target.target_session_id})`)
  }
  if (scope.target_agent !== target.target_agent) {
    mismatches.push(`target_agent (${scope.target_agent} !== ${target.target_agent})`)
  }
  if (scope.target_message_id !== target.target_message_id) {
    mismatches.push(`target_message_id (${scope.target_message_id} !== ${target.target_message_id})`)
  }
  if (scope.target_message_content_hash !== target.target_message_content_hash) {
    mismatches.push(
      `target_message_content_hash (${scope.target_message_content_hash} !== ${target.target_message_content_hash})`,
    )
  }
  return mismatches.length > 0 ? `review scope target mismatch: ${mismatches.join(", ")}.` : undefined
}

function normalizeFactCheckClaimIdentity(claim: string): string {
  return claim.trim().replace(/\s+/g, " ")
}

export function validateFactCheckReviewSemantics(review: FactCheckReview): string | undefined {
  if (review.scope.items_inspected > review.scope.items_total) {
    return `items_inspected (${review.scope.items_inspected}) cannot exceed items_total (${review.scope.items_total}).`
  }
  const seenClaims = new Set<string>()
  const validateBucket = (
    bucket: "verified" | "corrected" | "unresolved",
    items: ReadonlyArray<{ claim: string; evidence?: ReadonlyArray<{ pointer: string; excerpt: string }> }>,
  ): string | undefined => {
    for (const [index, item] of items.entries()) {
      const normalizedClaim = normalizeFactCheckClaimIdentity(item.claim)
      if (!normalizedClaim) {
        return `${bucket}[${index}].claim must be a nonblank claim.`
      }
      if (seenClaims.has(normalizedClaim)) {
        return `duplicate claim ${JSON.stringify(normalizedClaim)} cannot be classified more than once across verified/corrected/unresolved.`
      }
      seenClaims.add(normalizedClaim)
      if (item.evidence) {
        for (const [evidenceIndex, evidence] of item.evidence.entries()) {
          if (!evidence.pointer.trim()) {
            return `${bucket}[${index}].evidence[${evidenceIndex}].pointer must be a nonblank evidence pointer.`
          }
          if (!evidence.excerpt.trim()) {
            return `${bucket}[${index}].evidence[${evidenceIndex}].excerpt must be a nonblank evidence excerpt.`
          }
        }
      }
    }
    return undefined
  }
  const bucketError =
    validateBucket("verified", review.verified) ??
    validateBucket("corrected", review.corrected) ??
    validateBucket("unresolved", review.unresolved)
  if (bucketError) return bucketError

  const classifiedCount = review.verified.length + review.corrected.length + review.unresolved.length
  if (classifiedCount !== review.scope.items_inspected) {
    return (
      `classified item count (${classifiedCount}) must equal scope.items_inspected ` +
      `(${review.scope.items_inspected}) for the fact-check review.`
    )
  }
  const expected = deriveFactCheckVerdict({
    items_total: review.scope.items_total,
    items_inspected: review.scope.items_inspected,
    corrected: review.corrected,
    unresolved: review.unresolved,
  })
  if (review.overall_verdict !== expected) {
    return `overall_verdict must be "${expected}" for the recorded corrected/unresolved/items counts; got "${review.overall_verdict}".`
  }
  return undefined
}
