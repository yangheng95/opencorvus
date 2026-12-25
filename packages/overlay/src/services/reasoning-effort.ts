import { appStore } from "../store/app"
import { t } from "../utils/i18n"

export const CANONICAL_REASONING_EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
const ranks = new Map<string, number>(CANONICAL_REASONING_EFFORT_ORDER.map((level, index) => [level, index]))

export function sortReasoningVariants(variants: Iterable<string>): string[] {
  const unique = new Set(Array.from(variants, value => value.trim()).filter(Boolean))
  return [...unique].sort((a, b) =>
    (ranks.get(a) ?? ranks.size) - (ranks.get(b) ?? ranks.size) || a.localeCompare(b),
  )
}

export function variantsForModel(modelRef: string): string[] {
  const slash = modelRef.indexOf("/")
  if (slash < 1) return []
  const provider = appStore.providerCatalog?.all?.find(item => item.id === modelRef.slice(0, slash))
  const model = provider?.models?.[modelRef.slice(slash + 1)]
  return sortReasoningVariants(Object.keys(model?.variants ?? {}))
}

export function reasoningEffortLabel(variant: string, options?: { defaultLabel?: string }): string {
  if (!variant) return options?.defaultLabel ?? t("reasoning.level.default")
  return ranks.has(variant) ? t(`reasoning.level.${variant}`) : variant
}

export function reasoningEffortHint(variant: string): string {
  if (!variant) return t("reasoning.hint.default")
  return ranks.has(variant) ? t(`reasoning.hint.${variant}`) : t("reasoning.hint.custom")
}
