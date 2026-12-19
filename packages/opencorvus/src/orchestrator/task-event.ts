import { EngineTaskTable } from "@/engine/engine.sql"
import { resolveTaskDispatchMembers } from "@/engine/team-collaboration"
import { sessionParentID } from "@/engine/task-session-lineage"
import { PersistedWorkerTurnDescriptorIncompatibleError } from "@/agent/worker-turn-descriptor-facts"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { persistedSessionAgentID } from "@/agent/persisted-session-identity"
import { executionIdentityFromFacts } from "@/agent/persisted-execution-identity"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { MessageTable, type SessionKind } from "@/session/session.sql"
import { projectSessionTreeSql } from "@/session/tree-sql"
import { Database, eq, sql } from "@/storage/db"
import { timelineOrderKey } from "@/timeline/order"

export interface ConversationAgentSessionLedgerRow {
  sessionID: string
  orderKey: string
  stage: SessionKind
  title?: string
  parentSessionID?: string
  metadata?: Record<string, unknown>
  agentID: string
  memberName?: string
  memberResponsibility?: string
  memberBoundary?: string
  memberOwnedPaths?: string[]
  timeCreated: number
  timeUpdated: number
  latestStatus?: ConversationAgentSessionLedgerStatus
  latestStatusEmittedAt?: number
  latestInputMessageID?: string
  runtimeContractError?: {
    code: "worker_turn_descriptor_incompatible"
    descriptorID: string
    message: string
  }
}

interface ConversationAgentSessionLedgerStatus {
  type: string
  reason?: string
  error?: string
  summary?: string
}

export interface AgentInvocationNode {
  sessionID: string
  orderKey: string
  agent: string
  kind: SessionKind
  title?: string
  parentSessionID?: string
  parentAgentSessionID?: string
  time: {
    created: number
    updated: number
  }
}

export interface AgentExecutionLifecycleEvent {
  eventID: string
  sequence: number
  status: ConversationAgentSessionLedgerStatus
  emittedAt: number
}

export interface AgentExecutionOccurrence {
  inputMessageID: string
  sessionID: string
  agent: string
  kind: SessionKind
  preparedAt?: number
  events: AgentExecutionLifecycleEvent[]
  latest?: AgentExecutionLifecycleEvent
}

export interface TaskStopBoundary {
  eventID: string
  settledAt: number
}

export interface TaskExecutionProjection {
  taskID: string
  occurrences: AgentExecutionOccurrence[]
  stopBoundaries: TaskStopBoundary[]
}

export interface AgentInvocationEdge {
  fromSessionID: string
  toSessionID: string
  relation: "agent_call"
  viaSessionIDs?: string[]
}

export interface SessionInvocationTopology {
  taskID: string
  rootSessionID?: string
  nodes: AgentInvocationNode[]
  edges: AgentInvocationEdge[]
  topLevelSessionIDs: string[]
}

function toConversationAgentSessionLedgerRows(
  rows: Array<{
    sessionID: string
    stage: SessionKind
    title: string
    parentSessionID: string | null
    metadata: unknown
    timeCreated: number
    timeUpdated: number
    statusType: string | null
    statusReason: string | null
    statusError: string | null
    statusEmittedAt: number | null
    statusInputMessageID: string | null
    workerDescriptorID: string | null
    workerDescriptorAgent: string | null
    workerDescriptorHash: string | null
    workerDescriptorPayload: unknown
    messageCount: number
  }>,
): ConversationAgentSessionLedgerRow[] {
  return rows.flatMap((row) => {
    const statusType = String(row.statusType || "")
    const statusEmittedAt = Number(row.statusEmittedAt ?? 0)
    if (!statusType && row.statusEmittedAt != null) {
      throw new Error(`conversation agent ledger status event missing status.type for session ${row.sessionID}`)
    }
    if (statusType && !(statusEmittedAt > 0)) {
      throw new Error(`conversation agent ledger status event missing emitted_at for session ${row.sessionID}`)
    }
    if (statusType && !row.statusInputMessageID) {
      throw new Error(
        `conversation agent ledger status event missing input message identity for session ${row.sessionID}`,
      )
    }
    const descriptorFields = [
      row.workerDescriptorID,
      row.workerDescriptorAgent,
      row.workerDescriptorHash,
      row.workerDescriptorPayload,
    ]
    const descriptorFieldCount = descriptorFields.filter((value) => value !== null).length
    if (descriptorFieldCount !== 0 && descriptorFieldCount !== descriptorFields.length) {
      throw new Error(`conversation agent ledger has partial worker descriptor evidence for session ${row.sessionID}`)
    }
    if (
      RuntimeTemplateRegistry.isWorkerSessionKind(row.stage) &&
      descriptorFieldCount === 0 &&
      !statusType &&
      row.messageCount === 0
    ) {
      return []
    }
    let projectedIdentity
    let runtimeContractError: ConversationAgentSessionLedgerRow["runtimeContractError"]
    if (row.workerDescriptorID) {
      try {
        projectedIdentity = WorkerTurnDescriptor.parsePersisted({
          id: row.workerDescriptorID,
          agentIndex: row.workerDescriptorAgent!,
          hash: row.workerDescriptorHash!,
          payload: parseLedgerMetadata(row.workerDescriptorPayload, `worker descriptor ${row.workerDescriptorID}`),
        }).identity
      } catch (error) {
        if (!(error instanceof PersistedWorkerTurnDescriptorIncompatibleError)) throw error
        runtimeContractError = {
          code: "worker_turn_descriptor_incompatible",
          descriptorID: error.descriptorID,
          message: error.message,
        }
      }
    }
    if (projectedIdentity && projectedIdentity.sessionKind !== row.stage) {
      throw new Error(
        `conversation agent ledger worker descriptor ${row.workerDescriptorID} uses session kind ${projectedIdentity.sessionKind}, not ${row.stage}`,
      )
    }
    const metadata = parseLedgerMetadata(row.metadata, row.sessionID)
    const dynamicMember =
      metadata?.dynamicMember && typeof metadata.dynamicMember === "object" && !Array.isArray(metadata.dynamicMember)
        ? (metadata.dynamicMember as Record<string, unknown>)
        : undefined
    const memberName =
      typeof dynamicMember?.name === "string" && dynamicMember.name.trim() ? dynamicMember.name.trim() : undefined
    const memberResponsibility =
      typeof dynamicMember?.responsibility === "string" && dynamicMember.responsibility.trim()
        ? dynamicMember.responsibility.trim()
        : undefined
    const memberBoundary =
      typeof dynamicMember?.boundary === "string" && dynamicMember.boundary.trim()
        ? dynamicMember.boundary.trim()
        : undefined
    const memberOwnedPaths = Array.isArray(dynamicMember?.ownedPaths)
      ? dynamicMember.ownedPaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : undefined
    const agentID = runtimeContractError
      ? row.workerDescriptorAgent!
      : persistedSessionAgentID({
          sessionID: row.sessionID,
          sessionKind: row.stage,
          metadata,
          projectedIdentity,
        })
    return [
      {
        sessionID: row.sessionID,
        orderKey: timelineOrderKey({
          domain: "session",
          time: row.timeCreated,
          id: row.sessionID,
        }),
        stage: row.stage,
        title: row.title,
        parentSessionID: row.parentSessionID ?? undefined,
        metadata,
        agentID,
        ...(memberName ? { memberName } : {}),
        ...(memberResponsibility ? { memberResponsibility } : {}),
        ...(memberBoundary ? { memberBoundary } : {}),
        ...(memberOwnedPaths && memberOwnedPaths.length > 0 ? { memberOwnedPaths } : {}),
        timeCreated: row.timeCreated,
        timeUpdated: row.timeUpdated,
        ...(statusType
          ? {
              latestStatus: {
                type: statusType,
                ...(row.statusReason ? { reason: row.statusReason } : {}),
                ...(row.statusError ? { error: row.statusError } : {}),
              },
              latestStatusEmittedAt: statusEmittedAt,
              latestInputMessageID: row.statusInputMessageID!,
            }
          : {}),
        ...(runtimeContractError ? { runtimeContractError } : {}),
      },
    ]
  })
}

function parseLedgerMetadata(input: unknown, sessionID: string): Record<string, unknown> | undefined {
  if (input == null) return undefined
  if (typeof input === "object" && !Array.isArray(input)) return input as Record<string, unknown>
  if (typeof input !== "string") {
    throw new Error(`conversation agent ledger metadata for session ${sessionID} is not an object`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch (err) {
    throw new Error(
      `conversation agent ledger metadata for session ${sessionID} is not valid JSON: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`conversation agent ledger metadata for session ${sessionID} is not an object`)
  }
  return parsed as Record<string, unknown>
}

export function listConversationAgentSessionsForSessionTree(input: {
  sessionID: string
  projectID: string
}): ConversationAgentSessionLedgerRow[] {
  const rows = Database.use((db) =>
    db.all<{
      sessionID: string
      stage: SessionKind
      title: string
      parentSessionID: string | null
      metadata: unknown
      timeCreated: number
      timeUpdated: number
      statusType: string | null
      statusReason: string | null
      statusError: string | null
      statusEmittedAt: number | null
      statusInputMessageID: string | null
      workerDescriptorID: string | null
      workerDescriptorAgent: string | null
      workerDescriptorHash: string | null
      workerDescriptorPayload: unknown
      messageCount: number
    }>(sql`
      ${projectSessionTreeSql(sql`
        SELECT id, project_id FROM session WHERE id = ${input.sessionID} AND project_id = ${input.projectID}
      `)},
      ranked_wtd AS (
        SELECT
          wtd.session_id,
          wtd.id,
          wtd.agent,
          wtd.hash,
          wtd.payload,
          json_extract(wtd.payload, '$.messageAuthority.user_message_id') AS user_message_id,
          ROW_NUMBER() OVER (PARTITION BY wtd.session_id ORDER BY wtd.time_created DESC, wtd.id DESC) AS rn
        FROM worker_turn_descriptor wtd
        JOIN session_tree st ON st.id = wtd.session_id
      ),
      latest_wtd AS (
        SELECT session_id, id, agent, hash, payload, user_message_id
        FROM ranked_wtd
        WHERE rn = 1
      ),
      session_lifecycle_events AS (
        SELECT pe.aggregate_id AS sid, pe.aggregate_type, pe.aggregate_id, pe.seq, pe.id, pe.emitted_at, pe.payload
        FROM protocol_event pe
        JOIN session_tree st ON st.id = pe.aggregate_id
        WHERE pe.aggregate_type = 'session'
          AND pe.type = 'agent.execution.lifecycle'
        UNION ALL
        SELECT pe.session_id AS sid, pe.aggregate_type, pe.aggregate_id, pe.seq, pe.id, pe.emitted_at, pe.payload
        FROM protocol_event pe
        JOIN session_tree st ON st.id = pe.session_id
        WHERE pe.session_id IS NOT NULL
          AND pe.aggregate_type <> 'session'
          AND pe.type = 'agent.execution.lifecycle'
      ),
      aggregate_heads AS (
        SELECT e.sid, e.id, e.emitted_at, e.payload,
          ROW_NUMBER() OVER (PARTITION BY e.sid, e.aggregate_type, e.aggregate_id ORDER BY e.seq DESC) AS position
        FROM session_lifecycle_events e
        LEFT JOIN latest_wtd lw ON lw.session_id = e.sid
        WHERE lw.id IS NULL
           OR json_extract(e.payload, '$.inputMessageID') = lw.user_message_id
      ),
      ranked_pe AS (
        SELECT sid, emitted_at, payload,
          ROW_NUMBER() OVER (PARTITION BY sid ORDER BY emitted_at DESC, id DESC) AS rn
        FROM aggregate_heads
        WHERE position = 1
      )
      SELECT
        s.id AS sessionID,
        s.kind AS stage,
        s.title AS title,
        s.parent_id AS parentSessionID,
        s.metadata AS metadata,
        s.time_created AS timeCreated,
        s.time_updated AS timeUpdated,
        json_extract(pe.payload, '$.status.type') AS statusType,
        json_extract(pe.payload, '$.status.reason') AS statusReason,
        json_extract(pe.payload, '$.status.error') AS statusError,
        pe.emitted_at AS statusEmittedAt,
        json_extract(pe.payload, '$.inputMessageID') AS statusInputMessageID,
        wtd.id AS workerDescriptorID,
        wtd.agent AS workerDescriptorAgent,
        wtd.hash AS workerDescriptorHash,
        wtd.payload AS workerDescriptorPayload,
        (SELECT count(*) FROM message m WHERE m.session_id = s.id) AS messageCount
      FROM session s
      JOIN session_tree st ON st.id = s.id
      LEFT JOIN latest_wtd wtd ON wtd.session_id = s.id
      LEFT JOIN ranked_pe pe ON pe.sid = s.id AND pe.rn = 1
      ORDER BY s.time_created, s.id
    `),
  )
  return toConversationAgentSessionLedgerRows(rows)
}

export function listTaskConversationAgentSessions(taskID: string): ConversationAgentSessionLedgerRow[] {
  const row = Database.use((db) =>
    db
      .select({
        sessionID: EngineTaskTable.session_id,
        projectID: EngineTaskTable.project_id,
      })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, taskID))
      .get(),
  )
  if (!row) throw new Error(`conversation agent ledger task ${taskID} does not exist`)
  if (!row.sessionID) return []
  const sessions = listConversationAgentSessionsForSessionTree({
    sessionID: row.sessionID,
    projectID: row.projectID,
  })
  const needsEnrichment = sessions.some((session) => !session.memberName && isAgentInvocationSession(session))
  if (!needsEnrichment) return sessions
  const bySessionID = resolveTaskDispatchMembers(taskID).bySessionID
  if (bySessionID.size === 0) return sessions
  return sessions.map((session) => {
    if (session.memberName) return session
    const member = bySessionID.get(session.sessionID)
    if (!member) return session
    return {
      ...session,
      memberName: member.memberName,
      memberResponsibility: member.responsibility,
      memberBoundary: member.boundary,
      ...(member.ownedPaths.length > 0 ? { memberOwnedPaths: member.ownedPaths } : {}),
    }
  })
}

const NON_AGENT_SESSION_KINDS = new Set<SessionKind>(["root", "system"])

export function isAgentInvocationSession(row: ConversationAgentSessionLedgerRow) {
  return !NON_AGENT_SESSION_KINDS.has(row.stage)
}

function sessionInvocationTopologyFromLedger(input: {
  taskID: string
  rootSessionID?: string
  sessions: readonly ConversationAgentSessionLedgerRow[]
}): SessionInvocationTopology {
  const ledgerByID = new Map(input.sessions.map((row) => [row.sessionID, row]))
  const includedSessionIDs = new Set(
    input.sessions.filter((row) => isAgentInvocationSession(row)).map((row) => row.sessionID),
  )
  const parentAgentBySessionID = new Map<string, string>()
  const edges: AgentInvocationEdge[] = []

  const nodes: AgentInvocationNode[] = input.sessions.flatMap((row) => {
    if (!includedSessionIDs.has(row.sessionID)) return []
    if (!row.agentID?.trim()) {
      throw new Error(`conversation agent ledger session ${row.sessionID} is missing agentID`)
    }
    return [
      {
        sessionID: row.sessionID,
        orderKey: row.orderKey,
        agent: row.agentID,
        kind: row.stage,
        title: row.title,
        parentSessionID: row.parentSessionID,
        time: {
          created: row.timeCreated,
          updated: row.timeUpdated,
        },
      },
    ]
  })

  for (const node of nodes) {
    const viaSessionIDs: string[] = []
    const visited = new Set<string>([node.sessionID])
    let parentID = node.parentSessionID
    while (parentID) {
      if (visited.has(parentID)) {
        throw new Error(`Session invocation topology detected a parent cycle at Session ${parentID}`)
      }
      visited.add(parentID)
      if (includedSessionIDs.has(parentID)) {
        parentAgentBySessionID.set(node.sessionID, parentID)
        edges.push({
          fromSessionID: parentID,
          toSessionID: node.sessionID,
          relation: "agent_call",
          ...(viaSessionIDs.length > 0 ? { viaSessionIDs } : {}),
        })
        break
      }
      viaSessionIDs.push(parentID)
      parentID = ledgerByID.get(parentID)?.parentSessionID
    }
  }

  const nodesWithParent = nodes.map((node) => {
    const parentAgentSessionID = parentAgentBySessionID.get(node.sessionID)
    return parentAgentSessionID ? { ...node, parentAgentSessionID } : node
  })

  return {
    taskID: input.taskID,
    rootSessionID: input.rootSessionID,
    nodes: nodesWithParent,
    edges,
    topLevelSessionIDs: nodesWithParent
      .filter((node) => !parentAgentBySessionID.has(node.sessionID))
      .map((node) => node.sessionID),
  }
}

export function taskExecutionProjectionForTask(
  taskID: string,
  options?: { sessions?: readonly ConversationAgentSessionLedgerRow[] },
): TaskExecutionProjection {
  const sessions = options?.sessions ?? listTaskConversationAgentSessions(taskID)
  const sessionsByID = new Map(sessions.map((session) => [session.sessionID, session]))
  const rows = Database.use((db) =>
    db.all<{
      eventID: string
      sessionID: string
      inputMessageID: string | null
      statusType: string | null
      statusReason: string | null
      statusError: string | null
      emittedAt: number
      sequence: number
    }>(sql`
      SELECT
        id AS eventID,
        session_id AS sessionID,
        json_extract(payload, '$.inputMessageID') AS inputMessageID,
        json_extract(payload, '$.status.type') AS statusType,
        json_extract(payload, '$.status.reason') AS statusReason,
        json_extract(payload, '$.status.error') AS statusError,
        emitted_at AS emittedAt
        , seq AS sequence
      FROM protocol_event
      WHERE aggregate_type = 'task'
        AND aggregate_id = ${taskID}
        AND type = 'agent.execution.lifecycle'
      ORDER BY seq
    `),
  )
  const descriptors = WorkerTurnDescriptor.listForTask(taskID)
  const descriptorByInput = new Map<string, WorkerTurnDescriptor.Info>()
  const inputIDs = new Set(descriptors.map(d => d.payload.messageAuthority.user_message_id))
  for (const row of rows) if (row.inputMessageID) inputIDs.add(row.inputMessageID)
  const inputs = Database.use(db => db.select({
    id: MessageTable.id,
    sessionID: MessageTable.session_id,
    timeCreated: MessageTable.time_created,
    role: sql<string>`json_extract(${MessageTable.data}, '$.role')`,
    agent: sql<string>`json_extract(${MessageTable.data}, '$.agent')`,
  }).from(MessageTable)
    .where(sql`${MessageTable.id} IN (SELECT value FROM json_each(${JSON.stringify([...inputIDs])}))`).all())
  const byInput = new Map(inputs.map(row => [row.id, { ...row, data: row }]))
  const occurrences = new Map<string, AgentExecutionOccurrence>()
  for (const descriptor of descriptors) {
    const inputMessageID = descriptor.payload.messageAuthority.user_message_id
    const session = sessionsByID.get(descriptor.sessionID)
    if (!session || !isAgentInvocationSession(session)) {
      throw new Error(`Task ${taskID} worker descriptor ${descriptor.id} has no Agent Session topology`)
    }
    const inputMessage = byInput.get(inputMessageID)
    if (descriptorByInput.has(inputMessageID)) {
      throw new Error(`Task ${taskID} input message ${inputMessageID} has multiple Worker Turn descriptors`)
    }
    descriptorByInput.set(inputMessageID, descriptor)
    if (!inputMessage || inputMessage.sessionID !== descriptor.sessionID || inputMessage.data.role !== "user") {
      throw new Error(`Task ${taskID} worker descriptor ${descriptor.id} does not reference its durable user message`)
    }
    const current = occurrences.get(inputMessageID)
    if (current && current.sessionID !== descriptor.sessionID) {
      throw new Error(`Task ${taskID} input message ${inputMessageID} spans multiple Sessions`)
    }
    occurrences.set(inputMessageID, {
      inputMessageID,
      sessionID: descriptor.sessionID,
      agent: descriptor.payload.identity.agentID,
      kind: descriptor.payload.identity.sessionKind,
      preparedAt: descriptor.time.created,
      events: current?.events ?? [],
      latest: current?.latest,
    })
  }
  const identityByExecution = new Map<string, ReturnType<typeof executionIdentityFromFacts>>()
  for (const row of rows) {
    const session = sessionsByID.get(row.sessionID)
    if (!session || !isAgentInvocationSession(session)) {
      throw new Error(`Task ${taskID} execution event ${row.eventID} has no Agent Session topology`)
    }
    if (!row.inputMessageID || !row.statusType || !(row.emittedAt > 0)) {
      throw new Error(`Task ${taskID} execution event ${row.eventID} has incomplete occurrence identity`)
    }
    const executionKey = `${row.sessionID}\0${row.inputMessageID}`
    let identity = identityByExecution.get(executionKey)
    if (!identity) {
      identity = executionIdentityFromFacts(
        { id: session.sessionID, kind: session.stage, metadata: session.metadata, parentID: session.parentSessionID },
        row.inputMessageID,
        byInput.get(row.inputMessageID),
        descriptorByInput.get(row.inputMessageID),
      )
      identityByExecution.set(executionKey, identity)
    }
    const event: AgentExecutionLifecycleEvent = {
      eventID: row.eventID,
      sequence: row.sequence,
      status: {
        type: row.statusType,
        ...(row.statusReason ? { reason: row.statusReason } : {}),
        ...(row.statusError ? { error: row.statusError } : {}),
      },
      emittedAt: row.emittedAt,
    }
    const current = occurrences.get(row.inputMessageID)
    if (current) {
      if (current.sessionID !== row.sessionID) {
        throw new Error(`Task ${taskID} input message ${row.inputMessageID} spans multiple Sessions`)
      }
      if (current.agent !== identity.agentID || current.kind !== identity.kind) {
        throw new Error(`Task ${taskID} input message ${row.inputMessageID} has inconsistent execution identity`)
      }
      current.events.push(event)
      current.latest = event
      continue
    }
    occurrences.set(row.inputMessageID, {
      inputMessageID: row.inputMessageID,
      sessionID: row.sessionID,
      agent: identity.agentID,
      kind: identity.kind,
      preparedAt: identity.preparedAt ?? identity.inputCreated,
      events: [event],
      latest: event,
    })
  }
  const stopBoundaries = Database.use((db) =>
    db.all<{
      eventID: string
      settledAt: number
    }>(sql`
      SELECT
        id AS eventID,
        emitted_at AS settledAt
      FROM protocol_event
      WHERE aggregate_type = 'task'
        AND aggregate_id = ${taskID}
        AND type = 'task.stop.settled'
      ORDER BY emitted_at, seq
    `),
  )
  return {
    taskID,
    occurrences: [...occurrences.values()],
    stopBoundaries,
  }
}

export function sessionInvocationTopologyForTask(
  taskID: string,
  options?: { sessions?: readonly ConversationAgentSessionLedgerRow[] },
): SessionInvocationTopology {
  const row = Database.use((db) =>
    db
      .select({
        sessionID: EngineTaskTable.session_id,
        projectID: EngineTaskTable.project_id,
      })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, taskID))
      .get(),
  )
  if (!row) throw new Error(`Session invocation topology Task ${taskID} does not exist`)
  if (!row.sessionID) {
    return sessionInvocationTopologyFromLedger({ taskID, sessions: [] })
  }
  return sessionInvocationTopologyFromLedger({
    taskID,
    rootSessionID: row.sessionID,
    sessions:
      options?.sessions ??
      listConversationAgentSessionsForSessionTree({
        sessionID: row.sessionID,
        projectID: row.projectID,
      }),
  })
}
