import type { prepareWorkspaceReplacePlan } from "../services/workspace-search"

export const SEARCH_DEBOUNCE_MS = 180

export type ReplaceSummaryFeedback = {
  tone: "success" | "warning" | "error"
  message: string
  details?: string
}

export type AcceptedSearchQuery = Omit<
  Parameters<typeof prepareWorkspaceReplacePlan>[0],
  "replacement" | "preserveCase" | "targets"
>
