import z from "zod"
import {
  ArtifactCatalogEntrySchema,
  ArtifactProducerSchema,
  ArtifactReadLocatorSchema,
  ArtifactSchemaLimits,
  EngineArtifactEnvelopeSchema,
  type ArtifactCatalogEntry,
  type ArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { TaskArtifactRefSchema, type TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import { EngineService } from "@/task-api"
import { conversationMessageHasDisplay, type ConversationView } from "./view"
import { ConversationTurnArtifactSummary } from "@/engine/model"
import { artifactCatalogAuthority } from "@/artifact-catalog"
import { requireEngineArtifactByLocator } from "@/engine/engine-artifact-version-facts"
import { readTaskArtifactSnapshotManifest, taskArtifactSnapshotResourceRefs } from "@/task-artifact/store"
import { engineArtifactUsesTransportEnvelope } from "@/engine/artifact-catalog-metadata"
import type { EngineArtifactKind } from "@/engine/engine.sql"
import { SchedulerMessagePayload } from "@/protocol/schema"
import { ProtocolStore } from "@/protocol/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, asc, eq } from "@/storage/db"
import { findTask } from "@/engine/store"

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

function resourceIdentity(resource: TaskArtifactRef): string {
  return [
    resource.snapshot.schema_version,
    resource.snapshot.project_id,
    resource.snapshot.task_id,
    resource.snapshot.snapshot_id,
    resource.snapshot.manifest_sha256,
    resource.tree,
    resource.path,
    resource.media_type,
    resource.bytes,
    resource.sha256,
  ].join("\u0000")
}

type DeclaredTurnOutput = z.infer<typeof ConversationTurnArtifactSummary>["declaredOutputs"][number]

export async function projectDeclaredTurnOutputs(input: {
  taskID: string
  locators: readonly ArtifactReadLocator[]
  entries: readonly ArtifactCatalogEntry[]
}): Promise<DeclaredTurnOutput[]> {
  if (input.locators.length === 0) return []
  const authority = artifactCatalogAuthority(input.taskID)
  const entryByIdentity = new Map(
    input.entries.flatMap((entry) => {
      const identity = locatorIdentity(entry.locator)
      return identity ? [[identity, entry] as const] : []
    }),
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

  for (const locator of input.locators) {
    const identity = locatorIdentity(locator)
    const entry = identity ? entryByIdentity.get(identity) : undefined
    if (!entry) throw new Error(`Task ${input.taskID} declared output is missing from its exact Artifact catalog`)

    if (locator.source === "engine_artifact") {
      const row = requireEngineArtifactByLocator({ taskID: input.taskID, locator })
      if (!engineArtifactUsesTransportEnvelope(row.kind)) {
        continue
      }
      const envelope = EngineArtifactEnvelopeSchema.safeParse(row.payload)
      if (entry.schema_diagnostic || !envelope.success) {
        const diagnostic =
          entry.schema_diagnostic ||
          (envelope.success ? "Artifact catalog rejected the typed envelope identity" : envelope.error.message)
        throw new Error(
          `Task ${input.taskID} selected Engine Artifact ${locator.artifact_id} is not a valid current transport envelope: ${diagnostic}`,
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

    const snapshot = locator.source === "task_artifact_snapshot" ? locator.snapshot : locator.ref.snapshot
    const record = await readTaskArtifactSnapshotManifest({ ...authority, snapshot })
    const resources = taskArtifactSnapshotResourceRefs(record)
    const producer = ArtifactProducerSchema.parse(record.manifest.producer)
    if (locator.source === "task_artifact_resource") {
      const selectedIdentity = resourceIdentity(locator.ref)
      const exact = resources.find((resource) => resourceIdentity(resource) === selectedIdentity)
      if (!exact) {
        throw new Error(`Task ${input.taskID} declared resource ${locator.ref.tree}/${locator.ref.path} is not exact`)
      }
      appendResources({
        declarationLocator: locator,
        label: entry.label || locator.ref.path,
        producer,
        resources: [exact],
      })
      continue
    }
    appendResources({ declarationLocator: locator, label: entry.label || entry.kind, producer, resources })
  }

  return outputs
}

async function completeTaskCatalog(taskID: string): Promise<{
  entries: ArtifactCatalogEntry[]
  catalogComplete: boolean
  providerErrors: Array<{ source: "engine_artifact" | "task_artifact"; message: string }>
}> {
  const entries: ArtifactCatalogEntry[] = []
  const providerErrors = new Map<string, { source: "engine_artifact" | "task_artifact"; message: string }>()
  const visited = new Set<string>()
  let cursor: string | null = null
  let catalogComplete = true
  do {
    const page = await EngineService.searchArtifactCatalog(taskID, {
      version_scope: "all",
      sort: "newest",
      limit: ArtifactSchemaLimits.maxSearchLimit,
      ...(cursor ? { cursor } : {}),
    })
    entries.push(...page.entries.map((entry) => ArtifactCatalogEntrySchema.parse(entry)))
    catalogComplete = catalogComplete && page.catalog_complete
    for (const error of page.provider_errors) providerErrors.set(`${error.source}:${error.message}`, error)
    const next = page.next_cursor
    if (next && visited.has(next)) throw new Error(`Task ${taskID} Artifact catalog repeated cursor ${next}`)
    if (next) visited.add(next)
    cursor = next
  } while (cursor)
  return { entries, catalogComplete, providerErrors: [...providerErrors.values()] }
}

type MissionChildTaskResultWake = {
  taskID: string
  taskTitle: string
  taskStatus: "settled" | "stopped"
  settlementEventID: string
  reason?: string
}

function isUserVisibleDeliverableEntry(entry: ArtifactCatalogEntry): boolean {
  if (entry.locator.source === "task_artifact_snapshot" || entry.locator.source === "task_artifact_resource") {
    return true
  }
  return entry.source === "engine_artifact" && engineArtifactUsesTransportEnvelope(entry.kind as EngineArtifactKind)
}

async function missionTaskDelivery(wake: MissionChildTaskResultWake) {
  if (wake.taskStatus === "stopped") {
    return {
      wake,
      locators: [] as ArtifactReadLocator[],
      entries: [] as ArtifactCatalogEntry[],
      catalogComplete: true,
      providerErrors: [] as Array<{ source: "engine_artifact" | "task_artifact"; message: string }>,
    }
  }
  const catalog = await completeTaskCatalog(wake.taskID)
  const entries = catalog.entries.filter(isUserVisibleDeliverableEntry)
  const locators = entries.map((entry) => entry.locator)
  return {
    wake,
    locators,
    entries,
    catalogComplete: catalog.catalogComplete,
    providerErrors: catalog.providerErrors,
  }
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

function finalVisibleAssistantMessageID(
  transcript: readonly any[],
  view: ConversationView,
  userMessageID: string,
): string | undefined {
  const transcriptByID = new Map(transcript.map((message) => [String(message?.info?.id || ""), message]))
  return view.messages
    .filter((message) => {
      const transcriptMessage = transcriptByID.get(message.messageID)
      return (
        transcriptMessage?.info?.role === "assistant" &&
        transcriptMessage.info.parentID === userMessageID &&
        conversationMessageHasDisplay(transcriptMessage)
      )
    })
    .at(-1)?.messageID
}

function missionChildResultWake(message: any): MissionChildTaskResultWake | undefined {
  if (message?.info?.role !== "user") return undefined
  const wake = message.info.extra?.wake_reason
  if (!wake || typeof wake !== "object" || Array.isArray(wake)) return undefined
  if (wake.source !== "scheduler.message" || wake.messageKind !== "notification") return undefined
  const deliveryEvent = ProtocolStore.requireEvent(wake.eventID)
  const deliveryPayload = SchedulerMessagePayload.parse(deliveryEvent.payload)
  if (!deliveryPayload.source_settlement_event_id || deliveryEvent.causationID !== deliveryPayload.source_settlement_event_id) {
    return undefined
  }
  const settlementEvent = ProtocolStore.requireEvent(deliveryPayload.source_settlement_event_id)
  if (!settlementEvent.taskID) return undefined
  const taskStatus =
    settlementEvent.type === "task.settled"
      ? ("settled" as const)
      : settlementEvent.type === "task.stop.settled"
        ? ("stopped" as const)
        : undefined
  if (!taskStatus) return undefined
  const task = findTask(settlementEvent.taskID)
  const reason =
    taskStatus === "stopped" && typeof settlementEvent.payload?.reason === "string"
      ? settlementEvent.payload.reason
      : undefined
  return {
    taskID: settlementEvent.taskID,
    taskTitle: task?.title ?? `Task ${settlementEvent.taskID}`,
    taskStatus,
    settlementEventID: settlementEvent.id,
    ...(reason ? { reason } : {}),
  }
}

export async function projectMissionTurnArtifacts(input: { transcript: readonly any[]; view: ConversationView }) {
  const summaries = await Promise.all(
    projectMissionTurnArtifactOwners(input).map(async ({ wake, userMessageID, messageID }) => {
      const delivery = await missionTaskDelivery(wake)
      return ConversationTurnArtifactSummary.parse({
        messageID,
        userMessageID,
        task: {
          id: delivery.wake.taskID,
          title: delivery.wake.taskTitle,
          status: delivery.wake.taskStatus,
          ...(delivery.wake.reason ? { reason: delivery.wake.reason } : {}),
        },
        declaredOutputs: await projectDeclaredTurnOutputs({
          taskID: delivery.wake.taskID,
          locators: delivery.locators,
          entries: delivery.entries,
        }),
        entries: delivery.entries,
        catalogComplete: delivery.catalogComplete,
        providerErrors: delivery.providerErrors,
      })
    }),
  )
  return summaries
}

function projectMissionTurnArtifactOwners(input: {
  transcript: readonly any[]
  view: ConversationView
}): Array<{ wake: MissionChildTaskResultWake; userMessageID: string; messageID: string }> {
  return input.transcript.flatMap((message) => {
    const wake = missionChildResultWake(message)
    const userMessageID = exactString(message?.info?.id)
    const messageID = userMessageID
      ? finalVisibleAssistantMessageID(input.transcript, input.view, userMessageID)
      : undefined
    return wake && userMessageID && messageID ? [{ wake, userMessageID, messageID }] : []
  })
}

export async function projectTaskTurnArtifacts(input: {
  taskID: string
  transcript: readonly any[]
  view: ConversationView
}) {
  const task = await EngineService.getTask(input.taskID)
  const visibleMessageIDs = new Set(input.view.messages.map((message) => message.messageID))
  const transcriptByID = new Map(input.transcript.map((message) => [message?.info?.id, message]))
  const settledEvents = Database.use((db) =>
    db
      .select({
        id: ProtocolEventTable.id,
        emittedAt: ProtocolEventTable.emitted_at,
        payload: ProtocolEventTable.payload,
      })
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.aggregate_type, "task"),
          eq(ProtocolEventTable.aggregate_id, input.taskID),
          eq(ProtocolEventTable.type, "task.settled"),
        ),
      )
      .orderBy(asc(ProtocolEventTable.seq), asc(ProtocolEventTable.id))
      .all(),
  )
  const owners: Array<{ messageID: string; userMessageID: string; startTime: number; endTime: number }> = []
  let previousSettledAt = 0
  for (const event of settledEvents) {
    const assistantMessageID = exactString((event.payload as { assistantMessageID?: unknown } | null)?.assistantMessageID)
    const startTime = previousSettledAt
    previousSettledAt = event.emittedAt
    if (!assistantMessageID || !visibleMessageIDs.has(assistantMessageID)) continue
    const assistant = transcriptByID.get(assistantMessageID)
    const userMessageID = exactString(assistant?.info?.parentID)
    if (assistant?.info?.role !== "assistant" || !userMessageID) continue
    owners.push({ messageID: assistantMessageID, userMessageID, startTime, endTime: event.emittedAt })
  }
  if (owners.length === 0) return []
  const catalog = await completeTaskCatalog(input.taskID)
  const deliverables = catalog.entries.filter(isUserVisibleDeliverableEntry)
  const summaries: Array<z.infer<typeof ConversationTurnArtifactSummary>> = []
  for (const owner of owners) {
    const turnEntries = deliverables.filter(
      (entry) => entry.created_at_ms > owner.startTime && entry.created_at_ms <= owner.endTime,
    )
    if (turnEntries.length === 0 && catalog.providerErrors.length === 0) continue
    const locators = turnEntries.map((entry) => entry.locator)
    summaries.push(
      ConversationTurnArtifactSummary.parse({
        messageID: owner.messageID,
        userMessageID: owner.userMessageID,
        task: {
          id: task.id,
          title: task.title,
          status: "settled",
        },
        declaredOutputs: await projectDeclaredTurnOutputs({
          taskID: task.id,
          locators,
          entries: turnEntries,
        }),
        entries: turnEntries,
        catalogComplete: catalog.catalogComplete,
        providerErrors: catalog.providerErrors,
      }),
    )
  }
  return summaries
}
