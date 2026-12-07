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

/** Search the published content and retain its real ancestors. */
export function createArtifactTreeSearch(nodes: readonly TreeNode[]) {
  const byID = new Map(nodes.map((node) => [node.id, node]))
  const searchable = nodes.map((node) => ({
    node,
    text: normalizeSearchText(
      [
        node.label,
        node.description ?? "",
        ...Object.entries(node.metadata ?? {}).flatMap(([key, value]) => [key, artifactTreeMetadataText(value)]),
      ].join(" "),
    ),
  }))
  return (query: string): Set<string> => {
    const value = normalizeArtifactTreeQuery(query)
    if (!value) return new Set(nodes.map((node) => node.id))
    const visible = new Set<string>()
    for (const { node, text } of searchable) {
      if (!matchesSearchTerms(value, [text])) continue
      let current: TreeNode | undefined = node
      while (current) {
        visible.add(current.id)
        current = current.parentID ? byID.get(current.parentID) : undefined
      }
    }
    return visible
  }
}
