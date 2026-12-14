export type HistoryCitation = { sessionID: string; messageID: string }

const prefix = "history:"

export function historyCitation({ sessionID, messageID }: HistoryCitation): string {
  return `${prefix}${sessionID}/${messageID}`
}

/** A pair of opaque identifiers, never a browser URL or filesystem path. */
export function parseHistoryCitation(reference: string): HistoryCitation | undefined {
  if (!reference.startsWith(prefix)) return
  const match = /^(ses_[A-Za-z0-9._-]+)\/(msg_[A-Za-z0-9._-]+)$/.exec(reference.slice(prefix.length))
  if (match) return { sessionID: match[1]!, messageID: match[2]! }
}

export function isOriginalUserMessage(
  data: { role?: unknown; author?: unknown; copySources?: unknown } | null | undefined,
): boolean {
  return data?.role === "user" && data.author === "user" && data.copySources == null
}

/** A copied snippet can retain its authorship without making the copy a new search hit. */
export function isUserTextPart(
  data: { type?: unknown; text?: unknown; source?: unknown; kind?: unknown } | null | undefined,
): data is { type: "text"; text: string } {
  return data?.type === "text" && typeof data.text === "string" &&
    (data.kind ?? "user_content") === "user_content" && (data.source ?? "user") === "user"
}
