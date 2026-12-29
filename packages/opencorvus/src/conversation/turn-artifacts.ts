import { resourceIdentity } from "@/engine/artifact-resource-identity"
import z from "zod"
import {
  ArtifactProducerSchema,
  ArtifactReadLocatorSchema,
  EngineArtifactEnvelopeSchema,
  type ArtifactCatalogEntry,
  type ArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { TaskArtifactRefSchema, type TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import { EngineService } from "@/task-api"
import { assistantHasDisplay, conversationPartHasDisplay, type ConversationView } from "./view"
import { ConversationTurnArtifactSummary, ConversationTurnArtifactDetail } from "@/engine/model"
import { requireEngineArtifactsByLocator } from "@/engine/engine-artifact-version-facts"
import { engineArtifactUsesTransportEnvelope } from "@/engine/artifact-catalog-metadata"
import { EngineTaskTable, type EngineArtifactKind } from "@/engine/engine.sql"
import { SchedulerMessagePayload } from "@/protocol/schema"
import { SessionWake } from "@/session/wake"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, asc, eq, sql } from "@/storage/db"
import { taskRewindCursor } from "@/engine/rewind"
import { requireTask } from "@/engine/store"

function exactString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function exactPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function snapshotIdentity(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const snapshot = value as Record<string, unknown>
  const schemaVersion = exactPositiveInteger(snapshot.schema_version)
  const projectID = exactString(snapshot.project_id)
  const taskID = exactString(snapshot.task_id)
  const snapshotID = exactString(snapshot.snapshot_id)
  const manifestSHA256 = exactString(snapshot.manifest_sha256)
  if (!schemaVersion || !projectID || !taskID || !snapshotID || !manifestSHA256) return undefined
  return `task_artifact_snapshot:${schemaVersion}:${projectID}:${taskID}:${snapshotID}:${manifestSHA256}`
}

function locatorIdentity(value: unknown): string | undefined {
  const parsed = ArtifactReadLocatorSchema.safeParse(value)
  if (!parsed.success) return undefined
  const locator = parsed.data
  if (locator.source === "engine_artifact") {
    return `engine_artifact:${locator.artifact_id}:${locator.catalog_revision}:${locator.expected_sha256}`
  }
  if (locator.source === "task_artifact_snapshot") return snapshotIdentity(locator.snapshot)
  if (locator.source === "task_artifact_resource") {
    return `task_artifact_resource:${resourceIdentity(locator.ref)}`
  }
  return undefined
}

type DeclaredTurnOutput = z.infer<typeof ConversationTurnArtifactDetail>["declaredOutputs"][number]

export function projectDeclaredTurnOutputs(input: {
  catalog: Awaited<ReturnType<typeof EngineService.readArtifactCatalog>>
  locators: readonly ArtifactReadLocator[]
}): DeclaredTurnOutput[] {
  if (input.locators.length === 0) return []
  const { catalog } = input
  const entries = resolveCompletionArtifactEntries(catalog.taskID, input.locators, catalog.entries)
  const selected = entries.flatMap((entry) =>
    entry.locator.source === "engine_artifact" && engineArtifactUsesTransportEnvelope(entry.kind as EngineArtifactKind)
      ? [entry.locator]
      : [],
  )
  const engineRows = new Map(
    requireEngineArtifactsByLocator({ taskID: catalog.taskID, locators: selected }).map((row) => [
      row.catalog_revision,
      row,
    ]),
  )
  const outputs: DeclaredTurnOutput[] = []

  const appendResources = (input: {
    declarationLocator: ArtifactReadLocator
    label: string
    producer: z.infer<typeof ArtifactProducerSchema>
    resources: readonly TaskArtifactRef[]
  }) => {
    const resources = input.resources.map((resource) => TaskArtifactRefSchema.parse(resource))
    if (resources.length === 0) return
    outputs.push({
      declarationLocator: input.declarationLocator,
      producer: input.producer,
      label: input.label,
      resources,
    })
  }

  for (const entry of entries) {
    const locator = entry.locator
    if (locator.source === "engine_artifact") {
      if (!engineArtifactUsesTransportEnvelope(entry.kind as EngineArtifactKind)) continue
      const row = engineRows.get(locator.catalog_revision)!
      const envelope = EngineArtifactEnvelopeSchema.safeParse(row.payload)
      if (entry.schema_diagnostic || !envelope.success) {
        const diagnostic =
          entry.schema_diagnostic ||
          (envelope.success ? "Artifact catalog rejected the typed envelope identity" : envelope.error.message)
        throw new Error(
          `Task ${catalog.taskID} selected Engine Artifact ${locator.artifact_id} is not a valid current transport envelope: ${diagnostic}`,
        )
      }
      if (envelope.data.resources.length === 0) {
        continue
      }
      appendResources({
        declarationLocator: locator,
        label: entry.label || entry.artifact_type || entry.kind,
        producer: envelope.data.producer,
        resources: envelope.data.resources,
      })
      continue
    }

    const producer = ArtifactProducerSchema.parse(entry.producer)
    if (locator.source === "task_artifact_resource") {
      appendResources({
        declarationLocator: locator,
        label: entry.label || locator.ref.path,
        producer,
        resources: [locator.ref],
      })
      continue
    }
    const resources = catalog.resourcesForSnapshot(locator.snapshot)
    appendResources({ declarationLocator: locator, label: entry.label || entry.kind, producer, resources })
  }

  return outputs
}

function isUserVisibleDeliverableEntry(entry: ArtifactCatalogEntry): boolean {
  if (entry.locator.source === "task_artifact_snapshot" || entry.locator.source === "task_artifact_resource") {
    return true
  }
  return entry.source === "engine_artifact" && engineArtifactUsesTransportEnvelope(entry.kind as EngineArtifactKind)
}

export function resolveCompletionArtifactEntries(
  taskID: string,
  locators: readonly ArtifactReadLocator[],
  catalogEntries: readonly ArtifactCatalogEntry[],
): ArtifactCatalogEntry[] {
  const entriesByIdentity = new Map(
    catalogEntries.flatMap((entry) => {
      const identity = locatorIdentity(entry.locator)
      return identity ? [[identity, entry] as const] : []
    }),
  )
  return locators.map((locator: ArtifactReadLocator) => {
    const identity = locatorIdentity(locator)
    const entry = identity ? entriesByIdentity.get(identity) : undefined
    if (!entry) {
      throw new Error(`Task ${taskID} completion deliverable is missing from its exact Artifact catalog`)
    }
    return entry
  })
}

type Owner = { userMessageID: string; messageID: string }
type Wake = { userMessageID: string; eventID: string }

/** Only the display predicates are needed for a manifest refresh. Tool input,
 * output and attachment bytes belong to transcript / exact Part reads. */
type ReplyFacts = Owner & { hasError: number; hasStructured: number; review: string | null }
const assistantColumns = sql`
  json_type(data, '$.error') = 'object' AS hasError,
  json_type(data, '$.structured') IS NOT NULL AS hasStructured,
  CASE WHEN json_type(data, '$.habitGuard') = 'object' THEN json_extract(data, '$.habitGuard') END AS review
`

function visibleReplies(rows: ReplyFacts[]) {
  if (!rows.length) return []
  const visible = new Set(rows.filter(row => assistantHasDisplay({
    error: row.hasError, structured: row.hasStructured ? true : undefined,
    habitGuard: row.review ? JSON.parse(row.review) : undefined,
  })).map((row) => row.messageID))
  const pending = JSON.stringify(rows.filter(row => !visible.has(row.messageID)).map((row) => row.messageID))
  const parts = Database.use((db) =>
    db.all<{
      messageID: string
      type: string
      text: string | null
      artifactID: string | null
    }>(sql`
    SELECT message_id AS messageID, json_extract(data, '$.type') AS type,
      CASE WHEN json_extract(data, '$.type') IN ('text','reasoning') THEN json_extract(data, '$.text') END AS text,
      json_extract(data, '$.artifactID') AS artifactID
    FROM part WHERE message_id IN (SELECT value FROM json_each(${pending}))
    UNION ALL
    SELECT message_id, 'tool', NULL, NULL FROM tool_part_request
    WHERE message_id IN (SELECT value FROM json_each(${pending}))
  `),
  )
  for (const part of parts) if (conversationPartHasDisplay(part)) visible.add(part.messageID)
  return rows.filter((row) => visible.has(row.messageID))
}

type MissionPage = { sessionIDs: string[]; messageIDs?: string[] }
function missionOwners(input: MissionPage) {
  const ids = JSON.stringify(input.sessionIDs)
  // A page can split the scheduler notification from the final reply.
  // Resolve the entire owning turn for either side of that boundary.
  const page = input.messageIDs ? JSON.stringify(input.messageIDs) : undefined
  const selected = page ? sql`AND id IN (
    SELECT coalesce(json_extract(data, '$.parentID'), id) FROM message
    WHERE id IN (SELECT value FROM json_each(${page}))
  )` : sql``
  const wakes = Database.use((db) =>
    db.all<Wake>(sql`
    SELECT id AS userMessageID, json_extract(data,${SessionWake.reasonJSONPath("eventID")}) AS eventID FROM message
    WHERE session_id IN (SELECT value FROM json_each(${ids})) AND json_extract(data,'$.role') = 'user'
      AND json_extract(data,${SessionWake.reasonJSONPath("source")}) = 'scheduler.message'
      AND json_extract(data,${SessionWake.reasonJSONPath("messageKind")}) = 'notification'
      ${selected}
    ORDER BY time_created, id
  `),
  )
  if (!wakes.length) return []
  const parents = JSON.stringify(wakes.map((w) => w.userMessageID))
  const replies = Database.use((db) =>
    db.all<ReplyFacts>(sql`
    SELECT id AS messageID, json_extract(data, '$.parentID') AS userMessageID,
      ${assistantColumns}
    FROM message WHERE session_id IN (SELECT value FROM json_each(${ids}))
      AND json_extract(data, '$.role') = 'assistant'
      AND json_extract(data, '$.parentID') IN (SELECT value FROM json_each(${parents}))
    ORDER BY time_created, id
  `),
  )
  return joinWakes(wakes, visibleReplies(replies))
}

function joinWakes(wakes: Wake[], replies: Owner[]) {
  const last = new Map(replies.map((row) => [row.userMessageID, row.messageID]))
  return wakes.flatMap((wake) => {
    const messageID = last.get(wake.userMessageID)
    return messageID ? [{ ...wake, messageID }] : []
  })
}

export function projectMissionTurnArtifacts(
  input: MissionPage,
) {
  const owners = missionOwners(input)
  const allWakeOwners = input.messageIDs ? missionOwners({ sessionIDs: input.sessionIDs }) : owners
  const allWakeEventIDs = [...new Set(allWakeOwners.map((owner) => owner.eventID))]
  const rows = allWakeEventIDs.length
    ? Database.use((db) =>
        db.all<{
          id: string
          payload: string
          causation: string
          settlement: string | null
          type: string
          taskID: string
          title: string | null
          reason: string | null
          catalogAvailable: number
        }>(sql`
        SELECT d.id, d.payload, d.causation_id AS causation, s.id AS settlement, s.type,
          s.aggregate_id AS taskID, t.title, json_extract(s.payload, '$.reason') AS reason,
          CASE
            WHEN t.id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM protocol_event del
              WHERE del.aggregate_type = 'task'
                AND del.aggregate_id = s.aggregate_id
                AND del.type = 'task.deleted'
            ) THEN 1
            ELSE 0
          END AS catalogAvailable
        FROM protocol_event d
        LEFT JOIN protocol_event s ON s.id = d.causation_id AND s.aggregate_type = 'task'
        LEFT JOIN ${EngineTaskTable} t ON t.id = s.aggregate_id AND t.project_id = ${Instance.project.id}
        WHERE d.id IN (SELECT value FROM json_each(${JSON.stringify(allWakeEventIDs)}))
      `),
      )
    : []
  const deliveries = new Map(rows.map((row) => [row.id, row]))
  const wakeHandledSettlements = new Set<string>()
  for (const owner of allWakeOwners) {
    const row = deliveries.get(owner.eventID)
    if (row?.settlement) wakeHandledSettlements.add(row.settlement)
  }
  const wakeProjected = owners.flatMap(({ eventID, messageID, userMessageID }) => {
    const row = deliveries.get(eventID)
    if (!row) throw new Error(`Protocol event not found: ${eventID}`)
    const payload = SchedulerMessagePayload.parse(JSON.parse(row.payload))
    if (!payload.source_settlement_event_id || payload.source_settlement_event_id !== row.causation) return []
    if (!row.settlement) throw new Error(`Task settlement not found: ${row.causation}`)
    if (row.type !== "task.settled" && row.type !== "task.stop.settled") return []
    const stopped = row.type === "task.stop.settled"
    return [
      ConversationTurnArtifactSummary.parse({
        messageID,
        userMessageID,
        scope: "mission",
        settlementEventID: row.settlement,
        task: {
          id: row.taskID,
          title: row.title ?? `Task ${row.taskID}`,
          status: stopped ? "stopped" : "settled",
          ...(stopped && typeof row.reason === "string" && row.reason ? { reason: row.reason } : {}),
          catalogAvailable: Boolean(row.catalogAvailable),
        },
      }),
    ]
  })

  // Also surface durable child-Task settlements (e.g. stopped during Mission closure)
  // that did not produce a subsequent wake turn, without waking or reopening the Mission.
  const ids = JSON.stringify(input.sessionIDs)
  const unwokenSettlements = Database.use((db) =>
    db.all<{
      settlement: string
      type: string
      taskID: string
      emittedAt: number
      title: string | null
      reason: string | null
      catalogAvailable: number
    }>(sql`
      SELECT s.id AS settlement, s.type, s.aggregate_id AS taskID, s.emitted_at AS emittedAt,
        t.title, json_extract(s.payload, '$.reason') AS reason,
        CASE
          WHEN NOT EXISTS (
            SELECT 1 FROM protocol_event del
            WHERE del.aggregate_type = 'task'
              AND del.aggregate_id = s.aggregate_id
              AND del.type = 'task.deleted'
          ) THEN 1
          ELSE 0
        END AS catalogAvailable
      FROM ${EngineTaskTable} t
      INNER JOIN protocol_event s
        ON s.aggregate_type = 'task'
        AND s.aggregate_id = t.id
        AND s.type IN ('task.settled', 'task.stop.settled')
      WHERE t.project_id = ${Instance.project.id}
        AND t.source = 'mission'
        AND json_extract(t.metadata, '$.actor') = 'mission'
        AND json_extract(t.metadata, '$.mission.session_id') IN (SELECT value FROM json_each(${ids}))
      ORDER BY s.seq ASC, s.id ASC
    `),
  ).filter((row) => !wakeHandledSettlements.has(row.settlement))

  if (!unwokenSettlements.length) return wakeProjected

  const missionReplies = Database.use((db) =>
    db.all<ReplyFacts & { timeCreated: number }>(sql`
      SELECT id AS messageID, json_extract(data, '$.parentID') AS userMessageID,
        time_created AS timeCreated,
        ${assistantColumns}
      FROM message
      WHERE session_id IN (SELECT value FROM json_each(${ids}))
        AND json_extract(data, '$.role') = 'assistant'
        AND json_extract(data, '$.parentID') IS NOT NULL
      ORDER BY time_created ASC, id ASC
    `),
  )
  const visibleMissionReplies = visibleReplies(missionReplies) as Array<ReplyFacts & { timeCreated: number }>
  if (!visibleMissionReplies.length) return wakeProjected

  const pageMessageIDs = input.messageIDs ? new Set(input.messageIDs) : undefined
  const unwokenProjected = unwokenSettlements.flatMap((row) => {
    let anchor: (ReplyFacts & { timeCreated: number }) | undefined
    for (const candidate of visibleMissionReplies) {
      if (candidate.timeCreated <= row.emittedAt) anchor = candidate
      else break
    }
    anchor ??= visibleMissionReplies.at(-1)
    if (!anchor) return []
    if (
      pageMessageIDs &&
      !pageMessageIDs.has(anchor.messageID) &&
      !pageMessageIDs.has(anchor.userMessageID)
    ) {
      return []
    }
    const stopped = row.type === "task.stop.settled"
    return [
      ConversationTurnArtifactSummary.parse({
        messageID: anchor.messageID,
        userMessageID: anchor.userMessageID,
        scope: "mission",
        settlementEventID: row.settlement,
        task: {
          id: row.taskID,
          title: row.title ?? `Task ${row.taskID}`,
          status: stopped ? "stopped" : "settled",
          ...(stopped && typeof row.reason === "string" && row.reason ? { reason: row.reason } : {}),
          catalogAvailable: Boolean(row.catalogAvailable),
        },
      }),
    ]
  })
  return [...wakeProjected, ...unwokenProjected]
}

function taskSettlements(taskID: string) {
  const e = ProtocolEventTable
  return Database.use((db) =>
    db
      .select({
        settlementEventID: e.id,
        emittedAt: e.emitted_at,
        messageID: sql<string | null>`json_extract(${e.payload}, '$.assistantMessageID')`,
      })
      .from(e)
      .where(and(eq(e.aggregate_type, "task"), eq(e.aggregate_id, taskID), eq(e.type, "task.settled")))
      .orderBy(asc(e.seq), asc(e.id))
      .all(),
  )
}

export function projectTaskTurnArtifacts(input: { taskID: string; view?: ConversationView }) {
  const task = requireTask(input.taskID)
  const events = taskSettlements(task.id)
  if (!events.length) return []
  const rewindCursor = input.view ? null : taskRewindCursor(task.id)
  const rewindFilter = rewindCursor !== null ? sql`AND time_created <= ${rewindCursor}` : sql``
  const owners = input.view
    ? input.view.messages
        .filter((m) => m.inputMessageID !== m.messageID)
        .map((m) => ({
          userMessageID: m.inputMessageID,
          messageID: m.messageID,
        }))
    : visibleReplies(
        Database.use((db) =>
          db.all<ReplyFacts>(sql`
        SELECT id AS messageID, json_extract(data, '$.parentID') AS userMessageID,
          ${assistantColumns}
        FROM message WHERE id IN (SELECT value FROM json_each(${JSON.stringify(events.map((e) => e.messageID))}))
          AND json_extract(data, '$.role') = 'assistant'
          ${rewindFilter}
      `),
        ),
      )
  const byID = new Map(owners.map((owner) => [owner.messageID, owner.userMessageID]))
  return events.flatMap(({ messageID, settlementEventID }) => {
    const userMessageID = messageID && byID.get(messageID)
    return userMessageID
      ? [
          ConversationTurnArtifactSummary.parse({
            messageID,
            userMessageID,
            settlementEventID,
            scope: "task",
            task: { id: task.id, title: task.title, status: "settled", catalogAvailable: true },
          }),
        ]
      : []
  })
}

/** A Mission receipt refers to the child Task catalog. Task replies own only
 * their settlement interval, including gaps for settlements without a reply. */
export async function readTurnArtifactDetails(taskID: string, scope: "task" | "mission", messageIDs?: readonly string[]) {
  const requested = messageIDs && new Set(messageIDs)
  const events = scope === "task" ? taskSettlements(taskID) : []
  const rewindCursor = scope === "task" ? taskRewindCursor(taskID) : null
  const rewindEligible =
    scope === "task" && rewindCursor !== null
      ? new Set(projectTaskTurnArtifacts({ taskID }).map((item) => item.messageID))
      : undefined
  const catalog = await EngineService.readArtifactCatalog(taskID)
  const entries = catalog.entries.filter(isUserVisibleDeliverableEntry)
  function declaredOutputs(selected: ArtifactCatalogEntry[]) {
    return projectDeclaredTurnOutputs({ catalog, locators: selected.map(entry => entry.locator) })
  }
  function detail(messageID: string | null, selected: ArtifactCatalogEntry[], outputs: DeclaredTurnOutput[]) {
    return ConversationTurnArtifactDetail.parse({
      messageID,
      entries: selected,
      declaredOutputs: outputs,
      catalogComplete: catalog.catalogComplete,
      providerErrors: catalog.providerErrors,
    })
  }
  if (scope === "mission") return [detail(null, entries, declaredOutputs(entries))]
  // Catalog order is update time. Attribute by creation time without reordering the entries.
  const groups = new Map<number, ArtifactCatalogEntry[]>()
  for (const entry of entries) {
    let lo = 0,
      hi = events.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (events[mid]!.emittedAt < entry.created_at_ms) lo = mid + 1
      else hi = mid
    }
    const ownerMessageID = events[lo]?.messageID ?? ""
    if (requested && !requested.has(ownerMessageID)) continue
    if (rewindEligible && !rewindEligible.has(ownerMessageID)) continue
    const group = groups.get(lo)
    if (group) group.push(entry)
    else groups.set(lo, [entry])
  }
  const outputs = declaredOutputs([...groups.values()].flat())
  const byLocator = new Map(outputs.map(output => [locatorIdentity(output.declarationLocator), output]))
  return events.flatMap((event, index) => {
    if (requested && !requested.has(event.messageID ?? "")) return []
    if (rewindEligible && !rewindEligible.has(event.messageID ?? "")) return []
    const selected = groups.get(index) ?? []
    return event.messageID && (selected.length || catalog.providerErrors.length)
      ? [detail(event.messageID, selected, selected.flatMap(entry => byLocator.get(locatorIdentity(entry.locator)) ?? []))]
      : []
  })
}
