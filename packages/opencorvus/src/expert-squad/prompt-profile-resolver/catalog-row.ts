import { type ExpertSquadCatalogInspection, type ExpertSquadCatalogSummary } from "../catalog"
import {
  catalogIndexFromPackage as catalogIndexFromCapabilityPackage,
  catalogInspectionFromPackage as catalogInspectionFromCapabilityPackage,
  catalogSummaryFromPackage as catalogSummaryFromCapabilityPackage,
} from "../catalog-profile"
import { ExpertSquadRegistry } from "../registry"
import { type BuiltInPackage } from "./contract"

export function catalogSummaryFromPackage(input: {
  pkg: BuiltInPackage | ExpertSquadRegistry.CatalogPackage | ExpertSquadRegistry.LoadedPackage
  builtIn: boolean
}): ExpertSquadCatalogSummary {
  return catalogSummaryFromCapabilityPackage({
    pkg: input.pkg,
    builtIn: input.builtIn,
  })
}

export function catalogRow(
  row: { pkg: BuiltInPackage; builtIn: true } | { pkg: ExpertSquadRegistry.CatalogDeclaration; builtIn: false },
) {
  return { ...row, index: catalogIndexFromCapabilityPackage(row) }
}

export function catalogInspectionFromPackage(input: {
  pkg:
    | BuiltInPackage
    | ExpertSquadRegistry.CatalogDeclaration
    | ExpertSquadRegistry.CatalogPackage
    | ExpertSquadRegistry.LoadedPackage
  builtIn: boolean
  agents: ExpertSquadCatalogInspection["agents"]
  agentCount: number
  nextAgentCursor?: string | null
  workflows: ExpertSquadCatalogInspection["workflows"]
  workflowCount: number
  nextWorkflowCursor?: string | null
}): ExpertSquadCatalogInspection {
  return catalogInspectionFromCapabilityPackage(input)
}
