import { resolveAgentModelRef } from "@/agent/model"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { RIGHT_SIDEBAR_CONVERSATION_SOURCE, rightSidebarConversationExperience } from "@/chat/identity"
import { PanelCreationFact } from "@/engine/panel-creation-fact"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { Session } from "@/session"
import { MessageTable, PartTable } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { Database, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { MissionID } from "./schema"
import {
  MissionCallerMetadata,
  MissionCallerReceiptPartMetadata,
  MissionReceiptMetadata,
  missionCallerFromMetadata,
  missionMetadataRecord,
} from "./caller-participant"
import { missionCallerReceiptOccurrenceIdentity } from "./caller-receipt-identity"

export { MissionCallerMetadata, MissionReceiptMetadata } from "./caller-participant"

const log = Log.create({ service: "mission.caller-receipt" })
const initializedDirectories = new Set<string>()

export const MissionCallerReceiptIdentityConflictError = NamedError.create(
  "MissionCallerReceiptIdentityConflictError",
  z.object({ message: z.string().min(1), missionSessionID: Identifier.schema("session") }),
)

export const MissionHandoffEvent = BusEvent.define(
  "mission.handoff",
  z.object({
    projectID: z.string().min(1),
    directory: z.string().min(1),
    missionID: MissionID,
    missionSessionID: Identifier.schema("session"),
    callerSessionID: Identifier.schema("session"),
    callerExperience: z.enum(["chat", "work"]),
    callerMessageID: Identifier.schema("message"),
    timeCreated: z.number(),
  }),
)
export type MissionHandoffEvent = z.infer<typeof MissionHandoffEvent.properties>

function missionMetadata(session: Session.Info): Record<string, unknown> | undefined {
  return missionMetadataRecord(session.metadata)
}

function missionID(session: Session.Info): string {
  const id = missionMetadata(session)?.id
  if (typeof id !== "string" || id.length === 0) {
    throw new Error(`Mission session ${session.id} is missing metadata.mission.id`)
  }
  return id
}

function renderReceipt(input: {
  missionID: string
  missionSessionID: string
  status: Extract<SessionStatus.Info, { type: "terminal" }>
}): string {
  const reasonText =
    input.status.reason === "completed" ? "completed" : input.status.reason === "error" ? "failed" : "aborted"
  const lines = [`Mission ${input.missionID} ${reasonText}.`, `Mission session: ${input.missionSessionID}`]
  if (input.status.error) lines.push(`Error: ${input.status.error}`)
  return lines.join("\n")
}

function conflict(missionSessionID: string, message: string): never {
  throw new MissionCallerReceiptIdentityConflictError({ missionSessionID, message })
}

function readCaller(
  db: Database.TxOrDb,
  session: Session.Info,
  sessionID: string,
  messageID: string,
): MissionCallerMetadata {
  const owner = Session.readLiveInTransaction(db, { sessionID })
  const experience = rightSidebarConversationExperience(owner)
  const parent = db
    .select({ sessionID: MessageTable.session_id, data: MessageTable.data })
    .from(MessageTable)
    .where(eq(MessageTable.id, messageID))
    .get()
  const creation = session.metadata?.panelCreation
  if (
    !experience ||
    owner.projectID !== session.projectID ||
    owner.directory !== session.directory ||
    parent?.sessionID !== sessionID ||
    parent.data.role !== "user" ||
    (creation !== undefined && PanelCreationFact.parse(creation).caller_user_message_id !== messageID)
  ) {
    conflict(session.id, `Mission ${session.id} requires its original caller conversation and user message.`)
  }
  return MissionCallerMetadata.parse({
    session_id: sessionID,
    message_id: messageID,
    surface: "right-sidebar",
    experience,
  })
}

export async function attachMissionCaller(input: {
  missionSessionID: string
  callerSession: Session.Info
  callerMessageID: string
}): Promise<Session.Info> {
  return Database.immediateTransaction((db) => {
    const session = Session.readLiveInTransaction(db, {
      sessionID: input.missionSessionID,
      projectID: Instance.project.id,
    })
    const mission = missionMetadata(session)
    if (session.kind !== "mission" || !mission) throw new Error(`Invalid Mission session: ${session.id}`)
    const caller = readCaller(db, session, input.callerSession.id, input.callerMessageID)
    const existing = missionCaller(session)
    if (isDeepStrictEqual(existing, caller)) return session
    if (existing || mission.receipt !== undefined) {
      conflict(session.id, `Mission ${session.id} is already bound to a different caller.`)
    }
    return Session.mergeMetadataInTransaction(db, {
      sessionID: session.id,
      patch: { mission: { ...mission, caller } },
    })
  })
}

function missionCaller(session: Session.Info): MissionCallerMetadata | undefined {
  return missionCallerFromMetadata(session.metadata)
}

function missionReceipt(session: Session.Info): MissionReceiptMetadata | undefined {
  const raw = missionMetadata(session)?.receipt
  if (raw === undefined) return undefined
  return MissionReceiptMetadata.parse(raw)
}

/**
 * Publish the observable surface transition only after the Mission wake message
 * has been persisted. The Mission remains a separate Session; this event only
 * connects its already-durable caller lineage to the current user interface.
 */
export async function publishMissionHandoff(session: Session.Info): Promise<MissionHandoffEvent> {
  if (session.kind !== "mission") {
    throw new Error(`Mission handoff requires a mission session: ${session.id}`)
  }
  const caller = missionCaller(session)
  if (!caller) throw new Error(`Mission session ${session.id} is missing caller metadata`)
  const event = MissionHandoffEvent.properties.parse({
    projectID: session.projectID,
    directory: session.directory,
    missionID: missionID(session),
    missionSessionID: session.id,
    callerSessionID: caller.session_id,
    callerExperience: caller.experience,
    callerMessageID: caller.message_id,
    timeCreated: Date.now(),
  })
  await Bus.publish(MissionHandoffEvent, event)
  return event
}

export async function recordMissionCallerReceipt(input: {
  sessionID: string
  status: Extract<SessionStatus.Info, { type: "terminal" }>
}): Promise<MissionReceiptMetadata | undefined> {
  const { sessionID, status } = input
  const missionSession = await Session.get(sessionID)
  if (missionSession.kind !== "mission") return
  const caller = missionCaller(missionSession)
  if (!caller) return
  const { messageID, partID } = missionCallerReceiptOccurrenceIdentity(sessionID)
  const id = missionID(missionSession)
  const text = renderReceipt({ missionID: id, missionSessionID: sessionID, status })
  const metadata = MissionCallerReceiptPartMetadata.parse({
    source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
    mission_id: id,
    mission_session_id: sessionID,
    terminal_reason: status.reason,
  })

  // Use the same snapshot for the pointer and its exact message. Another
  // process may have delivered it while this one was resolving the model.
  function inspect(db: Database.TxOrDb) {
    const session = Session.readLiveInTransaction(db, { sessionID, projectID: missionSession.projectID })
    const mission = missionMetadata(session)
    const current = missionCaller(session)
    if (
      !mission ||
      !current ||
      !isDeepStrictEqual(current, caller) ||
      !isDeepStrictEqual(current, readCaller(db, session, current.session_id, current.message_id))
    ) {
      conflict(sessionID, `Mission ${sessionID} caller changed during delivery.`)
    }
    const receipt = missionReceipt(session)
    const message = db
      .select({ sessionID: MessageTable.session_id })
      .from(MessageTable)
      .where(eq(MessageTable.id, messageID))
      .get()
    if (!receipt) {
      if (message || db.select({ id: PartTable.id }).from(PartTable).where(eq(PartTable.id, partID)).get()) {
        conflict(sessionID, `Mission caller receipt occurrence for ${sessionID} is already occupied.`)
      }
      return { mission, receipt }
    }
    const persisted =
      message?.sessionID === current.session_id
        ? MessageStore.getInTransaction(db, { sessionID: current.session_id, messageID })
        : undefined
    const part = persisted?.parts[0]
    const exact =
      receipt.message_id === messageID &&
      receipt.part_id === partID &&
      receipt.terminal_reason === status.reason &&
      persisted?.info.role === "assistant" &&
      persisted.info.author === "mission" &&
      persisted.info.agent === "mission" &&
      persisted.info.parentID === current.message_id &&
      persisted.info.time.created === receipt.sent_at &&
      persisted.info.time.completed === receipt.sent_at &&
      persisted.parts.length === 1 &&
      part?.id === partID &&
      part.type === "text" &&
      part.text === text &&
      part.source === "system" &&
      part.time?.start === receipt.sent_at &&
      part.time.end === receipt.sent_at &&
      isDeepStrictEqual(part.metadata, metadata)
    if (!exact)
      conflict(sessionID, `Mission caller receipt for ${sessionID} does not match its exact persisted occurrence.`)
    return { mission, receipt }
  }

  const existing = Database.transaction(inspect).receipt
  if (existing) return existing
  const callerSession = await Session.assertLineageInProject({
    sessionID: caller.session_id,
    projectID: missionSession.projectID,
  })
  const mission = await PrimaryAssistantRegistry.get("mission")
  const model = await resolveAgentModelRef(mission.name, { sessionID })
  const result = Database.immediateTransaction((db) => {
    const latest = inspect(db)
    if (latest.receipt) return { receipt: latest.receipt }
    const now = Session.nextMessageCreatedInTransaction(db, callerSession.id, Date.now())
    const message: Message.Assistant = {
      id: messageID,
      sessionID: callerSession.id,
      role: "assistant",
      author: "mission",
      time: { created: now, completed: now },
      parentID: caller.message_id,
      modelID: model.modelID,
      providerID: model.providerID,
      agent: mission.name,
      path: { cwd: callerSession.directory, root: Instance.worktree },
      cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const part: Message.TextPart = {
      id: partID,
      messageID,
      sessionID: callerSession.id,
      type: "text",
      text,
      source: "system",
      time: { start: now, end: now },
      metadata,
    }
    const receipt = MissionReceiptMetadata.parse({
      message_id: messageID,
      part_id: partID,
      terminal_reason: status.reason,
      sent_at: now,
    })
    const persisted = Session.persistMessageWithCommitInTransaction(
      {
        info: message,
        parts: [part],
        metadataPatches: [{ sessionID, patch: { mission: { ...latest.mission, receipt } } }],
        touchSessionID: callerSession.id,
      },
      () => undefined,
    )
    return { receipt, persisted }
  })
  await result.persisted?.complete()
  return result.receipt
}

export function ensureMissionCallerReceiptBridge() {
  const directory = Instance.directory
  if (initializedDirectories.has(directory)) return
  initializedDirectories.add(directory)
  Bus.subscribe(SessionStatus.Event.Status, async (event) => {
    const status = event.properties.status
    if (status.type !== "terminal") return
    await recordMissionCallerReceipt({
      sessionID: event.properties.sessionID,
      status,
    })
  })
  Bus.subscribe(Bus.InstanceDisposed, (event) => {
    initializedDirectories.delete(event.properties.directory)
  })
  log.info("installed mission caller receipt bridge", { directory })
}
