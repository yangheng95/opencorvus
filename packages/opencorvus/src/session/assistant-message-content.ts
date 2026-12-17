import { createHash } from "node:crypto"
import type { Message } from "./message"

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
