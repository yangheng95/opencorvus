import { matchesSearchTerms, normalizeSearchText } from "./text-search"
import type { ZipMember } from "@opencorvus-ai/util/zip-archive"

/** Select from the accepted directory while retaining original member identities and order. */
export function filterZipMembers(entries: readonly ZipMember[], query: string): readonly ZipMember[] {
  if (!normalizeSearchText(query)) return entries
  return entries.filter(entry => matchesSearchTerms(query, [entry.path]))
}
