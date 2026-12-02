import type { InteractiveArtifactPayload } from "./interactive-artifact"

type TreeNode = Extract<InteractiveArtifactPayload, { renderer: "tree@1" }>["nodes"][number]

export const normalizeArtifactTreeQuery = (query: string): string => query.trim().toLowerCase()

/** Keep original scalar content readable, including an explicit empty string. */
export const artifactTreeMetadataText = (value: NonNullable<TreeNode["metadata"]>[string]): string =>
  typeof value === "string" ? (value === "" ? '""' : value) : String(value)

/** Search the published content and retain its real ancestors. */
export function createArtifactTreeSearch(nodes: readonly TreeNode[]) {
  const byID = new Map(nodes.map((node) => [node.id, node]))
  const searchable = nodes.map((node) => ({
    node,
    text: [
      node.label,
      node.description ?? "",
      ...Object.entries(node.metadata ?? {}).flatMap(([key, value]) => [key, artifactTreeMetadataText(value)]),
    ]
      .join(" ")
      .toLowerCase(),
  }))
  return (query: string): Set<string> => {
    const value = normalizeArtifactTreeQuery(query)
    if (!value) return new Set(nodes.map((node) => node.id))
    const visible = new Set<string>()
    for (const { node, text } of searchable) {
      if (!text.includes(value)) continue
      let current: TreeNode | undefined = node
      while (current) {
        visible.add(current.id)
        current = current.parentID ? byID.get(current.parentID) : undefined
      }
    }
    return visible
  }
}
