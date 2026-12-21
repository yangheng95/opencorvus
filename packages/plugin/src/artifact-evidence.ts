import type { z } from "zod"
import type { TaskArtifactRef } from "./task-artifact.js"

type EvidenceRelations =
  | { evidence: readonly { id: string }[]; findings: readonly { evidence_ids: string[] }[] }
  | { evidence: readonly unknown[]; findings: readonly { evidence_indexes: number[] }[] }

/** Resolve each finding within its own artifact, retaining the precise failing field in the schema issue. */
export function validateArtifactEvidence(value: EvidenceRelations, ctx: z.RefinementCtx): void {
  const ids = new Set<string>()
  value.evidence.forEach((item, index) => {
    if (item && typeof item === "object" && "id" in item && typeof item.id === "string") {
      if (ids.has(item.id)) ctx.addIssue({ code: "custom", path: ["evidence", index, "id"], message: `Duplicate evidence id: ${item.id}` })
      ids.add(item.id)
    }
  })
  value.findings.forEach((finding, index) => {
    const key = "evidence_ids" in finding ? "evidence_ids" : "evidence_indexes"
    const refs = "evidence_ids" in finding ? finding.evidence_ids : finding.evidence_indexes
    const seen = new Set<string | number>()
    refs.forEach((ref, position) => {
      const path = ["findings", index, key, position]
      const resolved = typeof ref === "number" ? Number.isInteger(ref) && ref >= 0 && ref < value.evidence.length : ids.has(ref)
      if (!resolved || seen.has(ref)) {
        ctx.addIssue({
          code: "custom", path,
          message: `${resolved ? "Duplicate" : "Unresolved"} evidence reference ${ref} in finding ${index} (evidence count ${value.evidence.length})`,
        })
      }
      seen.add(ref)
    })
  })
}

export class ArtifactResourceBindingError extends Error {
  readonly code = "ARTIFACT_RESOURCE_BINDING"
  constructor(readonly artifactType: string, readonly role: string, readonly path: string, reason: string) {
    super(`${artifactType} delivery role ${role} at ${path}: ${reason}`)
    this.name = "ArtifactResourceBindingError"
  }
}

type DeliveryRole = { role: string; path: string; mediaType?: string; directory?: boolean }

/** Compare declared project-relative identities only with the host-verified immutable tree. */
export function bindArtifactDeliveryResources(
  artifactType: string,
  resources: readonly TaskArtifactRef[],
  roles: readonly DeliveryRole[],
): void {
  if (!roles.length) throw new ArtifactResourceBindingError(artifactType, "resource_roles", "", "declare the delivery paths")
  const files = new Map<string, TaskArtifactRef>()
  for (const resource of resources) {
    if (files.has(resource.path)) throw new ArtifactResourceBindingError(artifactType, "resource", resource.path, "ambiguous path")
    files.set(resource.path, resource)
  }
  for (const { role, path, mediaType, directory } of roles) {
    if (directory && resources.some(resource => resource.path.startsWith(`${path}/`))) continue
    const file = files.get(path)
    if (directory || !file) throw new ArtifactResourceBindingError(artifactType, role, path, "path is missing from the verified resource set")
    if (mediaType && file.media_type !== mediaType)
      throw new ArtifactResourceBindingError(artifactType, role, path, `expected ${mediaType}, received ${file.media_type}`)
  }
}
