import type { Message } from "@/session/message"
import type { FrozenPlan } from "../evaluation-plan"
import { RsiDomainError } from "../types"
import type { VerifierSpec } from "./registry"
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

export async function executeVerifier(spec: VerifierSpec, context: VerifierExecutionContext) {
  const { root, tools, diffLines, plan, sessionID, transcript, replies, artifactDiff, signal } = context
  switch (spec.kind) {
    case "workspace":
      return verifyWorkspace(root, spec)
    case "micro_tool":
      return verifyMicroTool(spec, tools, diffLines, root)
    case "multi_turn_rubric":
      return verifyRubric(spec, plan, sessionID, transcript, replies, await artifactDiff(), signal)
    default:
      spec satisfies never
      throw new RsiDomainError("invalid_oracle")
  }
}
