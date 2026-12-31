import { QUICK_NOTE_REVISION_V41_DDL } from "./quick-note-revision-v41"
import { PERMISSION_NESTED_OWNER_V42_SQL } from "./permission-nested-owner-v42"
import { MISSION_DRAFT_DISPATCH_IMPORT_V43_SQL } from "./mission-draft-dispatch-import-v43"
import { PROVIDER_ACTIVITY_ATTEMPT_V44_SQL } from "./provider-activity-attempt-v44"
import { PEER_CHANGE_RETIREMENT_V40_SQL } from "./peer-change-retirement-v40"
import { DELETION_AND_PROTOCOL_INDEXES_V39_DDL } from "./deletion-and-protocol-indexes-v39"
import { DISPATCH_CANCELLED_OUTCOME_V38_DDL } from "./dispatch-cancelled-outcome-v38"
import {
  STRUCTURAL_INTEGRITY_AND_DELIVERY_V37_DDL,
  migrateStructuralIntegrityAndDeliveryV37,
} from "./structural-integrity-and-delivery-v37"
import {
  PROVIDER_UNMEASURED_ATTEMPT_V34_DDL,
  migrateProviderUnmeasuredAttemptV34,
} from "./provider-unmeasured-attempt-v34"
import {
  USAGE_ATTRIBUTION_DIMENSIONS_V35_DDL,
  migrateUsageAttributionDimensionsV35,
} from "./usage-attribution-dimensions-v35"
import {
  AUTOMATION_ARCHIVE_AND_SIDE_CHAT_INHERITED_V36_DDL,
  migrateAutomationArchiveAndSideChatInheritedV36,
} from "./automation-archive-and-side-chat-inherited-v36"
import {
  PROVIDER_USAGE_PROJECT_ATTRIBUTION_V33_DDL,
  migrateProviderUsageProjectAttributionV33,
} from "./provider-usage-project-attribution-v33"
import { EVENT_POLICY_BLOCKED_V31_DDL } from "./event-policy-blocked-v31"
import { migrateEngineArtifactMediaTypeOrderV32 } from "./engine-artifact-media-type-order-v32"
import { migrateSkillBaselineV30 } from "./skill-baseline-canonical-v30"
import { ARTIFACT_SPACE_COHERENCE_V29_DDL, migrateArtifactSpaceCoherenceV29 } from "./artifact-space-coherence-v29"
import { RSI_RECEIPTS_V27_DDL } from "./rsi-receipts-v27"
import { ARTIFACT_SPACE_V28_DDL, migrateArtifactSpaceV28 } from "./artifact-space-v28"
import { CHANNEL_DELIVERY_V24_DDL } from "./channel-delivery-v24"
import { INCIDENT_INDEX_V25_DDL } from "./incident-index-v25"
import { RSI_CONVERGENCE_SCALABILITY_V26_DDL } from "./rsi-convergence-scalability-v26"
import {
  INBOX_WAKE_DDL,
  INBOX_CLOSING_DDL,
  PROMPT_ACTIVE_INPUT_DDL,
  INBOX_VARIANT_DDL,
  CROSS_SESSION_MEMORY_DDL,
  WELCOME_SUGGESTION_CACHE_DDL,
  INPUT_REFERENCE_INDEX_DDL,
} from "./platform-history-v3-v14"
import { MCP_APP_CALL_BINDING_AND_RETIRE_MEMORY_EMBEDDING_V23_DDL } from "./mcp-app-call-binding-and-retire-memory-embedding-v23"
import { RSI_CONVERSATION_V22_DDL } from "./rsi-conversation-v22"
import { BUS_RETENTION_V20_DDL } from "./bus-retention-v20"
import { RSI_REPLAY_OWNERSHIP_V19_DDL } from "./rsi-replay-ownership-v19"
import { RSI_EVALUATION_V18_DDL } from "./rsi-evaluation-v18"
import { prepareRsiDevV15, migrateRsiAuthorityV17, RSI_AUTHORITY_V17_DDL } from "./rsi-authority-v17"
import {
  MESSAGE_ACTIVATION_INDEX_DDL,
  OCV2_BASELINE_DDL,
  PENDING_DELIVERY_INDEX_DDL,
  PERMISSION_AUTO_REPLY_INDEX_DDL,
  RSI_AUDIT_AND_NOTES_DDL,
  RSI_GENOME_DDL,
  TASK_WAIT_RECEIPT_DDL,
} from "../ddl"
import type { SchemaMigration } from "../schema-migration"

/**
 * Clean OCV2 SQLite baseline registry (PRAGMA application_id = 0x4F435632, user_version = 1).
 * Pre-OCV2 legacy databases (application_id = 0) are archived atomically into
 * `legacy-backups/` and cleanly rebuilt in-place from SCHEMA_DDL on open.
 * Future evolutions from OCV2 v1 onward append lightweight incremental `sql` revisions here.
 */
const throughV36: readonly SchemaMigration[] = [
  { version: 1, name: "Clean OCV2 SQLite baseline", ddl: OCV2_BASELINE_DDL },
  { version: 2, name: "Index task activation messages", sql: MESSAGE_ACTIVATION_INDEX_DDL },
  { version: 3, name: "Scope inbox wake requests to the current prompt owner", sql: INBOX_WAKE_DDL },
  { version: 4, name: "Distinguish inbox wakes accepted during prompt release", sql: INBOX_CLOSING_DDL },
  { version: 5, name: "Bind the executing input to its physical prompt generation", sql: PROMPT_ACTIVE_INPUT_DDL },
  { version: 6, name: "Index automatic permission replies by project and request", sql: PERMISSION_AUTO_REPLY_INDEX_DDL },
  { version: 7, name: "Preserve requested model variants in queued session turns", sql: INBOX_VARIANT_DDL },
  {
    version: 8,
    name: "Add progressive cross-session rollout summaries and global user memory",
    sql: CROSS_SESSION_MEMORY_DDL,
  },
  { version: 9, name: "Index pending message deliveries by session", sql: PENDING_DELIVERY_INDEX_DDL },
  {
    version: 10,
    name: "Settle task waits with an already accepted exact due ingress",
    sql: `
      INSERT INTO engine_task_wait_settlement (wait_id, ingress_id, disposition, time_created)
      SELECT w.id, i.id, 'due_ingress_accepted', i.time_accepted
      FROM engine_task_wait_registration w
      JOIN engine_task_root_ingress creator ON creator.id = w.creator_ingress_id
      JOIN engine_task_root_ingress i ON i.task_id = w.task_id AND i.project_id = w.project_id
        AND i.execution_epoch = w.execution_epoch AND i.sequence > creator.sequence
        AND i.source = 'inline' AND i.source_id = w.id
      WHERE NOT EXISTS (SELECT 1 FROM engine_task_wait_settlement s WHERE s.wait_id = w.id)
        AND i.time_accepted >= w.due_at
        AND json_valid(i.inline_payload)
        AND json_extract(i.inline_payload, '$.taskWaitWake.jobID') = w.id
        AND json_extract(i.inline_payload, '$.taskWaitWake.fireID') = w.id
        AND json_type(i.inline_payload, '$.taskWaitWake.dueAt') = 'integer'
        AND json_extract(i.inline_payload, '$.taskWaitWake.dueAt') = w.due_at;
    `,
  },
  { version: 11, name: "Require committed park control for Task wait decisions", sql: TASK_WAIT_RECEIPT_DDL },
  {
    version: 12,
    name: "Bind active conversation goals to the observed assistant settlement order",
    sql: `
      INSERT INTO session_event(session_id, seq, kind, ref_id, payload, time_created)
      SELECT s.id, coalesce((SELECT max(seq) FROM session_event WHERE session_id=s.id), 0) + 1,
        'session_control', r.id, json_object('control_kind', 'goal_reply_boundary', 'through_seq',
          coalesce((SELECT min(seq) - 1 FROM session_event
            WHERE session_id=s.id AND kind='assistant_turn'
              AND json_extract(payload, '$.completed_at') >= r.emitted_at),
            (SELECT max(seq) FROM session_event WHERE session_id=s.id AND kind='assistant_turn'), 0)),
        r.emitted_at
      FROM protocol_event r JOIN session s ON s.id=r.aggregate_id
      WHERE r.aggregate_type='session'
        AND (r.type='continuous_goal.created' OR
          (r.type='continuous_goal.updated' AND json_extract(r.payload,'$.input.status')='active'))
        AND NOT EXISTS (SELECT 1 FROM protocol_event e
          WHERE e.aggregate_type='session' AND e.aggregate_id=s.id
            AND (e.type='session.deleted' OR
              (e.type IN ('continuous_goal.created','continuous_goal.updated') AND e.seq>r.seq)));
    `,
  },
  { version: 13, name: "Index message references for input protection", sql: INPUT_REFERENCE_INDEX_DDL },
  {
    version: 14,
    name: "Add welcome page quick-start suggestion cache",
    sql: WELCOME_SUGGESTION_CACHE_DDL,
  },
  {
    version: 15,
    name: "Add RSI-native Gateway Genome lineage, friction ledger, eval bank, and skill telemetry",
    sql: RSI_GENOME_DDL,
  },
  {
    version: 16,
    name: "Add RSI generation version notes and durable audit log",
    sql: RSI_AUDIT_AND_NOTES_DDL,
  },
  {
    version: 17,
    name: "RSI publication authority and durable accounting",
    prepare: { beforeVersion: 16, run: prepareRsiDevV15 },
    sql: RSI_AUTHORITY_V17_DDL,
    migrate: migrateRsiAuthorityV17,
  },
  {
    version: 18,
    name: "Frozen evaluation plans, occurrences and attributed Skill loads",
    sql: RSI_EVALUATION_V18_DDL,
  },
  { version: 19, name: "Bind isolated replay projects to their durable run", sql: RSI_REPLAY_OWNERSHIP_V19_DDL },
  { version: 20, name: "Scope projection retention and peer change cursors", sql: BUS_RETENTION_V20_DDL },
  {
    version: 21,
    name: "Quarantine workspace qualifications interrupted by unavailable user input",
    sql: `
      UPDATE rsi_capsule_revision SET state='quarantined'
      WHERE state='eligible' AND json_extract(verifier_ref,'$.kind')='workspace'
        AND id IN (
          SELECT member.revision_id
          FROM rsi_evaluation_plan plan
          JOIN rsi_plan_member member ON member.plan_id=plan.id
          JOIN rsi_capsule_run run ON run.plan_id=plan.id AND run.pair_id=member.pair_id
          JOIN project p ON p.replay_run_id=run.id
          JOIN session s ON s.project_id=p.id
          JOIN message m ON m.session_id=s.id
          JOIN tool_part_request q ON q.message_id=m.id
          JOIN tool_part_outcome o ON o.request_part_id=q.id
          WHERE plan.purpose='qualification' AND plan.state='passed' AND run.state IN ('pass','fail')
            AND json_extract(o.data,'$.outcome')='failed'
            AND json_extract(o.data,'$.failure.name')='QuestionUnavailableError'
        );
    `,
  },
  { version: 22, name: "Add durable RSI Gateway evolution conversation transcript", sql: RSI_CONVERSATION_V22_DDL },
  {
    version: 23,
    name: "Bind MCP App artifacts to tool calls and retire unused memory embeddings",
    sql: MCP_APP_CALL_BINDING_AND_RETIRE_MEMORY_EMBEDDING_V23_DDL,
  },
  { version: 24, name: "Persist channel delivery parts and provider receipts", sql: CHANNEL_DELIVERY_V24_DDL },
  { version: 25, name: "Index infrastructure incidents for Task boards", sql: INCIDENT_INDEX_V25_DDL },
  {
    version: 26,
    name: "Add RSI budget resolution ledger and scalability indexes",
    sql: RSI_CONVERGENCE_SCALABILITY_V26_DDL,
  },
  { version: 27, name: "Bind late-priced RSI receipts and track conversation revisions", sql: RSI_RECEIPTS_V27_DDL },
  {
    version: 28,
    name: "Add Artifact Space aggregated index, pins, and full-text search",
    sql: ARTIFACT_SPACE_V28_DDL,
    migrate: migrateArtifactSpaceV28,
  },
  {
    version: 29,
    name: "Reconcile Artifact Space ownership, pins, subtitle metrics and committed changes",
    sql: ARTIFACT_SPACE_COHERENCE_V29_DDL,
    prepare: {
      beforeVersion: 28,
      run(sqlite) { sqlite.exec("CREATE TEMP TABLE space_defer_to_v29 (id INTEGER)") },
    },
    migrate: migrateArtifactSpaceCoherenceV29,
  },
  { version: 30, name: "Canonical ordered skill surface baselines", migrate: migrateSkillBaselineV30 },
  {
    version: 31,
    name: "Record policy-blocked event fire dispositions without retry",
    sql: EVENT_POLICY_BLOCKED_V31_DDL,
  },
  {
    version: 32,
    name: "Canonicalize engine artifact catalog resource media types to UTF-16 code-unit order",
    migrate: migrateEngineArtifactMediaTypeOrderV32,
  },
  {
    version: 33,
    name: "Persist project attribution on provider usage events and close legacy open timed assistant parts",
    sql: PROVIDER_USAGE_PROJECT_ATTRIBUTION_V33_DDL,
    migrate: migrateProviderUsageProjectAttributionV33,
  },
  {
    version: 34,
    name: "Persist content-free unmeasured interrupted provider attempts across session deletion",
    sql: PROVIDER_UNMEASURED_ATTEMPT_V34_DDL,
    migrate: migrateProviderUnmeasuredAttemptV34,
  },
  {
    version: 35,
    name: "Persist provider activity step identity on usage events and non-content model dimensions on unmeasured attempts",
    sql: USAGE_ATTRIBUTION_DIMENSIONS_V35_DDL,
    migrate: migrateUsageAttributionDimensionsV35,
  },
  {
    version: 36,
    name: "Record distinct target_archived automation dispositions and reconcile dangling side-chat inherited message IDs",
    sql: AUTOMATION_ARCHIVE_AND_SIDE_CHAT_INHERITED_V36_DDL,
    migrate: migrateAutomationArchiveAndSideChatInheritedV36,
  },
]

export const DATABASE_MIGRATIONS: readonly SchemaMigration[] = [
  ...throughV36,
  {
    version: 37,
    name: "Enforce memory ownership, consolidate revision indexes, and retain delivery rejections",
    // Build the declarative target from shipped definitions, independent of the live Drizzle registry.
    ddl: [...throughV36.map((step) => step.ddl ?? step.sql), STRUCTURAL_INTEGRITY_AND_DELIVERY_V37_DDL].join("\n;\n"),
    migrate: migrateStructuralIntegrityAndDeliveryV37,
  },
  {
    version: 38,
    name: "Admit targeted worker cancellation outcome on dispatch settlement",
    sql: DISPATCH_CANCELLED_OUTCOME_V38_DDL,
  },
  {
    version: 39,
    name: "Index project and session deletion references and sparsify protocol event correlations",
    sql: DELETION_AND_PROTOCOL_INDEXES_V39_DDL,
  },
  {
    version: 40,
    name: "Retire peer invalidations for physically deleted Project generations",
    sql: PEER_CHANGE_RETIREMENT_V40_SQL,
  },
  {
    version: 41,
    name: "Add optimistic concurrency revision counter to QuickNote entries",
    sql: QUICK_NOTE_REVISION_V41_DDL,
  },
  {
    version: 42,
    name: "Persist owning parent ToolPart identity for nested permission requests",
    sql: PERMISSION_NESTED_OWNER_V42_SQL,
  },
  {
    version: 43,
    name: "Admit dispatched Mission draft creation receipts on snapshot import",
    sql: MISSION_DRAFT_DISPATCH_IMPORT_V43_SQL,
  },
  {
    version: 44,
    name: "Persist physical provider activity attempt ordinals across retries and recovery",
    sql: PROVIDER_ACTIVITY_ATTEMPT_V44_SQL,
  },
  {
    // Data-only version boundary. Existing string answers are already canonical.
    // Never rewrite immutable answers or guess which whitespace was intended.
    version: 45,
    name: "Admit literal question text equal to an option value in durable replies",
  },
]
