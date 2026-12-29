import {
  type RsiAssetContentResponse,
  type RsiAssetKind,
  type RsiGenerationDiffResponse,
} from "../../../services/rsi-genome"

export type DiffLoadState =
  | { status: "idle" }
  | { status: "loading"; commitSha: string }
  | { status: "error"; commitSha: string; error: unknown }
  | { status: "ready"; diff: RsiGenerationDiffResponse }

export type AssetSubmission = Readonly<{
  content: string | null
  title: string
  revision: number
  operationID?: string
}>

export type AssetEditorState =
  | { status: "idle" }
  | { status: "loading"; path: string }
  | { status: "error"; path: string; error: unknown }
  | { status: "ready"; asset: RsiAssetContentResponse }

export const ALL_MODULES: readonly RsiAssetKind[] = ["prompt", "skill", "expert_squad", "micro_tool", "hook", "meta"]

export const triggerFields = [
  { key: "minOccurrences", label: "rsi.policy.trigger_min_occurrences", control: "rsi-trigger-min-occurrences" },
  { key: "minSignals", label: "rsi.policy.trigger_min_signals", control: "rsi-trigger-min-signals" },
  { key: "cooldownHours", label: "rsi.policy.trigger_cooldown_hours", control: "rsi-trigger-cooldown-hours" },
] as const
export type TriggerKey = (typeof triggerFields)[number]["key"]

export interface TriggerPolicyDraftValues {
  readonly minOccurrences: number
  readonly minSignals: number
  readonly cooldownHours: number
}

export const MAX_RSI_DAILY_BUDGET_USD = 100_000

export function isBudgetDraftDirty(parsed: number | undefined, saved: number | undefined): boolean {
  return parsed !== undefined && saved !== undefined && parsed !== saved
}

export function isTriggerPolicyDirty(
  parsed: TriggerPolicyDraftValues | undefined,
  saved: TriggerPolicyDraftValues | undefined,
): boolean {
  if (!parsed || !saved) return false
  return (
    parsed.minOccurrences !== saved.minOccurrences ||
    parsed.minSignals !== saved.minSignals ||
    parsed.cooldownHours !== saved.cooldownHours
  )
}

export function isAssetDraftDirty(draftContent: string, baseContent: string): boolean {
  return draftContent !== baseContent
}

export function canCommitRsiAssetDraft(input: {
  draftContent: string
  baseContent: string
  commitTitle: string
  busy: boolean
  hasConflict: boolean
  saving: boolean
  protectedBuiltinPrompt: boolean
}): boolean {
  if (input.busy || input.hasConflict || input.saving || input.protectedBuiltinPrompt) return false
  if (!input.commitTitle.trim()) return false
  return isAssetDraftDirty(input.draftContent, input.baseContent)
}
