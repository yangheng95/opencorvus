import type { Database as SQLite } from "bun:sqlite"
import { createHash } from "node:crypto"
import { Identifier } from "@/id/id"
import { engineArtifactCatalogLabelIndex } from "@/engine/artifact-catalog-constants"
import {
  deriveEngineArtifactCatalogMetadata,
  engineArtifactCatalogMetadataSHA256,
  serializeEngineArtifactPayload,
} from "@/engine/artifact-catalog-metadata"

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  return { ...(parsed as Record<string, unknown>) }
}

function positiveInt(value: unknown, fallback = 1): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function insertCatalogArtifact(
  sqlite: SQLite,
  input: {
    id: string
    taskID: string
    kind: "task_root_ingress_disposition"
    label: string
    payload: Record<string, unknown>
    now: number
  },
): void {
  const revisionRow = sqlite
    .query<{ revision: number }, []>(`INSERT INTO engine_artifact_catalog_revision DEFAULT VALUES RETURNING revision`)
    .get()
  if (!revisionRow) throw new Error("Failed to allocate Engine Artifact catalog revision during migration 0020")
  const payloadText = serializeEngineArtifactPayload(input.payload)
  const metadata = deriveEngineArtifactCatalogMetadata({ kind: input.kind, payloadText })
  const metadataSHA = engineArtifactCatalogMetadataSHA256({
    artifact_id: input.id,
    task_id: input.taskID,
    kind: input.kind,
    label_index: engineArtifactCatalogLabelIndex(input.label),
    time_created: input.now,
    time_updated: input.now,
    ...metadata,
  })
  const stmt = sqlite.query(`
    INSERT INTO engine_artifact (
      id, task_id, kind, label, payload,
      payload_sha256, payload_bytes, payload_block_sha256s, payload_block_index_sha256,
      catalog_artifact_type, catalog_schema_diagnostic, catalog_producer, catalog_import_source_task_id,
      catalog_resource_count, catalog_resource_media_types, catalog_search_text, catalog_search_text_truncated,
      catalog_metadata_sha256, catalog_revision, time_created, time_updated
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `)
  try {
    stmt.run(
      input.id,
      input.taskID,
      input.kind,
      input.label,
      payloadText,
      metadata.payload_sha256,
      metadata.payload_bytes,
      JSON.stringify(metadata.payload_block_sha256s),
      metadata.payload_block_index_sha256,
      metadata.catalog_artifact_type,
      metadata.catalog_schema_diagnostic,
      metadata.catalog_producer ? JSON.stringify(metadata.catalog_producer) : null,
      metadata.catalog_import_source_task_id,
      metadata.catalog_resource_count,
      JSON.stringify(metadata.catalog_resource_media_types),
      metadata.catalog_search_text,
      metadata.catalog_search_text_truncated ? 1 : 0,
      metadataSHA,
      revisionRow.revision,
      input.now,
      input.now,
    )
  } finally {
    stmt.finalize()
  }
}

function appendMigrationStopSettledEvent(
  sqlite: SQLite,
  input: {
    taskID: string
    projectID: string | null
    stoppedThroughEpoch: number
    stoppedThroughSequence: number
    emittedAt: number
    summary: string
  },
): string {
  const maxSeqRow = sqlite
    .query<{ max_seq: number | null }, [string]>(
      `SELECT MAX(seq) AS max_seq FROM protocol_event WHERE aggregate_type = 'task' AND aggregate_id = ?`,
    )
    .get(input.taskID)
  const seq = (maxSeqRow?.max_seq ?? 0) + 1
  const id = Identifier.deterministic(
    "protocol_event",
    `migration-0020-stop-settled\0${input.taskID}\0${input.stoppedThroughEpoch}\0${input.stoppedThroughSequence}\0${seq}`,
  )
  const payload = JSON.stringify({
    stopped_through_epoch: input.stoppedThroughEpoch,
    stopped_through_sequence: input.stoppedThroughSequence,
    summary: input.summary,
  })
  const stmt = sqlite.query(`
    INSERT INTO protocol_event (
      id, kind, type, aggregate_type, aggregate_id, project_id, task_id, session_id,
      interaction_id, stream_id, source, target, causation_id, correlation_id, reply_to,
      seq, deadline_ms, emitted_at, payload
    ) VALUES (?, 'event', 'task.stop.settled', 'task', ?, ?, NULL, NULL, NULL, NULL, 'migration.0020', NULL, NULL, NULL, NULL, ?, NULL, ?, ?)
  `)
  try {
    stmt.run(id, input.taskID, input.projectID, seq, input.emittedAt, payload)
  } finally {
    stmt.finalize()
  }
  return id
}

/**
 * Upgrade stored v19 Task lifecycle facts into the stateless Squad Task model
 * while preserving every historical Task, Message, Artifact, and Mission record.
 *
 * 1. Legacy `task.cancellation.requested` / `task.cancelled` become causal wave
 *    stop events (`task.stop.requested` / `task.stop.settled`) with explicit
 *    `(stopped_through_epoch, stopped_through_sequence)` bounds.
 * 2. Legacy `task.completed` / `task.failed` become `task.settled` observation
 *    events without mutating their event IDs.
 * 3. Legacy `scheduler-message-v3` envelopes upgrade in place to
 *    `scheduler-message-v4` (`source_settlement_event_id`, no epoch fields).
 * 4. Any pre-terminal or superseded historical root ingresses and waits are
 *    settled so upgraded databases open quietly idle without re-executing old
 *    completed/failed/cancelled Tasks on startup.
 */
export function migrateHistoricalStatelessSquadTasks(sqlite: SQLite): void {
  const maxSeqForTaskEpoch = sqlite.query<{ max_seq: number | null }, [string, number, number]>(`
    SELECT MAX(sequence) AS max_seq
    FROM engine_task_root_ingress
    WHERE task_id = ?
      AND execution_epoch = ?
      AND time_accepted <= ?
  `)
  const maxSeqForTaskEpochAnyTime = sqlite.query<{ max_seq: number | null }, [string, number]>(`
    SELECT MAX(sequence) AS max_seq
    FROM engine_task_root_ingress
    WHERE task_id = ?
      AND execution_epoch = ?
  `)
  const updateEvent = sqlite.query(`UPDATE protocol_event SET type = ?, payload = ? WHERE id = ?`)
  const updatePayloadOnly = sqlite.query(`UPDATE protocol_event SET payload = ? WHERE id = ?`)

  const stopBoundsByRequestID = new Map<string, { epoch: number; sequence: number }>()
  const updatedEventPayloadText = new Map<string, string>()

  try {
    // 1. Migrate legacy Task lifecycle events to stop-wave / settlement events.
    const lifecycleEvents = sqlite
      .query<
        {
          id: string
          type: string
          aggregate_id: string
          causation_id: string | null
          emitted_at: number
          payload: string | null
        },
        []
      >(`
        SELECT id, type, aggregate_id, causation_id, emitted_at, payload
        FROM protocol_event
        WHERE aggregate_type = 'task'
          AND type IN ('task.cancellation.requested', 'task.cancelled', 'task.completed', 'task.failed')
        ORDER BY seq ASC, id ASC
      `)
      .all()

    for (const row of lifecycleEvents) {
      const payload = parseJsonObject(row.payload)
      if (row.type === "task.cancellation.requested") {
        const epoch = positiveInt(payload.execution_epoch, 1)
        const sequence = maxSeqForTaskEpoch.get(row.aggregate_id, epoch, row.emitted_at)?.max_seq ?? 0
        delete payload.execution_epoch
        payload.stopped_through_epoch = epoch
        payload.stopped_through_sequence = sequence
        if (payload.origin && typeof payload.origin === "object" && !Array.isArray(payload.origin)) {
          const origin = { ...(payload.origin as Record<string, unknown>) }
          if (origin.source === "orchestrator.cancel_task") {
            origin.actor = "system"
            origin.source = "task.stop"
          }
          payload.origin = origin
        }
        const nextPayload = JSON.stringify(payload)
        updateEvent.run("task.stop.requested", nextPayload, row.id)
        stopBoundsByRequestID.set(row.id, { epoch, sequence })
        updatedEventPayloadText.set(row.id, nextPayload)
      } else if (row.type === "task.cancelled") {
        const causalBounds = row.causation_id ? stopBoundsByRequestID.get(row.causation_id) : undefined
        const epoch = causalBounds?.epoch ?? positiveInt(payload.execution_epoch, 1)
        const sequence =
          causalBounds?.sequence ?? (maxSeqForTaskEpoch.get(row.aggregate_id, epoch, row.emitted_at)?.max_seq ?? 0)
        delete payload.execution_epoch
        payload.stopped_through_epoch = epoch
        payload.stopped_through_sequence = sequence
        const nextPayload = JSON.stringify(payload)
        updateEvent.run("task.stop.settled", nextPayload, row.id)
        updatedEventPayloadText.set(row.id, nextPayload)
      } else if (row.type === "task.completed" || row.type === "task.failed") {
        const nextPayload = JSON.stringify(payload)
        updateEvent.run("task.settled", nextPayload, row.id)
        updatedEventPayloadText.set(row.id, nextPayload)
      }
    }

    // 2. Migrate scheduler-message-v3 envelopes in place to scheduler-message-v4.
    const schedulerRows = sqlite
      .query<{ id: string; payload: string | null }, []>(`
        SELECT id, payload
        FROM protocol_event
        WHERE type = 'scheduler.message'
      `)
      .all()

    for (const row of schedulerRows) {
      const payload = parseJsonObject(row.payload)
      if (payload.protocol !== "scheduler-message-v3") continue
      payload.protocol = "scheduler-message-v4"
      delete payload.source_task_execution_epoch
      delete payload.target_task_execution_epoch
      if (typeof payload.source_terminal_event_id === "string" && payload.source_terminal_event_id.length > 0) {
        const refID = payload.source_terminal_event_id
        delete payload.source_terminal_event_id
        payload.source_settlement_event_id = refID
        const updatedBody = updatedEventPayloadText.get(refID)
        if (updatedBody !== undefined) {
          payload.source_body_sha256 = createHash("sha256").update(updatedBody).digest("hex")
        }
      }
      updatePayloadOnly.run(JSON.stringify(payload), row.id)
    }

    // 3. Collect per-Task closed historical epoch watermarks from migrated
    //    `task.settled` / `task.stop.settled` and higher execution epochs.
    const taskProjectByID = new Map<string, string>()
    for (const task of sqlite.query<{ id: string; project_id: string }, []>(`SELECT id, project_id FROM engine_task`).all()) {
      taskProjectByID.set(task.id, task.project_id)
    }

    const maxEpochByTask = new Map<string, number>()
    for (const row of sqlite
      .query<{ task_id: string; max_epoch: number }, []>(
        `SELECT task_id, MAX(execution_epoch) AS max_epoch FROM engine_task_root_ingress GROUP BY task_id`,
      )
      .all()) {
      maxEpochByTask.set(row.task_id, row.max_epoch)
    }

    const latestSettlementByTask = new Map<string, { id: string; type: string; epoch: number; emittedAt: number }>()
    for (const row of sqlite
      .query<
        { id: string; type: string; aggregate_id: string; emitted_at: number; payload: string | null },
        []
      >(`
        SELECT id, type, aggregate_id, emitted_at, payload
        FROM protocol_event
        WHERE aggregate_type = 'task'
          AND type IN ('task.settled', 'task.stop.settled')
        ORDER BY seq ASC, id ASC
      `)
      .all()) {
      const payload = parseJsonObject(row.payload)
      const epoch = positiveInt(
        row.type === "task.stop.settled" ? payload.stopped_through_epoch : payload.execution_epoch,
        1,
      )
      latestSettlementByTask.set(row.aggregate_id, {
        id: row.id,
        type: row.type,
        epoch,
        emittedAt: row.emitted_at,
      })
    }

    // Ensure every unsettled ingress from a superseded or previously settled
    // historical Task epoch has a covering `task.stop.settled` + disposition.
    const unsettledIngresses = sqlite
      .query<
        { id: string; task_id: string; execution_epoch: number; sequence: number; time_accepted: number },
        []
      >(`
        SELECT ingress.id, ingress.task_id, ingress.execution_epoch, ingress.sequence, ingress.time_accepted
        FROM engine_task_root_ingress ingress
        WHERE NOT EXISTS (
          SELECT 1
          FROM engine_artifact disposition
          WHERE disposition.task_id = ingress.task_id
            AND disposition.kind = 'task_root_ingress_disposition'
            AND json_extract(disposition.payload, '$.ingress_id') = ingress.id
        )
        ORDER BY ingress.task_id ASC, ingress.execution_epoch ASC, ingress.sequence ASC
      `)
      .all()

    const syntheticStopByTaskEpoch = new Map<string, string>()
    const ensureCoveringStopSettled = (taskID: string, epoch: number, emittedAt: number): string => {
      const key = `${taskID}:${epoch}`
      const cached = syntheticStopByTaskEpoch.get(key)
      if (cached) return cached
      const maxSeq = maxSeqForTaskEpochAnyTime.get(taskID, epoch)?.max_seq ?? 0
      const existing = sqlite
        .query<{ id: string }, [string, number, number, number]>(`
          SELECT id
          FROM protocol_event
          WHERE aggregate_type = 'task'
            AND aggregate_id = ?
            AND type = 'task.stop.settled'
            AND (
              json_extract(payload, '$.stopped_through_epoch') > ?
              OR (
                json_extract(payload, '$.stopped_through_epoch') = ?
                AND json_extract(payload, '$.stopped_through_sequence') >= ?
              )
            )
          ORDER BY seq DESC, id DESC
          LIMIT 1
        `)
        .get(taskID, epoch, epoch, maxSeq)
      const stopID =
        existing?.id ??
        appendMigrationStopSettledEvent(sqlite, {
          taskID,
          projectID: taskProjectByID.get(taskID) ?? null,
          stoppedThroughEpoch: epoch,
          stoppedThroughSequence: maxSeq,
          emittedAt,
          summary: "Settled historical Task epoch during stateless migration",
        })
      syntheticStopByTaskEpoch.set(key, stopID)
      return stopID
    }

    for (const ingress of unsettledIngresses) {
      const maxEpoch = maxEpochByTask.get(ingress.task_id) ?? ingress.execution_epoch
      const settlement = latestSettlementByTask.get(ingress.task_id)
      const superseded = ingress.execution_epoch < maxEpoch
      const coveredByHistoricalSettlement = Boolean(
        settlement &&
          settlement.emittedAt >= ingress.time_accepted &&
          settlement.epoch >= ingress.execution_epoch,
      )
      if (!superseded && !coveredByHistoricalSettlement) continue
      const settledAt = Math.max(ingress.time_accepted, settlement?.emittedAt ?? ingress.time_accepted)
      const stopID = ensureCoveringStopSettled(ingress.task_id, ingress.execution_epoch, settledAt)
      const dispositionID = Identifier.deterministic("artifact", `migration-0020-ingress-disposition\0${ingress.id}`)
      insertCatalogArtifact(sqlite, {
        id: dispositionID,
        taskID: ingress.task_id,
        kind: "task_root_ingress_disposition",
        label: `task_root_ingress_disposition:${ingress.id}`,
        payload: {
          ingress_id: ingress.id,
          execution_epoch: ingress.execution_epoch,
          disposition: "terminal_inapplicable",
          evidence_ids: [stopID],
          time_created: settledAt,
        },
        now: settledAt,
      })
    }

    // 4. Cover any historical wait registrations from superseded or settled epochs.
    const waits = sqlite
      .query<{ id: string; task_id: string; execution_epoch: number; time_created: number }, []>(`
        SELECT id, task_id, execution_epoch, time_created
        FROM engine_task_wait_registration
      `)
      .all()
    for (const wait of waits) {
      const maxEpoch = maxEpochByTask.get(wait.task_id) ?? wait.execution_epoch
      const settlement = latestSettlementByTask.get(wait.task_id)
      const superseded = wait.execution_epoch < maxEpoch
      const coveredByHistoricalSettlement = Boolean(
        settlement && settlement.emittedAt >= wait.time_created && settlement.epoch >= wait.execution_epoch,
      )
      if (!superseded && !coveredByHistoricalSettlement) continue
      ensureCoveringStopSettled(
        wait.task_id,
        wait.execution_epoch,
        Math.max(wait.time_created, settlement?.emittedAt ?? wait.time_created),
      )
    }

    // 5. Remove legacy metadata.cancelled projection flags while keeping all other metadata intact.
    sqlite.exec(`
      UPDATE engine_task
      SET metadata = json_remove(metadata, '$.cancelled')
      WHERE metadata IS NOT NULL
        AND json_valid(metadata) = 1
        AND json_type(metadata, '$.cancelled') IS NOT NULL
    `)
  } finally {
    maxSeqForTaskEpoch.finalize()
    maxSeqForTaskEpochAnyTime.finalize()
    updateEvent.finalize()
    updatePayloadOnly.finalize()
  }
}
