import { reviewJudgment } from "./review-judgment"
import { resolveCurrentGoalMembershipContext, viewBuildHostObservationArtifact, type ArtifactRow, type TaskRow } from "@/engine/store"
import { EngineGoalTable } from "@/engine"
import { timelineOrderKey } from "@/timeline/order"
import { taskExecutionProjectionForTask } from "@/orchestrator/task-event"
import { parseAcceptanceSpecs } from "@/acceptance/types"
import { requirementIDsFromAcceptanceSpecs } from "@/requirements/traceability"
import { ArchitectContractGraphSchema } from "@/architect/contract-graph"
import type { RequirementSet } from "@/requirements/types"
import { deriveDeliverySliceFacts } from "./delivery-slice-facts"
import { parseDispatchLineagePayload } from "@/engine/dispatch-lineage-facts"
import { IntegrityReviewArtifactPayloadSchema } from "@/integrity/review-artifact"
import { VisualReviewArtifactPayloadSchema } from "@/visual-qa/persist"
import { FactCheckReviewArtifactSchema } from "@/fact-check/schema"

type ReviewAssociationProjection = {
  deliverySliceRevisionIDs: string[]
  judgment: "accepted" | "rejected" | "inconclusive"
}

function reviewAssociationProjection(
  artifact: ArtifactRow,
  dispatches: Array<{ sessionID: string; deliverySliceRevisionIDs: string[] }>,
): ReviewAssociationProjection | undefined {
  if (artifact.kind === "integrity_review") {
    const payload = IntegrityReviewArtifactPayloadSchema.parse(artifact.payload)
    const judgment =
      reviewJudgment("integrity_review",payload.verdict)
    return { deliverySliceRevisionIDs: payload.goal_ids, judgment }
  }
  if (artifact.kind === "visual_review") {
    const payload = VisualReviewArtifactPayloadSchema.parse(artifact.payload)
    const judgment =
      reviewJudgment("visual_review",payload.review.accepted)
    return { deliverySliceRevisionIDs: payload.goal_ids, judgment }
  }
  if (artifact.kind === "fact_check_review") {
    const payload = FactCheckReviewArtifactSchema.parse(artifact.payload)
    const deliverySliceRevisionIDs = dispatches
      .filter((dispatch) => dispatch.sessionID === payload.fact_check_session_id)
      .flatMap((dispatch) => dispatch.deliverySliceRevisionIDs)
    const judgment =
      reviewJudgment("fact_check_review",payload.review.overall_verdict)
    return { deliverySliceRevisionIDs: [...new Set(deliverySliceRevisionIDs)], judgment }
  }
  return undefined
}

function normalizedBoardPath(input: string) {
  return input
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "")
}

function ownedPathContainsFile(ownedPaths: readonly string[], file: string) {
  const normalizedFile = normalizedBoardPath(file)
  return ownedPaths.some((ownedPath) => {
    const normalizedOwnedPath = normalizedBoardPath(ownedPath)
    if (normalizedOwnedPath === ".") return normalizedFile.length > 0
    return (
      normalizedOwnedPath.length > 0 &&
      (normalizedFile === normalizedOwnedPath || normalizedFile.startsWith(`${normalizedOwnedPath}/`))
    )
  })
}

export function buildGoalFields(
  task: TaskRow,
  goals: Array<typeof EngineGoalTable.$inferSelect>,
  artifacts: ArtifactRow[],
  executionProjection: ReturnType<typeof taskExecutionProjectionForTask>,
) {
  const membership = resolveCurrentGoalMembershipContext(task.id)
  const identityByRevisionID = new Map(membership.goals.map((context) => [context.deliverySliceRevisionID, context]))
  const activeExecutionSessionIDs = new Set(
    executionProjection.occurrences
      .filter((occurrence) => occurrence.latest?.status.type !== "terminal")
      .map((occurrence) => occurrence.sessionID),
  )
  const dispatchLineages = artifacts
    .filter((artifact) => artifact.kind === "dispatch_lineage")
    .map((artifact) => ({
      artifact,
      payload: parseDispatchLineagePayload(artifact.payload, artifact.id),
    }))
  const taskWorkflowDispatches = dispatchLineages.map((lineage) => ({
    artifactID: lineage.artifact.id,
    sessionID: lineage.payload.child_session_id,
    deliverySliceRevisionIDs: lineage.payload.delivery_slice_revision_ids,
  }))
  const reviewProjections = artifacts.flatMap((artifact) => {
    const projection = reviewAssociationProjection(artifact, taskWorkflowDispatches)
    return projection ? [{ artifact, projection }] : []
  })
  const buildObservations = artifacts
    .filter((artifact) => artifact.kind === "build_host_observation")
    .map((artifact) => viewBuildHostObservationArtifact(artifact))
  const contributionForRevision = (deliverySliceRevisionID: string, ownedPaths: readonly string[]) => {
    const subjectSessionIDs = new Set(
      taskWorkflowDispatches
        .filter((dispatch) => dispatch.deliverySliceRevisionIDs.includes(deliverySliceRevisionID))
        .map((dispatch) => dispatch.sessionID),
    )
    const observations = buildObservations.filter(
      (observation) =>
        observation.session_id &&
        subjectSessionIDs.has(observation.session_id) &&
        observation.diffs.some((diff) => ownedPathContainsFile(ownedPaths, diff.file)),
    )
    const filesByPath = new Map<
      string,
      { file: string; status: string; additions: number; deletions: number; isBinary: boolean }
    >()
    for (const observation of observations) {
      for (const diff of observation.diffs) {
        if (!ownedPathContainsFile(ownedPaths, diff.file)) continue
        filesByPath.set(normalizedBoardPath(diff.file), {
          file: diff.file,
          status: diff.status,
          additions: diff.additions,
          deletions: diff.deletions,
          isBinary: diff.is_binary,
        })
      }
    }
    return {
      observationArtifactIDs: observations.map((observation) => observation.id),
      sessionIDs: [
        ...new Set(observations.flatMap((observation) => (observation.session_id ? [observation.session_id] : []))),
      ],
      files: [...filesByPath.values()].sort((left, right) => left.file.localeCompare(right.file)),
      contributionCommitRefs: [
        ...new Set(observations.flatMap((observation) => (observation.commit_ref ? [observation.commit_ref] : []))),
      ],
      publishedCommitRefs: [
        ...new Set(
          observations.flatMap((observation) =>
            observation.published_commit_ref ? [observation.published_commit_ref] : [],
          ),
        ),
      ],
      diffRefs: observations.flatMap((observation) =>
        observation.diff_base_ref && observation.diff_head_ref
          ? [{ base: observation.diff_base_ref, head: observation.diff_head_ref }]
          : [],
      ),
    }
  }
  const factsForRevision = (deliverySliceRevisionID: string) => {
    const subjectDispatches = taskWorkflowDispatches.filter((dispatch) =>
      dispatch.deliverySliceRevisionIDs.includes(deliverySliceRevisionID),
    )
    const activeSessionIDs = subjectDispatches
      .filter((dispatch) => activeExecutionSessionIDs.has(dispatch.sessionID))
      .map((dispatch) => dispatch.sessionID)
    const applicableDispatchArtifactIDs = new Set(subjectDispatches.map((dispatch) => dispatch.artifactID))
    const scopedReviewProjections = reviewProjections.filter(({ projection }) =>
      projection.deliverySliceRevisionIDs.includes(deliverySliceRevisionID),
    )
    const scopedArtifacts = [
      ...artifacts.filter((artifact) => applicableDispatchArtifactIDs.has(artifact.id)),
      ...scopedReviewProjections.map(({ artifact }) => artifact),
    ]
    const reviewAssociations = scopedReviewProjections.map(({ artifact, projection }) => ({
      artifactID: artifact.id,
      deliverySliceRevisionID,
      judgment: projection.judgment,
    }))
    return deriveDeliverySliceFacts({
      deliverySliceRevisionID,
      associatedSessionIDs: subjectDispatches.map((dispatch) => dispatch.sessionID),
      activeSessionIDs,
      evidenceArtifactIDs: scopedArtifacts.map((artifact) => artifact.id),
      reviewAssociations,
    })
  }
  const boardGoals = goals.map((goal) => {
    const identity = identityByRevisionID.get(goal.id)
    if (!identity) throw new Error(`Current Delivery Slice revision ${goal.id} has no membership identity`)
    return {
      goalID: goal.id,
      deliverySliceID: identity.deliverySliceID,
      deliverySliceRevisionID: identity.deliverySliceRevisionID,
      revision: identity.revision,
      ...(identity.priorRevisionID ? { priorRevisionID: identity.priorRevisionID } : {}),
      orderKey: timelineOrderKey({
        domain: "board_goal",
        time: goal.time_created,
        id: goal.id,
      }),
      goalTitle: goal.title,
      goalObjective: goal.objective?.trim() ? goal.objective.trim() : undefined,
      kind: goal.kind,
      ownedPaths: goal.owned_paths,
      ...factsForRevision(goal.id),
      contribution: contributionForRevision(goal.id, goal.owned_paths),
      orderIndex: goal.order_index,
      acceptanceSpecs: parseAcceptanceSpecs(goal.acceptance_specs, `engine_goal ${goal.id}.acceptance_specs`),
      priority: (goal.priority ?? "blocking") as "blocking" | "advisory",
    }
  })
  return {
    goals: boardGoals,
    requirements: buildRequirementSetRequirements(artifacts, goals),
    architect: buildArchitectSummary(artifacts),
  }
}

function buildRequirementSetRequirements(
  artifacts: ArtifactRow[],
  goals: Array<Pick<typeof EngineGoalTable.$inferSelect, "id" | "requirement_set_artifact_id" | "acceptance_specs">>,
) {
  return artifacts
    .filter((artifact) => artifact.kind === "requirement_set")
    .flatMap((artifact) => {
      const requirementSet = artifact.payload as unknown as RequirementSet
      return requirementSet.requirements.map((requirement) => {
        const claimingGoals = goals.filter(
          (goal) =>
            goal.requirement_set_artifact_id === artifact.id &&
            requirementIDsFromAcceptanceSpecs(
              parseAcceptanceSpecs(goal.acceptance_specs, `engine_goal(${goal.id}).acceptance_specs`),
            ).includes(requirement.id),
        )
        const claimingDeliverySliceRevisionIDs = claimingGoals.map((goal) => goal.id)
        return {
          id: `${artifact.id}:${requirement.id}`,
          description: requirement.description,
          type: requirement.type === "explicit" ? ("explicit" as const) : ("inferred" as const),
          priority: "blocking" as const,
          acceptance: {
            accepted: false,
            claimingDeliverySliceRevisionIDs,
            acceptedDeliverySliceRevisionIDs: [] as string[],
          },
        }
      })
    })
}

/** Build architect summary from the Architect Contract Graph artifact. */
function buildArchitectSummary(artifacts: ArtifactRow[]) {
  const graphs = artifacts
    .filter((artifact) => artifact.kind === "architect_contract_graph")
    .map((artifact) => ({
      artifactID: artifact.id,
      graph: ArchitectContractGraphSchema.parse((artifact.payload as { graph?: unknown } | null | undefined)?.graph),
    }))
  if (graphs.length === 0) return undefined
  const categories = [...new Set(graphs.flatMap(({ graph }) => graph.contracts.map((contract) => contract.kind)))]
  const contractCount = graphs.reduce((count, { graph }) => count + graph.contracts.length, 0)
  return {
    summary: `${graphs.length} ContractGraph artifact(s) and ${contractCount} interface contracts; every artifact remains visible.`,
    contractCount,
    categories,
    decisions: graphs.flatMap(({ artifactID, graph }) => [
      ...graph.contracts.map((contract) => ({
        key: `${artifactID}:${contract.kind}`,
        value: `${contract.name}: ${contract.summary}`,
        reason: `artifact=${artifactID}; producer=${contract.producer_goal_id}; consumers=${contract.consumer_goal_ids.join(", ") || "(none)"}`,
        goalID: contract.producer_goal_id,
      })),
    ]),
  }
}
