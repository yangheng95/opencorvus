import { DispatchAdapterContractRegistry, type AgentDispatchAdapterID } from "@/agent/dispatch-adapter-contract"
import type { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { jsonSchema } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import z from "zod"
import { ProjectedAgentWorkScopeSchema } from "@/agent/projected-agent-work-scope"
import { type DispatchAdapterExecutionContext } from "./dispatch-adapter-execution-context"
import { DispatchWorkflowSubjectSchema, workflowProjectionFromProjectedAgents } from "@/engine/workflow-binding"
import type { ActiveTaskAcceptanceRepair } from "@/mission/acceptance-ledger"
import { EvidenceLocatorInputListSchema } from "@opencorvus-ai/plugin/artifact-catalog"

type DispatchBinding = {
  projectedAgent: PromptProfileResolver.ResolvedProjectedAgent
  execute: (args: unknown, context: DispatchAdapterExecutionContext) => unknown
}

export function buildDispatchSchema(input: {
  taskID: string
  projectedAgents: readonly PromptProfileResolver.ResolvedProjectedAgent[]
  adapterTool: (id: AgentDispatchAdapterID) => { execute?: unknown }
  acceptanceRepair?: ActiveTaskAcceptanceRepair
}) {
  if (input.projectedAgents.length === 0) {
    throw new Error("dispatch_agent requires at least one projected agent")
  }
  const workflowProjection = workflowProjectionFromProjectedAgents(input.projectedAgents)
  const agentsByID = new Map<string, DispatchBinding>()
  const variants: z.ZodObject<z.ZodRawShape>[] = []
  // These are one Provider contract shared by every target variant. Keeping
  // one schema identity lets the emitted JSON Schema reference the common
  // workflow/continuation definitions instead of inlining the same contract
  // once per projected agent. The canonical Zod parser below remains the only
  // execution authority.
  const workflowSubjectSchema = DispatchWorkflowSubjectSchema.describe(
    "Optional reference to a package workflow node for this dispatch. Omit for direct dispatch. References do not constrain ordering, branching, repeated independent instances, or later dispatches.",
  )
  const useWorktreeSchema = z
    .boolean()
    .describe(
      "Preferred Git worktree placement for this Task-scoped dispatched agent's initial Turn. Pass true when a write-capable dispatch needs an isolated managed Git worktree; pass false for read-only or proven-disjoint dispatches. In Git repositories, if multiple write-capable dispatches run concurrently (or another unsettled write-capable dispatch is active on the Task), the Host automatically upgrades write-capable adapters from false to an isolated managed Git worktree to prevent overlapping repository writes. This placement belongs to the initial Turn alone and fixes the worker Session's directory for all continuations.",
    )
  const continuationAuthoritySchema = z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("coordination_action"),
        coordination_action_id: z.string().min(1),
      })
      .strict(),
    z
      .object({
        kind: z.literal("prior_dispatch"),
        continuation_dispatch_id: z
          .string()
          .min(1)
          .describe(
            "Exact dispatch_id of this worker Session’s latest accepted physical Turn, never the containing dispatch_lineage Artifact ID. On infrastructure failure use worker_turn.current_dispatch_id when supplied, not the failed recovery_authority.dispatch_id. After an accepted continuation, use its current dispatch ID; the original logical workflow occurrence ID is not the current Turn. If no worker Turn was accepted, use the exact settled preparation-failure dispatch ID to recover the reserved worker. Stale accepted-Turn source identities are rejected; the Host never substitutes a newer source.",
          ),
      })
      .strict(),
  ])
  const acceptanceRepairShape = input.acceptanceRepair
    ? {
        acceptance_gap_id: z
          .literal(input.acceptanceRepair.revision.gap.gap_id)
          .describe("Exact current Mission acceptance gap consumed by this worker Turn."),
        criterion_ids: z
          .array(
            z
              .string()
              .refine(
                (criterionID) =>
                  input.acceptanceRepair!.revision.gap.criteria.some(
                    (criterion) => criterion.state === "open" && criterion.criterion_id === criterionID,
                  ),
                "Criterion is not open in the current Mission acceptance gap.",
              ),
          )
          .min(1)
          .max(64)
          .describe("Only current gap criteria this worker Turn must consume."),
      }
    : {}
  const continuationTurnSchema = z
    .object({
      kind: z.literal("continuation"),
      authority: continuationAuthoritySchema.describe("Exact persisted lineage authority for this successor Turn."),
      guidance: z
        .string()
        .trim()
        .min(1)
        .describe(
          "New instruction for this successor Turn. To change structured selections, also supply the complete turn.input; prose alone does not change the inherited input.",
        ),
      evidence_locators: EvidenceLocatorInputListSchema.default([]).describe(
        "Exact new durable evidence identities selected for this successor Turn. Name each Artifact by its exact revision or snapshot path only; the Host reads the digest, byte count, and media type itself, so never restate a content digest here. A session_message locator must be Task-owned and pair the Message with its actual producing Session; for a Mission acceptance-repair Task-root message, use the Task root Session authority and never missionSessionID.",
      ),
      ...acceptanceRepairShape,
    })
    .strict()
    .describe("Exact persisted continuation Turn authority and new guidance.")
  for (const projectedAgent of input.projectedAgents) {
    const { agentID, dispatchAdapterID } = projectedAgent.identity
    if (agentsByID.has(agentID)) {
      throw new Error(`dispatch_agent agent ${agentID} is declared more than once`)
    }
    const publicAdapterInputSchema = DispatchAdapterContractRegistry.modelFacingInputSchema(dispatchAdapterID)
    const acceptedAdapterFields = Object.keys(publicAdapterInputSchema.shape).sort((a, b) => a.localeCompare(b))
    const execute = input.adapterTool(dispatchAdapterID).execute
    if (typeof execute !== "function") throw new Error(`Dispatch adapter ${dispatchAdapterID} has no internal executor`)
    agentsByID.set(agentID, { projectedAgent, execute: (args, context) => execute(args, context) })
    const commonShape = {
      target: z
        .literal(agentID)
        .describe(
          "Projected expert-squad dispatch target identifier to dispatch through the single scheduler agent-dispatch tool. " +
            `For target ${JSON.stringify(agentID)}, provide only these adapter-specific fields: ${acceptedAdapterFields.join(", ")}; omit fields owned by every other target. ` +
            DispatchAdapterContractRegistry.modelGuidance(dispatchAdapterID) +
            "Put those adapter-specific fields in turn.input. Initial Turns require it. Continuations may supply a complete replacement input for the successor Turn; omitting it inherits the prior Turn input. Each initial Tool invocation owns an independent occurrence, including repeated use of the same capability. A continuation names one exact lineage authority, reopens its existing Session for another Turn, and reuses that occurrence. Delivery Slice revision identifiers select current contract subjects and never create additional logical occurrences.",
        ),
      work_scope: ProjectedAgentWorkScopeSchema,
    } as const
    const turnSchema = z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("initial"),
          workflow_subject: workflowSubjectSchema.optional(),
          use_worktree: useWorktreeSchema,
          ...acceptanceRepairShape,
          input: publicAdapterInputSchema.describe(
            `Exact immutable ${agentID} adapter input for the initial worker Turn.`,
          ),
        })
        .strict(),
      continuationTurnSchema.extend({
        input: publicAdapterInputSchema
          .optional()
          .describe(
            "Complete adapter input for this successor Turn. Omit to inherit the prior Turn input. When supplied, replaces that input without merging; empty selections remain empty. Earlier Turn facts stay immutable.",
          ),
      }),
    ])
    variants.push(
      z
        .object({
          ...commonShape,
          turn: turnSchema.describe(
            "Explicit initial or continuation Turn authority. Never infer continuation from omitted fields.",
          ),
        })
        .strict(),
    )
  }

  const [firstVariant, ...remainingVariants] = variants
  if (!firstVariant) throw new Error("Dispatch requires a projected agent")
  const dispatchSchema = z.discriminatedUnion("target", [firstVariant, ...remainingVariants])
  const inputSchema = z
    .object({
      dispatch: dispatchSchema.describe(
        "Exact target-discriminated dispatch request. Select one target and provide only the fields declared by that target's schema.",
      ),
    })
    .strict()
  const providerInputSchema = jsonSchema<z.infer<typeof inputSchema>>(
    z.toJSONSchema(inputSchema, { target: "draft-7", cycles: "ref", reused: "ref" }) as unknown as JSONSchema7,
    {
      validate(value) {
        const parsed = inputSchema.safeParse(value)
        return parsed.success ? { success: true, value: parsed.data } : { success: false, error: parsed.error }
      },
    },
  )
  const acceptanceRepairGuidance = input.acceptanceRepair
    ? ` Current acceptance repair: put \`acceptance_gap_id\` and \`criterion_ids\` inside \`dispatch.turn\`, beside \`kind\`; never put them beside \`dispatch.target\`. Use exactly \`acceptance_gap_id: ${JSON.stringify(input.acceptanceRepair.revision.gap.gap_id)}\` and select only from these open criterion IDs: ${input.acceptanceRepair.revision.gap.criteria
        .filter((criterion) => criterion.state === "open")
        .map((criterion) => JSON.stringify(criterion.criterion_id))
        .join(", ")}.`
    : ""
  return { workflowProjection, agentsByID, inputSchema, providerInputSchema, acceptanceRepairGuidance }
}
