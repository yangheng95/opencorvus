import type { ExpertSquadMarketIndexItem, ExpertSquadOption } from "../services/expert-squad"
import { expertSquadDescriptions, expertSquadMarketDetails } from "../generated/expert-squad-descriptions"
import { getLocale, t } from "./i18n"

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

const BUNDLED_CONFIGURATION_FIELD_COPY: Record<
  string,
  {
    sourceLabel: string
    sourceDescription: string
    labelKey: string
    descriptionKey: string
  }
> = {
  "builtin/frontend-innovate:figma_token": {
    sourceLabel: "Figma access token",
    sourceDescription: "Benchmark-scoped Figma API token used only inside the trusted materialization tool.",
    labelKey: "expert_squad.builtin_config.frontend_innovate.figma_token.label",
    descriptionKey: "expert_squad.builtin_config.frontend_innovate.figma_token.description",
  },
}

/**
 * Localize product-authored configuration field copy for bundled Expert Squads
 * using stable squad + field identities while leaving user-authored packages
 * and values verbatim.
 */
export function expertSquadConfigurationFieldCopy(
  squad: Pick<ExpertSquadOption, "id" | "source"> | Pick<ExpertSquadMarketIndexItem, "namespace" | "id"> | undefined,
  field: { key: string; label: string; description?: string },
): { label: string; description?: string } {
  if (!squad) return { label: field.label, description: field.description }
  const mapped = BUNDLED_CONFIGURATION_FIELD_COPY[`${squadIdentityKey(squad)}:${field.key}`]
  if (!mapped) return { label: field.label, description: field.description }
  return {
    label: field.label === mapped.sourceLabel ? t(mapped.labelKey) : field.label,
    description:
      field.description !== undefined && field.description === mapped.sourceDescription
        ? t(mapped.descriptionKey)
        : field.description,
  }
}
