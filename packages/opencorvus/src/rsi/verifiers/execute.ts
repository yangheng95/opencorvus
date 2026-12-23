import type { Message } from "@/session/message"
import type { FrozenPlan } from "../evaluation-plan"
import { RsiDomainError } from "../types"
import type { VerifierKind, VerifierSpec } from "./registry"
import { verifyWorkspace } from "./workspace"
import { verifyMicroTool } from "./micro-tool"
import { verifyRubric } from "./rubric"

export interface VerifierExecutionContext {
  root: string
  plan: FrozenPlan
  sessionID: string
  transcript: Message.WithParts[]
  tools: Message.ToolPart[]
  replies: ReadonlyMap<string, string>
  diffLines: string[]
  artifactDiff: () => Promise<string>
  signal: AbortSignal
}

export type VerifierRunner<K extends VerifierKind> = (
  spec: Extract<VerifierSpec, { kind: K }>,
  context: VerifierExecutionContext,
) => Promise<{ pass: boolean; [key: string]: unknown }> | { pass: boolean; [key: string]: unknown }

const runners: { [K in VerifierKind]: VerifierRunner<K> } = {
  workspace: (spec, { root }) => verifyWorkspace(root, spec),
  micro_tool: (spec, { tools, diffLines, root }) => verifyMicroTool(spec, tools, diffLines, root),
  multi_turn_rubric: async (spec, { plan, sessionID, transcript, replies, artifactDiff, signal }) =>
    verifyRubric(spec, plan, sessionID, transcript, replies, await artifactDiff(), signal),
}

export async function executeVerifier(spec: VerifierSpec, context: VerifierExecutionContext) {
  const runner = runners[spec.kind] as VerifierRunner<VerifierKind> | undefined
  if (!runner) throw new RsiDomainError("invalid_oracle")
  return await runner(spec as never, context)
}
