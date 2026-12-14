import { ToolContextPruning } from "@/session/tool-context-pruning"

/** Parameters stored in historical observation receipts. Live turns do not create these. */
export const historicalObservationPolicy = ToolContextPruning.Policy.parse({
  threshold_chars: 4_000,
  head_chars: 1_200,
  tail_chars: 800,
})
