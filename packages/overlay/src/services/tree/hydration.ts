import type { VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { isRecord } from "./event-identity"
import { type ConversationView, type HydrateMessageMeta, type PreparedConversationView, type MessageInfo } from "./contracts"
import { compareTimelineOrderKeys, requireTimelineOrderKeyDomain } from "../../utils/timeline-order"
import {
  transcriptMessageHasDisplay,
  requireMessageOrigin,
  requireCanonicalMessageAgentID,
  deriveSessionStage,
  displayRoleForResolvedRole,
} from "./identity"
import { actualMessageQualificationFacts, assistantMessageSettlement, replaceActualPartFacts } from "./message-facts"
import { messageContextKind } from "../../utils/message-origin"

function hydrateMessageMetaOrder(left: HydrateMessageMeta, right: HydrateMessageMeta): number {
  return compareTimelineOrderKeys(left.orderKey, right.orderKey, "hydrate message")
}

function parseHydrateMessageMeta(value: unknown): HydrateMessageMeta {
  const raw = isRecord(value) ? value : undefined
  const messageID = String(raw?.messageID || "")
  const inputMessageID = String(raw?.inputMessageID || "")
  const sessionID = String(raw?.sessionID || "")
  const sessionAgentID = String(raw?.sessionAgentID || "").trim()
  const agentID = String(raw?.agentID || "").trim()
  const stage = String(raw?.stage || "")
  const time = Number(raw?.time || 0)
  if (!messageID || !inputMessageID || !sessionID || !sessionAgentID || !agentID) {
    throw new Error(
      "hydrateConversationView: view.messages entry missing messageID/inputMessageID/sessionID/sessionAgentID/agentID",
    )
  }
  if (!stage) throw new Error(`hydrateConversationView: view message ${messageID} missing stage`)
  if (stage === "filtered") {
    throw new Error(`hydrateConversationView: view message ${messageID} uses the retired hidden stage`)
  }
  if (!(time > 0)) throw new Error(`hydrateConversationView: view message ${messageID} missing positive time`)
  return {
    messageID,
    inputMessageID,
    sessionID,
    sessionAgentID,
    agentID,
    stage,
    parentSessionID: String(raw?.parentSessionID || ""),
    orderKey: requireTimelineOrderKeyDomain(raw?.orderKey, `hydrateConversationView message ${messageID}`, "message"),
    time,
  }
}

export function prepareConversationView(
  view: Partial<Pick<ConversationView, "messages" | "sessions">>,
  transcript: readonly VisibleMessageWithParts[],
): PreparedConversationView {
  const all: readonly VisibleMessageWithParts[] = Array.isArray(transcript) ? transcript : []
  const transcriptByMessageID: PreparedConversationView["transcriptByMessageID"] = new Map()
  const displayTranscriptMessageIDs = new Set<string>()
  for (const message of all) {
    const info = message?.info
    if (!info || typeof info !== "object") {
      throw new Error("hydrateConversationView: transcript message missing info")
    }
    const messageID = String(info.id || "")
    if (!messageID) throw new Error("hydrateConversationView: transcript message missing id")
    if (transcriptByMessageID.has(messageID)) {
      throw new Error(`hydrateConversationView: duplicate transcript message ${messageID}`)
    }
    transcriptByMessageID.set(messageID, message)
    if (transcriptMessageHasDisplay(message)) displayTranscriptMessageIDs.add(messageID)
  }
  const viewMessages = Array.isArray(view?.messages) ? view.messages : []
  if (displayTranscriptMessageIDs.size > 0 && viewMessages.length === 0) {
    throw new Error("hydrateConversationView: view.messages metadata required for display transcript messages")
  }
  const ordered = viewMessages.map(parseHydrateMessageMeta).sort(hydrateMessageMetaOrder)
  const viewMessageIDs = new Set<string>()
  for (const meta of ordered) {
    if (viewMessageIDs.has(meta.messageID)) {
      throw new Error(`hydrateConversationView: duplicate view message ${meta.messageID}`)
    }
    viewMessageIDs.add(meta.messageID)
  }
  const sessionAgentIDs = new Map<string, string>()
  const expectedMessageIDs = new Set<string>()
  for (const rawSession of Array.isArray(view?.sessions) ? view.sessions : []) {
    const sessionID = String(rawSession?.sessionID || "")
    const agentID = String(rawSession?.agentID || "").trim()
    if (!sessionID || !agentID) {
      throw new Error("hydrateConversationView: view.sessions entry missing sessionID/agentID")
    }
    const existing = sessionAgentIDs.get(sessionID)
    if (existing && existing !== agentID) {
      throw new Error(`hydrateConversationView: view session ${sessionID} agentID drift: ${existing} -> ${agentID}`)
    }
    sessionAgentIDs.set(sessionID, agentID)
    if (!Array.isArray(rawSession.messageIDs))
      throw new Error(`hydrateConversationView: view session ${sessionID} missing messageIDs`)
    for (const messageID of rawSession.messageIDs) {
      if (typeof messageID !== "string" || !messageID)
        throw new Error(`hydrateConversationView: view session ${sessionID} invalid messageID`)
      const payload = transcriptByMessageID.get(messageID)
      if (!payload || payload.info?.sessionID !== sessionID)
        throw new Error(`hydrateConversationView: expected message ${messageID} missing matching transcript payload`)
      if (expectedMessageIDs.has(messageID))
        throw new Error(`hydrateConversationView: expected message ${messageID} duplicate membership`)
      expectedMessageIDs.add(messageID)
    }
  }
  const metadataOnlyMessages: MessageInfo[] = []
  const partOwners = new Map<string, string>()
  for (const [id, payload] of transcriptByMessageID) {
    if (!expectedMessageIDs.has(id))
      throw new Error(`hydrateConversationView: transcript message ${id} missing session membership`)
    if (viewMessageIDs.has(id)) continue
    const info = payload.info
    const origin = requireMessageOrigin(info, id)
    const agentID = requireCanonicalMessageAgentID(info.agentID, origin, id)
    const sessionID = String(info.sessionID || "")
    const sessionAgentID = String(info.sessionAgentID || "").trim()
    if (!sessionAgentID || sessionAgentID !== sessionAgentIDs.get(sessionID))
      throw new Error(`hydrateConversationView: message ${id} missing canonical session actor`)
    if (typeof info.role !== "string" || !info.role || typeof info.resolvedRole !== "string" || !info.resolvedRole)
      throw new Error(`hydrateConversationView: message ${id} missing canonical role`)
    const time = Number(info.time?.created)
    if (!Number.isFinite(time) || time <= 0)
      throw new Error(`hydrateConversationView: message ${id} missing positive created time`)
    if (!Array.isArray(payload.parts))
      throw new Error(`hydrateConversationView: message ${id} missing actual Parts bundle`)
    for (const part of payload.parts) {
      const partID = String(part?.id || "")
      if (!partID || part.messageID !== id || part.sessionID !== sessionID)
        throw new Error(`hydrateConversationView: message ${id} invalid actual Part ownership`)
      requireTimelineOrderKeyDomain(part.orderKey, `persisted message part ${partID}`, "part")
      const partOwnerKey = `${sessionID}\u0000${partID}`
      if (partOwners.has(partOwnerKey))
        throw new Error(`hydrateConversationView: duplicate part ${partID} in session ${sessionID}`)
      partOwners.set(partOwnerKey, id)
    }
    const qualification = actualMessageQualificationFacts(info)
    const metadata: MessageInfo = {
      ...qualification,
      id,
      sessionID,
      sessionAgentID,
      agentID,
      role: info.role,
      orderKey: requireTimelineOrderKeyDomain(info.orderKey, `hydrateConversationView message ${id}`, "message"),
      time,
      stage: deriveSessionStage(origin),
      author: origin.author,
      channel: origin.channel,
      source: origin.source,
      resolvedRole: displayRoleForResolvedRole(info.resolvedRole),
      agent: typeof info.agent === "string" ? info.agent : "",
      parentSessionID: String(info.parentSessionID || ""),
      parentMessageID: String(info.parentID || ""),
      serverTimeConfirmed: true,
      contextKind: messageContextKind(origin, info.extra),
      metadataOnly: true,
      settlement: assistantMessageSettlement(info),
    }
    replaceActualPartFacts(metadata, payload.parts)
    metadataOnlyMessages.push(metadata)
  }
  for (const meta of ordered) {
    const sessionAgentID = sessionAgentIDs.get(meta.sessionID)
    if (!sessionAgentID) {
      throw new Error(`hydrateConversationView: view message ${meta.messageID} missing session identity`)
    }
    const message = transcriptByMessageID.get(meta.messageID)
    const info = message?.info
    if (!info || typeof info !== "object") {
      throw new Error(`hydrateConversationView: view message ${meta.messageID} missing transcript payload`)
    }
    const origin = requireMessageOrigin(info, meta.messageID)
    requireCanonicalMessageAgentID(meta.agentID, origin, meta.messageID)
    const transcriptAgentID = String(info.agentID || "").trim()
    if (transcriptAgentID !== meta.agentID) {
      throw new Error(`hydrateConversationView: message ${meta.messageID} agentID drift between transcript and view`)
    }
    const transcriptSessionAgentID = String(info.sessionAgentID || "").trim()
    if (transcriptSessionAgentID !== meta.sessionAgentID) {
      throw new Error(
        `hydrateConversationView: message ${meta.messageID} sessionAgentID drift between transcript and view`,
      )
    }
    const transcriptStage = deriveSessionStage(origin)
    if (transcriptStage !== meta.stage) {
      throw new Error(`hydrateConversationView: message ${meta.messageID} stage drift between transcript and view`)
    }
  }
  const viewDisplayMessageIDs = new Set(ordered.map((message) => message.messageID))
  for (const messageID of displayTranscriptMessageIDs) {
    if (!viewDisplayMessageIDs.has(messageID)) {
      throw new Error(`hydrateConversationView: display transcript message ${messageID} missing from view.messages`)
    }
  }
  for (const meta of ordered) {
    const message = transcriptByMessageID.get(meta.messageID)
    const info = message?.info
    const messageID = String(info?.id || "")
    const sessionID = String(info?.sessionID || "")
    if (!messageID || !sessionID) {
      throw new Error("hydrateConversationView: transcript message missing id/sessionID")
    }
    if (messageID !== meta.messageID || sessionID !== meta.sessionID) {
      throw new Error(`hydrateConversationView: view metadata drift for message ${meta.messageID}`)
    }
    const rawRole = info?.role
    if (typeof rawRole !== "string" || rawRole.length === 0) {
      throw new Error(`hydrateConversationView: message ${messageID} missing info.role`)
    }
    const origin = requireMessageOrigin(info, messageID)
    requireCanonicalMessageAgentID(meta.agentID, origin, messageID)
    const rawResolvedRole = info?.resolvedRole
    if (typeof rawResolvedRole !== "string" || rawResolvedRole.length === 0) {
      throw new Error(`hydrateConversationView: message ${messageID} missing resolvedRole`)
    }
    const transcriptTimeCreated = Number(info?.time?.created || 0)
    if (transcriptTimeCreated > 0 && transcriptTimeCreated !== meta.time) {
      throw new Error(`hydrateConversationView: message ${messageID} time drift between transcript and view`)
    }
    const transcriptOrderKey = requireTimelineOrderKeyDomain(
      info.orderKey,
      `transcript message ${messageID}`,
      "message",
    )
    if (transcriptOrderKey && transcriptOrderKey !== meta.orderKey) {
      throw new Error(`hydrateConversationView: message ${messageID} orderKey drift between transcript and view`)
    }
    if (!Array.isArray(message.parts))
      throw new Error(`hydrateConversationView: message ${messageID} missing actual Parts bundle`)
    replaceActualPartFacts({ id: messageID, sessionID }, message.parts)
    for (const part of message.parts) {
      const partID = String(part?.id || "")
      if (!partID) {
        throw new Error(`hydrateConversationView: message ${messageID} contains part without id`)
      }
      const partMessageID = String(part?.messageID || "")
      const partSessionID = String(part?.sessionID || "")
      if (!partMessageID || !partSessionID) {
        throw new Error(`hydrateConversationView: part ${partID} missing messageID/sessionID`)
      }
      if (partMessageID !== messageID || partSessionID !== sessionID) {
        throw new Error(`hydrateConversationView: part ${partID} metadata drift for message ${messageID}`)
      }
      const partOwnerKey = `${sessionID}\u0000${partID}`
      if (partOwners.has(partOwnerKey)) {
        throw new Error(`hydrateConversationView: duplicate part ${partID} in session ${sessionID}`)
      }
      partOwners.set(partOwnerKey, messageID)
      requireTimelineOrderKeyDomain(part.orderKey, `persisted message part ${partID}`, "part")
    }
  }
  return { transcriptByMessageID, ordered, metadataOnlyMessages }
}
