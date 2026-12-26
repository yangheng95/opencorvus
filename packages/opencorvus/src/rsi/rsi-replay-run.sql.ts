import { sql } from "drizzle-orm"
import { foreignKey, integer, primaryKey, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core"

// Project references a replay run. Keep its full foreign-key dependency chain
// independent of Project and Session so there is only one table per identity.
export const RsiOperationTable = sqliteTable(
  "rsi_operation",
  {
    id: text().primaryKey().notNull(),
    scope_key: text().notNull(),
    correlation_id: text().notNull(),
    idem: text().notNull(),
    kind: text().notNull(),
    request: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
    basis: text({ mode: "json" }).$type<Record<string, unknown>>(),
    state: text().notNull(),
    phase: text().notNull(),
    result: text({ mode: "json" }).$type<Record<string, unknown>>(),
    commit_sha: text(),
    lease_id: text(),
    attempt: integer().notNull().default(0),
    due_ms: integer().notNull(),
    created_ms: integer().notNull(),
    updated_ms: integer().notNull(),
  },
  (t) => [
    unique().on(t.scope_key, t.idem),
    unique().on(t.scope_key, t.id),
    uniqueIndex("rsi_pending")
      .on(t.scope_key)
      .where(sql`${t.state} = 'staged'`),
  ],
)

export const RsiFamilyTable = sqliteTable("rsi_family", {
  id: text().primaryKey().notNull(),
  bucket: text().notNull(),
})

export const RsiCapsuleRevisionTable = sqliteTable(
  "rsi_capsule_revision",
  {
    id: text().primaryKey().notNull(),
    scope_key: text().notNull(),
    family_id: text()
      .notNull()
      .references(() => RsiFamilyTable.id),
    rev: integer().notNull(),
    spec_ref: text().notNull(),
    verifier_ref: text().notNull(),
    state: text().notNull(),
    expires_ms: integer().notNull(),
  },
  (t) => [
    unique().on(t.scope_key, t.family_id, t.rev),
    uniqueIndex("rsi_live_revision")
      .on(t.scope_key, t.family_id)
      .where(sql`${t.state} = 'eligible'`),
  ],
)

export const RsiEvaluationPlanTable = sqliteTable("rsi_evaluation_plan", {
  id: text().primaryKey().notNull(),
  op_id: text()
    .notNull()
    .references(() => RsiOperationTable.id),
  purpose: text().notNull(),
  frozen: text().notNull(),
  deadline_ms: integer().notNull(),
  cap_micro: integer().notNull(),
  state: text().notNull(),
})

export const RsiPlanMemberTable = sqliteTable(
  "rsi_plan_member",
  {
    plan_id: text()
      .notNull()
      .references(() => RsiEvaluationPlanTable.id),
    pair_id: text().notNull(),
    revision_id: text()
      .notNull()
      .references(() => RsiCapsuleRevisionTable.id),
    context_ref: text().notNull(),
    repeats: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.plan_id, t.pair_id] })],
)

export const RsiCapsuleRunTable = sqliteTable(
  "rsi_capsule_run",
  {
    id: text().primaryKey().notNull(),
    plan_id: text().notNull(),
    pair_id: text().notNull(),
    arm: text().notNull(),
    rep: integer().notNull(),
    attempt: integer().notNull(),
    session_id: text().unique(),
    state: text().notNull(),
    evidence_ref: text(),
    started_ms: integer(),
    ended_ms: integer(),
  },
  (t) => [
    unique().on(t.plan_id, t.pair_id, t.arm, t.rep, t.attempt),
    foreignKey({
      columns: [t.plan_id, t.pair_id],
      foreignColumns: [RsiPlanMemberTable.plan_id, RsiPlanMemberTable.pair_id],
    }),
  ],
)
