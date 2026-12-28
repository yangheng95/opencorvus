/**
 * Pure path disambiguation for flat file-change lists (e.g. Git Review) when
 * multiple rows share the same basename (such as 10 `system.md` files under
 * deep nested directories). Computes the shortest unique trailing parent
 * segment suffix so neither visual truncation nor accessible button labels
 * collapse sibling files into identical strings.
 */
export interface ChangeRowPathInput {
  fileName: string
  directory: string
  isRename?: boolean
}

export interface DisambiguatedChangeRowPath {
  displayDirectory: string
  accessibleFileLabel: string
}

function splitDirectorySegments(directory: string): string[] {
  return directory
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment.length > 0)
}

export function disambiguateChangeRowPaths(
  items: readonly ChangeRowPathInput[],
): DisambiguatedChangeRowPath[] {
  const results: DisambiguatedChangeRowPath[] = items.map((item) => ({
    displayDirectory: item.directory,
    accessibleFileLabel: item.fileName,
  }))

  const groups = new Map<string, number[]>()
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!
    const key = item.fileName.toLowerCase()
    const bucket = groups.get(key)
    if (bucket) bucket.push(index)
    else groups.set(key, [index])
  }

  for (const indices of groups.values()) {
    if (indices.length < 2) continue
    const segmentLists = indices.map((index) => ({
      index,
      item: items[index]!,
      segments: items[index]!.isRename ? [] : splitDirectorySegments(items[index]!.directory),
    }))
    for (const current of segmentLists) {
      if (current.item.isRename || current.segments.length === 0) continue
      const peers = segmentLists.filter((other) => other.index !== current.index && !other.item.isRename)
      let depth = 1
      let suffix = current.segments.slice(-depth).join("/")
      while (
        depth < current.segments.length &&
        peers.some((peer) => peer.segments.slice(-depth).join("/").toLowerCase() === suffix.toLowerCase())
      ) {
        depth += 1
        suffix = current.segments.slice(-depth).join("/")
      }
      const shortened = depth < current.segments.length
      results[current.index] = {
        displayDirectory: shortened ? `…/${suffix}` : suffix,
        accessibleFileLabel: `${suffix}/${current.item.fileName}`,
      }
    }
  }

  return results
}
