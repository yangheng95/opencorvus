import { expect, test } from "bun:test"
import { permissionReviewItems, type InteractionData } from "../src/services/interaction-contract"

function validation(id: string, file: string): InteractionData {
  return {
    id, type: "permission", status: "pending", directory: "/receiving", replyEndpoint: "permission",
    sessionID: "ses_delivery",
    payload: {
      mode: "ask", toolName: "validate", effectClass: "write_local", choices: ["allow_once", "deny"],
      tool: { messageID: "msg_batch", callID: `call_${id}` },
      scope: {
        provider_kind: "builtin", provider_id: "local", provider_digest: "documents",
        grant_pattern: { kind: "tool_operation" }, grant_key: "validate_documents", resource: { file },
      },
    },
  }
}

test("review selects the exact pending decisions for one permission owner and provider operation", () => {
  const north = validation("north", "North.docx")
  const south = validation("south", "South.docx")
  const other = validation("other", "Notes.docx")
  const payload = other.payload!
  const pending: InteractionData[] = [
    north,
    { ...other, directory: "/dispatch" },
    { ...other, sessionID: "ses_branch" },
    { ...other, replyEndpoint: "interaction" },
    { ...other, status: "answered" },
    { ...other, payload: { ...payload, choices: ["deny"] } },
    { ...other, payload: { ...payload, tool: { messageID: "msg_later", callID: "call_other" } } },
    { ...other, payload: { ...payload, scope: { ...payload.scope, grant_key: "archive" } } },
    { ...other, payload: { ...payload, scope: { ...payload.scope, provider_digest: "other" } } },
    south,
  ]
  const selection = permissionReviewItems(north, pending)
  pending.push(validation("east", "East.docx"))
  expect(selection).toEqual([
    { id: "north", callID: "call_north", scope: north.payload!.scope },
    { id: "south", callID: "call_south", scope: south.payload!.scope },
  ])
})

test("a task-scope grant option retains each distinct single-use request and call identity", () => {
  const requests = Array.from({ length: 16 }, (_, i) => {
    const request = validation(String(i), `contract-${i}`)
    request.replyEndpoint = "interaction"
    request.payload!.choices = ["allow_once", "allow_task", "deny"]
    return request
  })
  expect(permissionReviewItems(requests[0]!, requests).map(item => [item.id, item.callID]))
    .toEqual(requests.map(request => [request.id, request.payload!.tool!.callID]))
})
