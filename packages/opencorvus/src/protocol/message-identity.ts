import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { persistedExecutionIdentity } from "@/agent/persisted-execution-identity"
import { persistedSessionAgentID } from "@/agent/persisted-session-identity"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { sessionParentID, sessionRole } from "@/engine/task-session-lineage"
import {
  type MissionCallerReceiptParticipantEvidence,
  resolveMissionCallerReceiptParticipant,
} from "@/mission/caller-participant"
import { SessionTable, type SessionKind } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"

// ── Overlay rendering metadata ──
//
// `session.kind` is the authoritative source for "what is this session for".
// The overlay renders a card per kind; this module's job is to stamp the kind
// (and parentSessionID) onto every outgoing message event payload so
// the frontend can route without re-deriving anything.
//
// Routing metadata belongs to the event envelope and message info. It must not
// be copied into Message.Part: parts are a strict persisted protocol model.
// `orderKey` is part of that DTO projection, not overlay routing metadata.

/** Display channel — which card the overlay groups this message under.
 *  "main" is the top-level conversation; the rest mirror SessionKind values
 *  (minus "root", which is the task container, not a card). */
export type OverlayChannel = "main" | Exclude<SessionKind, "root">

export type OverlayResolvedRole = string

type OverlayMessageInfo = {
  id?: string
  role?: string
  author?: string
  agent?: string
  parentID?: string
  orderKey?: string
  extra?: Record<string, unknown>
}

/**
 * Compute overlay metadata for a message event.
 *
 * `session.kind` owns the display channel. `info.author` owns the participant.
 * Provider-facing `info.role` never determines authorship.
 */
export function overlayMeta(
  sessionID: string,
  rootSessionID: string,
  info: OverlayMessageInfo,
): {
  resolvedRole: OverlayResolvedRole
  channel: OverlayChannel
  agentID: string
  sessionAgentID: string
  participantEvidence?: MissionCallerReceiptParticipantEvidence
} {
  // No "assistant" fallback (rule: 一个萝卜一个坑). Every message MUST carry
  // an explicit role. Falling back silently routes role-less messages into
  // the generic assistant card and orphans the actual agent's stream — fix
  // the emitter, don't paper over it here.
  if (typeof info.role !== "string" || info.role.length === 0) {
    throw new Error(
      `overlayMeta: message on session ${sessionID} has no info.role. ` +
        `Every message emitter must set role explicitly (user / assistant). ` +
        `Find the upstream caller that constructed this message and add the role.`,
    )
  }
  const role = info.role
  if (typeof info.author !== "string" || info.author.length === 0) {
    throw new Error(`overlayMeta: message on session ${sessionID} has no info.author`)
  }
  const author = info.author
  const declaredAgentID = typeof info.agent === "string" ? info.agent.trim() : ""
  if (!declaredAgentID) throw new Error(`overlayMeta: message on session ${sessionID} has no info.agent`)

  const kind = sessionRole(sessionID)
  if (!kind) {
    throw new Error(
      `overlayMeta: session ${sessionID} has no kind in the DB. Every session ` +
        `must be created via Session.createNext({kind: ...}); a row missing kind ` +
        `means a code path bypassed createNext or the row was inserted directly.`,
    )
  }
  const parentID = sessionParentID(sessionID)
  const isRoot = (!!rootSessionID && sessionID === rootSessionID) || (!rootSessionID && kind === "root" && !parentID)

  if (isRoot) {
    if (role !== "user") {
      throw new Error(`overlayMeta: root session ${sessionID} requires role=user; got role=${role} author=${author}`)
    }
    // Root user messages are addressed to an agent, so the author and target
    // agent are intentionally independent identities. For example, an
    // operator reply is authored by `user` and addressed to `orchestrator`.
    return {
      resolvedRole: author,
      channel: "main",
      agentID: declaredAgentID,
      sessionAgentID: declaredAgentID,
    }
  }

  if (kind === "root") {
    throw new Error(
      `overlayMeta: child session ${sessionID} has kind="root" (only the ` +
        `task's session_id should be a root). Probably a Session.createNext ` +
        `call passed kind="root" with a parentID.`,
    )
  }
  if (role === "assistant" && author === "user") {
    throw new Error(`overlayMeta: assistant message on session ${sessionID} has non-agent author ${author}`)
  }
  const occurrenceInputMessageID = role === "user" ? String(info.id || "").trim() : String(info.parentID || "").trim()
  if (!occurrenceInputMessageID) throw new Error(`overlayMeta: message on session ${sessionID} has no execution input`)
  const helperParticipant =
    role === "assistant" && author === declaredAgentID && HelperAgentRegistry.isID(declaredAgentID)
  const participantEvidence = resolveMissionCallerReceiptParticipant({
    ownerSessionID: sessionID,
    messageID: String(info.id || ""),
    parentMessageID: typeof info.parentID === "string" ? info.parentID : undefined,
    author,
    agentID: declaredAgentID,
  })
  const externalParticipant = helperParticipant || participantEvidence !== undefined
  const sessionRow = Database.use((db) =>
    db.select({ metadata: SessionTable.metadata }).from(SessionTable).where(eq(SessionTable.id, sessionID)).get(),
  )
  if (!sessionRow) throw new Error(`overlayMeta: session ${sessionID} disappeared while resolving its owner`)
  const sessionAgentID =
    role === "user"
      ? persistedSessionAgentID({
          sessionID,
          sessionKind: kind,
          metadata: sessionRow.metadata,
          inputAgentID: declaredAgentID,
          projectedIdentity: WorkerTurnDescriptor.findForMessageAuthority({
            sessionID,
            inputMessageID: occurrenceInputMessageID,
          })?.payload.identity,
        })
      : persistedExecutionIdentity({ sessionID, inputMessageID: occurrenceInputMessageID }).agentID
  const agentID = externalParticipant ? declaredAgentID : sessionAgentID
  if (declaredAgentID !== agentID) {
    throw new Error(
      `overlayMeta: message on session ${sessionID} agent ${declaredAgentID} does not match persisted agent ${agentID}`,
    )
  }
  if (role === "assistant" && author !== agentID) {
    throw new Error(
      `overlayMeta: assistant message on session ${sessionID} author ${author} does not match persisted agent ${agentID}`,
    )
  }
  return {
    resolvedRole: author,
    channel: kind,
    agentID,
    sessionAgentID,
    ...(participantEvidence ? { participantEvidence } : {}),
  }
}

export function originSourceFromMessageExtra(extra: unknown): string {
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return ""
  const record = extra as { source?: unknown; wake_reason?: unknown }
  const directSource = typeof record.source === "string" ? record.source : ""
  const wakeReason =
    record.wake_reason && typeof record.wake_reason === "object" && !Array.isArray(record.wake_reason)
      ? (record.wake_reason as { source?: unknown })
      : undefined
  const wakeSource = typeof wakeReason?.source === "string" ? wakeReason.source : ""
  return directSource || wakeSource
}
