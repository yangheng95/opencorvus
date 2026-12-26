import { t } from "./i18n"

const GENERATED_FORK_SUFFIX = /^(.+) \(fork #(\d+)\)$/

/**
 * Localize the server-generated `(fork #N)` suffix for UI display while
 * preserving user-authored titles and the persisted backend numbering key.
 */
export function formatLocalizedSessionTitle(title: string): string {
  const match = GENERATED_FORK_SUFFIX.exec(title)
  if (!match) return title
  return t("fork.title.numbered", { title: match[1]!, count: match[2]! })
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
