import { nativeOpen } from "../utils/native"
import { PROJECT_WEBSITE_URL } from "../utils/project-links"

export type DocumentationEntryID = "quickstart" | "sdk"

const DOCUMENTATION_ENTRY_PATHS: Record<DocumentationEntryID, string> = {
  quickstart: "start/quickstart/",
  sdk: "reference/sdk/",
}

function localePrefix(locale: string): string {
  return locale === "zh-CN" ? "zh-cn/" : ""
}

export function documentationEntryUrl(id: DocumentationEntryID, locale: string): string {
  const path = DOCUMENTATION_ENTRY_PATHS[id]
  return `${PROJECT_WEBSITE_URL}/${localePrefix(locale)}${path}`
}

export function releaseNotesUrl(version: string, locale: string): string {
  return `${PROJECT_WEBSITE_URL}/${localePrefix(locale)}changelog/${encodeURIComponent(version)}/`
}

export async function openDocumentationEntry(id: DocumentationEntryID, locale: string): Promise<boolean> {
  return nativeOpen(documentationEntryUrl(id, locale))
}
