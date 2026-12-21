import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import z from "zod"
import { AddGoalInputSchema, DeleteGoalInputSchema, ModifyGoalInputSchema } from "./delivery-slice-contract-tools"

export const RequirementsInputSchema = DispatchAdapterContractRegistry.inputSchema("requirements")
export const ArchitectInputSchema = DispatchAdapterContractRegistry.inputSchema("architect")
export const WorkloadAnalysisInputSchema = DispatchAdapterContractRegistry.inputSchema("workload_analysis")
export const AnalyzeIntentInputSchema = DispatchAdapterContractRegistry.inputSchema("analyze_intent")
export const FrontendDesignInputSchema = DispatchAdapterContractRegistry.inputSchema("frontend_design")
export const FrontendResearchInputSchema = DispatchAdapterContractRegistry.inputSchema("frontend_research")
export const DeepResearchInputSchema = DispatchAdapterContractRegistry.inputSchema("deep_research")
export const VisualQaInputSchema = DispatchAdapterContractRegistry.inputSchema("visual_qa")
export const FactCheckInputSchema = DispatchAdapterContractRegistry.inputSchema("fact_check")
export const IntegrityInputSchema = DispatchAdapterContractRegistry.inputSchema("integrity")
export const BuildInputSchema = DispatchAdapterContractRegistry.inputSchema("build")

type ArchitectToolInput = z.infer<typeof ArchitectInputSchema>

export function architectDispatchReason(input: ArchitectToolInput): string {
  return [
    input.reason,
    "Independently search and completely read the Task Artifacts you need, bind your own exact input selection, and record architecture facts with their evidence.",
  ].join("\n")
}

const ManageTaskActionInputSchemas = {
  add_goal: AddGoalInputSchema,
  modify_goal: ModifyGoalInputSchema,
  delete_goal: DeleteGoalInputSchema,
} satisfies Record<string, z.ZodObject<z.ZodRawShape>>

export const MANAGE_TASK_ACTION_NAMES = Object.keys(ManageTaskActionInputSchemas) as [
  keyof typeof ManageTaskActionInputSchemas,
  ...(keyof typeof ManageTaskActionInputSchemas)[],
]

export const MANAGE_TASK_ACTION_FIELDS = Object.fromEntries(
  MANAGE_TASK_ACTION_NAMES.map((action) => [
    action,
    Object.keys(ManageTaskActionInputSchemas[action].shape).sort((left, right) => left.localeCompare(right)),
  ]),
) as Record<keyof typeof ManageTaskActionInputSchemas, string[]>

const manageTaskVariants = MANAGE_TASK_ACTION_NAMES.map((action) =>
    ManageTaskActionInputSchemas[action].safeExtend({
      action: z
        .literal(action)
        .describe(
          `Delivery Slice contract action to execute through manage_task. ` +
            `When action=${action}, provide exactly these non-action fields: ${MANAGE_TASK_ACTION_FIELDS[action].join(", ") || "(none)"}.`,
        ),
    }),
  )
if (manageTaskVariants.length === 0) throw new Error("Expected at least one management action")
export const ManageTaskInputSchema = z.discriminatedUnion(
  "action", [manageTaskVariants[0]!, ...manageTaskVariants.slice(1)],
)

export const INTERNAL_ONLY_TOOL_IDS = new Set<string>([...DispatchAdapterContractRegistry.ids, ...MANAGE_TASK_ACTION_NAMES])
