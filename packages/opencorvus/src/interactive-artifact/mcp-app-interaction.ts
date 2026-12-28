import type { Message } from "@/session/message"

/** App actions use the Session input envelope, but never request an assistant turn. */
export function appSourceArtifact(info: Message.Info): string | undefined {
  if (info.role !== "user" || info.author !== "mcp_app") return
  const id: unknown = info.extra?.sourceArtifactID
  if (typeof id === "string") return id
}

/** Chronological projection only. The published Part and inherited history stay sealed. */
export function supersededAppContexts(messages: readonly Message.WithParts[]) {
  const current = new Map<string, Message.TextPart>()
  const replaced = new Set<Message.Part>()
  for (const { info, parts } of messages) {
    for (const part of parts) {
      if (part.type !== "text" || part.source !== "mcp_app" || part.kind !== "context" ||
        part.metadata?.origin !== "mcp-app-context") continue
      const artifactID = info.role === "assistant" ? part.metadata.artifactID : appSourceArtifact(info)
      if (typeof artifactID !== "string") continue
      const previous = current.get(artifactID)
      if (previous) replaced.add(previous)
      if (!part.text) replaced.add(part)
      current.set(artifactID, part)
    }
  }
  return replaced
}

export function projectMcpAppContexts(messages: Message.WithParts[]): Message.WithParts[] {
  const replaced = supersededAppContexts(messages)
  if (!replaced.size) return messages
  return messages.flatMap(message => {
    if (!message.parts.some(part => replaced.has(part))) return [message]
    const parts = message.parts.filter(part => !replaced.has(part))
    return parts.length || !appSourceArtifact(message.info) ? [{ ...message, parts }] : []
  })
}
