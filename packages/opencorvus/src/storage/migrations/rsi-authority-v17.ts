import { Database as SQLite } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { Decimal } from "decimal.js"
import { SchemaMigrationError } from "../schema-migration"
import { readSchemaObjects } from "../schema-contract"
import { RSI_GENOME_DDL, RSI_AUDIT_AND_NOTES_DDL } from "./rsi-history-v15-v16"

export const RSI_AUTHORITY_V17_DDL = `ALTER TABLE rsi_genome_pointer
RENAME TO rsi_pointer_v16;

CREATE TABLE rsi_operation (
  id TEXT PRIMARY KEY NOT NULL,
  scope_key TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  idem TEXT NOT NULL,
  kind TEXT NOT NULL,

  request TEXT NOT NULL CHECK(json_valid(request)),
  basis TEXT CHECK(basis IS NULL OR json_valid(basis)),

  state TEXT NOT NULL CHECK(state IN (
    'queued','running','cancelling','reconciling',
    'activated','staged','promoted','superseded',
    'rejected','cancelled','failed','conflict',
    'noop','done'
  )),

  phase TEXT NOT NULL,
  result TEXT CHECK(result IS NULL OR json_valid(result)),
  commit_sha TEXT,

  lease_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  due_ms INTEGER NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,

  UNIQUE(scope_key, idem),
  UNIQUE(scope_key, id)
) STRICT;

CREATE UNIQUE INDEX rsi_pending
ON rsi_operation(scope_key)
WHERE state = 'staged';

CREATE INDEX rsi_ready
ON rsi_operation(state, due_ms, scope_key, id);

CREATE INDEX rsi_trace
ON rsi_operation(correlation_id, id);

CREATE TABLE rsi_activation (
  id TEXT PRIMARY KEY NOT NULL,
  scope_key TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  prior_id TEXT,
  recovery_id TEXT,

  UNIQUE(scope_key, id),

  FOREIGN KEY(scope_key, id)
    REFERENCES rsi_operation(scope_key, id),

  FOREIGN KEY(scope_key, prior_id)
    REFERENCES rsi_activation(scope_key, id),

  FOREIGN KEY(scope_key, recovery_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE INDEX rsi_history
ON rsi_activation(scope_key, commit_sha);

CREATE TABLE rsi_genome_pointer (
  scope_key TEXT PRIMARY KEY NOT NULL,

  project_id TEXT UNIQUE
    REFERENCES project(id) ON DELETE CASCADE,

  repo_path TEXT NOT NULL,
  active_id TEXT NOT NULL,
  rev INTEGER NOT NULL CHECK(rev >= 1),

  policy TEXT NOT NULL CHECK(json_valid(policy)),

  daily_micro INTEGER NOT NULL
    CHECK(daily_micro BETWEEN 0 AND 9007199254740991),

  CHECK(
    (project_id IS NULL AND scope_key = 'global')
    OR
    (project_id IS NOT NULL
     AND length(project_id) > 0
     AND scope_key = 'project:' || project_id)
  ),

  FOREIGN KEY(scope_key, active_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE TABLE rsi_budget_reservation (
  call_id TEXT PRIMARY KEY NOT NULL,

  op_id TEXT NOT NULL REFERENCES rsi_operation(id),
  step_key TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt > 0),

  day TEXT NOT NULL
    CHECK(length(day) = 10 AND day IS date(day)),

  cap_micro INTEGER NOT NULL
    CHECK(cap_micro BETWEEN 0 AND 9007199254740991),

  quote TEXT NOT NULL CHECK(json_valid(quote)),

  state TEXT NOT NULL CHECK(state IN (
    'opening','held','sent','uncertain',
    'settled','released'
  )),

  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,

  UNIQUE(op_id, step_key, attempt)
) STRICT;

CREATE INDEX rsi_day
ON rsi_budget_reservation(day, op_id, state);

CREATE TABLE rsi_usage_link (
  usage_id TEXT PRIMARY KEY NOT NULL
    REFERENCES provider_usage_event(id),

  call_id TEXT NOT NULL UNIQUE
    REFERENCES rsi_budget_reservation(call_id),

  micro INTEGER
    CHECK(micro BETWEEN 0 AND 9007199254740991)
) STRICT;

CREATE TABLE rsi_runtime_health_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,

  activation_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,

  class TEXT NOT NULL CHECK(class IN (
    'verified','boot','resolve','contract','hook',
    'provider','sandbox','cancel','task',
    'unattributed','stale'
  )),

  evidence_ref TEXT NOT NULL,
  time_ms INTEGER NOT NULL,

  UNIQUE(activation_id, occurrence_id, scope_key),

  FOREIGN KEY(scope_key, activation_id)
    REFERENCES rsi_activation(scope_key, id)
) STRICT;

CREATE INDEX rsi_streak
ON rsi_runtime_health_event(activation_id, seq);

CREATE TABLE rsi_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,

  audit_id TEXT NOT NULL UNIQUE
    REFERENCES rsi_audit_log(id) ON DELETE CASCADE,

  op_id TEXT REFERENCES rsi_operation(id),

  kind TEXT NOT NULL CHECK(kind IN (
    'history','audit','stage','activate',
    'rollback','breaker','supersede'
  )),

  CHECK(op_id IS NOT NULL OR kind = 'history')
) STRICT;

CREATE INDEX rsi_event_op
ON rsi_event(op_id, seq);

CREATE INDEX rsi_audit_page
ON rsi_audit_log(scope_key, time_created, id);

INSERT INTO rsi_event(audit_id, kind)
SELECT id, 'history'
FROM rsi_audit_log
ORDER BY time_created, id;
`

function required(detail: string): never {
  throw new SchemaMigrationError("SCHEMA_MIGRATION_REQUIRED", detail)
}

export function prepareRsiDevV15(db: SQLite) {
  const reference = new SQLite(":memory:")
  try {
    reference.exec(RSI_GENOME_DDL)
    const notes = db
      .query("pragma table_info(rsi_genome_generation)")
      .all()
      .some((c) => (c as { name: string }).name === "version_notes")
    const audit = readSchemaObjects(db).some((o) => o.name === "rsi_audit_log")
    if (audit) reference.exec(RSI_AUDIT_AND_NOTES_DDL.split(";").slice(1).join(";"))
    if (notes) {
      const col = db
        .query(
          "select type, [notnull], dflt_value from pragma_table_info('rsi_genome_generation') where name='version_notes'",
        )
        .get() as { type: string; notnull: number; dflt_value: string }
      if (col.type.toLowerCase() !== "text" || !col.notnull || col.dflt_value !== "''")
        required("Unknown version_notes definition")
      try {
        db.exec(`CREATE TEMP TABLE rsi_saved_notes AS SELECT rowid AS original_rowid, scope_key, commit_sha, version_notes FROM rsi_genome_generation;
 ALTER TABLE rsi_genome_generation DROP COLUMN version_notes;`)
      } catch {
        required("Unsupported early version_notes dependencies")
      }
    }
    const shape = (sql: SQLite) =>
      readSchemaObjects(sql)
        .filter((o) => o.table_name.startsWith("rsi_"))
        .map((o) => [o.name, o.sql?.replace(/\s+/g, " ")])
    if (JSON.stringify(shape(reference)) !== JSON.stringify(shape(db))) required("Unknown RSI v15 development schema")
  } finally {
    reference.close()
  }
}

function readable(repo: string, sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) return false
  try {
    return (
      execFileSync("git", ["-C", repo, "rev-parse", "--verify", sha + "^{commit}"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() === sha
    )
  } catch {
    return false
  }
}

export function migrateRsiAuthorityV17(db: SQLite) {
  if (db.query("SELECT 1 FROM sqlite_temp_schema WHERE name='rsi_saved_notes'").get()) {
    db.exec(`UPDATE rsi_genome_generation AS g SET version_notes=s.version_notes FROM temp.rsi_saved_notes s
 WHERE g.scope_key=s.scope_key AND g.commit_sha=s.commit_sha AND g.rowid=s.original_rowid`)
    if (
      db
        .query(
          `SELECT * FROM temp.rsi_saved_notes EXCEPT SELECT rowid,scope_key,commit_sha,version_notes FROM rsi_genome_generation`,
        )
        .get()
    )
      required("RSI generation identity mismatch")
    db.exec("DROP TABLE temp.rsi_saved_notes")
  }
  const micro = (usd: number) => new Decimal(usd).mul(1_000_000).ceil().toNumber()
  for (const p of db.query("SELECT * FROM rsi_pointer_v16").all() as Array<{
    scope_key: string
    project_id: string | null
    repo_path: string
    active_commit: string
    last_known_good_commit: string
    staged_commit: string | null
    auto_evolve_enabled: number
    daily_budget_usd: number
    spent_day_utc: string
    spent_today_usd: number
    reserved_budget_usd: number
    time_updated: number
  }>) {
    const key = p.scope_key,
      now = p.time_updated
    function operation(kind: string, sha: string, state: string) {
      const id = "import:" + kind + ":" + key
      db.run(
        `INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,commit_sha,due_ms,created_ms,updated_ms)
 VALUES(?,?,?,?,'import','{}',?,'import',?,?,?,?)`,
        [id, key, id, id, state, sha, now, now, now],
      )
      return id
    }
    function activate(kind: string, sha: string, prior: string | null) {
      const id = operation(kind, sha, "activated")
      db.run("INSERT INTO rsi_activation VALUES(?,?,?,?,?)", [id, key, sha, prior, prior])
      return id
    }
    let recovery = activate("factory", "factory", null)
    const lkg = p.last_known_good_commit
    if (
      lkg !== p.active_commit &&
      db
        .query(
          `SELECT 1 FROM rsi_audit_log WHERE scope_key=? AND commit_sha=? AND status='ok' AND action IN ('generation_promote','generation_rollback','circuit_breaker_rollback','generation_commit')`,
        )
        .get(key, lkg) &&
      readable(p.repo_path, lkg)
    )
      recovery = activate("verified", lkg, recovery)
    const active =
      p.active_commit === "factory" && lkg === "factory" ? recovery : activate("current", p.active_commit, recovery)
    if (p.staged_commit) operation("stage", p.staged_commit, "superseded")
    db.run("INSERT INTO rsi_genome_pointer VALUES(?,?,?,?,1,?,?)", [
      key,
      p.project_id,
      p.repo_path,
      active,
      JSON.stringify({ autoEvolveEnabled: !!p.auto_evolve_enabled, revision: 1 }),
      micro(p.daily_budget_usd),
    ])
    for (const [state, amount] of [
      ["opening", p.spent_today_usd],
      ["uncertain", p.reserved_budget_usd],
    ] as const) {
      if (amount > 0)
        db.run("INSERT INTO rsi_budget_reservation VALUES(?,?,?,1,?,?,?, ?,?,?)", [
          active + ":" + state,
          active,
          state,
          p.spent_day_utc || new Date(now).toISOString().slice(0, 10),
          micro(amount),
          JSON.stringify({ source: "v16", day: p.spent_day_utc }),
          state,
          now,
          now,
        ])
    }
  }
}
