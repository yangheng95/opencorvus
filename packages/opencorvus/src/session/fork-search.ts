import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"

/** Group titles that can render identically in either supported locale, without changing the stored title. */
export function sessionTitleCollisionKey(title: string): string {
  return title.trim()
    .replace(/^侧聊 · /u, "Side chat · ")
    .replace(/（分支 #(\d+)）$/u, " (fork #$1)")
}

/**
 * Session titles persist generated fork suffixes in English (`(fork #N)`).
 * Convert localized fork search input (`分支`, `（分支 #1）`) into the matching
 * canonical SQLite GLOB pattern so Work Ledger and Artifact Space agree.
 */
export function canonicalForkSearchPattern(search: string | undefined): string | undefined {
  const term = search?.trim()
  if (!term) return undefined
  const normalized = term
    .replace(/\s*[（(]\s*(?:分支|fork)\s*#(\d+)\s*[）)]/giu, " (fork #$1)")
    .replace(/(?:分支|\bfork)\s*#(\d+)/giu, "fork #$1")
    .replace(/\s*[（(]\s*(?:分支|fork)$/iu, " (fork #")
    .replace(/分支$/u, "fork #")
    .trim()
  return normalized === term ? undefined : unicodeCaseInsensitiveGlob(normalized)
}
