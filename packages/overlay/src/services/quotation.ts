export interface Quotation {
  text: string
  sessionID: string
  messageID: string
}

export function parseQuotation(value: unknown): Quotation | undefined {
  if (!value || typeof value !== "object") return undefined
  const item = value as Record<string, unknown>
  if (
    typeof item.text !== "string" ||
    !item.text.trim() ||
    typeof item.sessionID !== "string" ||
    !item.sessionID ||
    typeof item.messageID !== "string" ||
    !item.messageID
  )
    return undefined
  return { text: item.text, sessionID: item.sessionID, messageID: item.messageID }
}

export function formatQuotation(quotation: Quotation): string {
  return quotation.text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n")
}

/** A saved command carries its formatted quote as a separate text part. */
export function commandQuotation(text: string, sessionID: string, messageID: string): Quotation | undefined {
  const lines = text.split(/\r?\n/)
  if (!lines.every(line => line.startsWith("> "))) return
  return parseQuotation({ text: lines.map(line => line.slice(2)).join("\n"), sessionID, messageID })
}

/** The exact submitted text is also the visible persisted user Message. */
export function quotedPrompt(text: string, quotation?: Quotation): string {
  return quotation ? `${formatQuotation(quotation)}\n\n${text}` : text
}
