export const RSI_CONVERGENCE_SCALABILITY_V26_DDL = `CREATE TABLE rsi_budget_resolution (
  id TEXT PRIMARY KEY NOT NULL,
  call_id TEXT NOT NULL REFERENCES rsi_budget_reservation(call_id),
  scope_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('settle_uncertain', 'acknowledge_overrun')),
  resolved_micro INTEGER CHECK(resolved_micro IS NULL OR resolved_micro BETWEEN 0 AND 9007199254740991),
  reason TEXT NOT NULL CHECK(length(trim(reason)) > 0),
  actor TEXT NOT NULL CHECK(length(trim(actor)) > 0),
  created_ms INTEGER NOT NULL,
  UNIQUE(call_id, kind),
  CHECK(kind != 'settle_uncertain' OR resolved_micro IS NOT NULL)
) STRICT;

CREATE INDEX rsi_budget_resolution_scope
ON rsi_budget_resolution(scope_key, kind, created_ms);

CREATE INDEX rsi_run_queued
ON rsi_capsule_run(plan_id)
WHERE state = 'queued';

CREATE INDEX rsi_plan_member_revision
ON rsi_plan_member(revision_id, plan_id, pair_id);

CREATE INDEX rsi_operation_scope_kind_updated
ON rsi_operation(scope_key, kind, updated_ms DESC, id);

CREATE INDEX rsi_operation_scope_non_observe
ON rsi_operation(scope_key, updated_ms DESC, id)
WHERE kind NOT IN ('import', 'observe');`
