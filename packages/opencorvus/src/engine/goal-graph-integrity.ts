import { type Database, and, eq } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import { assertEngineArtifactPayloadIdentity } from "./artifact-catalog-metadata"
import { type GoalRow } from "./store"
import { remapArchitectContractGraphGoalIDs, type ArchitectContractGraph } from "@/architect/contract-graph"
import type { ArchitectFidelityCoverage } from "@/architect/types"
import { ArchitectContractGraphArtifactPayloadSchema } from "./architect-contract-graph-artifact"
import { GoalGraphProjectionArtifactPayloadSchema, resolveGoalGraphProjectionTip } from "./goal-graph-projection"
import { type RequirementSet } from "@/requirements/types"
import { EngineArtifactLocatorSchema, type EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { requireEngineArtifactByLocator } from "./engine-artifact-version-facts"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { classifyArchitectReferenceIntegrity } from "@/architect/reference-integrity"

export type EngineDatabaseConnection = Parameters<Parameters<typeof Database.transaction>[0]>[0]

export interface GoalRowInput {
  goalID?: string
  title: string
  objective: string
  acceptance_specs: import("@/acceptance/types").AcceptanceSpec[]
  owned_paths?: string[]
  kind?: string
  priority?: "blocking" | "advisory"
  source?: "spec" | "system"
  metadata?: Record<string, unknown>
}

function exactGoalArtifactBinding(
  db: Database.TxOrDb,
  input: {
    taskID: string
    artifactID: string | undefined
    kind: "requirement_set" | "architect_contract_graph" | "goal_graph_projection"
  },
): { id: string | null; revision: number | null; sha256: string | null } {
  if (!input.artifactID) return { id: null, revision: null, sha256: null }
  const row = db
    .select({
      id: EngineArtifactTable.id,
      taskID: EngineArtifactTable.task_id,
      kind: EngineArtifactTable.kind,
      sha256: EngineArtifactTable.payload_sha256,
      revision: EngineArtifactTable.catalog_revision,
    })
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.id, input.artifactID))
    .get()
  if (!row || row.taskID !== input.taskID || row.kind !== input.kind) {
    throw new Error(`Goal Artifact binding ${input.artifactID} is not a ${input.kind} fact in Task ${input.taskID}`)
  }
  return { id: row.id, revision: row.revision, sha256: row.sha256 }
}

export type ArchitectGoalInput = GoalRowInput & { llmID: string }

const ArchitectReferenceIntegrityError = NamedError.create(
  "ArchitectReferenceIntegrityError",
  z.object({
    code: z.enum([
      "unknown_requirement_ids",
      "unknown_contract_ids",
      "unselected_research_evidence_refs",
    ]),
    message: z.string().min(1),
    references: z.array(z.string().min(1)).min(1),
  }),
)

export function exactArtifactLocatorBinding(
  db: Database.TxOrDb,
  input: {
    taskID: string
    locator: EngineArtifactLocator | undefined
    kind: "requirement_set" | "architect_contract_graph" | "goal_graph_projection"
  },
): {
  id: string | null
  revision: number | null
  sha256: string | null
  locator: EngineArtifactLocator | null
  row: ReturnType<typeof requireEngineArtifactByLocator> | null
} {
  if (!input.locator) return { id: null, revision: null, sha256: null, locator: null, row: null }
  const locator = EngineArtifactLocatorSchema.parse(input.locator)
  const row = requireEngineArtifactByLocator({
    db,
    taskID: input.taskID,
    locator,
  })
  if (row.kind !== input.kind) {
    throw new Error(
      `Architect exact ${input.kind} locator does not resolve in Task ${input.taskID}: ${JSON.stringify(locator)}`,
    )
  }
  return {
    id: row.id,
    revision: locator.catalog_revision,
    sha256: row.payload_sha256,
    locator,
    row,
  }
}

export function parseGraphPayloadInTransaction(row: typeof EngineArtifactTable.$inferSelect) {
  assertEngineArtifactPayloadIdentity({
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    payloadSHA256: row.payload_sha256,
    payloadBytes: row.payload_bytes,
  })
  return ArchitectContractGraphArtifactPayloadSchema.parse(row.payload)
}

function parseGoalGraphProjectionPayloadInTransaction(row: typeof EngineArtifactTable.$inferSelect) {
  assertEngineArtifactPayloadIdentity({
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    payloadSHA256: row.payload_sha256,
    payloadBytes: row.payload_bytes,
  })
  return GoalGraphProjectionArtifactPayloadSchema.parse(row.payload)
}

export function currentGoalGraphProjection(
  db: EngineDatabaseConnection,
  taskID: string,
):
  | {
      row: typeof EngineArtifactTable.$inferSelect
      payload: ReturnType<typeof parseGoalGraphProjectionPayloadInTransaction>
    }
  | undefined {
  const rows = db
    .select()
    .from(EngineArtifactTable)
    .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "goal_graph_projection")))
    .orderBy(EngineArtifactTable.time_created, EngineArtifactTable.id)
    .all()
  const tip = resolveGoalGraphProjectionTip(
    taskID,
    rows.map((row) => ({
      ...row,
      payload: parseGoalGraphProjectionPayloadInTransaction(row),
    })),
  )
  return tip ? { row: tip, payload: tip.payload } : undefined
}

export class GoalGraphProjectionConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "GoalGraphProjectionConflictError"
  }
}

export function assertCurrentPriorGoalGraphProjection(input: {
  current:
    | {
        row: typeof EngineArtifactTable.$inferSelect
        payload: ReturnType<typeof parseGoalGraphProjectionPayloadInTransaction>
      }
    | undefined
  selected: EngineArtifactLocator | null
  taskID: string
}) {
  if (!input.current && !input.selected) return
  if (
    !input.current ||
    !input.selected ||
    input.current.row.id !== input.selected.artifact_id ||
    input.current.row.payload_sha256 !== input.selected.expected_sha256
  ) {
    throw new GoalGraphProjectionConflictError(
      `Architect prior GoalGraph projection selection is stale for Task ${input.taskID}; ` +
        `current=${input.current ? `${input.current.row.id}@${input.current.row.payload_sha256}` : "(none)"}; ` +
        `selected=${input.selected ? `${input.selected.artifact_id}@${input.selected.expected_sha256}` : "(none)"}`,
    )
  }
}

export function lineageRoot(goal: GoalRow, goalsByID: ReadonlyMap<string, GoalRow>): string {
  const visited = new Set<string>()
  let cursor = goal
  while (cursor.supersede_of) {
    if (visited.has(cursor.id)) {
      throw new Error(`Goal revision lineage cycle detected at ${cursor.id}`)
    }
    visited.add(cursor.id)
    const prior = goalsByID.get(cursor.supersede_of)
    if (!prior) {
      throw new Error(`Goal ${cursor.id} supersedes missing Goal ${cursor.supersede_of}`)
    }
    cursor = prior
  }
  return cursor.id
}

export function normalizedGraphForComparison(graph: ArchitectContractGraph, mapGoalID: (goalID: string) => string) {
  const mapped = remapArchitectContractGraphGoalIDs(graph, mapGoalID)
  return {
    contracts: mapped.contracts
      .map((contract) => ({
        ...contract,
        consumer_goal_ids: [...contract.consumer_goal_ids].sort(),
        artifact_paths: [...contract.artifact_paths].sort(),
        evidence_refs: [...contract.evidence_refs].sort(),
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  }
}

export function acceptanceContractIDs(goal: ArchitectGoalInput | GoalRow): Set<string> {
  return new Set(
    (goal.acceptance_specs ?? []).flatMap((spec) =>
      spec.scorers.flatMap((scorer) => (scorer.type === "contract_audit" ? scorer.spec.contract_ids : [])),
    ),
  )
}

export function assertArchitectReferenceIntegrity(input: {
  goals: readonly ArchitectGoalInput[]
  graph: ArchitectContractGraph
  requirementSet: RequirementSet | undefined
  knownResearchEvidenceRefs: readonly string[]
}): void {
  const issue = classifyArchitectReferenceIntegrity({
    goals: input.goals,
    graph: input.graph,
    requirementIDs: input.requirementSet?.requirements.map((requirement) => requirement.id) ?? [],
    knownResearchEvidenceRefs: input.knownResearchEvidenceRefs,
  })[0]
  if (issue) throw new ArchitectReferenceIntegrityError(issue)
}

export function relevantGraphSlice(
  graph: ReturnType<typeof normalizedGraphForComparison>,
  logicalGoalID: string,
  referencedContractIDs: ReadonlySet<string>,
) {
  return {
    contracts: graph.contracts.filter(
      (contract) =>
        contract.producer_goal_id === logicalGoalID ||
        contract.consumer_goal_ids.includes(logicalGoalID) ||
        referencedContractIDs.has(contract.id),
    ),
  }
}

export function stableJSONStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJSONStringify).join(",")}]`
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right),
    )
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJSONStringify(entry)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

export function goalContractSignature(input: {
  goal: ArchitectGoalInput | GoalRow
  requirementSetLocator: EngineArtifactLocator | null
  graphSlice: ReturnType<typeof relevantGraphSlice>
  fidelitySlice: ArchitectFidelityCoverage
  source: string
}): string {
  return stableJSONStringify({
    requirement_set_artifact_locator: input.requirementSetLocator,
    title: input.goal.title,
    objective: input.goal.objective,
    acceptance_specs: [...(input.goal.acceptance_specs ?? [])].sort((left, right) => left.id.localeCompare(right.id)),
    owned_paths: [...(input.goal.owned_paths ?? [])].sort(),
    kind: input.goal.kind ?? "feature",
    priority: input.goal.priority ?? "blocking",
    source: input.source,
    relevant_contract_graph_slice: input.graphSlice,
    fidelity: input.fidelitySlice,
  })
}

export function mapArchitectFidelity(
  fidelity: ArchitectFidelityCoverage,
  mapGoalID: (goalID: string) => string,
): ArchitectFidelityCoverage {
  return {
    sourceCoverage: fidelity.sourceCoverage.map((row) => ({
      ...row,
      goal_ids: row.goal_ids.map(mapGoalID),
    })),
    referenceCoverage: fidelity.referenceCoverage.map((row) => ({
      ...row,
      goal_ids: row.goal_ids.map(mapGoalID),
    })),
    assemblyOwners: fidelity.assemblyOwners.map((row) => ({
      ...row,
      goal_id: mapGoalID(row.goal_id),
    })),
  }
}

export function goalFidelitySlice(
  fidelity: ArchitectFidelityCoverage,
  goalID: string,
  mapGoalID: (goalID: string) => string,
): ArchitectFidelityCoverage {
  const mappedGoalID = mapGoalID(goalID)
  return {
    sourceCoverage: fidelity.sourceCoverage
      .filter((row) => row.goal_ids.map(mapGoalID).includes(mappedGoalID))
      .map((row) => ({
        ...row,
        paths: [...row.paths].sort(),
        goal_ids: row.goal_ids.map(mapGoalID).sort(),
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    referenceCoverage: fidelity.referenceCoverage
      .filter((row) => row.goal_ids.map(mapGoalID).includes(mappedGoalID))
      .map((row) => ({
        ...row,
        goal_ids: row.goal_ids.map(mapGoalID).sort(),
        visual_spec_ids: [...row.visual_spec_ids].sort(),
        reference_regions: [...row.reference_regions].sort((left, right) =>
          left.reference_region_key.localeCompare(right.reference_region_key),
        ),
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    assemblyOwners: fidelity.assemblyOwners
      .filter((row) => mapGoalID(row.goal_id) === mappedGoalID)
      .map((row) => ({ ...row, goal_id: mapGoalID(row.goal_id) }))
      .sort((left, right) => left.surface.localeCompare(right.surface)),
  }
}

export function insertedEngineArtifactLocator(
  db: EngineDatabaseConnection,
  input: {
    taskID: string
    artifactID: string
    kind: "architect_contract_graph" | "goal_graph_projection"
  },
): EngineArtifactLocator {
  const binding = exactGoalArtifactBinding(db, {
    taskID: input.taskID,
    artifactID: input.artifactID,
    kind: input.kind,
  })
  if (!binding.id || typeof binding.revision !== "number" || typeof binding.sha256 !== "string") {
    throw new Error(`Inserted ${input.kind} ${input.artifactID} has no canonical SHA-256 digest`)
  }
  return EngineArtifactLocatorSchema.parse({
    source: "engine_artifact",
    artifact_id: binding.id,
    catalog_revision: binding.revision,
    expected_sha256: binding.sha256,
  })
}

export function selectedPriorProjection(
  db: EngineDatabaseConnection,
  input: {
    taskID: string
    locator?: EngineArtifactLocator
  },
) {
  const binding = exactArtifactLocatorBinding(db, {
    taskID: input.taskID,
    locator: input.locator,
    kind: "goal_graph_projection",
  })
  if (!binding.id) return undefined
  const row = binding.row!
  const payload = parseGoalGraphProjectionPayloadInTransaction(row)
  if (payload.projection === null) {
    throw new Error(`Architect prior GoalGraph projection ${binding.id} is a non-executable Candidate.`)
  }
  return {
    row,
    payload,
    locator: binding.locator!,
  }
}

export function exactPriorContractGraphFromProjection(
  db: EngineDatabaseConnection,
  input: {
    taskID: string
    priorProjection?: ReturnType<typeof selectedPriorProjection>
  },
) {
  const locator = input.priorProjection?.payload.contract_graph_artifact_locator ?? undefined
  return exactArtifactLocatorBinding(db, {
    taskID: input.taskID,
    locator,
    kind: "architect_contract_graph",
  })
}
