// Drafts are scoped to the destination. Only identical wire decisions share a submission.
import { createStore } from "solid-js/store"
import type { QuestionAnswer } from "@opencorvus-ai/transport-protocol"
import { apiJson, captureApiAuthority } from "./api"
import { interactionReplyKey, permissionDraft } from "../store/permission-draft"
import { directoryScopedPath } from "./task-path"
import type { InteractionReplyEndpoint, InteractionReplyTarget, PermissionDecision } from "./interaction-contract"

export type {
  InteractionQuestion, InteractionData, InteractionReplyEndpoint, InteractionReplyTarget, PermissionDecision,
} from "./interaction-contract"

const REPLY_TIMEOUT_MS = 30_000

export class InteractionSubmissionConflict extends Error {
  constructor() {
    super("A different response is being submitted for this interaction")
    this.name = "InteractionSubmissionConflict"
  }
}

type Submission = { decision: string; result: Promise<void> }
const [inflight, setInflight] = createStore<Record<string, Submission | undefined>>({})

export function interactionSubmissionPending(key: string): boolean {
  return inflight[key] !== undefined
}

function interactionPath(target: InteractionReplyTarget, path: string, label: string): string {
  const id = String(target.id || "").trim()
  if (!id) throw new Error(`${label}: interaction id is required`)
  return directoryScopedPath(path.replace(":id", encodeURIComponent(id)), target.directory, label)
}

function submit(
  target: InteractionReplyTarget,
  endpoint: InteractionReplyEndpoint,
  operation: "reply" | "reject",
  payload?: Record<string, unknown>,
): Promise<void> {
  const authority = captureApiAuthority()
  const id = interactionReplyKey(target, endpoint)
  const body = JSON.stringify(payload)
  const decision = JSON.stringify([operation, body])
  const pending = inflight[id]
  if (pending) {
    return pending.decision === decision ? pending.result : Promise.reject(new InteractionSubmissionConflict())
  }
  const note = endpoint !== "question" ? permissionDraft(target, endpoint) : undefined
  const path = interactionPath(target, `${endpoint}/:id/${operation}`, `${endpoint} ${operation}`)
  const result = apiJson(path, {
    method: "POST",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body }),
    authority,
    timeoutMilliseconds: REPLY_TIMEOUT_MS,
  }).then(() => note?.clear()).finally(() => {
    if (inflight[id]?.result === result) setInflight(id, undefined)
  })
  setInflight(id, { decision, result })
  return result
}

export function replyInteraction(
  target: InteractionReplyTarget,
  action: PermissionDecision | "answer",
  input: { answers?: QuestionAnswer[]; message?: string } = {},
  endpoint: InteractionReplyEndpoint = "interaction",
): Promise<void> {
  if (action !== "answer") {
    if (endpoint === "question") return Promise.reject(new Error("Question reply requires answers"))
    return submit(target, endpoint, "reply", { decision: action })
  }
  if (endpoint === "permission") return Promise.reject(new Error("Permission reply requires a decision"))
  if (endpoint === "question") return submit(target, endpoint, "reply", { answers: input.answers ?? [] })
  const message = input.message?.trim()
  return submit(target, endpoint, "reply", {
    ...(input.answers ? { answers: input.answers } : {}),
    ...(message ? { message } : {}),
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

export function rejectInteraction(
  target: InteractionReplyTarget,
  endpoint: InteractionReplyEndpoint = "interaction",
  message?: string,
): Promise<void> {
  if (endpoint === "question") return submit(target, endpoint, "reject")
  const trimmed = message?.trim()
  const note = trimmed ? { message: trimmed } : {}
  return endpoint === "permission"
    ? submit(target, endpoint, "reply", { decision: "deny", ...note })
    : submit(target, endpoint, "reject", note)
}
