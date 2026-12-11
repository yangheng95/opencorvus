import {
  apiJson,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { directoryScopedPath } from "./task-path"
import { getSessionConfig } from "./config"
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

function buildInboxPromptParts(text: string, attachments: readonly any[], metadata?: Record<string, unknown>): any[] {
  const parts: any[] = [
    {
      type: "text",
      text,
      ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
    },
  ]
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
  if (isApiAuthorityCurrent(authority) && isSessionInboxView(view)) {
    applySessionInboxView(view, { force: true })
  }
  return view
}

export async function enqueueSessionInbox(input: {
  sessionID: string
  directory: string
  text: string
  attachments?: readonly any[]
  metadata?: Record<string, unknown>
  model?: { providerID: string; modelID: string }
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
  let model = input.model
  if (!model) {
    const saved = await getSessionConfig({ sessionID: input.sessionID, directory: input.directory, authority })
    const reference = saved.config.model
    const slash = typeof reference === "string" && reference.trim() === reference ? reference.indexOf("/") : -1
    if (slash > 0 && slash < reference!.length - 1) {
      model = { providerID: reference!.slice(0, slash), modelID: reference!.slice(slash + 1) }
    }
  }
  assertApiAuthorityCurrent(authority)

  const attachments = input.attachments ?? []
  const requestID = input.requestID ?? randomUUID()
  const parts = buildInboxPromptParts(input.text, attachments, input.metadata)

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
        body: JSON.stringify({
          requestID,
          lane: input.lane,
          wakeup: input.wakeup ?? true,
          ...(model ? { model } : {}),
          parts,
        }),
      },
    )
    if (isApiAuthorityCurrent(authority) && isSessionInboxView(result?.view)) {
      applySessionInboxView(result.view)
    }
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
    | { kind: "edit"; text: string }
    | { kind: "move"; toIndex: number }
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
  if (isApiAuthorityCurrent(authority) && isSessionInboxView(result?.view)) {
    applySessionInboxView(result.view)
  }
  return result.view
}

export function editSessionInboxItem(input: {
  sessionID: string
  directory: string
  itemID: string
  text: string
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  return patchSessionInboxItem({ ...input, body: { kind: "edit", text: input.text } })
}

export function moveSessionInboxItem(input: {
  sessionID: string
  directory: string
  itemID: string
  toIndex: number
  authority?: ApiAuthority
}): Promise<SessionInboxView> {
  return patchSessionInboxItem({ ...input, body: { kind: "move", toIndex: input.toIndex } })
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
  if (isApiAuthorityCurrent(authority) && isSessionInboxView(result?.view)) {
    applySessionInboxView(result.view)
  }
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
  if (isApiAuthorityCurrent(authority) && isSessionInboxView(result?.view)) {
    applySessionInboxView(result.view)
  }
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
  if (isApiAuthorityCurrent(authority) && isSessionInboxView(result?.view)) {
    applySessionInboxView(result.view)
  }
  return { resumed: result.resumed, view: result.view }
}
