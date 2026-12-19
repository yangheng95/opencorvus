import type { Event, OpenCorvusClient, PermissionRequest, QuestionRequest } from "@opencorvus-ai/sdk"
import { durablePendingPermissionsForSession } from "@/permission/pending-projection"
import type { RunEvent } from "../output/jsonl"
import { runRequest } from "../cmd/run-client"

export type Pending = PermissionRequest | QuestionRequest
type Owner = { messageID?: string; callID?: string }

function owner(request: Pending): Owner {
  return "toolName" in request ? { messageID: request.messageID, callID: request.toolCallID } : (request.tool ?? {})
}

export function interactions(
  sdk: OpenCorvusClient,
  sessionID: string,
  signal: AbortSignal,
  emit: (event: RunEvent) => void,
  owns: (id: string) => boolean,
  present?: (request: Pending) => void,
) {
  const waiting = new Map<string, Owner>()
  const reported = new Set<string>()
  const permissions = () => durablePendingPermissionsForSession({ sdk, sessionID, signal })
  const questions = async () =>
    (await runRequest("question.list", sdk.question.list({}, { signal }))).filter((q) => q.sessionID === sessionID)
  function report(request: Pending, existing: boolean) {
    if (reported.has(request.id)) return
    reported.add(request.id)
    const { messageID, callID } = owner(request)
    if (existing) waiting.set(request.id, { messageID, callID })
    const requestID = request.id
    if ("toolName" in request)
      emit({
        type: "permission_requested",
        permission: { requestID, toolName: request.toolName, summary: request.summary },
      })
    else emit({ type: "question_requested", question: { requestID, questions: request.questions } })
    if (present) return present(request)
    if (existing || ("automatic" in request && request.automatic)) return
    const kind = "toolName" in request ? "permission" : "question"
    throw {
      name: "InteractionRequired",
      data: {
        sessionID,
        requestID,
        kind,
        message: `${kind} ${requestID} requires input. Resume session ${sessionID} with an interactive client.`,
      },
    }
  }
  async function snapshot() {
    const [p, q] = await Promise.all([permissions(), questions()])
    for (const request of [...p, ...q]) report(request, true)
  }
  async function observe(event: Event) {
    if (event.type === "permission.asked" || event.type === "question.asked") {
      const id = event.properties.id
      const pending = event.type === "permission.asked" ? await permissions() : await questions()
      const current = pending.find((item) => item.id === id)
      if (!current) return
      const messageID = owner(current).messageID
      report(current, !messageID || !owns(messageID))
    } else if (
      event.type === "permission.terminated" ||
      (event.type === "permission.replied" && event.properties.decision === "deny") ||
      event.type === "question.rejected" ||
      event.type === "question.expired" ||
      event.type === "question.abandoned" ||
      event.type === "question.replied"
    ) {
      waiting.delete(event.properties.requestID)
    } else if (event.type === "message.part.updated") {
      const { part } = event.properties
      if (part.type === "tool" && ["completed", "error"].includes(part.state.status)) {
        for (const [id, item] of waiting)
          if (item.messageID === part.messageID && item.callID === part.callID) waiting.delete(id)
      }
    } else if (event.type === "message.updated") {
      const { info } = event.properties
      if (info.role === "assistant" && info.time.completed !== undefined) {
        for (const [id, item] of waiting) if (item.messageID === info.id) waiting.delete(id)
      }
    }
  }
  return { snapshot, observe, waiting }
}
