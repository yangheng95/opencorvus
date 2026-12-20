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
