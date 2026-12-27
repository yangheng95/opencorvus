import { matchesSearchTerms } from "../services/text-search"
import type { MissionRecord } from "../services/mission"

export interface MissionCardSummaryLines {
  primary?: string
  matchedRequest?: string
}

/**
 * Derive visible Mission card summary lines so cards retain request context
 * after execution finishes and visibly explain why a search query matched
 * `requestText`.
 */
export function missionCardSummaryLines(
  mission: Pick<MissionRecord, "title" | "requestText" | "outcome" | "pendingPrompt">,
  searchQuery?: string,
): MissionCardSummaryLines {
  const outcomeSummary = mission.outcome?.summary?.trim() || undefined
  const pendingPrompt = mission.pendingPrompt?.text?.trim() || undefined
  const requestText = mission.requestText?.trim() || undefined

  const primary = outcomeSummary ?? pendingPrompt ?? requestText
  const query = searchQuery?.trim()
  if (!query || !requestText || primary === requestText) {
    return { ...(primary ? { primary } : {}) }
  }
  const alreadyVisibleMatch = matchesSearchTerms(query, [mission.title, outcomeSummary, pendingPrompt])
  const matchesRequest = matchesSearchTerms(query, [requestText])
  return {
    ...(primary ? { primary } : {}),
    ...(matchesRequest && !alreadyVisibleMatch ? { matchedRequest: requestText } : {}),
  }
}
