import type { ExpertSquadMarketIndexItem, ExpertSquadOption } from "../services/expert-squad"
import { expertSquadDescriptions, expertSquadMarketDetails } from "../generated/expert-squad-descriptions"
import { getLocale } from "./i18n"

function squadIdentityKey(
  squad: Pick<ExpertSquadOption, "id" | "source"> | Pick<ExpertSquadMarketIndexItem, "namespace" | "id">,
): string {
  const namespace =
    "source" in squad ? (squad.source.kind === "built_in" ? "builtin" : squad.source.namespace) : squad.namespace
  return `${namespace}/${squad.id}`
}

export function expertSquadDescription(
  squad:
    | Pick<ExpertSquadOption, "id" | "source" | "description">
    | Pick<ExpertSquadMarketIndexItem, "namespace" | "id" | "description">,
): string | undefined {
  const original = squad.description
  if (getLocale() !== "zh-CN" || !original) return original
  const reviewed = expertSquadDescriptions[squadIdentityKey(squad)]
  return reviewed?.source === original ? reviewed["zh-CN"] : original
}

export function expertSquadSelectorSummary(
  squad: Pick<ExpertSquadOption, "id" | "source"> | Pick<ExpertSquadMarketIndexItem, "namespace" | "id">,
  original: string | undefined,
): string | undefined {
  if (getLocale() !== "zh-CN" || !original) return original
  const reviewed = expertSquadMarketDetails[squadIdentityKey(squad)]?.selectorSummary
  return reviewed?.source === original ? reviewed["zh-CN"] : original
}

export function expertSquadAgentCopy(
  squad: Pick<ExpertSquadOption, "id" | "source"> | Pick<ExpertSquadMarketIndexItem, "namespace" | "id">,
  agent: { id: string; label?: string; description?: string },
): { label: string; description?: string } {
  const originalLabel = agent.label || agent.id
  const originalDescription = agent.description
  if (getLocale() !== "zh-CN") {
    return { label: originalLabel, description: originalDescription }
  }
  const reviewed = expertSquadMarketDetails[squadIdentityKey(squad)]?.agents[agent.id]
  if (!reviewed) return { label: originalLabel, description: originalDescription }
  const label = agent.label && reviewed.sourceLabel === agent.label ? reviewed["zh-CN"] : originalLabel
  const description =
    originalDescription &&
    reviewed.sourceDescription === originalDescription &&
    reviewed["zh-CN-description"]
      ? reviewed["zh-CN-description"]
      : originalDescription
  return { label, description }
}
