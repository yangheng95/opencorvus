import GithubSlugger from "github-slugger"

/** One ordered section sequence per rendered document. Labels retain their original text. */
export function markdownSections(labels: readonly string[]): { label: string; fragment: string }[] {
  const slugger = new GithubSlugger()
  return labels.map((label) => ({ label, fragment: slugger.slug(label) }))
}

/** Labels belong to one rendered document; fragment is its encoded component without #. */
export function markdownSectionIndex(labels: readonly string[], fragment: string): number | undefined {
  let target: string
  try {
    target = decodeURIComponent(fragment)
  } catch {
    return undefined
  }
  const index = markdownSections(labels).findIndex((section) => section.fragment === target)
  return index < 0 ? undefined : index
}
