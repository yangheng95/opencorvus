import { Database, eq, inArray, sql } from "@/storage/db"
import type { Message } from "./message"
import { InteractiveArtifactTable as artifact, MessageTable } from "./session.sql"

// Read only publication metadata for the exact parts in this history.
export function loadInteractiveArtifactSummaries(history: Message.WithParts[]) {
  const owners = new Map<string, Message.WithParts["info"]>()
  for (const { info, parts } of history) {
    for (const part of parts) {
      if (part.type === "interactive-artifact") owners.set(part.artifactID, info)
    }
  }
  type Summary = {
    renderer: string
    title: string
    messageID: string
    callID: string | null
    status: string | null
  }
  const summaries = new Map<string, Summary>()
  if (!owners.size) return summaries
  const rows = Database.use(db => db.select({
    id: artifact.id,
    messageID: artifact.message_id,
    sessionID: MessageTable.session_id,
    callID: artifact.mcp_tool_call_id,
    renderer: sql<string>`json_extract(${artifact.payload}, '$.renderer')`,
    title: sql<string>`json_extract(${artifact.payload}, '$.title')`,
    status: sql<string | null>`json_extract(${artifact.payload}, '$.tool.lifecycle.status')`,
  }).from(artifact)
    .innerJoin(MessageTable, eq(MessageTable.id, artifact.message_id))
    .where(inArray(artifact.id, [...owners.keys()]))
    .all())
  for (const { id, sessionID, ...summary } of rows) {
    const owner = owners.get(id)
    if (owner?.id === summary.messageID && owner.sessionID === sessionID) summaries.set(id, summary)
  }
  return summaries
}

export function publishedMcpApps(history: Message.WithParts[]) {
  const byMessage = new Map<string, Map<string, string>>()
  for (const [id, { messageID, callID, renderer, title, status }] of loadInteractiveArtifactSummaries(history)) {
    if (renderer !== "mcp-app@1" || !callID || status !== "completed") continue
    const calls = byMessage.get(messageID) ?? new Map<string, string>()
    calls.set(callID, `Published interactive artifact: ${JSON.stringify({ renderer, id, title })}`)
    byMessage.set(messageID, calls)
  }
  return byMessage
}
