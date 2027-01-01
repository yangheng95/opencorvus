export type DeliveryKindFilter = "all" | "resource" | "interactive"

export interface FilterableDelivery {
  kind: "resource" | "interactive"
  title: string
  description: string
  snapshotLabel?: string
}

export interface FilterableScreenshot {
  title: string
  ownerID: string
  ownerRole: string
  ownerLabel: string
  source?: string
  filename?: string
}

function normalizeQueryTokens(raw: string): string[] {
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
}

export function filterDeliveries<T extends FilterableDelivery>(
  items: readonly T[],
  options: { query: string; kind: DeliveryKindFilter },
): T[] {
  const tokens = normalizeQueryTokens(options.query)
  return items.filter((item) => {
    if (options.kind !== "all" && item.kind !== options.kind) return false
    if (tokens.length === 0) return true
    const haystack = [item.title, item.description, item.snapshotLabel ?? "", item.kind]
      .join(" ")
      .replace(/\\/g, "/")
      .toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

export function screenshotOwnerDisplay(ownerID: string, role: string, userLabel: string): string {
  return role === "user" && ownerID === "user" ? userLabel : ownerID
}

export function filterScreenshotItems<T extends FilterableScreenshot>(
  items: readonly T[],
  query: string,
  userLabel: string,
): T[] {
  const tokens = normalizeQueryTokens(query)
  if (tokens.length === 0) return [...items]
  return items.filter((item) => {
    const owner = screenshotOwnerDisplay(item.ownerID, item.ownerRole, userLabel)
    const haystack = [item.title, item.ownerID, owner, item.ownerLabel, item.source, item.filename]
      .join(" ")
      .replace(/\\/g, "/")
      .toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}
