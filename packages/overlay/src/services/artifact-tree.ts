import type { InteractiveArtifactPayload } from "./interactive-artifact"
import { matchesSearchTerms, normalizeSearchText } from "./text-search"

type TreeNode = Extract<InteractiveArtifactPayload, { renderer: "tree@1" }>["nodes"][number]

export const normalizeArtifactTreeQuery: (query: string) => string = normalizeSearchText

/** Keep original scalar content readable, including an explicit empty string. */
export const artifactTreeMetadataText = (value: NonNullable<TreeNode["metadata"]>[string]): string =>
  typeof value === "string" ? (value === "" ? '""' : value) : String(value)

/** Read the visible forest in its authored sibling order and current branch state. */
export function artifactTreeVisibleNodes(
  childrenByParent: ReadonlyMap<string | undefined, readonly TreeNode[]>,
  visible: ReadonlySet<string>,
  expanded: (nodeID: string, depth: number) => boolean,
): TreeNode[] {
  const pending = [...(childrenByParent.get(undefined) ?? [])].reverse().map((node) => ({ node, depth: 0 }))
  const result: TreeNode[] = []
  while (pending.length) {
    const { node, depth } = pending.pop()!
    if (!visible.has(node.id)) continue
    result.push(node)
    if (!expanded(node.id, depth)) continue
    const children = childrenByParent.get(node.id) ?? []
    for (let index = children.length - 1; index >= 0; index--)
      pending.push({ node: children[index]!, depth: depth + 1 })
  }
  return result
}

export interface ArtifactTreeSearchResult {
  visible: Set<string>
  directMatches: Set<string>
  ancestorMatches: Set<string>
  metadataMatches: Set<string>
}

/** Search published content and separate direct hits, metadata hits, and retained ancestors. */
export function createArtifactTreeSearchDetails(nodes: readonly TreeNode[]) {
  const byID = new Map(nodes.map((node) => [node.id, node]))
  const searchable = nodes.map((node) => {
    const labelText = normalizeSearchText([node.label, node.description ?? ""].join(" "))
    const metadataEntries = Object.entries(node.metadata ?? {})
    const metadataText = normalizeSearchText(
      metadataEntries.flatMap(([key, value]) => [key, artifactTreeMetadataText(value)]).join(" "),
    )
    const fullText = normalizeSearchText([labelText, metadataText].join(" "))
    return {
      node,
      labelText,
      metadataText,
      fullText,
      hasMetadata: metadataEntries.length > 0,
    }
  })
  return (query: string): ArtifactTreeSearchResult => {
    const value = normalizeArtifactTreeQuery(query)
    if (!value) {
      return {
        visible: new Set(nodes.map((node) => node.id)),
        directMatches: new Set(),
        ancestorMatches: new Set(),
        metadataMatches: new Set(),
      }
    }
    const visible = new Set<string>()
    const directMatches = new Set<string>()
    const ancestorMatches = new Set<string>()
    const metadataMatches = new Set<string>()
    for (const { node, labelText, metadataText, fullText, hasMetadata } of searchable) {
      if (!matchesSearchTerms(value, [fullText])) continue
      directMatches.add(node.id)
      visible.add(node.id)
      if (hasMetadata && (matchesSearchTerms(value, [metadataText]) || !matchesSearchTerms(value, [labelText]))) {
        metadataMatches.add(node.id)
      }
      let parentID = node.parentID
      while (parentID) {
        const parent = byID.get(parentID)
        if (!parent) break
        visible.add(parent.id)
        ancestorMatches.add(parent.id)
        parentID = parent.parentID
      }
    }
    return { visible, directMatches, ancestorMatches, metadataMatches }
  }
}

/** Search the published content and retain its real ancestors. */
export function createArtifactTreeSearch(nodes: readonly TreeNode[]) {
  const searchDetails = createArtifactTreeSearchDetails(nodes)
  return (query: string): Set<string> => searchDetails(query).visible
}

/**
 * Resolve effective branch expansion without overwriting the user's persisted
 * collapse choices during temporary search filtering.
 */
export function resolveArtifactTreeBranchExpanded(input: {
  query: string
  nodeID: string
  depth: number
  defaultExpandedDepth: number
  persistedOrDefault: () => boolean
  searchOverride: boolean | undefined
  searchResult: ArtifactTreeSearchResult
}): boolean {
  if (!input.query) return input.persistedOrDefault()
  if (input.searchOverride !== undefined) return input.searchOverride
  return input.searchResult.ancestorMatches.has(input.nodeID)
}

/**
 * Resolve effective property disclosure expansion without overwriting user
 * preferences during search; auto-expands only nodes whose metadata matched.
 */
export function resolveArtifactTreePropertiesExpanded(input: {
  query: string
  nodeID: string
  persistedOrDefault: () => boolean
  searchOverride: boolean | undefined
  searchResult: ArtifactTreeSearchResult
}): boolean {
  if (!input.query) return input.persistedOrDefault()
  if (input.searchOverride !== undefined) return input.searchOverride
  return input.searchResult.metadataMatches.has(input.nodeID)
}
