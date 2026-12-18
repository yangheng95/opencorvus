// Keep the physical history independent of the current application schema.
export const RSI_EVALUATION_V18_DDL = `ALTER TABLE rsi_eval_capsule
RENAME TO rsi_capsule_v16;

ALTER TABLE rsi_skill_telemetry
RENAME TO rsi_skill_v16;

ALTER TABLE rsi_friction_event
ADD COLUMN occurrence_id TEXT;

CREATE UNIQUE INDEX rsi_signal
ON rsi_friction_event(
  project_id, occurrence_id, kind, fingerprint
)
WHERE occurrence_id IS NOT NULL;

CREATE TABLE rsi_family (
  id TEXT PRIMARY KEY NOT NULL,

  bucket TEXT NOT NULL CHECK(bucket IN (
    'hot','anchor_holdout','ood_holdout','meta_holdout'
  ))
) STRICT;

CREATE TABLE rsi_capsule_revision (
  id TEXT PRIMARY KEY NOT NULL,
  scope_key TEXT NOT NULL,
  family_id TEXT NOT NULL REFERENCES rsi_family(id),
  rev INTEGER NOT NULL CHECK(rev > 0),

  spec_ref TEXT NOT NULL,
  verifier_ref TEXT NOT NULL,

  state TEXT NOT NULL CHECK(state IN (
    'draft','eligible','quarantined','retired'
  )),

  expires_ms INTEGER NOT NULL,

  UNIQUE(scope_key, family_id, rev)
) STRICT;

CREATE UNIQUE INDEX rsi_live_revision
ON rsi_capsule_revision(scope_key, family_id)
WHERE state = 'eligible';

CREATE TABLE rsi_evaluation_plan (
  id TEXT PRIMARY KEY NOT NULL,
  op_id TEXT NOT NULL REFERENCES rsi_operation(id),

  purpose TEXT NOT NULL CHECK(purpose IN (
    'publication','qualification','ablation',
    'meta','search'
  )),

  frozen TEXT NOT NULL CHECK(json_valid(frozen)),
  deadline_ms INTEGER NOT NULL,
  cap_micro INTEGER NOT NULL CHECK(cap_micro >= 0),

  state TEXT NOT NULL CHECK(state IN (
    'sealed','running','draining',
    'passed','regressed','insufficient',
    'flaky','infra','timeout','cancelled','budget'
  ))
) STRICT;

CREATE INDEX rsi_plan_op
ON rsi_evaluation_plan(op_id, state);

CREATE TABLE rsi_plan_member (
  plan_id TEXT NOT NULL REFERENCES rsi_evaluation_plan(id),
  pair_id TEXT NOT NULL,

  revision_id TEXT NOT NULL
    REFERENCES rsi_capsule_revision(id),

  context_ref TEXT NOT NULL,
  repeats INTEGER NOT NULL CHECK(repeats IN (1,3,5)),

  PRIMARY KEY(plan_id, pair_id)
) STRICT;

CREATE TABLE rsi_capsule_run (
  id TEXT PRIMARY KEY NOT NULL,
  plan_id TEXT NOT NULL,
  pair_id TEXT NOT NULL,

  arm TEXT NOT NULL CHECK(arm IN ('base','candidate')),
  rep INTEGER NOT NULL CHECK(rep > 0),
  attempt INTEGER NOT NULL CHECK(attempt IN (1,2)),

  session_id TEXT UNIQUE,

  state TEXT NOT NULL CHECK(state IN (
    'queued','running','pass','fail',
    'infra','timeout','cancelled','budget'
  )),

  evidence_ref TEXT,
  started_ms INTEGER,
  ended_ms INTEGER,

  UNIQUE(plan_id, pair_id, arm, rep, attempt),

  FOREIGN KEY(plan_id, pair_id)
    REFERENCES rsi_plan_member(plan_id, pair_id)
) STRICT;

ALTER TABLE rsi_budget_reservation
ADD COLUMN run_id TEXT REFERENCES rsi_capsule_run(id);

CREATE INDEX rsi_run_cost
ON rsi_budget_reservation(run_id);

CREATE TABLE rsi_skill_usage_event (
  session_id TEXT NOT NULL,
  part_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,

  activation_id TEXT NOT NULL,
  bundle_oid TEXT NOT NULL,
  skill_name TEXT NOT NULL,

  outcome_seq INTEGER NOT NULL CHECK(outcome_seq > 0),
  evidence_ref TEXT NOT NULL,

  PRIMARY KEY(session_id, part_id),

  FOREIGN KEY(scope_key, activation_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE INDEX rsi_skill_turn
ON rsi_skill_usage_event(
  scope_key, bundle_oid, occurrence_id
);

CREATE TABLE rsi_evidence_edge (
  op_id TEXT NOT NULL REFERENCES rsi_operation(id),
  src TEXT NOT NULL,
  rel TEXT NOT NULL,
  dst TEXT NOT NULL,

  PRIMARY KEY(op_id, src, rel, dst)
) STRICT;

CREATE INDEX rsi_evidence_back
ON rsi_evidence_edge(dst, rel, src);

CREATE INDEX rsi_evidence_forward
ON rsi_evidence_edge(src, rel, dst);

-- An old pass streak proves neither isolation nor authorization. Retain the
-- original row and its oracle, and require fresh qualification in development.
INSERT INTO rsi_family(id,bucket)
SELECT DISTINCT 'v16:' || fingerprint, 'hot' FROM rsi_capsule_v16
WHERE json_valid(oracle) AND length(trim(task_prompt)) > 0;

INSERT INTO rsi_capsule_revision(id,scope_key,family_id,rev,spec_ref,verifier_ref,state,expires_ms)
SELECT 'v16:' || id, scope_key, 'v16:' || fingerprint,
       row_number() OVER (PARTITION BY scope_key,fingerprint ORDER BY time_created,id),
       json_object('archive','rsi_capsule_v16','id',id,'sourceSessionID',source_session_id,
                   'exposure','unknown','prompt',task_prompt,'baseCommit',base_git_commit),
       oracle, 'draft', time_updated + 2592000000
FROM rsi_capsule_v16 WHERE json_valid(oracle) AND length(trim(task_prompt)) > 0;`
