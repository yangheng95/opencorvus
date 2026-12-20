import { queryAllFinalized } from "./sqlite-statement"
import { validateCurrentPermissionLedger } from "@/permission/ledger-facts"
import { Database as BunDatabase } from "bun:sqlite"
import { eq } from "drizzle-orm"
import { type SQLiteBunDatabase } from "drizzle-orm/bun-sqlite"
import { ApplicationSchema } from "./schema"
import { standaloneScheduledConversationIdentityIssues } from "@/scheduler/scheduled-conversation-identity"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { assertEngineArtifactPayloadIdentity } from "@/engine/artifact-catalog-metadata"
import { GoalWorkloadArtifactSchema } from "@/engine/goal-workload-types"
import { validateGoalWorkloadArtifactRelationalIntegrity } from "@/engine/goal-workload-relational-integrity"
import { TASK_PROCESS_BINDING_INVALID_INDEX, TASK_NATIVE_PROCESS_BINDING_PROTOCOL, TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL, TASK_PROCESS_BINDING_INVALID_SQL } from "@/engine/task-process-binding-contract"
import { DatabaseUnavailableError } from "./db-errors"


function assertGoalWorkloadCoverageIntegrity(db: SQLiteBunDatabase<typeof ApplicationSchema>, dbPath: string): void {
  const rows = db
    .select()
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.kind, "goal_workload"))
    .orderBy(EngineArtifactTable.catalog_revision, EngineArtifactTable.id)
    .all()
  for (const row of rows) {
    try {
      assertEngineArtifactPayloadIdentity({
        id: row.id,
        kind: row.kind,
        payload: row.payload,
        payloadSHA256: row.payload_sha256,
        payloadBytes: row.payload_bytes,
      })
      const payload = GoalWorkloadArtifactSchema.parse(row.payload)
      validateGoalWorkloadArtifactRelationalIntegrity({ db, row, payload })
    } catch (cause) {
      throw new DatabaseUnavailableError({
        message: `OpenCorvus database contains an invalid Goal Workload coverage Artifact ${row.id} at ${dbPath}; a validated data migration or repair is required. ${cause instanceof Error ? cause.message : String(cause)}`,
        path: dbPath,
        operation: "Database.Client.dataIntegrity.goalWorkloadCoverage",
        code: "DATA_INTEGRITY_ERROR",
      })
    }
  }
}

export function assertCurrentDataIntegrity(
  sqlite: BunDatabase,
  db: SQLiteBunDatabase<typeof ApplicationSchema>,
  dbPath: string,
): void {
  const missingPublicationOwner = queryAllFinalized<{ occurrence_id: string }>(
    sqlite,
    `SELECT source.occurrence_id FROM bus_publication_outbox AS source
     LEFT JOIN bus_publication_owner AS owner ON owner.occurrence_id=source.occurrence_id
     WHERE owner.occurrence_id IS NULL LIMIT 1`,
  )[0]
  if (missingPublicationOwner)
    throw new DatabaseUnavailableError({
      message: `Durable publication ${missingPublicationOwner.occurrence_id} is missing its immutable owner fact; original source data is retained.`,
      path: dbPath,
      operation: "Database.Client.dataIntegrity.publicationOwner",
      code: "DATA_INTEGRITY_ERROR",
    })
  const mutationProjectionIssue = queryAllFinalized<{ id: string }>(sqlite, `
    SELECT report.id FROM engine_artifact AS report
    LEFT JOIN expert_squad_mutation_receipt AS receipt ON receipt.artifact_id=report.id
    WHERE report.kind='expert_output'
      AND json_extract(report.payload,'$.artifact_type')='evolution-lab/promotion-receipt'
      AND json_extract(report.payload,'$.producer.owner_kind')='core'
      AND json_extract(report.payload,'$.producer.component_id')='expert-squad-package-manager'
      AND json_type(report.payload,'$.import_lineage') IS NULL
      AND (receipt.artifact_id IS NULL OR receipt.task_id<>report.task_id OR receipt.envelope<>report.payload)
    LIMIT 1`)[0]
  if (mutationProjectionIssue)
    throw new DatabaseUnavailableError({
      message: `Package mutation report ${mutationProjectionIssue.id} differs from its immutable installation receipt; original data is retained.`,
      path: dbPath,
      operation: "Database.Client.dataIntegrity.installationMutationReceipt",
      code: "DATA_INTEGRITY_ERROR",
    })
  const scheduledConversationIssue = standaloneScheduledConversationIdentityIssues(sqlite)[0]
  if (scheduledConversationIssue) {
    throw new DatabaseUnavailableError({
      message: `Scheduled result Session ${scheduledConversationIssue.sessionID} requires a valid visible conversation identity. Its data is retained.`,
      path: dbPath,
      operation: "Database.Client.dataIntegrity.scheduledConversationIdentity",
      code: scheduledConversationIssue.kind === "missing" ? "DATA_MIGRATION_REQUIRED" : "DATA_INTEGRITY_ERROR",
    })
  }
  try {
    validateCurrentPermissionLedger(db)
  } catch (cause) {
    throw new DatabaseUnavailableError(
      {
        message: `OpenCorvus database contains invalid Permission ledger facts at ${dbPath}.`,
        path: dbPath,
        operation: "Database.Client.dataIntegrity.permissionLedger",
        code: "DATA_INTEGRITY_ERROR",
      },
      { cause },
    )
  }
  const invalidTaskProcessBinding = queryAllFinalized<{
    id: string
    protocol: string | null
  }>(
    sqlite,
    `SELECT id,
            CASE WHEN json_valid(payload) THEN json_extract(payload, '$.protocol') ELSE NULL END AS protocol
     FROM engine_artifact INDEXED BY ${TASK_PROCESS_BINDING_INVALID_INDEX}
     WHERE ${TASK_PROCESS_BINDING_INVALID_SQL}
     ORDER BY id
     LIMIT 1`,
  )[0]
  if (invalidTaskProcessBinding) {
    throw new DatabaseUnavailableError({
      message:
        `OpenCorvus database contains Task process binding ${invalidTaskProcessBinding.id} ` +
        `with protocol ${invalidTaskProcessBinding.protocol ?? "<invalid>"} at ${dbPath}. ` +
        "Its immutable process authority is invalid for the current database epoch; a validated data migration or repair is required.",
      path: dbPath,
      operation: "Database.Client.dataIntegrity.taskProcessBindingEpoch",
      code:
        invalidTaskProcessBinding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL ||
        invalidTaskProcessBinding.protocol === TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL
          ? "DATA_INTEGRITY_ERROR"
          : "DATA_MIGRATION_REQUIRED",
    })
  }

  const malformedGoalWorkload = queryAllFinalized<{ id: string }>(
    sqlite,
    `SELECT id
     FROM engine_artifact
     WHERE kind = 'goal_workload'
       AND json_valid(payload) = 0
     ORDER BY id
     LIMIT 1`,
  )[0]
  if (malformedGoalWorkload) {
    throw new DatabaseUnavailableError({
      message:
        `OpenCorvus database contains malformed Goal Workload Artifact ${malformedGoalWorkload.id} at ${dbPath}. ` +
        "Its immutable coverage receipt cannot be validated; a validated data migration or repair is required.",
      path: dbPath,
      operation: "Database.Client.dataIntegrity.goalWorkloadCoverage",
      code: "DATA_INTEGRITY_ERROR",
    })
  }

  const malformedTaskIngress = queryAllFinalized<{ id: string }>(
    sqlite,
    `SELECT id
     FROM engine_task_root_ingress
     WHERE execution_epoch <= 0 OR sequence <= 0 OR length(source_id) = 0
     ORDER BY id
     LIMIT 1`,
  )[0]
  if (malformedTaskIngress) {
    throw new DatabaseUnavailableError({
      message: `OpenCorvus database contains malformed root ingress fact ${malformedTaskIngress.id} at ${dbPath}.`,
      path: dbPath,
      operation: "Database.Client.dataIntegrity.taskIngressOccurrenceEpoch",
      code: "DATA_INTEGRITY_ERROR",
    })
  }

  assertGoalWorkloadCoverageIntegrity(db, dbPath)
}
