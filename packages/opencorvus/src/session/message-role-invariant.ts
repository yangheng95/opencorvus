import type { SessionKind } from "./session.sql"

/**
 * Single authoritative session-kind / message-role invariant shared by
 * snapshot import validation and protocol overlay projection.
 */
export function validateSessionMessageRole(input: {
  sessionID: string
  kind: SessionKind
  parentID?: string | null
  rootSessionID?: string
  role: "user" | "assistant" | string
  author: string
}): string | undefined {
  const isRoot =
    (Boolean(input.rootSessionID) && input.sessionID === input.rootSessionID) ||
    (!input.rootSessionID && input.kind === "root" && !input.parentID)

  if (isRoot) {
    if (input.role !== "user") {
      return `root session ${input.sessionID} requires role=user; got role=${input.role} author=${input.author}`
    }
    return undefined
  }

  if (input.kind === "root") {
    return (
      `child session ${input.sessionID} has kind="root" (only the ` +
      `task's session_id should be a root).`
    )
  }

  if (input.role === "assistant" && input.author === "user") {
    return `assistant message on session ${input.sessionID} has non-agent author ${input.author}`
  }

  return undefined
}
