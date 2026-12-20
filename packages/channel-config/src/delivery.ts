const standardTextLimit = 3900

export function channelTextLimit(platform: string) {
  switch (platform) {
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

export function splitText(text: string, limit = standardTextLimit): string[] {
  if (!Number.isSafeInteger(limit) || limit < 2) throw new RangeError("Invalid channel text limit")
  const parts: string[] = []
  let offset = 0
  while (offset + limit < text.length) {
    const end = offset + limit
    const newline = text.lastIndexOf("\n", end - 1)
    let cut = newline >= offset && text.slice(offset, newline).trim() ? newline + 1 : end
    if (/[\uD800-\uDBFF]/.test(text[cut - 1]!)) cut--
    if (text.slice(offset, cut).trim()) parts.push(text.slice(offset, cut))
    offset = cut
  }
  if (text.slice(offset).trim()) parts.push(text.slice(offset))
  return parts
}
