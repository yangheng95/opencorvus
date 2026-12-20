import { architectureDomains, architectureViews } from "./data"
import type { ArchComponent, ArchDomain, ArchLocale, ArchView, LocalizedText } from "./types"

export function localize(value: string | LocalizedText, locale: ArchLocale): string {
  if (typeof value === "string") return value
  const text = value[locale]
  if (typeof text !== "string") throw new Error(`architecture explorer: missing ${locale} text`)
  return text
}

export function domainByID(id: string): ArchDomain {
  const domain = architectureDomains.find((item) => item.id === id)
  if (!domain) throw new Error(`architecture explorer: unknown domain ${id}`)
  return domain
}

export function viewByID(id: string): ArchView {
  const view = architectureViews.find((item) => item.id === id)
  if (!view) throw new Error(`architecture explorer: unknown view ${id}`)
  return view
}

export function componentByID(id: string): { domain: ArchDomain; component: ArchComponent } {
  for (const domain of architectureDomains) {
    const component = domain.components.find((item) => item.id === id)
    if (component) return { domain, component }
  }
  throw new Error(`architecture explorer: unknown component ${id}`)
}

export function recordLabels(domain: ArchDomain, locale: ArchLocale): string[] {
  return domain.records.map((record) => localize(record, locale))
}

export function componentSearchText(component: ArchComponent, locale: ArchLocale): string {
  return [
    component.id,
    component.title.en,
    localize(component.title, locale),
    localize(component.responsibility, locale),
    ...component.sources,
  ].join(" ").toLowerCase()
}

export function itemSearchText(domain: ArchDomain, locale: ArchLocale): string {
  return [
    domain.id,
    domain.index,
    localize(domain.layer, locale),
    localize(domain.title, locale),
    localize(domain.summary, locale),
    domain.responsibilities.map((item) => localize(item, locale)).join(" "),
    domain.boundaries.map((item) => localize(item, locale)).join(" "),
    domain.sources.join(" "),
    recordLabels(domain, locale).join(" "),
    ...domain.components.map((component) => componentSearchText(component, locale)),
  ].join(" ").toLowerCase()
}

export function preferredViewForDomain(domainID: string, activeViewID: string): string {
  if (viewByID(activeViewID).sequence.includes(domainID)) return activeViewID
  const preferred: Record<string, string> = {
    "a2a-coordination": "a2a",
    "overlay-projection": "overlay",
    "operator-surfaces": "overlay",
    "agent-team": "agents",
    "worktree-execution": "agents",
    verification: "data",
    "engine-spine": "data",
  }
  const preferredID = preferred[domainID]
  if (preferredID && viewByID(preferredID).sequence.includes(domainID)) return preferredID
  const view = architectureViews.find((item) => item.sequence.includes(domainID))
  if (!view) throw new Error(`architecture explorer: no view contains domain ${domainID}`)
  return view.id
}
