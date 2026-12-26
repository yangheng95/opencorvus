import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import {
  type CapabilityCatalogProjection,
  type CapabilityCatalogSource,
  type CapabilityCatalogViewEntry,
  type CapabilityDescriptor,
  type CapabilitySetDescriptor,
} from "@/capability/descriptor"
import { CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"

export class CapabilityOwnerUnavailableError extends Error {
  override readonly name = "CapabilityOwnerUnavailableError"

  constructor(
    public readonly ownerRef: string,
    public readonly reason: string,
    options?: ErrorOptions,
  ) {
    super(`Capability owner ${ownerRef} is unavailable: ${reason}`, options)
  }
}

export type PublicationDraft = {
  ownerRevision: string
  descriptors: CapabilityDescriptor[]
  views: CapabilityCatalogViewEntry[]
  sets: CapabilitySetDescriptor[]
}

export function addPublication(
  publications: Map<string, PublicationDraft>,
  input: {
    ownerRef: string
    ownerRevision: string
    descriptors: readonly CapabilityDescriptor[]
    views: readonly CapabilityCatalogViewEntry[]
    sets?: readonly CapabilitySetDescriptor[]
  },
): void {
  const current = publications.get(input.ownerRef)
  if (current) {
    if (current.ownerRevision !== input.ownerRevision) {
      throw new CapabilityOwnerUnavailableError(
        input.ownerRef,
        `Owner published conflicting revisions ${current.ownerRevision} and ${input.ownerRevision}.`,
      )
    }
    current.descriptors.push(...input.descriptors)
    current.views.push(...input.views)
    current.sets.push(...(input.sets ?? []))
    return
  }
  publications.set(input.ownerRef, {
    ownerRevision: input.ownerRevision,
    descriptors: [...input.descriptors],
    views: [...input.views],
    sets: [...(input.sets ?? [])],
  })
}

export function addPublicationsByOwner(
  publications: Map<string, PublicationDraft>,
  input: {
    ownerRevision: string
    descriptors: readonly CapabilityDescriptor[]
    views: readonly CapabilityCatalogViewEntry[]
  },
): void {
  const descriptorsByOwner = new Map<string, CapabilityDescriptor[]>()
  const viewsByOwner = new Map<string, CapabilityCatalogViewEntry[]>()
  for (const item of input.descriptors) {
    const owned = descriptorsByOwner.get(item.ref.owner_ref) ?? []
    owned.push(item)
    descriptorsByOwner.set(item.ref.owner_ref, owned)
  }
  for (const item of input.views) {
    const owned = viewsByOwner.get(item.descriptor_ref.owner_ref) ?? []
    owned.push(item)
    viewsByOwner.set(item.descriptor_ref.owner_ref, owned)
  }
  for (const [ownerRef, descriptors] of descriptorsByOwner) {
    addPublication(publications, {
      ownerRef,
      ownerRevision: input.ownerRevision,
      descriptors,
      views: viewsByOwner.get(ownerRef) ?? [],
    })
  }
}

function projectionRevision(ownerRef: string, entries: readonly CapabilityCatalogViewEntry[]): string {
  return canonicalDigestSource("capability-owner-context-projection-v2", {
    owner_ref: ownerRef,
    entries: [...entries].sort((left, right) =>
      compareCanonicalStrings(
        CapabilityRefCodec.encode(left.descriptor_ref),
        CapabilityRefCodec.encode(right.descriptor_ref),
      ),
    ),
  }).sha256
}

export function materializePublications(publications: ReadonlyMap<string, PublicationDraft>): {
  sources: CapabilityCatalogSource[]
  projections: CapabilityCatalogProjection[]
} {
  const sources: CapabilityCatalogSource[] = []
  const projections: CapabilityCatalogProjection[] = []
  for (const [ownerRef, publication] of publications) {
    sources.push({
      owner_ref: ownerRef,
      owner_revision: publication.ownerRevision,
      descriptors: publication.descriptors,
      sets: publication.sets,
    })
    projections.push({
      owner_ref: ownerRef,
      projection_revision: projectionRevision(ownerRef, publication.views),
      entries: publication.views,
    })
  }
  return { sources, projections }
}
