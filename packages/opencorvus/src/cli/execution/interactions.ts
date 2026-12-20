import type { Event, OpenCorvusClient, PermissionRequest, QuestionRequest, ToolPart } from "@opencorvus-ai/sdk"
import { durablePendingPermissionsForSession } from "@/permission/pending-projection"
import type { RunEvent } from "../output/jsonl"
import { t } from "../interactive/i18n"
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
  dismiss?: (requestID: string, item: Owner) => void,
  tool?: (part: ToolPart) => void,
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
    if (existing || present) waiting.set(request.id, { messageID, callID })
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
        message: t(kind === "permission" ? "pendingPermission" : "pendingQuestion", { requestID, sessionID }),
      },
    }
  }
  function resolved(id: string) {
    const item = waiting.get(id)
    if (!item) return
    waiting.delete(id)
    dismiss?.(id, item)
  }
  async function snapshot() {
    if (present) {
      const tree = await runRequest("session.conversation", sdk.session.conversation({ sessionID }, { signal }))
      const requests = [...tree.pendingPermissions, ...tree.pendingQuestions]
      const ids = new Set(requests.map((r) => r.id))
      if (tool && requests.length) {
        const owners = requests.map(owner)
        for (const row of tree.transcript) {
          for (const part of row.parts) {
            if (part.type !== "tool") continue
            if (owners.some((item) => item.messageID === part.messageID && item.callID === part.callID)) tool(part)
          }
        }
      }
      for (const id of waiting.keys()) if (!ids.has(id)) resolved(id)
      for (const request of requests.sort((a, b) => a.timeCreated - b.timeCreated)) report(request, true)
      return tree
    }
    const [p, q] = await Promise.all([permissions(), questions()])
    for (const request of [...p, ...q]) report(request, true)
  }
  async function observe(event: Event) {
    if (event.type === "permission.asked" || event.type === "question.asked") {
      // The directory stream also carries siblings. Only the server's tree
      // projection can admit a newly delegated child to this observer.
      if (present) return snapshot()
      const id = event.properties.id
      const pending = event.type === "permission.asked" ? await permissions() : await questions()
      const current = pending.find((item) => item.id === id)
      if (!current) return
      const messageID = owner(current).messageID
      report(current, !messageID || !owns(messageID))
    } else if (
      event.type === "permission.terminated" ||
      (event.type === "permission.replied" && (!!present || event.properties.decision === "deny")) ||
      event.type === "question.rejected" ||
      event.type === "question.expired" ||
      event.type === "question.abandoned" ||
      event.type === "question.replied"
    ) {
      resolved(event.properties.requestID)
    } else if (event.type === "message.part.updated") {
      const { part } = event.properties
      if (part.type === "tool" && ["completed", "error"].includes(part.state.status)) {
        for (const [id, item] of waiting)
          if (item.messageID === part.messageID && item.callID === part.callID) resolved(id)
      }
    } else if (event.type === "message.updated") {
      const { info } = event.properties
      if (info.role === "assistant" && info.time.completed !== undefined) {
        for (const [id, item] of waiting) if (item.messageID === info.id) resolved(id)
      }
    }
  }
  return { snapshot, observe, waiting }
}
