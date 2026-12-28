const standardTextLimit = 3900

export function channelTextLimit(platform: string) {
  switch (platform) {
    case "wecom":
      // Each UTF-16 unit costs at most three UTF-8 bytes, including surrogate pairs.
      return Math.floor(2048 / 3)
    case "discord":
      return 2000
    case "whatsapp":
      return 4096
    case "line":
      return 5000
    default:
      return standardTextLimit
  }
}

export function truncateUnicode(text: string, maxUnits: number, suffix = "..."): string {
  if (!Number.isSafeInteger(maxUnits) || maxUnits < 1) throw new RangeError("Invalid truncation limit")
  if (text.length <= maxUnits) return text
  let cut = maxUnits
  if (cut > 0 && /[\uD800-\uDBFF]/.test(text[cut - 1]!)) cut--
  return text.slice(0, cut) + suffix
}

export function splitText(text: string, limit = standardTextLimit): string[] {
  if (!Number.isSafeInteger(limit) || limit < 2) throw new RangeError("Invalid channel text limit")
  const parts: string[] = []
  let offset = 0
  while (offset + limit < text.length) {
    const end = offset + limit
    const newline = text.lastIndexOf("\n", end - 1)
    let cut = newline >= offset && text.slice(offset, newline).trim() ? newline + 1 : end
    if (/[\uD800-\uDBFF]/.test(text[cut - 1]!)) cut--
    parts.push(text.slice(offset, cut))
    offset = cut
  }
  if (offset < text.length) parts.push(text.slice(offset))
  return parts
}

export function polishText(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n")
  if (!normalized.replace(/\u00a0/g, " ").trim()) return ""
  return normalized.replace(/^\n+|\n+$/g, "").replace(/\n{3,}/g, "\n\n")
}
