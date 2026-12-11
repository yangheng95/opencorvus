import { Bus } from "@/bus"
import { PermissionAuthority } from "@/permission/authority"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { ProtocolStore } from "@/protocol/store"
import { Question } from "@/question"
import { Message, Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { isStandaloneInteractionSession, sessionRole, taskIDForSession } from "@/engine/task-session-lineage"
import { originSourceFromMessageExtra, overlayMeta } from "./message-identity"
import { Database, eq } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import {
  compareTimelineOrderKeys,
  timelineInteractionResponseOrderKey,
  timelineMessageOrderKey,
  timelineOrderKey,
} from "@/timeline/order"
import { persistedSessionAgentID } from "@/agent/persisted-session-identity"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { Instance } from "@/project/instance"
import { currentProjectDirectory } from "@/project/instance-context"
import { isDeepStrictEqual } from "node:util"

type SessionBusEvent = {
  occurrenceID?: string
  type: string
  properties: Record<string, unknown>
}

type SessionMirrorEvent = {
  type: string
  summary?: string
  payload?: Record<string, unknown>
}

function permissionRequestOrderKey(request: Pick<PermissionAuthority.Request, "id" | "timeCreated">): string {
  return timelineOrderKey({ domain: "interaction", time: request.timeCreated, id: request.id })
}

export function standalonePendingPermission(request: PermissionAuthority.Request, projectID: string) {
  if (request.projectID !== projectID) return
  const facts = Database.use((db) => readPermissionRequestFacts(db, request.id))
  if (!facts || !isDeepStrictEqual(facts.request, request))
    throw new Error(`Permission ${request.id} Asked differs from its immutable request authority`)
  if (facts.authority) return
  const owner = taskIDForSession(request.sessionID)
  if (owner !== request.taskID)
    throw new Error("Permission " + request.id + " Task ownership differs from durable Session lineage")
  if (!isStandaloneInteractionSession(request.sessionID, projectID)) return
  return { ...request, orderKey: permissionRequestOrderKey(request) }
}

function standalonePendingQuestion(request: Question.Request, projectID: string) {
  if (!isStandaloneInteractionSession(request.sessionID, projectID)) return
  return { ...request, orderKey: questionRequestOrderKey(request) }
}

export function pendingPermissionSessionEvent(request: PermissionAuthority.Request): SessionMirrorEvent {
  const mapped = mapSessionBusEvent(
    {
      type: PermissionAuthority.Event.Asked.type,
      properties: request,
    },
    { sessionID: request.sessionID },
  )
  if (!mapped?.summary || !mapped.payload) {
    throw new Error(`session-mirror: failed to project pending permission ${request.id}`)
  }
  return mapped
}

function sessionBusEventSessionID(event: SessionBusEvent): string | undefined {
  const props = event.properties
  if (typeof props.sessionID === "string" && props.sessionID.length > 0) return props.sessionID
  const info = props.info
  if (typeof info === "object" && info !== null && typeof (info as Record<string, unknown>).sessionID === "string") {
    return (info as Record<string, unknown>).sessionID as string
  }
  const part = props.part
  if (typeof part === "object" && part !== null && typeof (part as Record<string, unknown>).sessionID === "string") {
    return (part as Record<string, unknown>).sessionID as string
  }
  return undefined
}

function sessionEventMeta(sessionID: string): { channel: string; resolvedRole: string; agentID: string } {
  const row = Database.use((db) =>
    db
      .select({ kind: SessionTable.kind, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get(),
  )
  const kind = row?.kind
  if (!kind) throw new Error(`session-mirror: session ${sessionID} has no kind for overlay enrichment`)
  if (kind === "root") return { channel: "main", resolvedRole: "user", agentID: "user" }
  const agentID = persistedSessionAgentID({
    sessionID,
    sessionKind: kind,
    metadata: row.metadata,
    projectedIdentity: WorkerTurnDescriptor.latestForSession(sessionID)?.payload.identity,
  })
  return { channel: kind, resolvedRole: agentID, agentID }
}

function sessionOrderKey(sessionID: string): string {
  const row = Database.use((db) =>
    db
      .select({ timeCreated: SessionTable.time_created })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get(),
  )
  if (!row) throw new Error(`session-mirror: session ${sessionID} missing persisted row for overlay enrichment`)
  return timelineOrderKey({
    domain: "session",
    time: row.timeCreated,
    id: sessionID,
  })
}

function questionRequestID(props: Record<string, unknown>): string {
  const id = typeof props.id === "string" ? props.id : typeof props.requestID === "string" ? props.requestID : ""
  if (!id) throw new Error("session-mirror: question event missing id/requestID for overlay enrichment")
  return id
}

function questionRequestOrderKey(props: Record<string, unknown>): string {
  const requestID = questionRequestID(props)
  return timelineOrderKey({
    domain: "interaction",
    time: Number(props.timeCreated),
    id: requestID,
  })
}

function questionResponseOrderKey(props: Record<string, unknown>): string {
  return timelineInteractionResponseOrderKey({
    id: questionRequestID(props),
    timeResolved: props.timeResolved,
  })
}

function questionResponsePayload(
  sessionID: string,
  props: Record<string, unknown>,
  request: Question.Request | undefined,
) {
  const original = Question.Request.parse(request)
  if (original.sessionID !== sessionID || original.id !== props.requestID)
    throw new Error(`Question ${String(props.requestID)} terminal differs from its original Request`)
  return stampSessionEventPayload(
    sessionID,
    {
      ...props,
      request: { ...original, orderKey: questionRequestOrderKey(original) },
    },
    questionResponseOrderKey(props),
  )
}

/** One canonical fact read partitions physical pending owners and resolved history. */
export function standaloneQuestionSnapshot(
  projectID: string,
  sessionIDs: ReadonlySet<string>,
  pending: readonly Question.Request[],
) {
  const admitted = new Set([...sessionIDs].filter((sessionID) => isStandaloneInteractionSession(sessionID, projectID)))
  const history = Question.publicationHistory({ projectID, sessionIDs: [...admitted] })
  const byID = new Map(history.map((facts) => [facts.request.id, facts]))
  const pendingQuestions = pending.flatMap((request) => {
    if (!admitted.has(request.sessionID)) return []
    const facts = byID.get(request.id)
    if (!facts || !isDeepStrictEqual(facts.request, request))
      throw new Error(`Question ${request.id} pending snapshot differs from its original Request`)
    if (facts.terminal) return []
    return [standalonePendingQuestion(request, projectID)!]
  })
  const resolvedQuestions = history
    .flatMap((facts) => {
      const terminal = facts.terminal
      if (!terminal) return []
      const mapped = mapSessionBusEvent(
        { type: terminal.type, occurrenceID: terminal.occurrenceID, properties: terminal.properties },
        { sessionID: facts.request.sessionID, questionRequest: facts.request },
      )
      if (!mapped?.payload || typeof mapped.payload.orderKey !== "string")
        throw new Error(`Question ${facts.request.id} terminal projection is incomplete`)
      return [
        {
          event_id: terminal.occurrenceID,
          session_id: facts.request.sessionID,
          type: terminal.type,
          orderKey: mapped.payload.orderKey,
          emittedAt: terminal.properties.timeResolved,
          timestamp: terminal.properties.timeResolved,
          summary: mapped.summary ?? terminal.type,
          payload: mapped.payload,
        },
      ]
    })
    .sort((left, right) => compareTimelineOrderKeys(left.orderKey, right.orderKey))
  return { pendingQuestions, resolvedQuestions }
}

function stampPayloadWithMeta(
  props: Record<string, unknown>,
  meta: { channel: string; resolvedRole: string; agentID?: string; orderKey?: string },
): Record<string, unknown> {
  const payload = { ...props }
  const info = payload.info
  if (info && typeof info === "object") {
    const stampedInfo: Record<string, unknown> = {
      ...(info as Record<string, unknown>),
      channel: meta.channel,
      resolvedRole: meta.resolvedRole,
      ...(meta.agentID ? { agentID: meta.agentID } : {}),
    }
    if (typeof stampedInfo.orderKey !== "string" || stampedInfo.orderKey.length === 0) {
      throw new Error(`session-mirror: message ${String(stampedInfo.id || "<unknown>")} missing info.orderKey`)
    }
    payload.info = {
      ...stampedInfo,
      orderKey: stampedInfo.orderKey,
    }
  }
  if ("orderKey" in meta) {
    payload.orderKey = meta.orderKey
  }
  payload.channel = meta.channel
  payload.resolvedRole = meta.resolvedRole
  if (meta.agentID) payload.agentID = meta.agentID
  return payload
}

function stampSessionEventPayload(
  sessionID: string,
  props: Record<string, unknown>,
  orderKey = sessionOrderKey(sessionID),
): Record<string, unknown> {
  return stampPayloadWithMeta(props, { ...sessionEventMeta(sessionID), orderKey })
}

export function enrichStandaloneSessionTranscript(messages: Message.WithParts[]): Message.WithParts[] {
  return messages.map((message) => {
    const meta = overlayMeta(message.info.sessionID, "", message.info)
    const source = originSourceFromMessageExtra((message.info as { extra?: unknown }).extra)
    return {
      ...message,
      info: {
        ...message.info,
        channel: meta.channel,
        resolvedRole: meta.resolvedRole,
        agentID: meta.agentID,
        sessionAgentID: meta.sessionAgentID,
        ...(meta.participantEvidence ? { participantEvidence: meta.participantEvidence } : {}),
        originSource: source,
        orderKey: timelineMessageOrderKey(message),
      } as unknown as Message.Info,
      parts: message.parts,
    }
  })
}

function mapSessionBusEvent(
  event: SessionBusEvent,
  input: { sessionID: string; questionRequest?: Question.Request },
): SessionMirrorEvent | undefined {
  const props = event.properties
  const sessionID = sessionBusEventSessionID(event)
  if (!sessionID) return
  if (sessionID !== input.sessionID) return

  if (event.type === Session.Event.Diff.type) {
    const payload = stampSessionEventPayload(sessionID, props)
    return {
      type: "session.diff",
      summary: "Session diff updated",
      payload,
    }
  }
  if (event.type === Session.Event.ConfigChanged.type) {
    const payload = stampSessionEventPayload(sessionID, props)
    return {
      type: "config.changed",
      summary: "Session config changed",
      payload,
    }
  }
  if (event.type === SessionInbox.Event.Updated.type) {
    const payload = stampSessionEventPayload(sessionID, props)
    return {
      type: "session.inbox.updated",
      summary: "Session inbox updated",
      payload,
    }
  }
  if (event.type === PermissionAuthority.Event.Asked.type) {
    const request = PermissionAuthority.Request.parse(props)
    const payload = stampSessionEventPayload(sessionID, props, permissionRequestOrderKey(request))
    return {
      type: "permission.asked",
      summary: `Permission requested: ${String(props.toolName ?? "")}`.trim(),
      payload,
    }
  }
  if (event.type === PermissionAuthority.Event.Replied.type) {
    const input = PermissionAuthority.Event.Replied.properties.parse(props)
    const facts = Database.use((db) => readPermissionRequestFacts(db, input.requestID))
    if (!facts?.authority || facts.request.sessionID !== sessionID || facts.decision !== input.decision)
      throw new Error(`Permission ${input.requestID} reply differs from its immutable decision authority`)
    const payload = stampSessionEventPayload(
      sessionID,
      props,
      timelineInteractionResponseOrderKey({
        id: input.requestID,
        timeResolved: facts.authority.time_created,
      }),
    )
    return {
      type: "permission.replied",
      summary: `Permission decision: ${String(props.decision ?? "")}`.trim(),
      payload,
    }
  }
  if (event.type === PermissionAuthority.Event.Terminated.type) {
    return {
      type: "permission.terminated",
      summary: "Permission " + String(props.status),
      payload: stampSessionEventPayload(sessionID, props),
    }
  }
  if (event.type === Question.Event.Asked.type) {
    const payload = stampSessionEventPayload(sessionID, props, questionRequestOrderKey(props))
    return {
      type: "question.asked",
      summary: "Question requested",
      payload,
    }
  }
  if (event.type === Question.Event.Replied.type) {
    const payload = questionResponsePayload(sessionID, props, input.questionRequest)
    return {
      type: "question.replied",
      summary: "Question answered",
      payload,
    }
  }
  if (event.type === Question.Event.Rejected.type) {
    const payload = questionResponsePayload(sessionID, props, input.questionRequest)
    return {
      type: "question.rejected",
      summary: "Question rejected",
      payload,
    }
  }
  if (event.type === Question.Event.Expired.type) {
    const payload = questionResponsePayload(sessionID, props, input.questionRequest)
    return {
      type: "question.expired",
      summary: "Question deadline expired",
      payload,
    }
  }
  if (event.type === Question.Event.Abandoned.type) {
    const payload = questionResponsePayload(sessionID, props, input.questionRequest)
    return {
      type: "question.abandoned",
      summary: "Question abandoned by infrastructure",
      payload,
    }
  }
  return
}

function shouldMirrorSessionScopedStream(sessionID: string): boolean {
  const role = sessionRole(sessionID)
  if (role === "mission") return true
  return role === "assistant"
}

export async function mirrorSessionBusEvent(event: SessionBusEvent, sessionID: string): Promise<void> {
  if (sessionBusEventSessionID(event) !== sessionID) return
  const question =
    event.type === Question.Event.Asked.type ||
    event.type === Question.Event.Replied.type ||
    event.type === Question.Event.Rejected.type ||
    event.type === Question.Event.Expired.type ||
    event.type === Question.Event.Abandoned.type
  let questionRequest: Question.Request | undefined
  if (question) {
    if (!isStandaloneInteractionSession(sessionID, Instance.project.id)) return
    const asked = event.type === Question.Event.Asked.type
    const requestID = asked ? Question.Request.parse(event.properties).id : String(event.properties.requestID)
    const publicationOwner = {
      projectID: Instance.project.id,
      sessionID,
      requestID,
      ...(asked ? { askedOccurrenceID: event.occurrenceID } : { terminalOccurrenceID: event.occurrenceID }),
    }
    // Prepare the physical reader before the final synchronous fact read.
    // Terminals can be delivered while Question state itself is disposing.
    const readPending = asked ? await Question.pendingSnapshotReader() : undefined
    const facts = Question.publicationFacts(publicationOwner)
    questionRequest = facts.request
    if (facts.terminal) {
      event = {
        type: facts.terminal.type,
        properties: facts.terminal.properties,
        occurrenceID: facts.terminal.occurrenceID,
      }
    } else {
      // Session pending projections use the same physical reply owner as the
      // canonical snapshot. A historical Asked is not a local continuation.
      const current = readPending?.().find((request) => request.id === requestID)
      if (!current) return
      if (current.sessionID !== sessionID || !isDeepStrictEqual(current, facts.request)) {
        throw new Error(`Question ${requestID} pending projection differs from its original Request`)
      }
      event = { type: Question.Event.Asked.type, properties: current, occurrenceID: facts.askedOccurrenceID }
    }
  }
  if (event.type === PermissionAuthority.Event.Asked.type) {
    if (!standalonePendingPermission(PermissionAuthority.Request.parse(event.properties), Instance.project.id)) return
  } else if (
    event.type === PermissionAuthority.Event.Replied.type ||
    event.type === PermissionAuthority.Event.Terminated.type
  ) {
    if (!isStandaloneInteractionSession(sessionID, Instance.project.id)) return
    if (event.type === PermissionAuthority.Event.Terminated.type && event.properties.projectID !== Instance.project.id)
      return
  }
  const mapped = mapSessionBusEvent(event, { sessionID, questionRequest })
  if (!mapped) return
  const orderKey = mapped.payload?.orderKey
  if (typeof orderKey !== "string" || orderKey.length === 0) {
    throw new Error(`session-mirror: ${mapped.type} missing envelope orderKey`)
  }
  if (sessionRole(sessionID) === "root" && mapped.type === "config.changed") {
    const taskID = taskIDForSession(sessionID)
    if (!taskID) return
    ProtocolStore.dispatchEphemeral({
      type: mapped.type,
      aggregate: "task",
      taskID,
      sessionID,
      source: "session.bridge",
      orderKey,
      payload: {
        summary: mapped.summary ?? mapped.type,
        ...(mapped.payload ?? {}),
        taskID,
      },
    })
    return
  }
  if (!question && !shouldMirrorSessionScopedStream(sessionID)) return
  ProtocolStore.dispatchEphemeral({
    type: mapped.type,
    aggregate: "session",
    sessionID,
    source: "session.bridge",
    orderKey,
    payload: {
      summary: mapped.summary ?? mapped.type,
      ...(mapped.payload ?? {}),
    },
  })
}

const initializedLocalDirectories = new Set<string>()

export function ensureSessionProtocolBridge(): void {
  const localDirectory = currentProjectDirectory()
  if (initializedLocalDirectories.has(localDirectory)) return
  initializedLocalDirectories.add(localDirectory)

  Bus.subscribeAll(async (event: SessionBusEvent) => {
    const sessionID = sessionBusEventSessionID(event)
    if (!sessionID) return
    await mirrorSessionBusEvent(event, sessionID)
  })
  Bus.subscribe(Bus.InstanceDisposed, (event) => {
    initializedLocalDirectories.delete(event.properties.directory)
  })
}
