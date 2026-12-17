/**
 * Visible Orchestrator tools that commit an active scheduler handoff for one
 * Task-root ingress. A normal completed assistant reply (`finish: "stop"`)
 * also settles the ingress directly without requiring a lifecycle tool.
 */
import { DispatchOutcomeSchema } from "@/agent/dispatch-outcome"
import { isAgentCoordinationDecision } from "./agent-coordination-decision"
import { DispatchCollectionMemberResultSchema } from "@/engine/dispatch-collection-contract"
import { toolResultControl } from "@/session/tool-result-control"
import { normalizeToolResult, rawToolResultOutput } from "@/session/tool-result-normalization"

export const ORCHESTRATOR_DECISION_TOOL_NAMES = [
  "dispatch_agent",
  "dispatch_agents",
  "respond_agent_coordination",
  "manage_task",
  "question",
  "wait",
] as const

export type OrchestratorDecisionToolName = (typeof ORCHESTRATOR_DECISION_TOOL_NAMES)[number]

export type OrchestratorDecisionToolCompletionEffect =
  | "satisfies_current_epoch"
  | "requires_followup_decision"
  | "inspect_tool_outcome"

const ORCHESTRATOR_DECISION_TOOL_NAME_SET = new Set<string>(ORCHESTRATOR_DECISION_TOOL_NAMES)

export function isOrchestratorDecisionToolName(value: string): value is OrchestratorDecisionToolName {
  return ORCHESTRATOR_DECISION_TOOL_NAME_SET.has(value)
}

/** Whether multiple calls to this Orchestrator decision tool may fan out in one assistant turn. */
export function orchestratorDecisionToolAllowsMultiple(tool: OrchestratorDecisionToolName): boolean {
  return tool === "dispatch_agent"
}

/**
 * Interpret the durable completion contract of one visible scheduler Tool.
 * Only active handoff tools (`dispatch_agent`, `dispatch_agents`, `wait`,
 * `respond_agent_coordination(cancel_worker)`) park and satisfy the ingress
 * immediately. Other tools (`manage_task` goal mutations, `question`,
 * `respond_agent_coordination(redispatch | ask_user)`, or failed dispatches)
 * let the Orchestrator continue its turn and finish naturally.
 */
export function orchestratorDecisionToolCompletionEffect(input: {
  tool: OrchestratorDecisionToolName
  stateInput: unknown
  stateOutput?: string
  stateMetadata?: unknown
}): OrchestratorDecisionToolCompletionEffect {
  if (input.tool === "wait") {
    if (input.stateOutput === undefined) return "inspect_tool_outcome"
    return toolResultControl(input.stateMetadata)?.kind === "immediate_park"
      ? "satisfies_current_epoch"
      : "requires_followup_decision"
  }
  if (input.tool === "dispatch_agent" || input.tool === "dispatch_agents") {
    if (input.stateOutput === undefined) return "inspect_tool_outcome"
    const output = JSON.parse(rawToolResultOutput(input.stateOutput, input.stateMetadata))
    const committed =
      input.tool === "dispatch_agent"
        ? DispatchOutcomeSchema.parse(output).kind !== "infrastructure_failure"
        : DispatchCollectionMemberResultSchema.array()
            .parse(output.members)
            .some((member) => member.status === "completed" && member.outcome.kind !== "infrastructure_failure")
    return committed ? "satisfies_current_epoch" : "requires_followup_decision"
  }
  if (input.tool === "question" || input.tool === "manage_task") return "requires_followup_decision"
  if (!input.stateInput || typeof input.stateInput !== "object" || Array.isArray(input.stateInput)) {
    throw new Error("respond_agent_coordination input is not an object")
  }
  const decision = (input.stateInput as { decision?: unknown }).decision
  if (!isAgentCoordinationDecision(decision)) {
    throw new Error("respond_agent_coordination input has no recognized decision")
  }
  return decision === "cancel_worker" ? "satisfies_current_epoch" : "requires_followup_decision"
}

export function orchestratorDecisionToolResultCommits(
  tool: OrchestratorDecisionToolName,
  args: unknown,
  result: unknown,
): boolean {
  const { output, metadata } = normalizeToolResult(result)
  return (
    orchestratorDecisionToolCompletionEffect({
      tool,
      stateInput: args,
      stateOutput: output,
      stateMetadata: metadata,
    }) === "satisfies_current_epoch"
  )
}

/**
 * The active scheduler handoff a recorded assistant turn has already committed,
 * if any. Durable ingress settlement uses the same output contracts as live
 * execution, without importing the Orchestrator tool factory.
 */
type DecisionPart = {
  type: string
  tool?: string
  state?: { status?: string; input?: unknown; output?: string; metadata?: unknown }
}

export function orchestratorCommittedDecisionInPart(part: DecisionPart): OrchestratorDecisionToolName | undefined {
  if (part.type !== "tool" || part.state?.status !== "completed") return
  const tool = part.tool
  if (typeof tool !== "string" || !isOrchestratorDecisionToolName(tool)) return
  if ((tool === "dispatch_agent" || tool === "dispatch_agents") && part.state.output === undefined) {
    throw new Error(`Completed ${tool} receipt is missing its durable output`)
  }
  const effect = orchestratorDecisionToolCompletionEffect({
    tool,
    stateInput: part.state.input,
    stateOutput: part.state.output,
    stateMetadata: part.state.metadata,
  })
  if (effect === "satisfies_current_epoch") return tool
}

export function orchestratorCommittedDecisionInParts(parts: readonly DecisionPart[]): OrchestratorDecisionToolName | undefined {
  for (const part of parts) {
    const command = orchestratorCommittedDecisionInPart(part)
    if (command) return command
  }
}
