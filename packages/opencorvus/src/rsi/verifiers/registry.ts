import type { Message } from "@/session/message"
import type z from "zod"
import type { RsiDomainSchema, VerifierSpecSchema } from "../types"
import { RsiDomainError } from "../types"
import type { FrozenPlan } from "../evaluation-plan"
import { verifyWorkspace, workspaceArtifacts } from "./workspace"
import { validateMicroToolSpec, verifyMicroTool } from "./micro-tool"
import { verifyRubric } from "./rubric"

export type VerifierSpec = z.infer<typeof VerifierSpecSchema>
export type VerifierKind = VerifierSpec["kind"]
export type VerifierDomain = z.infer<typeof RsiDomainSchema>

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

export interface VerifierDescriptor<K extends VerifierKind = VerifierKind> {
  readonly kind: K
  readonly revision: string
  readonly defaultDomain: VerifierDomain
  validate(spec: Extract<VerifierSpec, { kind: K }>): void
  goalKey(spec: Extract<VerifierSpec, { kind: K }>, context: { projectID: string }): readonly string[]
  verify(
    spec: Extract<VerifierSpec, { kind: K }>,
    context: VerifierExecutionContext,
  ): Promise<{ pass: boolean; [key: string]: unknown }> | { pass: boolean; [key: string]: unknown }
}

export function validateWorkspaceSpec(spec: Extract<VerifierSpec, { kind: "workspace" }>) {
  if (!workspaceArtifacts(spec).length || !spec.failureRef || !spec.successRef || spec.failureRef === spec.successRef) {
    throw new RsiDomainError("invalid_oracle")
  }
}

export { validateMicroToolSpec }

export function validateRubricSpec(spec: Extract<VerifierSpec, { kind: "multi_turn_rubric" }>) {
  const valid =
    Boolean(spec.rubricID) &&
    spec.requiredEvidence.length > 0 &&
    spec.dimensions.length > 0 &&
    spec.minScore > 0 &&
    spec.minScore <= 1
  if (!valid) throw new RsiDomainError("invalid_oracle")
}

const descriptors = new Map<VerifierKind, VerifierDescriptor<any>>()

function registerBuiltin<K extends VerifierKind>(descriptor: VerifierDescriptor<K>) {
  descriptors.set(descriptor.kind, descriptor)
}

registerBuiltin({
  kind: "workspace",
  revision: "workspace-v1",
  defaultDomain: "coding",
  validate: validateWorkspaceSpec,
  // Scope workspace path uniqueness to the owning project so independent projects
  // targeting conventional artifact filenames (e.g. result.json) never collide.
  goalKey: (spec, { projectID }) => [
    spec.kind,
    projectID,
    spec.checkerID,
    ...workspaceArtifacts(spec)
      .map((file) => file.path)
      .sort(),
  ],
  verify: (spec, { root }) => verifyWorkspace(root, spec),
})

registerBuiltin({
  kind: "micro_tool",
  revision: "micro-tool-v1",
  defaultDomain: "tool_compilation",
  validate: validateMicroToolSpec,
  goalKey: (spec) => [spec.kind, spec.toolID],
  verify: (spec, { tools, diffLines, root }) => verifyMicroTool(spec, tools, diffLines, root),
})

registerBuiltin({
  kind: "multi_turn_rubric",
  revision: "rubric-v1",
  defaultDomain: "analysis",
  validate: validateRubricSpec,
  goalKey: (spec) => [spec.kind, spec.rubricID],
  verify: async (spec, { plan, sessionID, transcript, replies, artifactDiff, signal }) =>
    verifyRubric(spec, plan, sessionID, transcript, replies, await artifactDiff(), signal),
})

export namespace VerifierRegistry {
  export function get<K extends VerifierKind>(kind: K): VerifierDescriptor<K> {
    const descriptor = descriptors.get(kind)
    if (!descriptor) throw new RsiDomainError("invalid_oracle")
    return descriptor as VerifierDescriptor<K>
  }

  export function list(): readonly VerifierDescriptor[] {
    return [...descriptors.values()]
  }

  export function validate(spec: VerifierSpec): void {
    get(spec.kind).validate(spec as never)
  }

  export function goalKey(spec: VerifierSpec, context: { projectID: string }): readonly string[] {
    return get(spec.kind).goalKey(spec as never, context)
  }

  export function defaultDomain(kind: VerifierKind): VerifierDomain {
    return get(kind).defaultDomain
  }

  export function revision(kind: VerifierKind): string {
    return get(kind).revision
  }

  export async function verify(spec: VerifierSpec, context: VerifierExecutionContext) {
    return await get(spec.kind).verify(spec as never, context)
  }
}
