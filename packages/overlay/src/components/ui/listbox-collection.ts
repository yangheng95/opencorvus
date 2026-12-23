export interface ListboxCollectionNodeLike {
  type: "section" | "item"
  key: string
  index: number
  rawValue: unknown
}

export interface KeyedListboxCollectionNode<T extends ListboxCollectionNodeLike> {
  renderKey: string
  node: T
}

function sectionIdentity(rawValue: unknown): string | undefined {
  if (!rawValue || typeof rawValue !== "object") return undefined
  const record = rawValue as Record<string, unknown>
  const candidate = record.key ?? record.id ?? record.kind ?? record.label
  if (typeof candidate === "string" && candidate.trim()) return candidate.trim()
  if (typeof candidate === "number" && Number.isFinite(candidate)) return String(candidate)
  return undefined
}

export function listboxCollectionNodeKey(node: ListboxCollectionNodeLike, ordinal: number): string {
  if (node.type === "item") return `item:${node.key}`
  if (node.key) return `section:${node.key}`
  const identity = sectionIdentity(node.rawValue)
  if (identity) return `section:${identity}`
  return `section:${node.index}:${ordinal}`
}

/**
 * Upstream `@kobalte/core` assigns `key: ""` to every section node in grouped
 * collections, causing its internal `<Key by="key">` renderer to collapse all
 * sections except the last one. Assign deterministic unique keys per node while
 * preserving item keys for stable DOM reconciliation.
 */
export function keyedListboxCollectionNodes<T extends ListboxCollectionNodeLike>(
  nodes: readonly T[],
): KeyedListboxCollectionNode<T>[] {
  const seen = new Set<string>()
  return nodes.map((node, ordinal) => {
    const base = listboxCollectionNodeKey(node, ordinal)
    let renderKey = base
    let suffix = 1
    while (seen.has(renderKey)) {
      renderKey = `${base}#${suffix++}`
    }
    seen.add(renderKey)
    return { renderKey, node }
  })
}
