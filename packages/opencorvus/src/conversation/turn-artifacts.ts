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
import { conversationMessageHasDisplay, type ConversationView } from "./view"
import { ConversationTurnArtifactSummary } from "@/engine/model"
import { requireEngineArtifactByLocator } from "@/engine/engine-artifact-version-facts"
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

export function projectDeclaredTurnOutputs(input: {
  catalog: Awaited<ReturnType<typeof EngineService.readArtifactCatalog>>
  locators: readonly ArtifactReadLocator[]
}): DeclaredTurnOutput[] {
  if (input.locators.length === 0) return []
  const { catalog } = input
  const entries = resolveCompletionArtifactEntries(catalog.taskID, input.locators, catalog.entries)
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
      const row = requireEngineArtifactByLocator({ taskID: catalog.taskID, locator })
      if (!engineArtifactUsesTransportEnvelope(row.kind)) {
        continue
      }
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

type MissionSettledTaskDeliverables = {
  declaredOutputs: DeclaredTurnOutput[]
  entries: ArtifactCatalogEntry[]
  catalogComplete: boolean
  providerErrors: Array<{ source: "engine_artifact" | "task_artifact"; message: string }>
}

const STOPPED_MISSION_TASK_DELIVERABLES: MissionSettledTaskDeliverables = {
  declaredOutputs: [],
  entries: [],
  catalogComplete: true,
  providerErrors: [],
}

async function readMissionSettledTaskDeliverables(taskID: string): Promise<MissionSettledTaskDeliverables> {
  const catalog = await EngineService.readArtifactCatalog(taskID)
  const entries = catalog.entries.filter(isUserVisibleDeliverableEntry)
  const locators = entries.map((entry) => entry.locator)
  return {
    declaredOutputs: projectDeclaredTurnOutputs({ catalog, locators }),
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

function buildFinalVisibleAssistantMessageIndex(
  transcript: readonly any[],
  view: ConversationView,
): Map<string, string> {
  const transcriptByID = new Map(transcript.map((message) => [String(message?.info?.id || ""), message]))
  const byUserMessageID = new Map<string, string>()
  for (const message of view.messages) {
    const transcriptMessage = transcriptByID.get(message.messageID)
    const parentID = exactString(transcriptMessage?.info?.parentID)
    if (
      transcriptMessage?.info?.role === "assistant" &&
      parentID &&
      conversationMessageHasDisplay(transcriptMessage)
    ) {
      byUserMessageID.set(parentID, message.messageID)
    }
  }
  return byUserMessageID
}

function missionChildResultWake(
  message: any,
  taskTitleByID: Map<string, string>,
): MissionChildTaskResultWake | undefined {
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
  let taskTitle = taskTitleByID.get(settlementEvent.taskID)
  if (taskTitle === undefined) {
    taskTitle = findTask(settlementEvent.taskID)?.title ?? `Task ${settlementEvent.taskID}`
    taskTitleByID.set(settlementEvent.taskID, taskTitle)
  }
  const reason =
    taskStatus === "stopped" && typeof settlementEvent.payload?.reason === "string"
      ? settlementEvent.payload.reason
      : undefined
  return {
    taskID: settlementEvent.taskID,
    taskTitle,
    taskStatus,
    settlementEventID: settlementEvent.id,
    ...(reason ? { reason } : {}),
  }
}

export async function projectMissionTurnArtifacts(input: { transcript: readonly any[]; view: ConversationView }) {
  const owners = projectMissionTurnArtifactOwners(input)
  if (owners.length === 0) return []
  const settledDeliverablesByTaskID = new Map<string, Promise<MissionSettledTaskDeliverables>>()
  const deliverablesForWake = (wake: MissionChildTaskResultWake): Promise<MissionSettledTaskDeliverables> => {
    if (wake.taskStatus === "stopped") return Promise.resolve(STOPPED_MISSION_TASK_DELIVERABLES)
    let pending = settledDeliverablesByTaskID.get(wake.taskID)
    if (!pending) {
      pending = readMissionSettledTaskDeliverables(wake.taskID)
      settledDeliverablesByTaskID.set(wake.taskID, pending)
    }
    return pending
  }
  const summaries = await Promise.all(
    owners.map(async ({ wake, userMessageID, messageID }) => {
      const delivery = await deliverablesForWake(wake)
      return ConversationTurnArtifactSummary.parse({
        messageID,
        userMessageID,
        task: {
          id: wake.taskID,
          title: wake.taskTitle,
          status: wake.taskStatus,
          ...(wake.reason ? { reason: wake.reason } : {}),
        },
        declaredOutputs: delivery.declaredOutputs,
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
  const finalAssistantByUserMessageID = buildFinalVisibleAssistantMessageIndex(input.transcript, input.view)
  const taskTitleByID = new Map<string, string>()
  return input.transcript.flatMap((message) => {
    const userMessageID = exactString(message?.info?.id)
    const messageID = userMessageID ? finalAssistantByUserMessageID.get(userMessageID) : undefined
    if (!userMessageID || !messageID) return []
    const wake = missionChildResultWake(message, taskTitleByID)
    return wake ? [{ wake, userMessageID, messageID }] : []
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
  const catalog = await EngineService.readArtifactCatalog(input.taskID)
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
        declaredOutputs: projectDeclaredTurnOutputs({ catalog, locators }),
        entries: turnEntries,
        catalogComplete: catalog.catalogComplete,
        providerErrors: catalog.providerErrors,
      }),
    )
  }
  return summaries
}
