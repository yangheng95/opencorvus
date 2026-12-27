// ── Interaction reply/reject helper ──
// Shared low-level API wrappers used by InteractionCard (the unified
// permission / question card rendered inline in the conversation and in
// the task-scope panel).
//
// `autoReply` is required on every call: `false` for direct user actions
// (permission card buttons, question submissions), `true` for server-side
// timeout resolution. This flag propagates all the way through to
// the durable permission ledger so the transcript can render "[auto-reply]".
//
// Per-interaction mutex: the same interaction id can surface in multiple UI
// surfaces simultaneously (inline conversation card + task-scope card),
// and a timeout may race with a fast user click. The first request wins —
// concurrent calls for the same scoped endpoint share the in-flight promise so we never
// fire two HTTP requests against the same resolution. The server is the final
// arbiter of conflicting actions; this layer guarantees we don't generate the
// conflict ourselves.

import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import { interactionReplyKey, permissionDraft } from "../store/permission-draft"
import { directoryScopedPath } from "./task-path"

const REPLY_TIMEOUT_MS = 30_000

const inflight = new Map<string, Promise<void>>()

export interface InteractionQuestion {
  header?: string
  question?: string
  multiple?: boolean
  custom?: boolean
  options?: Array<{ value: string; label: string; description?: string; disabled?: boolean }>
}

export interface InteractionData {
  id: string
  type: string
  title?: string
  body?: string
  status: string
  response?: Record<string, unknown>
  sessionID?: string
  payload?: {
    mode?: string
    toolName?: string
    effectClass?: string
    scope?: Record<string, unknown>
    tool?: { messageID: string; callID: string }
    choices?: Array<PermissionDecision | "deny">
    questions?: InteractionQuestion[]
    expiry?: { timeExpires: number }
    automatic?: {
      answers?: string[][]
      timeoutMs?: number
      timeExpires?: number
    }
  }
  replyEndpoint?: InteractionReplyEndpoint
  directory?: string
}

export type InteractionReplyEndpoint = "interaction" | "question" | "permission"
export type InteractionReplyTarget = { id: string; directory: string }
export type PermissionDecision = "allow_once" | "allow_task" | "allow_project"

function interactionPath(target: InteractionReplyTarget, path: string, label: string): string {
  const id = String(target.id || "").trim()
  if (!id) throw new Error(`${label}: interaction id is required`)
  return directoryScopedPath(path.replace(":id", encodeURIComponent(id)), target.directory, label)
}

function lockedRequest(
  target: InteractionReplyTarget,
  endpoint: InteractionReplyEndpoint,
  fn: (authority: ApiAuthority) => Promise<void>,
): Promise<void> {
  const authority = captureApiAuthority()
  const id = interactionReplyKey(target, endpoint)
  const prev = inflight.get(id)
  if (prev) return prev
  const note = endpoint !== "question" ? permissionDraft(target, endpoint) : undefined
  const p = fn(authority).then(() => note?.clear()).finally(() => {
    if (inflight.get(id) === p) inflight.delete(id)
  })
  inflight.set(id, p)
  return p
}

export function replyInteraction(
  target: InteractionReplyTarget,
  action: PermissionDecision | "answer",
  autoReply: boolean,
  input: { answers?: unknown[]; message?: string } = {},
  endpoint: InteractionReplyEndpoint = "interaction",
): Promise<void> {
  return lockedRequest(target, endpoint, async (authority) => {
    if (endpoint === "permission") {
      if (action === "answer") throw new Error("permission reply requires a permission decision")
      await apiJson(interactionPath(target, "permission/:id/reply", "permission reply"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: action }),
        authority,
        timeoutMilliseconds: REPLY_TIMEOUT_MS,
      })
      return
    }
    if (endpoint === "question") {
      if (action !== "answer") throw new Error(`question reply endpoint does not support ${action}`)
      const answers = Array.isArray(input.answers) ? input.answers : []
      await apiJson(interactionPath(target, "question/:id/reply", "question reply"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers }),
        authority,
        timeoutMilliseconds: REPLY_TIMEOUT_MS,
      })
      return
    }

    if (action !== "answer") {
      await apiJson(interactionPath(target, "interaction/:id/reply", "interaction reply"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: action, autoReply }),
        authority,
        timeoutMilliseconds: REPLY_TIMEOUT_MS,
      })
      return
    }

    const answers = Array.isArray(input.answers) ? input.answers : undefined
    const message = typeof input.message === "string" && input.message.trim() ? input.message.trim() : undefined

    await apiJson(interactionPath(target, "interaction/:id/reply", "interaction reply"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        autoReply,
        ...(answers ? { answers } : {}),
        ...(message ? { message } : {}),
      }),
      authority,
      timeoutMilliseconds: REPLY_TIMEOUT_MS,
    })
  })
}

export function buildRejectInteractionPayload(
  endpoint: Exclude<InteractionReplyEndpoint, "question">,
  autoReply: boolean,
  message?: string,
): Record<string, unknown> {
  const trimmed = typeof message === "string" && message.trim() ? message.trim() : undefined
  if (endpoint === "permission") {
    return { decision: "deny", ...(trimmed ? { message: trimmed } : {}) }
  }
  return { autoReply, ...(trimmed ? { message: trimmed } : {}) }
}

export function rejectInteraction(
  target: InteractionReplyTarget,
  autoReply: boolean,
  endpoint: InteractionReplyEndpoint = "interaction",
  message?: string,
): Promise<void> {
  return lockedRequest(target, endpoint, async (authority) => {
    if (endpoint === "permission") {
      await apiJson(interactionPath(target, "permission/:id/reply", "permission reject"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildRejectInteractionPayload("permission", autoReply, message)),
        authority,
        timeoutMilliseconds: REPLY_TIMEOUT_MS,
      })
      return
    }
    if (endpoint === "question") {
      await apiJson(interactionPath(target, "question/:id/reject", "question reject"), {
        method: "POST",
        authority,
        timeoutMilliseconds: REPLY_TIMEOUT_MS,
      })
      return
    }

    await apiJson(interactionPath(target, "interaction/:id/reject", "interaction reject"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildRejectInteractionPayload("interaction", autoReply, message)),
      authority,
      timeoutMilliseconds: REPLY_TIMEOUT_MS,
    })
  })
}
