import { QUICK_NOTE_REVISION_V41_DDL } from "./migrations/quick-note-revision-v41"
import { PERMISSION_NESTED_OWNER_V42_DDL } from "./migrations/permission-nested-owner-v42"
import { MISSION_DRAFT_DISPATCH_IMPORT_V43_DDL } from "./migrations/mission-draft-dispatch-import-v43"
import { PROVIDER_ACTIVITY_ATTEMPT_V44_DDL } from "./migrations/provider-activity-attempt-v44"
import { PEER_CHANGE_RETIREMENT_V40_DDL } from "./migrations/peer-change-retirement-v40"
import { RSI_DELETION_INDEXES_V39_DDL } from "./migrations/deletion-and-protocol-indexes-v39"
import { DISPATCH_CANCELLED_OUTCOME_V38_DDL } from "./migrations/dispatch-cancelled-outcome-v38"
import { CHANNEL_DELIVERY_REJECTION_V37_DDL } from "./migrations/structural-integrity-and-delivery-v37"
import { PROVIDER_UNMEASURED_ATTEMPT_V34_DDL } from "./migrations/provider-unmeasured-attempt-v34"
import { USAGE_ATTRIBUTION_DIMENSIONS_V35_DDL } from "./migrations/usage-attribution-dimensions-v35"
import { PROVIDER_USAGE_PROJECT_ATTRIBUTION_V33_DDL } from "./migrations/provider-usage-project-attribution-v33"
import { RSI_RECEIPTS_V27_DDL } from "./migrations/rsi-receipts-v27"
import { ARTIFACT_SPACE_COHERENCE_V29_DDL } from "./migrations/artifact-space-coherence-v29"
import { ARTIFACT_SPACE_V28_DDL } from "./migrations/artifact-space-v28"
import { SQL } from "drizzle-orm"
import { getTableConfig, SQLiteSyncDialect, type AnySQLiteTable } from "drizzle-orm/sqlite-core"
import { ApplicationSchema } from "./schema"
import { DERIVED_INDEX_DDL } from "./derived-index"
import { OCV2_V1_TABLES_AND_INDEXES } from "./ocv2-v1-tables"
import { admission } from "./ddl-admission"
import { dispatch } from "./ddl-dispatch"
import { artifacts } from "./ddl-artifacts"
import { evidence } from "./ddl-evidence"
import { coordination } from "./ddl-coordination"
import { messages } from "./ddl-messages"
import { taskRootDispositionTrigger } from "./ddl-ingress"
export { ApplicationSchemaSQLTestHooks } from "./ddl-ingress"

type Column = ReturnType<typeof getTableConfig>["columns"][number]
type IndexColumn = ReturnType<typeof getTableConfig>["indexes"][number]["config"]["columns"][number]

const dialect = new SQLiteSyncDialect()

function quoteIdentifier(name: string) {
  return `"${name.replaceAll('"', '""')}"`
}

function quoteLiteral(value: string) {
  return `'${value.replaceAll("'", "''")}'`
}

export function tableName(table: unknown) {
  return getTableConfig(table as never).name
}

function renderDefault(column: Column) {
  if (column.default === undefined) return undefined
  if (typeof column.default === "number") return String(column.default)
  if (typeof column.default === "boolean") return column.default ? "1" : "0"
  if (typeof column.default === "string") return quoteLiteral(column.default)
  return quoteLiteral(JSON.stringify(column.default))
}

function renderColumn(column: Column) {
  const pieces = [quoteIdentifier(column.name), column.getSQLType()]

  if (column.primary) pieces.push("PRIMARY KEY")
  if (column.notNull) pieces.push("NOT NULL")

  const defaultValue = renderDefault(column)
  if (defaultValue !== undefined) pieces.push(`DEFAULT ${defaultValue}`)

  return pieces.join(" ")
}

function renderForeignKey(foreignKey: ReturnType<typeof getTableConfig>["foreignKeys"][number]) {
  const reference = foreignKey.reference()
  const columns = reference.columns.map((column) => quoteIdentifier(column.name)).join(", ")
  const foreignColumns = reference.foreignColumns.map((column) => quoteIdentifier(column.name)).join(", ")
  const pieces = [
    `FOREIGN KEY (${columns}) REFERENCES ${quoteIdentifier(tableName(reference.foreignTable))}(${foreignColumns})`,
  ]

  if (foreignKey.onDelete) pieces.push(`ON DELETE ${foreignKey.onDelete.toUpperCase()}`)
  if (foreignKey.onUpdate) pieces.push(`ON UPDATE ${foreignKey.onUpdate.toUpperCase()}`)

  return pieces.join(" ")
}

function renderCheck(
  config: ReturnType<typeof getTableConfig>,
  check: ReturnType<typeof getTableConfig>["checks"][number],
) {
  return `CONSTRAINT ${quoteIdentifier(check.name)} CHECK (${renderIndexSql(check.value, config.name)})`
}

function renderSql(value: SQL) {
  const query = dialect.sqlToQuery(value)
  if (query.params.length > 0) {
    throw new Error(`Schema DDL SQL expressions must be static; received ${query.params.length} params`)
  }
  return query.sql
}

function renderIndexSql(value: SQL, currentTableName: string) {
  return renderSql(value).replaceAll(`${quoteIdentifier(currentTableName)}.`, "")
}

function isSql(value: unknown): value is SQL {
  return value instanceof SQL
}

function renderIndexColumn(column: IndexColumn, currentTableName: string) {
  if (isSql(column)) return renderIndexSql(column, currentTableName)
  return quoteIdentifier(column.name)
}

function renderIndex(
  config: ReturnType<typeof getTableConfig>,
  index: ReturnType<typeof getTableConfig>["indexes"][number],
) {
  const unique = index.config.unique ? "UNIQUE " : ""
  const columns = index.config.columns.map((column) => renderIndexColumn(column, config.name)).join(", ")
  const where = index.config.where ? ` WHERE ${renderIndexSql(index.config.where, config.name)}` : ""
  return `CREATE ${unique}INDEX IF NOT EXISTS ${quoteIdentifier(index.config.name)} ON ${quoteIdentifier(config.name)} (${columns})${where};`
}

function renderTable(table: unknown) {
  const config = getTableConfig(table as never)
  // Execute ALTER TABLE on fresh databases too, preserving SQLite's stored SQL.
  const definitions = config.columns.filter((column) => !incrementalColumns.has(column)).map(renderColumn)

  for (const primaryKey of config.primaryKeys) {
    definitions.push(`PRIMARY KEY (${primaryKey.columns.map((column) => quoteIdentifier(column.name)).join(", ")})`)
  }

  for (const uniqueConstraint of config.uniqueConstraints) {
    definitions.push(`UNIQUE (${uniqueConstraint.columns.map((column) => quoteIdentifier(column.name)).join(", ")})`)
  }

  for (const foreignKey of config.foreignKeys) {
    // ALTER TABLE adds the reference together with its column (e.g. replay_run_id).
    if (foreignKey.reference().columns.some((column) => incrementalColumns.has(column))) continue
    definitions.push(renderForeignKey(foreignKey))
  }

  for (const check of config.checks) {
    definitions.push(renderCheck(config, check))
  }

  const tableSql = [
    `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(config.name)} (`,
    definitions.map((definition) => `  ${definition}`).join(",\n"),
    ");",
  ].join("\n")

  // Only emit indexes once the corresponding revision has added their columns.
  const indexSql = config.indexes
    // The v1 admission fragment installs this expression index with its triggers.
    .filter(({ config }) => config.name !== "session_panel_creation_tool_part_idx")
    .filter(({ config }) => !config.columns.some((column) => !isSql(column) && incrementalColumns.has(column)))
    .map((index) => renderIndex(config, index))

  return [tableSql, ...indexSql].join("\n")
}

class ApplicationSchemaRegistryError extends Error {
  constructor(
    readonly kind: "invalid_table" | "duplicate_table_name",
    readonly registryKey: string,
    readonly tableName?: string,
    options?: ErrorOptions,
  ) {
    super(
      kind === "invalid_table"
        ? `Application schema entry is not a SQLite table: ${registryKey}`
        : `Application schema contains duplicate physical table name ${tableName}: ${registryKey}`,
      options,
    )
    this.name = "ApplicationSchemaRegistryError"
  }
}

/**
 * Module namespace exports were historically enumerated in code-unit key order.
 * Keep that stable order for deterministic canonical SQLite DDL generation.
 */
export function collectTables(
  registry: Readonly<Record<string, AnySQLiteTable>> = ApplicationSchema,
): AnySQLiteTable[] {
  const tables: AnySQLiteTable[] = []
  const seen = new Set<string>()
  const entries = Object.entries(registry).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))

  for (const [registryKey, table] of entries) {
    let name: string
    try {
      name = tableName(table)
    } catch (cause) {
      throw new ApplicationSchemaRegistryError("invalid_table", registryKey, undefined, { cause })
    }
    if (seen.has(name)) {
      throw new ApplicationSchemaRegistryError("duplicate_table_name", registryKey, name)
    }
    seen.add(name)
    tables.push(table)
  }

  return tables
}

function generatedSchemaDdl() {
  return collectTables()
    .filter((table) => !incrementalTables.has(table))
    .map(renderTable)
    .join("\n\n")
}

// The frozen v1 trigger sits between these exact SQL fragments.
const STORAGE_EXTENSION_PREFIX = admission + dispatch
const STORAGE_EXTENSION_SUFFIX = artifacts + evidence + coordination + messages

const promptOwner = ApplicationSchema.SessionPromptOwnerTable
const inboxVariant = ApplicationSchema.SessionInboxItemTable.variant
const rsiGenerationVersionNotes = ApplicationSchema.RsiGenomeGenerationTable.version_notes
const incrementalColumns = new Set<Column>([
  ApplicationSchema.ArtifactSpaceEntryTable.subtitle_metrics_json,
  ApplicationSchema.InteractiveArtifactTable.mcp_tool_call_id,
  ApplicationSchema.BusPublicationOwnerTable.retain_history,
  ApplicationSchema.ProjectTable.replay_run_id,
  promptOwner.inbox_wake_seq,
  promptOwner.inbox_closing,
  promptOwner.active_input_message_id,
  inboxVariant,
  rsiGenerationVersionNotes,
  ApplicationSchema.RsiFrictionEventTable.occurrence_id,
  ApplicationSchema.RsiBudgetReservationTable.run_id,
  ApplicationSchema.ProviderUsageEventTable.project_id,
  ApplicationSchema.ProviderUsageEventTable.provider_activity_id,
  ApplicationSchema.ProviderUsageEventTable.step_ordinal,
  ApplicationSchema.ProviderUnmeasuredAttemptTable.provider_id,
  ApplicationSchema.ProviderUnmeasuredAttemptTable.model_id,
  ApplicationSchema.ProviderUnmeasuredAttemptTable.agent_id,
  ApplicationSchema.QuickNoteTable.revision,
])
const incrementalTables = new Set<AnySQLiteTable>([
  ApplicationSchema.GlobalUserMemoryNoteTable,
  ApplicationSchema.GlobalUserMemoryTable,
  ApplicationSchema.MemoryRolloutSummaryTable,
  ApplicationSchema.WelcomeSuggestionCacheTable,
  ApplicationSchema.RsiOperationTable,
  ApplicationSchema.ChannelDeliveryTable,
  ApplicationSchema.ChannelDeliveryRejectionTable,
  ApplicationSchema.RsiConversationMessageTable,
  ApplicationSchema.RsiConversationRevisionTable,
  ApplicationSchema.RsiActivationTable,
  ApplicationSchema.RsiBudgetReservationTable,
  ApplicationSchema.RsiUsageLinkTable,
  ApplicationSchema.RsiBudgetResolutionTable,
  ApplicationSchema.RsiRuntimeHealthEventTable,
  ApplicationSchema.RsiEventTable,
  ApplicationSchema.RsiGenomePointerTable,
  ApplicationSchema.RsiGenomeGenerationTable,
  ApplicationSchema.RsiFrictionEventTable,
  ApplicationSchema.RsiFamilyTable,
  ApplicationSchema.RsiCapsuleRevisionTable,
  ApplicationSchema.RsiEvaluationPlanTable,
  ApplicationSchema.RsiPlanMemberTable,
  ApplicationSchema.RsiCapsuleRunTable,
  ApplicationSchema.RsiSkillUsageEventTable,
  ApplicationSchema.RsiEvidenceEdgeTable,
  ApplicationSchema.RsiAuditLogTable,
  ApplicationSchema.ArtifactSpaceEntryTable,
  ApplicationSchema.ArtifactSpacePinTable,
  ApplicationSchema.ArtifactSpaceChangeTable,
  ApplicationSchema.ProviderUnmeasuredAttemptTable,
  ApplicationSchema.ProviderActivityAttemptTable,
])

// Only fresh databases read the live registry. Keep the original trigger text
// and position alongside the frozen v1 tables, indexes and FTS definitions.
export const OCV2_BASELINE_DDL =
  OCV2_V1_TABLES_AND_INDEXES +
  "\n\n" +
  STORAGE_EXTENSION_PREFIX +
  taskRootDispositionTrigger((request) => `json_extract(${request}.data, '$.tool') = 'wait'`) +
  STORAGE_EXTENSION_SUFFIX

// Cross-session recovery must see every claimant, including conflicting messages.
export const MESSAGE_ACTIVATION_INDEX_DDL = `CREATE INDEX IF NOT EXISTS message_activation_idx
  ON message (json_extract(data, '$.activationID'))
  WHERE json_extract(data, '$.activationID') IS NOT NULL;`

const INBOX_WAKE_DDL = `ALTER TABLE "session_prompt_owner" ADD COLUMN ${renderColumn(ApplicationSchema.SessionPromptOwnerTable.inbox_wake_seq)};`

const INBOX_CLOSING_DDL = `ALTER TABLE "session_prompt_owner" ADD COLUMN ${renderColumn(promptOwner.inbox_closing)};`

const PROMPT_ACTIVE_INPUT_DDL = `ALTER TABLE "session_prompt_owner" ADD COLUMN ${renderColumn(promptOwner.active_input_message_id)};`

export const PERMISSION_AUTO_REPLY_INDEX_DDL = `CREATE INDEX IF NOT EXISTS permission_auto_reply_idx
  ON bus_publication_outbox (project_id, json_extract(properties, '$.requestID'))
  WHERE event_type = 'permission.replied' AND json_type(properties, '$.autoReply') = 'true';`

const INBOX_VARIANT_DDL = `ALTER TABLE "session_inbox_item" ADD COLUMN ${renderColumn(inboxVariant)};`

const CROSS_SESSION_MEMORY_DDL = [
  renderTable(ApplicationSchema.GlobalUserMemoryNoteTable),
  renderTable(ApplicationSchema.GlobalUserMemoryTable),
  renderTable(ApplicationSchema.MemoryRolloutSummaryTable),
  `CREATE TRIGGER IF NOT EXISTS memory_rollout_fts_delete
AFTER DELETE ON memory_rollout_summary
FOR EACH ROW
BEGIN
  DELETE FROM memory_rollout_fts WHERE session_id = OLD.session_id;
END;`,
].join("\n\n")

export const PENDING_DELIVERY_INDEX_DDL = `CREATE INDEX IF NOT EXISTS message_pending_delivery_idx
  ON message (session_id) WHERE json_extract(data, '$.pendingDelivery') = 1;`

// A cancelled wait returns a completed Tool result without committing a park.
// Both the cited receipt and its siblings must carry the same strict control.
const TASK_WAIT_RECEIPT_TRIGGER = taskRootDispositionTrigger(
  (request, outcome) => `(
  json_extract(${request}.data, '$.tool') = 'wait'
  AND json_type(${outcome}.data, '$.metadata.opencorvusToolResultControl') IS 'object'
  AND json_extract(${outcome}.data, '$.metadata.opencorvusToolResultControl.kind') IS 'immediate_park'
  AND (SELECT count(*) FROM json_each(${outcome}.data, '$.metadata.opencorvusToolResultControl')) = 1
)`,
)

export const TASK_WAIT_RECEIPT_DDL = `DROP TRIGGER engine_task_root_ingress_disposition_insert;
${TASK_WAIT_RECEIPT_TRIGGER}`

// The unique sequence index already covers (task_id, execution_epoch, sequence).
// Input protection also runs inside part triggers, before a task is known.
const INPUT_REFERENCE_INDEX_DDL = `CREATE INDEX IF NOT EXISTS engine_task_root_ingress_source_id_idx
  ON engine_task_root_ingress (source_id);
CREATE INDEX IF NOT EXISTS protocol_event_input_message_idx
  ON protocol_event (json_extract(payload, '$.inputMessageID'))
  WHERE json_extract(payload, '$.inputMessageID') IS NOT NULL;`

const WELCOME_SUGGESTION_CACHE_DDL = renderTable(ApplicationSchema.WelcomeSuggestionCacheTable)

import { RSI_GENOME_DDL, RSI_AUDIT_AND_NOTES_DDL } from "./migrations/rsi-history-v15-v16"
import { RSI_REPLAY_OWNERSHIP_V19_DDL } from "./migrations/rsi-replay-ownership-v19"
import { BUS_RETENTION_V20_DDL } from "./migrations/bus-retention-v20"
import { RSI_CONVERSATION_V22_DDL } from "./migrations/rsi-conversation-v22"
import { CHANNEL_DELIVERY_V24_DDL } from "./migrations/channel-delivery-v24"
import { INCIDENT_INDEX_V25_DDL } from "./migrations/incident-index-v25"
import { RSI_CONVERGENCE_SCALABILITY_V26_DDL } from "./migrations/rsi-convergence-scalability-v26"
import { MCP_APP_CALL_BINDING_DDL } from "./migrations/mcp-app-call-binding-and-retire-memory-embedding-v23"
import { RSI_EVALUATION_V18_DDL } from "./migrations/rsi-evaluation-v18"
import { RSI_AUTHORITY_V17_DDL } from "./migrations/rsi-authority-v17"
export { RSI_GENOME_DDL, RSI_AUDIT_AND_NOTES_DDL }

export const SCHEMA_DDL = [
  generatedSchemaDdl(),
  DERIVED_INDEX_DDL,
  STORAGE_EXTENSION_PREFIX + STORAGE_EXTENSION_SUFFIX,
  MESSAGE_ACTIVATION_INDEX_DDL,
  INBOX_WAKE_DDL,
  INBOX_CLOSING_DDL,
  PROMPT_ACTIVE_INPUT_DDL,
  PERMISSION_AUTO_REPLY_INDEX_DDL,
  INBOX_VARIANT_DDL,
  CROSS_SESSION_MEMORY_DDL,
  PENDING_DELIVERY_INDEX_DDL,
  TASK_WAIT_RECEIPT_TRIGGER,
  INPUT_REFERENCE_INDEX_DDL,
  WELCOME_SUGGESTION_CACHE_DDL,
  RSI_GENOME_DDL,
  RSI_AUDIT_AND_NOTES_DDL,
  RSI_AUTHORITY_V17_DDL,
  RSI_EVALUATION_V18_DDL,
  RSI_REPLAY_OWNERSHIP_V19_DDL,
  BUS_RETENTION_V20_DDL,
  RSI_CONVERSATION_V22_DDL,
  MCP_APP_CALL_BINDING_DDL,
  CHANNEL_DELIVERY_V24_DDL,
  INCIDENT_INDEX_V25_DDL,
  RSI_CONVERGENCE_SCALABILITY_V26_DDL,
  RSI_RECEIPTS_V27_DDL,
  ARTIFACT_SPACE_V28_DDL,
  ARTIFACT_SPACE_COHERENCE_V29_DDL,
  PROVIDER_USAGE_PROJECT_ATTRIBUTION_V33_DDL,
  PROVIDER_UNMEASURED_ATTEMPT_V34_DDL,
  USAGE_ATTRIBUTION_DIMENSIONS_V35_DDL,
  CHANNEL_DELIVERY_REJECTION_V37_DDL,
  DISPATCH_CANCELLED_OUTCOME_V38_DDL,
  RSI_DELETION_INDEXES_V39_DDL,
  PEER_CHANGE_RETIREMENT_V40_DDL,
  QUICK_NOTE_REVISION_V41_DDL,
  PERMISSION_NESTED_OWNER_V42_DDL,
  MISSION_DRAFT_DISPATCH_IMPORT_V43_DDL,
  PROVIDER_ACTIVITY_ATTEMPT_V44_DDL,
].join("\n\n")
