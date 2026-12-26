import type { SessionPromptData } from "@opencorvus-ai/sdk"
import type { PromptAttachment } from "./attachment-reference"
import {
  apiJson,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  type ApiAuthority,
} from "./api"
import { directoryScopedPath } from "./task-path"
import { getSessionConfig } from "./config"
import { composerSubmission } from "./composer-draft"
import { randomUUID } from "../utils/random-id"
import {
  addPendingInboxSubmission,
  applySessionInboxView,
  isSessionInboxView,
  removePendingInboxSubmission,
  type SessionInboxEntry,
  type SessionInboxLane,
  type SessionInboxView,
} from "../store/session-inbox"

type SessionPromptPart = NonNullable<SessionPromptData["body"]>["parts"][number]

export function sessionPromptParts(text: string, attachments: readonly PromptAttachment[], metadata?: Record<string, unknown>): SessionPromptPart[] {
  const parts: SessionPromptPart[] = []
  if (text.trim()) {
    parts.push({
      type: "text",
      text,
      ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
    })
  }
  for (const attachment of attachments) {
    if (!attachment?.url || !attachment?.mime) continue
    parts.push({
      type: "file",
      mime: String(attachment.mime),
      url: String(attachment.url),
      presentation: "attachment-index",
      ...(attachment.filename ? { filename: String(attachment.filename) } : {}),
    })
  }
  return parts
}

function previewText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 240)
}

export class InboxReceiptError extends Error {
  override readonly name = "InboxReceiptError"
}

function commitView(sessionID: string, view: SessionInboxView): void {
  if (!isSessionInboxView(view) || view.sessionID !== sessionID || !applySessionInboxView(view))
    throw new InboxReceiptError("Invalid or stale Session inbox view")
}

function acceptMutation(sessionID: string, result: { accepted: true; view: SessionInboxView }) {
  if (result?.accepted !== true) throw new InboxReceiptError("Missing Session inbox acceptance")
  commitView(sessionID, result.view)
}

export async function getSessionInbox(input: {
  sessionID: string
  directory: string
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const view = await apiJson<SessionInboxView>(
    directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/inbox`, input.directory, "get session inbox"),
    { authority },
  )
  commitView(input.sessionID, view)
  return view
}

interface InboxPrompt {
  sessionID: string
  directory: string
  text: string
  attachments?: readonly PromptAttachment[]
  metadata?: Record<string, unknown>
  model?: { providerID: string; modelID: string }
  variant?: string
  composerDraftKey?: string
}

function inboxBody(input: InboxPrompt, lane: SessionInboxLane, wakeup = true) {
  return {
    lane,
    wakeup,
    ...(input.model ? { model: input.model } : {}),
    ...(input.variant ? { variant: input.variant } : {}),
    parts: sessionPromptParts(input.text, input.attachments ?? [], input.metadata),
  }
}

// A retry after admission may find an idle session. Match the actual queued
// request before choosing a fresh direct prompt or a Mission wake.
export async function retainedInboxRequest(input: InboxPrompt, serialized: string, authority: ApiAuthority) {
  let prior: unknown
  try { prior = JSON.parse(serialized) } catch { return }
  if (!Array.isArray(prior) || prior[0] !== input.sessionID) return
  const lane = prior[1]?.lane
  if (lane !== "next_step" && lane !== "next_turn") return
  const model = input.model ?? await configuredSessionModel(input, authority)
  if (serialized === JSON.stringify([input.sessionID, inboxBody({ ...input, model }, lane)])) {
    return { lane, model, variant: input.variant }
  }
}

export async function configuredSessionModel(input: Pick<InboxPrompt, "sessionID" | "directory">, authority: ApiAuthority) {
  const saved = await getSessionConfig({ sessionID: input.sessionID, directory: input.directory, authority })
  const reference = saved.config.model
  if (typeof reference !== "string" || reference.trim() !== reference) return
  const slash = reference.indexOf("/")
  if (slash > 0 && slash < reference.length - 1) {
    return { providerID: reference.slice(0, slash), modelID: reference.slice(slash + 1) }
  }
}

export async function enqueueSessionInbox(input: InboxPrompt & {
  lane: SessionInboxLane
  wakeup?: boolean
  requestID?: string
  authority?: ApiAuthority
  onDispatch?: () => void
  onAccepted?: () => void
}): Promise<{
  accepted: true
  item: SessionInboxEntry
  view: SessionInboxView
  deduplicated: boolean
  position: number
}> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const model = input.model ?? await configuredSessionModel(input, authority)
  assertApiAuthorityCurrent(authority)

  const attachments = input.attachments ?? []
  const body = inboxBody({ ...input, model }, input.lane, input.wakeup)
  const requestID = input.requestID ?? (input.composerDraftKey
    ? (await composerSubmission(input.composerDraftKey, JSON.stringify([input.sessionID, body]))).messageID
    : randomUUID())
  assertApiAuthorityCurrent(authority)

  input.onDispatch?.()
  addPendingInboxSubmission({
    requestID,
    sessionID: input.sessionID,
    lane: input.lane,
    textPreview: previewText(input.text),
    attachmentCount: attachments.filter((attachment) => attachment?.url && attachment?.mime).length,
    createdAt: Date.now(),
  })

  try {
    const result = await apiJson<{
      accepted: true
      item: SessionInboxEntry
      view: SessionInboxView
      deduplicated: boolean
      position: number
    }>(
      directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/inbox`, input.directory, "enqueue session inbox"),
      {
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestID, ...body }),
      },
    )
    acceptMutation(input.sessionID, result)
    input.onAccepted?.()
    return result
  } finally {
    removePendingInboxSubmission(input.sessionID, requestID)
  }
}

async function patchSessionInboxItem(input: {
  sessionID: string
  directory: string
  itemID: string
  body:
    | { kind: "edit"; expectedText: string; text: string }
    | { kind: "move"; toIndex: number; expectedNeighborID: string }
    | { kind: "steer" }
    | { kind: "send_now" }
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const result = await apiJson<{ accepted: true; view: SessionInboxView }>(
    directoryScopedPath(
      `session/${encodeURIComponent(input.sessionID)}/inbox/${encodeURIComponent(input.itemID)}`,
      input.directory,
      `update session inbox item (${input.body.kind})`,
    ),
    {
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input.body),
    },
  )
  acceptMutation(input.sessionID, result)
  return result.view
}

export function editSessionInboxItem(input: {
  sessionID: string
  directory: string
  itemID: string
  expectedText: string
  text: string
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  return patchSessionInboxItem({ ...input, body: { kind: "edit", expectedText: input.expectedText, text: input.text } })
}

export function moveSessionInboxItem(input: {
  sessionID: string
  directory: string
  itemID: string
  toIndex: number
  expectedNeighborID: string
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  return patchSessionInboxItem({
    ...input,
    body: { kind: "move", toIndex: input.toIndex, expectedNeighborID: input.expectedNeighborID },
  })
}

export function promoteSessionInboxItemToSteer(input: {
  sessionID: string
  directory: string
  itemID: string
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  return patchSessionInboxItem({ ...input, body: { kind: "steer" } })
}

export function sendNowSessionInboxItem(input: {
  sessionID: string
  directory: string
  itemID: string
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  return patchSessionInboxItem({ ...input, body: { kind: "send_now" } })
}

export async function removeSessionInboxItem(input: {
  sessionID: string
  directory: string
  itemID: string
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const result = await apiJson<{ accepted: true; view: SessionInboxView }>(
    directoryScopedPath(
      `session/${encodeURIComponent(input.sessionID)}/inbox/${encodeURIComponent(input.itemID)}`,
      input.directory,
      "remove session inbox item",
    ),
    {
      authority,
      method: "DELETE",
    },
  )
  acceptMutation(input.sessionID, result)
  return result.view
}

export async function clearSessionInbox(input: {
  sessionID: string
  directory: string
  authority?: ApiAuthority
}): Promise<{ removedCount: number; view: SessionInboxView }> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const result = await apiJson<{ accepted: true; removedCount: number; view: SessionInboxView }>(
    directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/inbox`, input.directory, "clear session inbox"),
    {
      authority,
      method: "DELETE",
    },
  )
  acceptMutation(input.sessionID, result)
  return { removedCount: result.removedCount, view: result.view }
}

export async function resumeSessionInbox(input: {
  sessionID: string
  directory: string
  authority?: ApiAuthority
}): Promise<{ resumed: boolean; view: SessionInboxView }> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const result = await apiJson<{ accepted: true; resumed: boolean; view: SessionInboxView }>(
    directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/inbox/resume`, input.directory, "resume session inbox"),
    {
      authority,
      method: "POST",
    },
  )
  acceptMutation(input.sessionID, result)
  return { resumed: result.resumed, view: result.view }
}
