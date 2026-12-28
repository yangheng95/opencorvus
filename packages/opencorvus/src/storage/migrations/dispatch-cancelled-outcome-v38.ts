import { dispatch } from "../ddl-dispatch"

const TRIGGER_START = "CREATE TRIGGER IF NOT EXISTS engine_dispatch_settlement_insert"
const TRIGGER_END =
  "  SELECT RAISE(ABORT, 'engine_artifact: dispatch settlement requires exact final outcome and lineage authority');\nEND;"

function buildDispatchSettlementTriggerV38(): string {
  const start = dispatch.indexOf(TRIGGER_START)
  const end = dispatch.indexOf(TRIGGER_END, start)
  if (start < 0 || end < 0) {
    throw new Error("Could not locate baseline engine_dispatch_settlement_insert trigger in ddl-dispatch.ts")
  }
  const baseTrigger = dispatch.slice(start, end + TRIGGER_END.length)
  const withKind = baseTrigger.replace(
    "'terminal_success','domain_incomplete','domain_blocked','coordination','partial','infrastructure_failure'",
    "'terminal_success','domain_incomplete','domain_blocked','coordination','partial','cancelled','infrastructure_failure'",
  )
  const withKeys = withKind.replace(
    "'recovery_authority','error_name','failure_issues','infrastructure_error','worker_turn'",
    "'recovery_authority','error_name','failure_issues','infrastructure_error','worker_turn','actor','source','reason','request_id'",
  )
  const infraAnchor =
    "      OR (\n        json_extract(NEW.payload, '$.outcome.kind') = 'infrastructure_failure'\n        AND json_type(NEW.payload, '$.outcome.operation') = 'text'"
  if (!withKeys.includes(infraAnchor) || withKind === baseTrigger || withKeys === withKind) {
    throw new Error("Failed to derive v38 engine_dispatch_settlement_insert trigger from baseline")
  }
  const cancelledBranch = `      OR (
        json_extract(NEW.payload, '$.outcome.kind') = 'cancelled'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome')) IN (5,6,7)
        AND length(json_extract(NEW.payload, '$.outcome.session_id')) BETWEEN 1 AND 512
        AND json_extract(NEW.payload, '$.outcome.actor') IN ('user','orchestrator')
        AND json_extract(NEW.payload, '$.outcome.source') = 'engine.child_execution_abort'
        AND json_type(NEW.payload, '$.outcome.reason') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.reason')) BETWEEN 1 AND 4096
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome') field
          WHERE field.key NOT IN ('kind','session_id','actor','source','reason','request_id','final_message_id')
        )
        AND (
          json_type(NEW.payload, '$.outcome.request_id') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.request_id') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.request_id')) BETWEEN 1 AND 512
          )
        )
        AND (
          json_type(NEW.payload, '$.outcome.final_message_id') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.final_message_id') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.final_message_id')) BETWEEN 1 AND 512
          )
        )
      )
`
  return withKeys.replace(infraAnchor, cancelledBranch + infraAnchor)
}

export const ENGINE_DISPATCH_SETTLEMENT_INSERT_V38_TRIGGER = buildDispatchSettlementTriggerV38()

export const DISPATCH_CANCELLED_OUTCOME_V38_DDL = `DROP TRIGGER IF EXISTS engine_dispatch_settlement_insert;
${ENGINE_DISPATCH_SETTLEMENT_INSERT_V38_TRIGGER}`
