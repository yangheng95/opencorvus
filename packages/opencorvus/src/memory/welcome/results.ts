import z from "zod"
import {
  CandidateOutputSchema,
  type WelcomeSuggestionItem,
  WelcomeSuggestionItemSchema,
  type WelcomeSuggestionLaunchMode,
  type WelcomeSuggestionsResponse,
  starterWelcomeSuggestions,
} from "./contracts-and-starters"
import { sanitizeMemoryText } from "../sanitize-text"
import { visibleMentionDirectiveRanges } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "@/util/utf8"
import type { CollectedWelcomeEvidence } from "./scope"
import { Database, eq } from "@/storage/db"
import { WelcomeSuggestionCacheTable } from "../memory.sql"

function sanitizeAndValidateItem(
  raw: z.infer<typeof CandidateOutputSchema>["suggestions"][number],
  index: number,
): WelcomeSuggestionItem | null {
  const label = sanitizeMemoryText(raw.label)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  const prompt = sanitizeMemoryText(raw.prompt)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!label || !prompt) return null
  if (
    /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(label) ||
    /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(prompt)
  ) {
    return null
  }
  if (prompt.startsWith("/") || prompt.startsWith("@") || visibleMentionDirectiveRanges(prompt).length > 0) {
    return null
  }
  if (label.includes("<redacted>") || prompt.includes("<redacted>")) {
    return null
  }
  const clippedLabel = label.length > 48 ? `${sliceUtf16(label, 0, 47).trimEnd()}…` : label
  const clippedPrompt = prompt.length > 360 ? `${sliceUtf16(prompt, 0, 359).trimEnd()}…` : prompt
  const idSeed = (raw.id ?? clippedLabel)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return {
    id: idSeed || `suggestion-${index + 1}`,
    category: raw.category,
    icon: raw.icon,
    label: clippedLabel,
    prompt: clippedPrompt,
    launchMode: raw.launchMode,
  }
}

export function parseCandidateSuggestions(rawText: string): WelcomeSuggestionItem[] {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>\s*/gi, "").trim()
  const unwrapped = withoutThink.startsWith("```")
    ? withoutThink
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim()
    : withoutThink
  const parsed = CandidateOutputSchema.parse(JSON.parse(unwrapped))
  const accepted: WelcomeSuggestionItem[] = []
  const seenIds = new Set<string>()
  const seenLabels = new Set<string>()
  const seenPrompts = new Set<string>()
  for (let i = 0; i < parsed.suggestions.length; i += 1) {
    const item = sanitizeAndValidateItem(parsed.suggestions[i]!, i)
    if (!item) continue
    const labelKey = item.label.toLowerCase()
    const promptKey = item.prompt.toLowerCase()
    if (seenLabels.has(labelKey) || seenPrompts.has(promptKey)) continue
    seenLabels.add(labelKey)
    seenPrompts.add(promptKey)
    let uniqueId = item.id
    let suffix = i + 1
    while (seenIds.has(uniqueId)) {
      uniqueId = `${item.id}-${suffix}`
      suffix += 1
    }
    seenIds.add(uniqueId)
    accepted.push({ ...item, id: uniqueId })
  }
  if (accepted.length < 3) {
    throw new Error("Insufficient valid welcome suggestions after safety validation")
  }
  return accepted
}

export function parseStoredSuggestions(raw: unknown): WelcomeSuggestionItem[] {
  if (!Array.isArray(raw)) return []
  const out: WelcomeSuggestionItem[] = []
  for (const entry of raw) {
    const parsed = WelcomeSuggestionItemSchema.safeParse(entry)
    if (parsed.success) out.push(parsed.data)
  }
  return out
}

export function starterResponse(
  evidence: CollectedWelcomeEvidence,
  launchMode?: WelcomeSuggestionLaunchMode,
): WelcomeSuggestionsResponse {
  const { resolved, locale, hasPersonalizationSignal } = evidence
  if (!hasPersonalizationSignal) {
    Database.immediateTransaction((db) =>
      db.delete(WelcomeSuggestionCacheTable).where(eq(WelcomeSuggestionCacheTable.scope_key, resolved.scopeKey)).run(),
    )
  }
  return {
    scope: resolved.scope,
    locale,
    source: "starter",
    stale: hasPersonalizationSignal,
    hasPersonalizationSignal,
    updatedAt: null,
    items: starterWelcomeSuggestions(locale, launchMode),
  }
}
