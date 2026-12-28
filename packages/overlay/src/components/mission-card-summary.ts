import { matchesSearchTerms, splitSearchTerms } from "../services/text-search"
import type { MissionRecord } from "../services/mission"

export interface MissionCardSummaryLines {
  primary?: string
  matchedRequest?: string
}

function normalizeInlineWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

/**
 * Center a concise snippet around the earliest search hit so a two-line narrow
 * board card (roughly 36-42 chars across 2 lines at 1280x720 110%) always
 * keeps the matching token visible before its trailing clamp.
 */
export function missionCardMatchExcerpt(text: string, searchQuery?: string, maxChars = 38): string {
  const normalized = normalizeInlineWhitespace(text)
  const terms = splitSearchTerms(searchQuery ?? "")
  if (!normalized || terms.length === 0 || normalized.length <= maxChars) return normalized
  const folded = normalized.toLocaleLowerCase()
  let bestIndex = -1
  let bestLen = 0
  for (const term of terms) {
    const idx = folded.indexOf(term.toLocaleLowerCase())
    if (idx >= 0 && (bestIndex < 0 || idx < bestIndex)) {
      bestIndex = idx
      bestLen = term.length
    }
  }
  if (bestIndex < 0 || bestIndex + bestLen <= maxChars - 4) return normalized
  const contextBefore = Math.min(16, Math.max(8, Math.floor((maxChars - bestLen) / 2)))
  let start = Math.max(0, bestIndex - contextBefore)
  if (start > 0) {
    const nextBoundary = normalized.slice(start, bestIndex).search(/[\s—–\-:/|]/)
    if (nextBoundary > 0 && nextBoundary <= 6 && bestIndex - (start + nextBoundary + 1) >= 6) {
      start += nextBoundary + 1
    }
  }
  const end = Math.min(normalized.length, Math.max(bestIndex + bestLen, start + maxChars))
  const slice = normalized.slice(start, end).trim()
  const prefix = start > 0 ? "…" : ""
  const suffix = end < normalized.length ? "…" : ""
  return `${prefix}${slice}${suffix}`
}

function commonPrefixLength(left: string, right: string): number {
  const max = Math.min(left.length, right.length)
  let index = 0
  while (index < max && left[index] === right[index]) index += 1
  return index
}

/**
 * Keep distinguishing suffixes legible in narrow board cards when sibling
 * cards in the same lane share a long common prefix (e.g.
 * "Harbor dispatch review for Friday — Shanghai" vs "... — Guangzhou").
 */
export function missionCardDisplayTitle(
  title: string,
  siblingTitles: readonly string[] = [],
  options?: { maxLength?: number },
): string {
  const normalized = normalizeInlineWhitespace(title)
  const maxLength = options?.maxLength ?? 32
  if (normalized.length <= maxLength || siblingTitles.length < 2) return normalized
  let longestShared = 0
  for (const sibling of siblingTitles) {
    const other = normalizeInlineWhitespace(sibling)
    if (!other || other === normalized) continue
    const shared = commonPrefixLength(normalized, other)
    if (shared > longestShared) longestShared = shared
  }
  if (longestShared < 14 || longestShared >= normalized.length) return normalized
  // Walk back from the divergence point to preserve separator punctuation / word boundary.
  let suffixStart = longestShared
  while (suffixStart > 0 && /[^\s—–\-:/|]/.test(normalized[suffixStart - 1]!)) {
    suffixStart -= 1
  }
  const separatorLead = normalized.slice(Math.max(0, suffixStart - 3), suffixStart)
  const sepMatch = /(\s*[—–\-:/|]\s*)$/.exec(separatorLead)
  if (sepMatch) suffixStart -= sepMatch[1]!.length
  const suffix = normalized.slice(suffixStart).trimStart()
  if (!suffix || suffix.length >= normalized.length - 6) return normalized
  const budgetForPrefix = Math.max(10, maxLength - suffix.length - 2)
  const rawPrefix = normalized.slice(0, Math.min(suffixStart, budgetForPrefix)).trimEnd()
  if (!rawPrefix || rawPrefix.length + suffix.length + 2 >= normalized.length) return normalized
  const prefix = rawPrefix.replace(/[\s—–\-:/|,;]+$/, "") || rawPrefix
  return `${prefix}… ${suffix}`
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

  const rawPrimary = outcomeSummary ?? pendingPrompt ?? requestText
  const query = searchQuery?.trim()
  const primary = rawPrimary && query ? missionCardMatchExcerpt(rawPrimary, query) : rawPrimary
  if (!query || !requestText || rawPrimary === requestText) {
    return { ...(primary ? { primary } : {}) }
  }
  const alreadyVisibleMatch = matchesSearchTerms(query, [mission.title, outcomeSummary, pendingPrompt])
  const matchesRequest = matchesSearchTerms(query, [requestText])
  return {
    ...(primary ? { primary } : {}),
    ...(matchesRequest && !alreadyVisibleMatch
      ? { matchedRequest: missionCardMatchExcerpt(requestText, query) }
      : {}),
  }
}
