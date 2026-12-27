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
import type { InteractionReplyEndpoint, InteractionReplyTarget, PermissionDecision } from "./interaction-contract"

export type {
  InteractionQuestion, InteractionData, InteractionReplyEndpoint, InteractionReplyTarget, PermissionDecision,
} from "./interaction-contract"

const REPLY_TIMEOUT_MS = 30_000

const inflight = new Map<string, Promise<void>>()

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

export function canResumeInteractionSelection(input: {
  authorityCurrent: boolean
  selectionEpoch: number
  currentSelectionEpoch: number
  source: { kind: string; id: string } | null
  currentSource: { kind: string; id: string } | null
}): boolean {
  return (
    input.authorityCurrent &&
    input.selectionEpoch === input.currentSelectionEpoch &&
    input.source?.kind === input.currentSource?.kind &&
    input.source?.id === input.currentSource?.id
  )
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
