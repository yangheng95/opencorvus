import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Identifier } from "@/id/id"
import { type Database, eq } from "@/storage/db"
import { EngineGoalTable } from "./engine.sql"
import { insertEngineArtifact } from "./artifact"
import { type GoalRow } from "./store"
import {
  GoalGraphProjectionArtifactPayloadSchema,
  type GoalGraphRemoval,
  type GoalGraphMutationProducer,
} from "./goal-graph-projection"
import { EngineArtifactLocatorSchema, type EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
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
  const requirementSet = exactArtifactLocatorBinding(db, {
    taskID: input.taskID,
    locator: graphPayload?.requirement_set_artifact_locator ?? undefined,
    kind: "requirement_set",
  })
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
    db.insert(EngineGoalTable)
      .values({
        ...goal,
        id,
        title,
        slug: title === goal.title ? goal.slug : goalSlug(title),
        objective: values.objective ?? goal.objective,
        acceptance_specs: values.acceptance_specs ?? goal.acceptance_specs,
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
