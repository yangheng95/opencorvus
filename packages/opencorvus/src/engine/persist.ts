import { Identifier } from "@/id/id"
import { assertControlLeaseInTransaction, releaseControlLeaseInTransaction } from "./control-lease"
import { isDeepStrictEqual } from "node:util"
import { Database, and, eq, sql } from "@/storage/db"
import {
  EngineArtifactTable,
  EngineBuildObservationCleanupTable,
  EngineBuildObservationCleanupReceiptTable,
  EngineGoalTable,
  EngineTaskTable,
} from "./engine.sql"
import { createIntegrityReviewArtifactPayload } from "@/integrity/review-artifact"
import type { IntegrityReview } from "@/integrity/team-schema"
import { insertEngineArtifact } from "./artifact"
import { assertCurrentDeliverySliceRevisionIDs } from "./store"
import type { BuildFileObservation } from "@/snapshot/types"
import {
  ArchitectContractGraphSchema,
  remapArchitectContractGraphGoalIDs,
  type ArchitectContractGraph,
} from "@/architect/contract-graph"
import type { ArchitectFidelityCoverage } from "@/architect/types"
import { emptyArchitectFidelityState } from "@/architect/fidelity"
import {
  ArchitectContractGraphArtifactPayloadSchema,
  type ArchitectTurnProducer,
} from "./architect-contract-graph-artifact"
import {
  GoalGraphProjectionArtifactPayloadSchema,
  GoalGraphRemovalSchema,
  type GoalGraphRemoval,
  type GoalGraphProjectionConflict,
} from "./goal-graph-projection"
import {
  RequirementCoverageDeclarationSchema,
  RequirementCoverageReceiptSchema,
  RequirementSetArtifactPayloadSchema,
  RequirementSetSchema,
  type RequirementCoverageIssue,
  type RequirementSet,
} from "@/requirements/types"
import { IntentAnalysisArtifactPayloadSchema, type IntentAnalysisArtifactPayload } from "@/intent-analysis/artifact"
import { assertTaskAssistantProducerMessage } from "./producer-turn"
import { EngineArtifactLocatorSchema, type ArtifactReadLocator, type EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { requireEngineArtifactByLocator } from "./engine-artifact-version-facts"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { researchEvidenceRefsForArtifactLocators } from "@/research/evidence-ref-projection"
import { artifactProvenanceForAgentTurn } from "@/agent/artifact-read-facts"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { findDispatchLineageByDispatchID } from "./dispatch-lineage"
import { taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import {
  type EngineDatabaseConnection,
  type GoalRowInput,
  type ArchitectGoalInput,
  exactArtifactLocatorBinding,
  parseGraphPayloadInTransaction,
  currentGoalGraphProjection,
  assertCurrentPriorGoalGraphProjection,
  lineageRoot,
  normalizedGraphForComparison,
  acceptanceContractIDs,
  assertArchitectReferenceIntegrity,
  relevantGraphSlice,
  goalContractSignature,
  mapArchitectFidelity,
  goalFidelitySlice,
  insertedEngineArtifactLocator,
  selectedPriorProjection,
  exactPriorContractGraphFromProjection,
} from "./goal-graph-integrity"
import { artifactConsumptionProvenance, insertOrReuseExactEngineArtifact } from "./persist-research"
import { goalSlug } from "./goal-mutation"

export {
  ResearchArtifactContractError,
  persistTaskResearchBrief,
  persistTaskFrontendResearchBrief,
  persistTaskResearchPartial,
} from "./persist-research"
export {
  recordOrchestratorStreamError,
  type TaskInfrastructureErrorInput,
  recordTaskInfrastructureErrorInTransaction,
  recordTaskInfrastructureError,
  recordToolExecuteError,
} from "./persist-failures"
export {
  type ApplyGoalGraphMutationInput,
  type ApplyGoalGraphMutationResult,
  applyGoalGraphMutationInTransaction,
} from "./goal-mutation"

export { GoalGraphProjectionConflictError } from "./goal-graph-integrity"

export function persistRequirementSet(
  db: Database.TxOrDb,
  input: {
    taskID: string
    sessionID: string
    finalMessageID: string
    dispatchID: string
    requirementSet: RequirementSet
    finalization?: unknown
    now: number
  },
): {
  locator: EngineArtifactLocator
  deliveryStatus: "complete" | "incomplete"
} {
  const descriptor = WorkerTurnDescriptor.findForDispatch({
    sessionID: input.sessionID,
    dispatchID: input.dispatchID,
  })
  if (!descriptor) {
    throw new Error(
      `Requirements dispatch ${input.dispatchID} has no Worker Turn descriptor in Session ${input.sessionID}.`,
    )
  }
  if (descriptor.payload.lifecycle.taskID !== input.taskID) {
    throw new Error(
      `Requirements Worker Turn ${descriptor.id} belongs to Task ${descriptor.payload.lifecycle.taskID}, not ${input.taskID}.`,
    )
  }
  const lineage = findDispatchLineageByDispatchID({ taskID: input.taskID, dispatchID: input.dispatchID })
  if (!lineage || lineage.payload.child_session_id !== input.sessionID) {
    throw new Error(`Requirements dispatch ${input.dispatchID} has no exact child Session lineage for ${input.sessionID}.`)
  }
  const producer = assertTaskAssistantProducerMessage({
    taskID: input.taskID,
    sessionID: input.sessionID,
    messageID: input.finalMessageID,
    expectedSessionKind: "requirements",
    requireCompleted: true,
  })
  if (producer.parentID !== descriptor.payload.messageAuthority.user_message_id) {
    throw new Error(
      `Requirements final Message ${input.finalMessageID} is not the completed Turn for dispatch ${input.dispatchID}.`,
    )
  }
  const task = db
    .select({ request: EngineTaskTable.request })
    .from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, input.taskID))
    .get()
  if (!task) throw new Error(`Requirements Task not found: ${input.taskID}`)
  const requirementSet = RequirementSetSchema.parse(input.requirementSet)
  const provenance = artifactProvenanceForAgentTurn(input.sessionID, input.finalMessageID)
  const declaration = input.finalization === undefined
    ? null
    : RequirementCoverageDeclarationSchema.parse(input.finalization)
  const requestSHA256 = taskRequestSHA256(task.request)
  const requirementIDs = requirementSet.requirements.map((requirement) => requirement.id).sort()
  const sourceLocators = [...provenance.sourceArtifactLocators].sort((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right)),
  )
  const declaredRequirementIDs = [...(declaration?.requirement_ids ?? [])].sort()
  const declaredSourceLocators = [...(declaration?.source_artifact_locators ?? [])].sort((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right)),
  )
  const durableSourceIdentities = new Set(sourceLocators.map((locator) => JSON.stringify(locator)))
  const requirementEvidenceMatchesTurn = requirementSet.requirements.every((requirement) =>
    requirement.evidence_refs.every((locator) => durableSourceIdentities.has(JSON.stringify(locator))),
  )
  const issues: RequirementCoverageIssue[] = []
  if (!declaration) issues.push("finalization_missing")
  if (declaration?.status === "incomplete") issues.push("declared_incomplete")
  if (requirementIDs.length === 0) issues.push("no_requirements_registered")
  if (declaration && declaration.request_sha256 !== requestSHA256) issues.push("request_identity_mismatch")
  if (declaration && !isDeepStrictEqual(declaredRequirementIDs, requirementIDs)) {
    issues.push("requirement_identity_mismatch")
  }
  if (declaration && !isDeepStrictEqual(declaredSourceLocators, sourceLocators)) {
    issues.push("source_identity_mismatch")
  }
  if (!requirementEvidenceMatchesTurn) issues.push("requirement_evidence_identity_mismatch")
  if ((declaration?.unresolved.length ?? 0) > 0) issues.push("unresolved_items")
  const deliveryStatus = issues.length === 0 ? "complete" : "incomplete"
  const coverageReceipt = RequirementCoverageReceiptSchema.parse({
    status: deliveryStatus,
    request_sha256: requestSHA256,
    requirement_ids: requirementIDs,
    source_artifact_locators: sourceLocators,
    unresolved: declaration?.unresolved ?? [],
    issues,
    declaration,
  })
  const id = Identifier.ascending("artifact")
  insertEngineArtifact(db, {
    id,
    taskID: input.taskID,
    kind: "requirement_set",
    label: "RequirementSet",
    payload: RequirementSetArtifactPayloadSchema.parse({
      schema_version: 2,
      ...requirementSet,
      producer: {
        session_id: input.sessionID,
        final_message_id: input.finalMessageID,
      },
      coverage_receipt: coverageReceipt,
      observed_artifact_locators: provenance.observedArtifactLocators,
      source_artifact_locators: provenance.sourceArtifactLocators,
    }),
    timeCreated: input.now,
  })
  const row = db
    .select({ revision: EngineArtifactTable.catalog_revision, sha256: EngineArtifactTable.payload_sha256 })
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.id, id))
    .get()
  if (!row) throw new Error(`RequirementSet Artifact ${id} was not persisted`)
  return {
    locator: {
      source: "engine_artifact",
      artifact_id: id,
      catalog_revision: row.revision,
      expected_sha256: row.sha256,
    },
    deliveryStatus,
  }
}

export function persistIntentAnalysisArtifact(
  db: Database.TxOrDb,
  input: {
    taskID: string
    sessionID: string
    finalMessageID: string
    payload: IntentAnalysisArtifactPayload
    now: number
  },
): EngineArtifactLocator {
  assertTaskAssistantProducerMessage({
    taskID: input.taskID,
    sessionID: input.sessionID,
    messageID: input.finalMessageID,
    expectedSessionKind: "intent-analysis",
    requireCompleted: true,
  })
  const payload = IntentAnalysisArtifactPayloadSchema.parse(input.payload)
  if (payload.producer.session_id !== input.sessionID || payload.producer.final_message_id !== input.finalMessageID) {
    throw new Error(
      "IntentAnalysis Artifact producer must match the exact completed Intent Analysis Session and final Message.",
    )
  }
  const id = insertEngineArtifact(db, {
    taskID: input.taskID,
    kind: "intent_analysis",
    label: "IntentAnalysis",
    payload,
    timeCreated: input.now,
  })
  const row = db
    .select({
      taskID: EngineArtifactTable.task_id,
      kind: EngineArtifactTable.kind,
      revision: EngineArtifactTable.catalog_revision,
      sha256: EngineArtifactTable.payload_sha256,
    })
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.id, id))
    .get()
  if (!row || row.taskID !== input.taskID || row.kind !== "intent_analysis") {
    throw new Error(`IntentAnalysis Artifact ${id} was not persisted in Task ${input.taskID}.`)
  }
  return {
    source: "engine_artifact",
    artifact_id: id,
    catalog_revision: row.revision,
    expected_sha256: row.sha256,
  }
}

export function persistArchitectUnprojectableGoalGraphCandidate(
  db: EngineDatabaseConnection,
  input: {
    taskID: string
    producer: ArchitectTurnProducer
    requirementSetArtifactLocator?: EngineArtifactLocator
    priorGoalGraphProjectionArtifactLocator?: EngineArtifactLocator
    observedArtifactLocators?: ArtifactReadLocator[]
    sourceArtifactLocators?: ArtifactReadLocator[]
    architectGoals: ArchitectGoalInput[]
    removals: GoalGraphRemoval[]
    graph: ArchitectContractGraph
    fidelity: ArchitectFidelityCoverage
    conflicts: GoalGraphProjectionConflict[]
    now: number
  },
): {
  contractGraphArtifactLocator: EngineArtifactLocator
  candidateProjectionArtifactLocator: EngineArtifactLocator
} {
  const requirementSet = exactArtifactLocatorBinding(db, {
    taskID: input.taskID,
    locator: input.requirementSetArtifactLocator,
    kind: "requirement_set",
  })
  const graph = ArchitectContractGraphSchema.parse(input.graph)
  const selectedPrior = selectedPriorProjection(db, {
    taskID: input.taskID,
    locator: input.priorGoalGraphProjectionArtifactLocator,
  })
  const priorContractGraph = exactPriorContractGraphFromProjection(db, {
    taskID: input.taskID,
    priorProjection: selectedPrior,
  })
  const current = currentGoalGraphProjection(db, input.taskID)
  const currentLocator = current
    ? EngineArtifactLocatorSchema.parse({
        source: "engine_artifact",
        artifact_id: current.row.id,
        catalog_revision: current.row.catalog_revision,
        expected_sha256: current.row.payload_sha256,
      })
    : null
  const stalePrior =
    (current === undefined && selectedPrior !== undefined) ||
    (current !== undefined &&
      (selectedPrior === undefined ||
        current.row.id !== selectedPrior.row.id ||
        current.row.payload_sha256 !== selectedPrior.row.payload_sha256))
  const conflicts = stalePrior
    ? [
        ...input.conflicts,
        {
          code: "stale_prior_projection" as const,
          message:
            `Completed Architect turn selected ${selectedPrior?.row.id ?? "no prior projection"} ` +
            `while the observed current GoalGraph projection is ${current?.row.id ?? "absent"}.`,
        },
      ]
    : input.conflicts
  if (conflicts.length === 0) {
    throw new Error("A non-projected Architect candidate must include a structured conflict")
  }
  const contractGraphArtifactID = Identifier.ascending("artifact")
  const graphPayload = ArchitectContractGraphArtifactPayloadSchema.parse({
    producer: input.producer,
    requirement_set_artifact_locator: requirementSet.locator,
    prior_contract_graph_artifact_locator: priorContractGraph.locator,
    observed_artifact_locators: input.observedArtifactLocators,
    source_artifact_locators: input.sourceArtifactLocators,
    graph,
    fidelity: input.fidelity,
  })
  insertEngineArtifact(db, {
    id: contractGraphArtifactID,
    taskID: input.taskID,
    kind: "architect_contract_graph",
    label: "ArchitectContractGraph",
    payload: graphPayload,
    timeCreated: input.now,
  })
  const contractGraphArtifactLocator = insertedEngineArtifactLocator(db, {
    taskID: input.taskID,
    artifactID: contractGraphArtifactID,
    kind: "architect_contract_graph",
  })
  const projectionArtifactID = Identifier.ascending("artifact")
  const projectionPayload = GoalGraphProjectionArtifactPayloadSchema.parse({
    producer: input.producer,
    observed_artifact_locators: input.observedArtifactLocators,
    source_artifact_locators: input.sourceArtifactLocators,
    prior_projection_artifact_locator: selectedPrior?.locator ?? null,
    contract_graph_artifact_locator: contractGraphArtifactLocator,
    projection: null,
    projected_goals: [],
    candidate_goals: input.architectGoals.map((goal) => ({
      id: goal.llmID,
      title: goal.title,
      objective: goal.objective,
      acceptance_specs: goal.acceptance_specs,
      owned_paths: goal.owned_paths ?? [],
      priority: goal.priority ?? "blocking",
      kind: goal.kind ?? "feature",
      source: goal.source ?? "spec",
    })),
    candidate_removals: input.removals,
    findings: [],
    conflicts,
    observed_current_projection_artifact_locator: currentLocator,
  })
  insertEngineArtifact(db, {
    id: projectionArtifactID,
    taskID: input.taskID,
    kind: "goal_graph_projection",
    label: "GoalGraphCandidate",
    payload: projectionPayload,
    timeCreated: input.now,
  })
  return {
    contractGraphArtifactLocator,
    candidateProjectionArtifactLocator: insertedEngineArtifactLocator(db, {
      taskID: input.taskID,
      artifactID: projectionArtifactID,
      kind: "goal_graph_projection",
    }),
  }
}

/**
 * Persist one Architect domain graph and its executable Goal membership in one
 * caller-owned SQLite transaction. Unchanged Goal rows are reused exactly;
 * only changed/new contracts receive a new immutable execution identity.
 */
export function persistArchitectGoalProjection(
  db: EngineDatabaseConnection,
  input: {
    taskID: string
    producer: ArchitectTurnProducer
    requirementSetArtifactLocator?: EngineArtifactLocator
    priorGoalGraphProjectionArtifactLocator?: EngineArtifactLocator
    observedArtifactLocators?: ArtifactReadLocator[]
    sourceArtifactLocators?: ArtifactReadLocator[]
    architectGoals: ArchitectGoalInput[]
    removals: GoalGraphRemoval[]
    graph: ArchitectContractGraph
    fidelity: ArchitectFidelityCoverage
    now: number
  },
): {
  contractGraphArtifactLocator: EngineArtifactLocator
  goalGraphProjectionArtifactLocator: EngineArtifactLocator
  persisted: Array<{
    id: string
    title: string
    llmID: string
    acceptance_specs: GoalRowInput["acceptance_specs"]
  }>
  llmToDBID: Map<string, string>
  mappedFidelity: ArchitectFidelityCoverage
} {
  const graph = ArchitectContractGraphSchema.parse(input.graph)
  const removals = input.removals.map((removal) => GoalGraphRemovalSchema.parse(removal))
  const duplicateGoalIDs = input.architectGoals
    .map((goal) => goal.llmID)
    .filter((goalID, index, all) => all.indexOf(goalID) !== index)
  if (duplicateGoalIDs.length > 0) {
    throw new Error(`Architect Goal graph contains duplicate Goal IDs: ${[...new Set(duplicateGoalIDs)].join(", ")}`)
  }
  const duplicateRemovalIDs = removals
    .map((removal) => removal.goal_id)
    .filter((goalID, index, all) => all.indexOf(goalID) !== index)
  if (duplicateRemovalIDs.length > 0) {
    throw new Error(`Architect Goal graph contains duplicate removals: ${[...new Set(duplicateRemovalIDs)].join(", ")}`)
  }

  const requirementSet = exactArtifactLocatorBinding(db, {
    taskID: input.taskID,
    locator: input.requirementSetArtifactLocator,
    kind: "requirement_set",
  })
  assertArchitectReferenceIntegrity({
    goals: input.architectGoals,
    graph,
    requirementSet: requirementSet.row?.payload as RequirementSet | undefined,
    knownResearchEvidenceRefs: researchEvidenceRefsForArtifactLocators({
      db,
      taskID: input.taskID,
      artifactLocators: input.sourceArtifactLocators ?? [],
    }),
  })
  const selectedPrior = selectedPriorProjection(db, {
    taskID: input.taskID,
    locator: input.priorGoalGraphProjectionArtifactLocator,
  })
  const currentProjection = currentGoalGraphProjection(db, input.taskID)
  assertCurrentPriorGoalGraphProjection({
    current: currentProjection,
    selected: selectedPrior?.locator ?? null,
    taskID: input.taskID,
  })
  const priorContractGraph = exactPriorContractGraphFromProjection(db, {
    taskID: input.taskID,
    priorProjection: selectedPrior,
  })
  const priorGraphRow = priorContractGraph.row ?? undefined
  const priorGraphPayload = priorGraphRow ? parseGraphPayloadInTransaction(priorGraphRow) : undefined

  const allGoals = db.select().from(EngineGoalTable).where(eq(EngineGoalTable.task_id, input.taskID)).all()
  const allGoalsByID = new Map(allGoals.map((goal) => [goal.id, goal]))
  const currentGoalIDs = currentProjection?.payload.projection?.goal_revision_ids ?? []
  const currentGoalsByID = new Map(
    currentGoalIDs.map((goalID) => {
      const goal = allGoalsByID.get(goalID)
      if (!goal) {
        throw new Error(`Current GoalGraph projection ${currentProjection?.row.id} references missing Goal ${goalID}`)
      }
      return [goalID, goal] as const
    }),
  )
  const returnedExistingIDs = new Set(
    input.architectGoals.map((goal) => goal.llmID).filter((goalID) => currentGoalsByID.has(goalID)),
  )
  const durableRemovalIDs = new Set(removals.map((removal) => removal.goal_id))
  const unknownRemovalIDs = [...durableRemovalIDs].filter((goalID) => !currentGoalsByID.has(goalID))
  if (unknownRemovalIDs.length > 0) {
    throw new Error(`Architect Goal graph removes non-current Goal revisions: ${unknownRemovalIDs.join(", ")}`)
  }
  const overlap = [...returnedExistingIDs].filter((goalID) => durableRemovalIDs.has(goalID))
  if (overlap.length > 0) {
    throw new Error(`Architect Goal graph both returns and removes Goal revisions: ${overlap.join(", ")}`)
  }
  const omittedPriorGoals = currentGoalIDs.filter(
    (goalID) => !returnedExistingIDs.has(goalID) && !durableRemovalIDs.has(goalID),
  )
  if (omittedPriorGoals.length > 0) {
    throw new Error(
      `Architect Goal graph omitted prior Goal revisions without structured removals: ${omittedPriorGoals.join(", ")}`,
    )
  }
  const historicalAliasCollisions = input.architectGoals
    .map((goal) => goal.llmID)
    .filter((goalID) => allGoalsByID.has(goalID) && !currentGoalsByID.has(goalID))
  if (historicalAliasCollisions.length > 0) {
    throw new Error(
      `Architect Goal graph references non-current Goal revisions: ${historicalAliasCollisions.join(", ")}`,
    )
  }

  for (const goal of input.architectGoals) {
    const internalRuntimePaths = ProjectRuntimePaths.internalRuntimeRelativePaths(goal.owned_paths ?? [])
    if (internalRuntimePaths.length > 0) {
      throw new Error(
        `persistArchitectGoalProjection: goal ${goal.llmID} owned_paths include internal OpenCorvus runtime path(s): ` +
          internalRuntimePaths.join(", "),
      )
    }
  }

  const logicalIDByInputID = new Map(
    input.architectGoals.map((goal) => {
      const existing = currentGoalsByID.get(goal.llmID)
      return [goal.llmID, existing ? lineageRoot(existing, allGoalsByID) : goal.llmID] as const
    }),
  )
  const mapInputToLogicalID = (goalID: string) => {
    const mapped = logicalIDByInputID.get(goalID)
    if (!mapped) throw new Error(`Architect graph references unknown Goal ${goalID}`)
    return mapped
  }
  const priorGraphForComparison = priorGraphPayload
    ? normalizedGraphForComparison(priorGraphPayload.graph, (goalID) => {
        const goal = allGoalsByID.get(goalID)
        if (!goal) throw new Error(`Prior ContractGraph references missing Goal ${goalID}`)
        return lineageRoot(goal, allGoalsByID)
      })
    : normalizedGraphForComparison({ contracts: [] }, (goalID) => goalID)
  const nextGraphForComparison = normalizedGraphForComparison(graph, mapInputToLogicalID)

  const llmToDBID = new Map<string, string>()
  const changedExistingIDs = new Set<string>()
  for (const goal of input.architectGoals) {
    const existing = currentGoalsByID.get(goal.llmID)
    if (!existing) continue
    const logicalGoalID = lineageRoot(existing, allGoalsByID)
    const priorRequirementLocator =
      existing.requirement_set_artifact_id && existing.requirement_set_artifact_sha256
        ? EngineArtifactLocatorSchema.parse({
            source: "engine_artifact",
            artifact_id: existing.requirement_set_artifact_id,
            catalog_revision: existing.requirement_set_artifact_revision,
            expected_sha256: existing.requirement_set_artifact_sha256,
          })
        : null
    const priorSignature = goalContractSignature({
      goal: existing,
      requirementSetLocator: priorRequirementLocator,
      graphSlice: relevantGraphSlice(priorGraphForComparison, logicalGoalID, acceptanceContractIDs(existing)),
      fidelitySlice: goalFidelitySlice(
        priorGraphPayload?.fidelity ?? emptyArchitectFidelityState(),
        existing.id,
        (goalID) => {
          const row = allGoalsByID.get(goalID)
          if (!row) throw new Error(`Prior GoalGraph fidelity references missing Goal ${goalID}`)
          return lineageRoot(row, allGoalsByID)
        },
      ),
      source: existing.source,
    })
    const nextSource = goal.source ?? "spec"
    const nextSignature = goalContractSignature({
      goal,
      requirementSetLocator: requirementSet.locator,
      graphSlice: relevantGraphSlice(nextGraphForComparison, logicalGoalID, acceptanceContractIDs(goal)),
      fidelitySlice: goalFidelitySlice(input.fidelity, goal.llmID, mapInputToLogicalID),
      source: nextSource,
    })
    if (priorSignature === nextSignature) {
      llmToDBID.set(goal.llmID, existing.id)
    } else {
      llmToDBID.set(goal.llmID, Identifier.ascending("goal"))
      changedExistingIDs.add(goal.llmID)
    }
  }
  for (const goal of input.architectGoals) {
    if (!llmToDBID.has(goal.llmID)) {
      const durableID = goal.goalID ?? Identifier.ascending("goal")
      if (allGoalsByID.has(durableID) || [...llmToDBID.values()].includes(durableID)) {
        throw new Error(`Architect Goal graph durable Goal ID already exists: ${durableID}`)
      }
      llmToDBID.set(goal.llmID, durableID)
    }
  }

  const mapInputToDurableID = (goalID: string) => {
    const mapped = llmToDBID.get(goalID)
    if (!mapped) throw new Error(`Architect output references unknown Goal ${goalID}`)
    return mapped
  }
  const mappedGraph = remapArchitectContractGraphGoalIDs(graph, mapInputToDurableID)
  const mappedGoals = input.architectGoals.map((goal) => ({
    input: goal,
    id: mapInputToDurableID(goal.llmID),
  }))
  const mappedFidelity = mapArchitectFidelity(input.fidelity, mapInputToDurableID)
  const durableRemovals = removals
  const contractGraphArtifactID = Identifier.ascending("artifact")
  const graphPayload = ArchitectContractGraphArtifactPayloadSchema.parse({
    producer: input.producer,
    requirement_set_artifact_locator: requirementSet.locator,
    prior_contract_graph_artifact_locator: priorContractGraph.locator,
    observed_artifact_locators: input.observedArtifactLocators,
    source_artifact_locators: input.sourceArtifactLocators,
    graph: mappedGraph,
    fidelity: mappedFidelity,
  })
  insertEngineArtifact(db, {
    id: contractGraphArtifactID,
    taskID: input.taskID,
    kind: "architect_contract_graph",
    label: "ArchitectContractGraph",
    payload: graphPayload,
    timeCreated: input.now,
  })
  const contractGraphArtifactLocator = insertedEngineArtifactLocator(db, {
    taskID: input.taskID,
    artifactID: contractGraphArtifactID,
    kind: "architect_contract_graph",
  })
  const projectionArtifactID = Identifier.ascending("artifact")
  const projectionPayload = GoalGraphProjectionArtifactPayloadSchema.parse({
    producer: input.producer,
    observed_artifact_locators: input.observedArtifactLocators,
    source_artifact_locators: input.sourceArtifactLocators,
    prior_projection_artifact_locator: selectedPrior?.locator ?? null,
    contract_graph_artifact_locator: contractGraphArtifactLocator,
    projection: {
      goal_revision_ids: mappedGoals.map((goal) => goal.id),
      removals: durableRemovals,
    },
    projected_goals: mappedGoals.map((goal) => {
      const materialized = allGoalsByID.get(goal.id)
      return materialized
        ? {
            id: materialized.id,
            title: materialized.title,
            objective: materialized.objective,
            acceptance_specs: materialized.acceptance_specs,
            owned_paths: materialized.owned_paths,
            priority: materialized.priority,
            kind: materialized.kind,
            source: materialized.source,
          }
        : {
            id: goal.id,
            title: goal.input.title,
            objective: goal.input.objective,
            acceptance_specs: goal.input.acceptance_specs,
            owned_paths: goal.input.owned_paths ?? [],
            priority: goal.input.priority ?? "blocking",
            kind: goal.input.kind ?? "feature",
            source: goal.input.source ?? "spec",
          }
    }),
    candidate_goals: [],
    candidate_removals: [],
    findings: [],
    conflicts: [],
    observed_current_projection_artifact_locator: null,
  })
  insertEngineArtifact(db, {
    id: projectionArtifactID,
    taskID: input.taskID,
    kind: "goal_graph_projection",
    label: "GoalGraphProjection",
    payload: projectionPayload,
    timeCreated: input.now,
  })
  const goalGraphProjectionArtifactLocator = insertedEngineArtifactLocator(db, {
    taskID: input.taskID,
    artifactID: projectionArtifactID,
    kind: "goal_graph_projection",
  })

  let nextOrderIndex = allGoals.reduce((maximum, goal) => Math.max(maximum, goal.order_index), -1) + 1
  for (const mapped of mappedGoals) {
    const existing = currentGoalsByID.get(mapped.input.llmID)
    const unchanged = existing?.id === mapped.id
    if (unchanged) continue
    db.insert(EngineGoalTable)
      .values({
        id: mapped.id,
        task_id: input.taskID,
        requirement_set_artifact_id: requirementSet.id,
        requirement_set_artifact_revision: requirementSet.revision,
        requirement_set_artifact_sha256: requirementSet.sha256,
        contract_graph_artifact_id: contractGraphArtifactLocator.artifact_id,
        contract_graph_artifact_revision: contractGraphArtifactLocator.catalog_revision,
        contract_graph_artifact_sha256: contractGraphArtifactLocator.expected_sha256,
        title: mapped.input.title,
        slug: goalSlug(mapped.input.title),
        objective: mapped.input.objective,
        acceptance_specs: mapped.input.acceptance_specs,
        owned_paths: mapped.input.owned_paths ?? [],
        kind: mapped.input.kind ?? "feature",
        metadata: {
          ...(existing?.metadata ?? {}),
          ...(mapped.input.metadata ?? {}),
        },
        priority: mapped.input.priority ?? "blocking",
        source: mapped.input.source ?? "spec",
        supersede_of: changedExistingIDs.has(mapped.input.llmID) ? mapped.input.llmID : null,
        order_index: existing?.order_index ?? nextOrderIndex++,
        time_created: input.now,
        time_updated: input.now,
      })
      .run()
  }

  const insertedGoalIDs = new Set(
    db
      .select({ id: EngineGoalTable.id })
      .from(EngineGoalTable)
      .where(eq(EngineGoalTable.task_id, input.taskID))
      .all()
      .map((goal) => goal.id),
  )
  const projection = projectionPayload.projection
  if (!projection) throw new Error("Projected Architect Goal graph unexpectedly has a null projection")
  const missingProjectionGoals = projection.goal_revision_ids.filter((goalID) => !insertedGoalIDs.has(goalID))
  if (missingProjectionGoals.length > 0) {
    throw new Error(`GoalGraph projection references unpersisted Goal revisions: ${missingProjectionGoals.join(", ")}`)
  }
  return {
    contractGraphArtifactLocator,
    goalGraphProjectionArtifactLocator,
    persisted: mappedGoals.map((goal) => ({
      id: goal.id,
      title: goal.input.title,
      llmID: goal.input.llmID,
      acceptance_specs: goal.input.acceptance_specs,
    })),
    llmToDBID,
    mappedFidelity,
  }
}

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
