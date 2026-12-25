import assert from "node:assert/strict"
export type StreamBody = {
  stream: boolean
  model: string
  tools?: { function: { name: string } }[]
  tool_choice?: string
  messages: { role: string; tool_call_id?: string; content: string | { type: string; text: string }[] }[]
}
export function observeCompaction(request: Request, sessionID: string) {
  const id = request.headers.get("x-check-request")
  assert(id && request.headers.get("x-check-session") === sessionID, "Missing provider request owner")
  const compaction = request.headers.get("x-check-interaction") === "conversation-compaction"
  assert.equal(compaction, request.headers.get("x-check-agent") === "compaction")
  return { id, compaction }
}
