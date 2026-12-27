import z from "zod"
import { isDeepStrictEqual } from "node:util"
import { sliceUtf16 } from "@/util/utf8"
import { GoalContractFieldsSchema, GoalContractUpdateSchema, normalizeGoalContractFields } from "@/architect/goal-contract"
import {
  AcceptanceSpecSchema,
  ContractAuditScorerSchema,
  HeuristicScorerSchema,
  HeuristicShellSpecSchema,
  LlmJudgeScorerSchema,
  PrebuiltScorerSchema,
  type AcceptanceSpec,
} from "@/acceptance/types"
import { RequirementDeclaredIDSchema } from "@/requirements/types"
import { AssemblyOwnerEntrySchema, SourceCoverageEntrySchema, ReferenceCoverageEntrySchema } from "./fidelity"
import {
  ArchitectContractRefSchema,
  emptyArchitectContractGraph,
  type ArchitectContractRef,
  type ArchitectContractGraph,
} from "./contract-graph"
import { ProjectRuntimePaths } from "@/project/runtime-paths"

const RegisterContractToolInputBaseSchema = z.object(ArchitectContractRefSchema.shape).omit({
  ir: true,
  route: true,
  component: true,
}).extend({
  ir_json: z
    .string()
    .min(2)
    .describe(
      'For kind=type/function/enum only: JSON.stringify of the ContractIR object. Example: {"kind":"type","name":"WidgetProps","fields":[...]}',
    )
    .optional(),
  route_json: z
    .string()
    .min(2)
    .describe("For kind=route only: JSON.stringify of {method,path,request?,response?}.")
    .optional(),
  component_json: z
    .string()
    .min(2)
    .describe(
      "For kind=component only: JSON.stringify of {props?: string, events?: string[], slots?: string[]}. props is a comma-separated string, not an array.",
    )
    .optional(),
}).strict()

export function registerContractToolInputSchema(knownResearchEvidenceRefs?: readonly string[]) {
  const refs = [...new Set(knownResearchEvidenceRefs ?? [])]
  return RegisterContractToolInputBaseSchema.extend({
    evidence_refs: z
      .array(z.string().min(1))
      .default([])
      .describe(
        refs.length > 0
          ? `Optional exact ResearchEvidence refs that materially support this contract. Available refs: ${refs.join(", ")}`
          : "Optional exact ResearchEvidence IDs from Research Artifacts you completely read this Turn. Persistence verifies every ID against the exact selected Artifact locators.",
      ),
  })
}

/**
 * The Architect's acceptance surface is the canonical one, narrowed.
 *
 * Three of its four scorer types used to be re-authored field by field here,
 * identical to `acceptance/types.ts` apart from wording — two definitions of
 * one contract, with nothing to catch them drifting. Only `heuristic` is
 * genuinely narrower: the Architect exposes inline shell checks only, so it is
 * derived from the canonical member rather than rewritten.
 */
const ArchitectHeuristicScorerSchema = HeuristicScorerSchema.extend({
  spec: HeuristicShellSpecSchema,
})

const ArchitectScorerSchema = z.discriminatedUnion("type", [
  ArchitectHeuristicScorerSchema,
  LlmJudgeScorerSchema,
  PrebuiltScorerSchema,
  ContractAuditScorerSchema,
])

const ArchitectAcceptanceSpecSchema = AcceptanceSpecSchema.extend({
  source: z
    .object({
      kind: z.literal("requirement"),
      id: RequirementDeclaredIDSchema.describe("Known persisted REQ-N that originated this atomic acceptance claim."),
    })
    .strict(),
  scorers: z
    .array(ArchitectScorerSchema)
    .min(1)
    .describe(
      "At least one scorer. Architect-visible scorers are shell, llm_judge, prebuilt visual-feedback-verification, or contract_audit.",
    ),
}).strict()

export const ArchitectGoalContractFieldsSchema = GoalContractFieldsSchema.extend({
  acceptance_specs: z.array(ArchitectAcceptanceSpecSchema).min(1).describe("Architect-visible typed acceptance specs."),
})

const ArchitectGoalContractUpdateSchema = GoalContractUpdateSchema.extend({
  acceptance_specs: z
    .array(ArchitectAcceptanceSpecSchema)
    .min(1)
    .describe("Replace the prior acceptance spec list.")
    .optional(),
})

export const ModifyGoalToolInputSchema = z
  .object({
    id: z.string().min(1).describe("Existing goal id to modify."),
    updates: ArchitectGoalContractUpdateSchema,
  })
  .strict()

export const RemoveGoalToolInputSchema = z
  .object({
    id: z.string().min(1).describe("Goal id to remove"),
    reason: z.string().min(5).describe("Why this goal is being removed (recorded for audit)"),
  })
  .strict()

const ManageGoalActionInputSchemas = {
  register_goal: ArchitectGoalContractFieldsSchema,
  modify_goal: ModifyGoalToolInputSchema,
  remove_goal: RemoveGoalToolInputSchema,
} satisfies Record<string, z.ZodObject<z.ZodRawShape>>

export type ManageGoalActionName = keyof typeof ManageGoalActionInputSchemas

const MANAGE_GOAL_ACTION_NAMES = Object.keys(ManageGoalActionInputSchemas) as [
  ManageGoalActionName,
  ...ManageGoalActionName[],
]

const ManageGoalActionFieldSets: Record<ManageGoalActionName, ReadonlySet<string>> = {
  register_goal: new Set(Object.keys(ManageGoalActionInputSchemas.register_goal.shape)),
  modify_goal: new Set(Object.keys(ManageGoalActionInputSchemas.modify_goal.shape)),
  remove_goal: new Set(Object.keys(ManageGoalActionInputSchemas.remove_goal.shape)),
}
const ManageGoalUnionFields = [
  ...new Set(MANAGE_GOAL_ACTION_NAMES.flatMap((action) => [...ManageGoalActionFieldSets[action]])),
]

const manageGoalVariants = MANAGE_GOAL_ACTION_NAMES.map((action) =>
    ManageGoalActionInputSchemas[action].safeExtend({
      ...Object.fromEntries(
        ManageGoalUnionFields.filter((field) => !ManageGoalActionFieldSets[action].has(field)).map((field) => [
          field,
          z
            .unknown()
            .optional()
            .describe(
              "Provider union-branch serialization field. It must be null/[] or an exact duplicate of modify_goal.updates and is removed before action execution.",
            ),
        ]),
      ),
      action: z.literal(action).describe("Delivery Slice contract mutation to record through the single Architect Goal tool."),
    }),
  )
if (manageGoalVariants.length === 0) throw new Error("Expected at least one management action")
export const ManageGoalInputSchema = z.discriminatedUnion(
  "action", [manageGoalVariants[0]!, ...manageGoalVariants.slice(1)],
)

export function normalizedManageGoalActionInput(
  parsed: { action: ManageGoalActionName } & Record<string, unknown>,
): Record<string, unknown> {
  const acceptedFields = ManageGoalActionFieldSets[parsed.action]
  const updates =
    parsed.action === "modify_goal" && parsed.updates && typeof parsed.updates === "object" && !Array.isArray(parsed.updates)
      ? (parsed.updates as Record<string, unknown>)
      : undefined

  for (const [field, value] of Object.entries(parsed)) {
    if (field === "action" || acceptedFields.has(field) || value === undefined || value === null) continue
    if (Array.isArray(value) && value.length === 0) continue
    if (updates && Object.hasOwn(updates, field) && isDeepStrictEqual(value, updates[field])) continue
    throw new Error(
      `manage_goal action=${parsed.action} received non-neutral field ${JSON.stringify(field)} from another action branch; ` +
        "only null, [], or an exact duplicate of modify_goal.updates is valid.",
    )
  }

  return Object.fromEntries(
    Object.entries(parsed).filter(([field]) => field !== "action" && acceptedFields.has(field)),
  )
}

export function parseRegisterContractInput(
  input: unknown,
  inputSchema: ReturnType<typeof registerContractToolInputSchema>,
): ArchitectContractRef {
  const { ir_json, route_json, component_json, ...base } = inputSchema.parse(input)
  return ArchitectContractRefSchema.parse({
    ...base,
    ...(ir_json && { ir: parseJSONToolField(ir_json, "ir_json") }),
    ...(route_json && { route: parseJSONToolField(route_json, "route_json") }),
    ...(component_json && { component: parseJSONToolField(component_json, "component_json") }),
  })
}

function parseJSONToolField(value: string, field: string): unknown {
  try {
    return JSON.parse(value)
  } catch (error) {
    throw new z.ZodError([
      {
        code: "custom",
        path: [field],
        message: `${field} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      },
    ])
  }
}

export function registerContractValidationError(error: z.ZodError): string {
  const details = error.issues.map(({ path, message }) => {
    const [field, ...nested] = path
    const name = field === "ir" || field === "route" || field === "component" ? `${field}_json` : field
    return `${[name, ...nested].join(".") || "input"}: ${message}`
  })
  return `Error: register_contract validation failed; ${details.join("; ")}; collector unchanged.`
}

// ---------------------------------------------------------------------------
// Collector — single buffer for the full Architect output
// ---------------------------------------------------------------------------

export interface RegisteredGoal {
  id: string
  title: string
  objective: string
  acceptance_specs: AcceptanceSpec[]
  owned_paths: string[]
  priority: "blocking" | "advisory"
  kind: "bootstrap" | "feature" | "verification" | "integration" | "system"
}

export type ArchitectSelectedExistingGoals = {
  sourceKey: string
  goals: RegisteredGoal[]
}

export interface ArchitectCollector {
  goals: RegisteredGoal[]
  source_coverage: Array<z.infer<typeof SourceCoverageEntrySchema>>
  reference_coverage: Array<z.infer<typeof ReferenceCoverageEntrySchema>>
  assembly_owners: Array<z.infer<typeof AssemblyOwnerEntrySchema>>
  contract_graph: ArchitectContractGraph
  /** Structured removals preserve the Architect's reason as an immutable graph fact. */
  removed_goals: Array<{ goal_id: string; reason: string }>
}

export function toRegisteredGoal(input: unknown): RegisteredGoal {
  const parsed = normalizeGoalContractFields(input as Parameters<typeof normalizeGoalContractFields>[0])
  return {
    ...parsed,
    kind: parsed.kind,
  }
}

export function forbiddenInternalRuntimeOwnedPaths(goal: RegisteredGoal): string[] {
  return ProjectRuntimePaths.internalRuntimeRelativePaths(goal.owned_paths)
}

export function formatInternalRuntimeOwnedPathError(goalID: string, paths: readonly string[]): string {
  return (
    `Error: goal "${goalID}" owned_paths include internal OpenCorvus runtime path(s): ${paths.join(", ")}. ` +
    "`owned_paths` are build-owned project outputs and review surfaces; `.opencorvus/.r/`, `.opencorvus/runtime/`, `.opencorvus/worktrees/`, `.opencorvus-worktrees/`, and `.opencorvus-meta.json` are host-owned runtime evidence/state. " +
    "Keep those paths as exact read-only evidence references in the objective, acceptance specs, reference coverage, or contract rationale, and write durable deliverables under project source/docs paths instead."
  )
}

export function emptyCollector(): ArchitectCollector {
  return {
    goals: [],
    source_coverage: [],
    reference_coverage: [],
    assembly_owners: [],
    contract_graph: emptyArchitectContractGraph(),
    removed_goals: [],
  }
}

export function collectorGoalByID(collector: ArchitectCollector): Map<string, RegisteredGoal> {
  return new Map(collector.goals.map((goal) => [goal.id, goal]))
}

export function registeredContractIDs(collector: ArchitectCollector): Set<string> {
  return new Set(collector.contract_graph.contracts.map((contract) => contract.id))
}

export function unknownContractAuditContractIDs(collector: ArchitectCollector, specs: readonly AcceptanceSpec[]): string[] {
  const contractIDs = registeredContractIDs(collector)
  const unknownIDs: string[] = []
  for (const spec of specs) {
    for (const scorer of spec.scorers) {
      if (scorer.type !== "contract_audit") continue
      for (const contractID of scorer.spec.contract_ids) {
        if (!contractIDs.has(contractID)) unknownIDs.push(contractID)
      }
    }
  }
  return [...new Set(unknownIDs)]
}

export function formatGoalSnapshot(goal: RegisteredGoal): string {
  const specs =
    goal.acceptance_specs.length > 0 ? goal.acceptance_specs.map(formatAcceptanceSpec).join(", ") : "(none)"
  return (
    `${goal.id} title=${JSON.stringify(goal.title)} objective=${JSON.stringify(goal.objective)} ` +
    `kind=${goal.kind} priority=${goal.priority} owned_paths=${JSON.stringify(goal.owned_paths)} ` +
    `acceptance_specs=[${specs}]`
  )
}

function formatAcceptanceSpec(spec: AcceptanceSpec): string {
  const scorerTypes = spec.scorers.map(formatScorerSnapshot).join("+")
  const source = spec.source ? `${spec.source.kind}:${spec.source.id}` : "no-source"
  return `${spec.id}:${spec.severity}:${source}:${scorerTypes}`
}

function formatScorerSnapshot(scorer: AcceptanceSpec["scorers"][number]): string {
  if (scorer.type === "heuristic") {
    if (scorer.spec.kind === "shell") return `heuristic:shell:${limitInline(scorer.spec.cmd, 48)}`
    return `heuristic:script_ref:${scorer.spec.path}`
  }
  if (scorer.type === "prebuilt") return `prebuilt:${scorer.name}`
  if (scorer.type === "contract_audit") return `contract_audit:${scorer.spec.contract_ids.join(",")}`
  return `llm_judge:${scorer.inputs?.join(",") ?? "acceptance_summary"}`
}

function limitInline(value: string, max: number): string {
  const compact = value.replace(/\s+/g, " ").trim()
  return compact.length > max ? `${sliceUtf16(compact, 0, Math.max(0, max - 3))}...` : compact
}
