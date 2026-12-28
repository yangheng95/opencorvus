import { t } from "./i18n"
import type { DisambiguatedTitleParts } from "./task-display-title"

const GENERATED_FORK_SUFFIX = /^(.+) \(fork #(\d+)\)$/

export interface SessionTitleLocalizationContext {
  experience?: "chat" | "work"
  pendingDefaultTitle?: boolean
}

export function isPendingDefaultConversationTitle(row: {
  title?: string
  experience?: "chat" | "work"
  created?: number
  updated?: number
  archived?: number
  lastSettledAt?: number
  fork?: unknown
}): boolean {
  if (!row.experience || row.fork || row.lastSettledAt !== undefined) return false
  if (typeof row.created !== "number" || typeof row.updated !== "number") return false
  const untouched =
    row.updated === row.created ||
    (typeof row.archived === "number" && Math.abs(row.updated - row.archived) <= 5_000)
  if (!untouched) return false
  return (row.experience === "work" && row.title === "Work") || (row.experience === "chat" && row.title === "Chat")
}

/**
 * Localize server-generated `(fork #N)` suffixes and pending unrenamed default
 * conversation titles ("Work" / "Chat") for UI display while preserving
 * user-authored titles and the persisted backend numbering key.
 */
export function formatLocalizedSessionTitleParts(
  title: string,
  context?: SessionTitleLocalizationContext,
): DisambiguatedTitleParts | undefined {
  if (context?.pendingDefaultTitle) {
    if (context.experience === "work" && title === "Work") {
      const localized = t("chat.composer_mode_work")
      return { base: localized, full: localized }
    }
    if (context.experience === "chat" && title === "Chat") {
      const localized = t("chat.composer_mode_code")
      return { base: localized, full: localized }
    }
  }
  const match = GENERATED_FORK_SUFFIX.exec(title)
  if (!match) return undefined
  const base = match[1]!
  const count = match[2]!
  const full = t("fork.title.numbered", { title: base, count })
  const suffix = t("fork.title.numbered", { title: "", count }).trim()
  return suffix ? { base, suffix, full } : { base: full, full }
}

export function formatLocalizedSessionTitle(title: string, context?: SessionTitleLocalizationContext): string {
  return formatLocalizedSessionTitleParts(title, context)?.full ?? title
}

export function archiveFallbackForkSearchQuery(rawQuery: string): string | undefined {
  const trimmed = rawQuery.trim()
  if (!trimmed) return undefined
  const sample = t("fork.title.numbered", { title: "", count: "1" })
  const tokenMatch = /([\p{L}]+)/u.exec(sample)
  const localizedToken = tokenMatch?.[1]
  if (!localizedToken || localizedToken.toLowerCase() === "fork") return undefined
  if (!trimmed.includes(localizedToken)) return undefined
  const mapped = trimmed.replaceAll(localizedToken, "fork")
  return mapped !== trimmed ? mapped : undefined
}
