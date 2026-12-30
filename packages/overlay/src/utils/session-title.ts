import { t } from "./i18n"
import type { DisambiguatedTitleParts } from "./task-display-title"

const GENERATED_FORK_SUFFIX = /^(.+) \(fork #(\d+)\)$/
const GENERATED_SIDE_CHAT_PREFIX = /^Side chat · (.*)$/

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
 * Localize server-generated `Side chat · ` prefixes, `(fork #N)` suffixes, and
 * pending unrenamed default conversation titles ("Work" / "Chat") for UI
 * display while preserving user-authored titles and the persisted backend
 * numbering key.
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
  const sideChatMatch = GENERATED_SIDE_CHAT_PREFIX.exec(title)
  const localizedPrefix = sideChatMatch ? `${t("side_chat.title")} · ` : ""
  const workingTitle = sideChatMatch ? sideChatMatch[1]! : title
  const forkMatch = GENERATED_FORK_SUFFIX.exec(workingTitle)
  if (forkMatch) {
    const base = `${localizedPrefix}${forkMatch[1]!}`
    const count = forkMatch[2]!
    const full = t("fork.title.numbered", { title: base, count })
    const suffix = t("fork.title.numbered", { title: "", count }).trim()
    return suffix ? { base, suffix, full } : { base: full, full }
  }
  if (sideChatMatch) {
    const full = workingTitle ? `${localizedPrefix}${workingTitle}` : t("side_chat.title")
    return { base: full, full }
  }
  return undefined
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
