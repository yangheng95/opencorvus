import { expect, test } from "bun:test"
import { currentEngineArtifactKinds } from "../src/content/platform-facts.generated"
import { architectureDomains, architectureViews, highlightedArtifactKinds } from "../src/lib/architecture-explorer/data"
import { componentByID, domainByID, preferredViewForDomain, viewByID } from "../src/lib/architecture-explorer/lookup"
import type { EngineArtifactKind } from "../src/lib/architecture-explorer/types"

test("every view sequence and contract resolves to a registered domain", () => {
  for (const view of architectureViews) {
    expect(viewByID(view.id)).toBe(view)
    for (const id of view.sequence) expect(domainByID(id).id).toBe(id)
    for (const [from, to] of view.contracts) {
      expect(view.sequence).toContain(domainByID(from).id)
      expect(view.sequence).toContain(domainByID(to).id)
    }
  }
})

test("domain selections resolve from every view and component identities retain their owner", () => {
  for (const domain of architectureDomains) {
    expect(domainByID(domain.id)).toBe(domain)
    for (const view of architectureViews) {
      const selected = viewByID(preferredViewForDomain(domain.id, view.id))
      expect(selected.sequence).toContain(domain.id)
      if (view.sequence.includes(domain.id)) expect(selected).toBe(view)
    }
    for (const component of domain.components) {
      const found = componentByID(component.id)
      expect(found.domain).toBe(domain)
      expect(found.component).toBe(component)
    }
  }
})

test("highlighted kinds are ten distinct members of the generated engine catalog", () => {
  const catalog = new Set<EngineArtifactKind>(currentEngineArtifactKinds)
  const highlights = new Set<EngineArtifactKind>(highlightedArtifactKinds)
  expect(highlights.size).toBe(10)
  for (const kind of highlights) expect(catalog.has(kind)).toBe(true)
})
