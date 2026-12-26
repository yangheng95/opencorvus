import type { currentEngineArtifactKinds } from "../../content/platform-facts.generated"

export type EngineArtifactKind = (typeof currentEngineArtifactKinds)[number]
export type ArchLocale = "en" | "zh"
export type LocalizedText = { en: string; zh: string }
export type ArchComponent = { id: string; title: LocalizedText; responsibility: LocalizedText; sources: string[] }
export type ArchDomain = {
  id: string
  index: string
  color: string
  layer: LocalizedText
  title: LocalizedText
  summary: LocalizedText
  responsibilities: LocalizedText[]
  boundaries: LocalizedText[]
  records: (string | LocalizedText)[]
  sources: string[]
  components: ArchComponent[]
}
export type ArchView = {
  id: string
  title: LocalizedText
  summary: LocalizedText
  sequence: string[]
  contracts: Array<[string, string, LocalizedText]>
}
export type ArchCopy = {
  searchPlaceholder: string
  selectedComponent: string
  selectedDomain: string
  responsibilities: string
  boundaries: string
  sourcePaths: string
  durableRecords: string
  relatedContracts: string
  selectionPath: string
  noSearch: string
  statLabels: string[]
}

export type ArchitectureSelection = {
  view: string
  domain: string
  component: string
  search: string
}
