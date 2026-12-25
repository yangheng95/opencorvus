import type z from "zod"
import type { RsiDomainSchema, VerifierSpecSchema } from "../types"
import { RsiDomainError } from "../types"
import { workspaceArtifacts } from "./workspace"
import { validateMicroToolSpec } from "./micro-tool"

export type VerifierSpec = z.infer<typeof VerifierSpecSchema>
export type VerifierKind = VerifierSpec["kind"]
export type VerifierDomain = z.infer<typeof RsiDomainSchema>

export interface VerifierDescriptor<K extends VerifierKind = VerifierKind> {
  readonly kind: K
  readonly revision: string
  readonly defaultDomain: VerifierDomain
  validate(spec: Extract<VerifierSpec, { kind: K }>): void
  goalKey(spec: Extract<VerifierSpec, { kind: K }>, context: { projectID: string }): readonly string[]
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

type DescriptorTable = { readonly [K in VerifierKind]: VerifierDescriptor<K> }
const descriptors: DescriptorTable = {
  workspace: {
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
  },
  micro_tool: {
    kind: "micro_tool",
    revision: "micro-tool-v1",
    defaultDomain: "tool_compilation",
    validate: validateMicroToolSpec,
    goalKey: (spec) => [spec.kind, spec.toolID],
  },
  multi_turn_rubric: {
    kind: "multi_turn_rubric",
    revision: "rubric-v1",
    defaultDomain: "analysis",
    validate: validateRubricSpec,
    goalKey: (spec) => [spec.kind, spec.rubricID],
  },
}

export namespace VerifierRegistry {
  export function get<K extends VerifierKind>(kind: K): VerifierDescriptor<K> {
    if (!Object.hasOwn(descriptors, kind)) throw new RsiDomainError("invalid_oracle")
    return descriptors[kind]
  }

  export function list(): readonly DescriptorTable[VerifierKind][] {
    return Object.values(descriptors)
  }

  export function validate(spec: VerifierSpec): void {
    get(spec.kind).validate(spec)
  }

  export function goalKey(spec: VerifierSpec, context: { projectID: string }): readonly string[] {
    return get(spec.kind).goalKey(spec, context)
  }

  export function defaultDomain(kind: VerifierKind): VerifierDomain {
    return get(kind).defaultDomain
  }

  export function revision(kind: VerifierKind): string {
    return get(kind).revision
  }
}
