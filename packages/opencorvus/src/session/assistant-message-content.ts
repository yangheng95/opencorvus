import { createHash } from "node:crypto"
import { ProviderError } from "@/provider/error"
import type { Message } from "./message"

/** Preserve each Part's structured fields and protect text that spans Parts. */
export function redactedAssistantReport(parts: readonly Message.TextPart[]) {
  let redacted = false
  const joined = parts.map(part => {
    const text = ProviderError.redactSensitiveProviderPayload(part.text)
    if (text !== part.text) redacted = true
    return text
  }).join("\n\n")
  const text = parts.length > 1 ? ProviderError.redactSensitiveProviderPayload(joined) : joined
  return { text, redacted: redacted || text !== joined }
}

/** Preserve the identity of existing review snapshots, including their reasoning parts. */
export function assistantMessageContentHash(parts: readonly Message.Part[]): string {
  const text = parts
    .filter((part): part is Message.TextPart | Message.ReasoningPart =>
      part.type === "text" || part.type === "reasoning",
    )
    .map((part) => part.text)
    .join("\n\n")
    .trim()
  return createHash("sha256").update(text).digest("hex")
}
