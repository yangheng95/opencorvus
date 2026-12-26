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
