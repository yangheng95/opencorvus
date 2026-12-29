import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Identifier } from "@/id/id"
import { type Database, and, eq } from "@/storage/db"
import { EngineArtifactTable, EngineGoalTable } from "./engine.sql"
import { assertEngineArtifactPayloadIdentity } from "./artifact-catalog-metadata"
import { insertEngineArtifact } from "./artifact"
import { type GoalRow } from "./store"
import {
  GoalGraphProjectionArtifactPayloadSchema,
  type GoalGraphRemoval,
  type GoalGraphMutationProducer,
} from "./goal-graph-projection"
import { EngineArtifactLocatorSchema, type EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { requirementIDsFromAcceptanceSpecs } from "@/requirements/traceability"
import {
  type GoalRowInput,
  exactArtifactLocatorBinding,
  parseGraphPayloadInTransaction,
  currentGoalGraphProjection,
  stableJSONStringify,
  insertedEngineArtifactLocator,
} from "./goal-graph-integrity"

export const GoalRevisionConflictError = NamedError.create(
  "GoalRevisionConflictError",
  z.object({
    taskID: z.string(),
    goalID: z.string(),
    currentGoalIDs: z.array(z.string()),
    message: z.string(),
  }),
)

export const GoalRequirementBindingError = NamedError.create(
  "GoalRequirementBindingError",
  z.object({
    taskID: z.string(),
    code: z.enum([
      "missing_requirement_set",
      "ambiguous_requirement_set",
      "unknown_requirement_ids",
    ]),
    requirementIDs: z.array(z.string()),
    message: z.string(),
  }),
)

function parseRequirementSetIDsInTransaction(row: typeof EngineArtifactTable.$inferSelect): Set<string> {
  assertEngineArtifactPayloadIdentity({
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    payloadSHA256: row.payload_sha256,
    payloadBytes: row.payload_bytes,
  })
  const payload = row.payload as {
    requirement_set?: { requirements?: Array<{ id?: unknown }> }
    requirements?: Array<{ id?: unknown }>
  }
  const items = Array.isArray(payload?.requirement_set?.requirements)
    ? payload.requirement_set.requirements
    : Array.isArray(payload?.requirements)
      ? payload.requirements
      : []
  const ids = new Set<string>()
  for (const item of items) {
    if (typeof item?.id === "string" && item.id.trim().length > 0) ids.add(item.id.trim())
  }
  return ids
}

type RequirementSetBinding = {
  id: string | null
  revision: number | null
  sha256: string | null
  row: typeof EngineArtifactTable.$inferSelect | null
}

function resolveMutationRequirementSetBinding(
  db: Database.TxOrDb,
  input: {
    taskID: string
    claimedRequirementIDs: readonly string[]
    explicitLocator?: EngineArtifactLocator | null
    graphLocator?: EngineArtifactLocator | null
    priorGoal?: GoalRow
  },
): RequirementSetBinding {
  const explicitOrGraphLocator = input.explicitLocator ?? input.graphLocator ?? undefined
  let binding: RequirementSetBinding = { id: null, revision: null, sha256: null, row: null }

  if (explicitOrGraphLocator) {
    const resolved = exactArtifactLocatorBinding(db, {
      taskID: input.taskID,
      locator: explicitOrGraphLocator,
      kind: "requirement_set",
    })
    binding = { id: resolved.id, revision: resolved.revision, sha256: resolved.sha256, row: resolved.row }
  } else if (
    input.priorGoal?.requirement_set_artifact_id &&
    input.priorGoal.requirement_set_artifact_revision !== null &&
    input.priorGoal.requirement_set_artifact_sha256
  ) {
    const resolved = exactArtifactLocatorBinding(db, {
      taskID: input.taskID,
      locator: {
        source: "engine_artifact",
        artifact_id: input.priorGoal.requirement_set_artifact_id,
        catalog_revision: input.priorGoal.requirement_set_artifact_revision,
        expected_sha256: input.priorGoal.requirement_set_artifact_sha256,
      },
      kind: "requirement_set",
    })
    binding = { id: resolved.id, revision: resolved.revision, sha256: resolved.sha256, row: resolved.row }
  } else if (input.claimedRequirementIDs.length > 0) {
    const rows = db
      .select()
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, input.taskID), eq(EngineArtifactTable.kind, "requirement_set")))
      .orderBy(EngineArtifactTable.time_created, EngineArtifactTable.id)
      .all()
    if (rows.length === 0) {
      throw new GoalRequirementBindingError({
        taskID: input.taskID,
        code: "missing_requirement_set",
        requirementIDs: [...input.claimedRequirementIDs],
        message: `Delivery Slice claims requirement(s) [${input.claimedRequirementIDs.join(", ")}] but Task ${input.taskID} has no persisted requirement_set artifact.`,
      })
    }
    if (rows.length === 1) {
      const row = rows[0]!
      binding = { id: row.id, revision: row.catalog_revision, sha256: row.payload_sha256, row }
    } else {
      const matching = rows.filter((row) => {
        const known = parseRequirementSetIDsInTransaction(row)
        return input.claimedRequirementIDs.every((reqID) => known.has(reqID))
      })
      if (matching.length === 1) {
        const row = matching[0]!
        binding = { id: row.id, revision: row.catalog_revision, sha256: row.payload_sha256, row }
      } else if (matching.length > 1) {
        throw new GoalRequirementBindingError({
          taskID: input.taskID,
          code: "ambiguous_requirement_set",
          requirementIDs: [...input.claimedRequirementIDs],
          message: `Delivery Slice claims requirement(s) [${input.claimedRequirementIDs.join(", ")}] matching ${matching.length} requirement_set artifacts in Task ${input.taskID}; specify requirementSetArtifactLocator explicitly.`,
        })
      } else {
        throw new GoalRequirementBindingError({
          taskID: input.taskID,
          code: "unknown_requirement_ids",
          requirementIDs: [...input.claimedRequirementIDs],
          message: `Delivery Slice claims requirement(s) [${input.claimedRequirementIDs.join(", ")}] not satisfied by any requirement_set artifact in Task ${input.taskID}.`,
        })
      }
    }
  }

  if (binding.row && input.claimedRequirementIDs.length > 0) {
    const known = parseRequirementSetIDsInTransaction(binding.row)
    const unknown = input.claimedRequirementIDs.filter((reqID) => !known.has(reqID))
    if (unknown.length > 0) {
      throw new GoalRequirementBindingError({
        taskID: input.taskID,
        code: "unknown_requirement_ids",
        requirementIDs: unknown,
        message: `Delivery Slice references unknown requirement ID(s) [${unknown.join(", ")}] outside requirement_set ${binding.id}@${binding.revision}.`,
      })
    }
  }
  return binding
}

/**
 * Derive a human-readable slug from a goal title. Display-only — goal_id
 * remains the sole identity. Immutable once set.
 */
export function goalSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "goal"
  )
}

type GoalMutationContractValues = Partial<
  Pick<
    typeof EngineGoalTable.$inferInsert,
    "title" | "objective" | "acceptance_specs" | "owned_paths" | "priority" | "kind"
  >
>

export type ApplyGoalGraphMutationInput = {
  taskID: string
  producer: GoalGraphMutationProducer
  requirementSetArtifactLocator?: EngineArtifactLocator | null
  now?: number
  mutation:
    | { operation: "add"; goal: GoalRowInput }
    | { operation: "modify"; goalID: string; values: GoalMutationContractValues }
    | { operation: "remove"; goalID: string }
}

export type ApplyGoalGraphMutationResult =
  | {
      status: "unchanged"
      goalID: string
      goalGraphProjectionArtifactLocator: EngineArtifactLocator
    }
  | {
      status: "applied"
      goalID?: string
      supersedeOf?: string
      goalGraphProjectionArtifactLocator: EngineArtifactLocator
    }

export function applyGoalGraphMutationInTransaction(
  db: Database.TxOrDb,
  input: ApplyGoalGraphMutationInput,
): ApplyGoalGraphMutationResult {
  if (input.producer.operation !== input.mutation.operation) {
    throw new Error(
      `GoalGraph producer operation ${input.producer.operation} does not match mutation ${input.mutation.operation}`,
    )
  }
  const now = input.now ?? Date.now()
  const current = currentGoalGraphProjection(db, input.taskID)
  const currentLocator = current
    ? EngineArtifactLocatorSchema.parse({
        source: "engine_artifact",
        artifact_id: current.row.id,
        catalog_revision: current.row.catalog_revision,
        expected_sha256: current.row.payload_sha256,
      })
    : null
  const currentGoalIDs = current?.payload.projection?.goal_revision_ids ?? []
  const allGoals = db.select().from(EngineGoalTable).where(eq(EngineGoalTable.task_id, input.taskID)).all()
  const goalsByID = new Map(allGoals.map((goal) => [goal.id, goal]))
  const currentGoalsByID = new Map(
    currentGoalIDs.map((goalID) => {
      const goal = goalsByID.get(goalID)
      if (!goal) {
        throw new Error(`Current GoalGraph projection ${current?.row.id} references missing Goal ${goalID}`)
      }
      return [goalID, goal] as const
    }),
  )
  const graphBinding = exactArtifactLocatorBinding(db, {
    taskID: input.taskID,
    locator: current?.payload.contract_graph_artifact_locator ?? undefined,
    kind: "architect_contract_graph",
  })
  const graphRow = graphBinding.row ?? undefined
  const graphPayload = graphRow ? parseGraphPayloadInTransaction(graphRow) : undefined
  const nextMembership = [...currentGoalIDs]
  let goalID: string | undefined
  let supersedeOf: string | undefined
  let removals: GoalGraphRemoval[] = []
  const nextGoalRows: GoalRow[] = []
  let finding:
    | {
        code:
          | "architect_graph_not_reauthored_after_goal_add"
          | "architect_graph_not_reauthored_after_goal_modify"
          | "architect_graph_references_removed_goal"
        message: string
      }
    | undefined

  const insertRevision = (goal: GoalRow, values: GoalMutationContractValues, reason: string) => {
    const id = Identifier.ascending("goal")
    const title = values.title ?? goal.title
    const acceptanceSpecs = values.acceptance_specs ?? goal.acceptance_specs
    const requirementSet = resolveMutationRequirementSetBinding(db, {
      taskID: input.taskID,
      claimedRequirementIDs: requirementIDsFromAcceptanceSpecs(acceptanceSpecs),
      explicitLocator: input.requirementSetArtifactLocator,
      graphLocator: graphPayload?.requirement_set_artifact_locator,
      priorGoal: goal,
    })
    db.insert(EngineGoalTable)
      .values({
        ...goal,
        id,
        title,
        slug: title === goal.title ? goal.slug : goalSlug(title),
        objective: values.objective ?? goal.objective,
        acceptance_specs: acceptanceSpecs,
        owned_paths: values.owned_paths ?? goal.owned_paths,
        priority: values.priority ?? goal.priority,
        kind: values.kind ?? goal.kind,
        requirement_set_artifact_id: requirementSet.id,
        requirement_set_artifact_revision: requirementSet.revision,
        requirement_set_artifact_sha256: requirementSet.sha256,
        contract_graph_artifact_id: graphBinding.id,
        contract_graph_artifact_revision: graphBinding.revision,
        contract_graph_artifact_sha256: graphBinding.sha256,
        supersede_of: goal.id,
        metadata: {
          ...(goal.metadata ?? {}),
          revision_reason: reason,
        },
        time_created: now,
        time_updated: now,
      })
      .run()
    const inserted = db.select().from(EngineGoalTable).where(eq(EngineGoalTable.id, id)).get()
    if (!inserted) throw new Error(`Goal revision ${id} was not persisted`)
    goalsByID.set(id, inserted)
    nextGoalRows.push(inserted)
    return inserted
  }

  if (input.mutation.operation === "add") {
    const id = input.mutation.goal.goalID ?? Identifier.ascending("goal")
    if (goalsByID.has(id)) throw new Error(`GoalGraph add Goal ID already exists: ${id}`)
    const requirementSet = resolveMutationRequirementSetBinding(db, {
      taskID: input.taskID,
      claimedRequirementIDs: requirementIDsFromAcceptanceSpecs(input.mutation.goal.acceptance_specs),
      explicitLocator: input.requirementSetArtifactLocator,
      graphLocator: graphPayload?.requirement_set_artifact_locator,
    })
    const orderIndex = allGoals.reduce((maximum, goal) => Math.max(maximum, goal.order_index), -1) + 1
    db.insert(EngineGoalTable)
      .values({
        id,
        task_id: input.taskID,
        requirement_set_artifact_id: requirementSet.id,
        requirement_set_artifact_revision: requirementSet.revision,
        requirement_set_artifact_sha256: requirementSet.sha256,
        contract_graph_artifact_id: graphBinding.id,
        contract_graph_artifact_revision: graphBinding.revision,
        contract_graph_artifact_sha256: graphBinding.sha256,
        title: input.mutation.goal.title,
        slug: goalSlug(input.mutation.goal.title),
        objective: input.mutation.goal.objective,
        acceptance_specs: input.mutation.goal.acceptance_specs,
        owned_paths: input.mutation.goal.owned_paths ?? [],
        kind: input.mutation.goal.kind ?? "feature",
        metadata: input.mutation.goal.metadata ?? {},
        priority: input.mutation.goal.priority ?? "blocking",
        source: input.mutation.goal.source ?? "system",
        supersede_of: null,
        order_index: orderIndex,
        time_created: now,
        time_updated: now,
      })
      .run()
    const inserted = db.select().from(EngineGoalTable).where(eq(EngineGoalTable.id, id)).get()
    if (!inserted) throw new Error(`Goal ${id} was not persisted`)
    goalsByID.set(id, inserted)
    nextGoalRows.push(inserted)
    nextMembership.push(id)
    goalID = id
    finding = {
      code: "architect_graph_not_reauthored_after_goal_add",
      message: `Goal ${id} was added by ${input.producer.kind}; the referenced Architect graph was not rewritten by this command.`,
    }
  } else {
    const target = currentGoalsByID.get(input.mutation.goalID)
    if (!target) {
      throw new GoalRevisionConflictError({
        taskID: input.taskID,
        goalID: input.mutation.goalID,
        currentGoalIDs: [...nextMembership],
        message: `Goal ${input.mutation.goalID} is not an exact member of the current GoalGraph`,
      })
    }
    if (input.producer.target_goal_id !== null && input.producer.target_goal_id !== target.id) {
      throw new Error(
        `GoalGraph producer target ${input.producer.target_goal_id} does not match mutation target ${target.id}`,
      )
    }
    const targetIndex = nextMembership.indexOf(target.id)
    if (input.mutation.operation === "modify") {
      const values = input.mutation.values
      const changed = Object.entries(values).some(
        ([key, value]) =>
          value !== undefined && stableJSONStringify(value) !== stableJSONStringify(target[key as keyof GoalRow]),
      )
      if (!changed) {
        if (!currentLocator) {
          throw new Error(`Goal ${target.id} has no current GoalGraph projection`)
        }
        return {
          status: "unchanged",
          goalID: target.id,
          goalGraphProjectionArtifactLocator: currentLocator,
        }
      }
      const revised = insertRevision(target, values, input.producer.reason)
      nextMembership[targetIndex] = revised.id
      goalID = revised.id
      supersedeOf = target.id
      finding = {
        code: "architect_graph_not_reauthored_after_goal_modify",
        message: `Goal ${target.id} was revised as ${revised.id} by ${input.producer.kind}; the referenced Architect graph remains immutable provenance.`,
      }
    } else {
      nextMembership.splice(targetIndex, 1)
      removals = [{ goal_id: target.id, reason: input.producer.reason }]
      goalID = target.id
      finding = {
        code: "architect_graph_references_removed_goal",
        message: `Goal ${target.id} was removed by ${input.producer.kind}; any references in the immutable Architect graph remain visible until Architect re-entry.`,
      }
    }
  }

  const projectionArtifactID = Identifier.ascending("artifact")
  const projectionPayload = GoalGraphProjectionArtifactPayloadSchema.parse({
    producer: input.producer,
    observed_artifact_locators: [],
    source_artifact_locators: [],
    prior_projection_artifact_locator: currentLocator,
    contract_graph_artifact_locator: current?.payload.contract_graph_artifact_locator ?? null,
    projection: {
      goal_revision_ids: nextMembership,
      removals,
    },
    projected_goals: nextMembership.map((goalID) => {
      const goal = goalsByID.get(goalID)
      if (!goal) throw new Error(`GoalGraph projection references missing Goal ${goalID}`)
      return {
        id: goal.id,
        title: goal.title,
        objective: goal.objective,
        acceptance_specs: goal.acceptance_specs,
        owned_paths: goal.owned_paths,
        priority: goal.priority,
        kind: goal.kind,
        source: goal.source,
      }
    }),
    candidate_goals: [],
    candidate_removals: [],
    findings: finding ? [finding] : [],
    conflicts: [],
    observed_current_projection_artifact_locator: null,
  })
  insertEngineArtifact(db, {
    id: projectionArtifactID,
    taskID: input.taskID,
    kind: "goal_graph_projection",
    label: "GoalGraphProjection",
    payload: projectionPayload,
    timeCreated: now,
  })
  const goalGraphProjectionArtifactLocator = insertedEngineArtifactLocator(db, {
    taskID: input.taskID,
    artifactID: projectionArtifactID,
    kind: "goal_graph_projection",
  })
  return {
    status: "applied",
    goalID,
    supersedeOf,
    goalGraphProjectionArtifactLocator,
  }
}
