import type { Database as SQLite } from "bun:sqlite"

/**
 * OCV2 v36 migration:
 * 1. Extend `automation_run_receipt_shape` CHECK constraint with `target_archived`
 *    so archived Session targets record a distinct reversible disposition rather
 *    than conflating archive with permanent deletion, while preserving all
 *    existing receipt rows, indexes, and immutability/frontier triggers verbatim.
 * 2. Reconcile any historical side-chat `session.metadata.sideChat.inheritedMessageIDs`
 *    whose entries reference messages removed prior to immutable-prefix enforcement,
 *    intersecting with surviving message rows in original inherited order.
 */
export const AUTOMATION_ARCHIVE_AND_SIDE_CHAT_INHERITED_V36_DDL = `DROP TRIGGER IF EXISTS automation_fire_frontier_authority_insert;
DROP TRIGGER IF EXISTS automation_fire_frontier_authority_update;

CREATE TABLE "automation_run_receipt__v36" (
  "id" text PRIMARY KEY NOT NULL,
  "run_id" text NOT NULL,
  "outcome" text NOT NULL,
  "disposition" text,
  "closure_event_id" text,
  "retry_at" integer,
  "error" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("run_id") REFERENCES "automation_run"("id") ON DELETE CASCADE,
  FOREIGN KEY ("closure_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  CONSTRAINT "automation_run_receipt_shape" CHECK (
      ("outcome"='retry_wait' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "retry_at" IS NOT NULL AND "error" IS NOT NULL)
      OR ("outcome"='succeeded' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "retry_at" IS NULL AND "error" IS NULL)
      OR ("outcome"='failed' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "retry_at" IS NULL AND "error" IS NOT NULL)
      OR ("outcome"='disposition' AND "disposition"='mission_closed' AND "closure_event_id" IS NOT NULL AND "retry_at" IS NULL AND "error" IS NULL)
      OR ("outcome"='disposition' AND "disposition" IN ('target_deleted','target_archived','superseded','owner_unresolved') AND "closure_event_id" IS NULL AND "retry_at" IS NULL AND "error" IS NULL)
    )
);

INSERT INTO "automation_run_receipt__v36" (
  "id", "run_id", "outcome", "disposition", "closure_event_id", "retry_at", "error", "time_created"
)
SELECT
  "id", "run_id", "outcome", "disposition", "closure_event_id", "retry_at", "error", "time_created"
FROM "automation_run_receipt";

DROP TABLE "automation_run_receipt";
ALTER TABLE "automation_run_receipt__v36" RENAME TO "automation_run_receipt";

CREATE INDEX IF NOT EXISTS "automation_run_receipt_run_idx" ON "automation_run_receipt" ("run_id", "time_created");
CREATE UNIQUE INDEX IF NOT EXISTS "automation_run_terminal_receipt_idx" ON "automation_run_receipt" ("run_id") WHERE "outcome" <> 'retry_wait';

CREATE TRIGGER IF NOT EXISTS automation_run_receipt_no_update
BEFORE UPDATE ON automation_run_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_receipt_no_delete
BEFORE DELETE ON automation_run_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_terminal_frontier_insert
BEFORE INSERT ON automation_run_receipt FOR EACH ROW
WHEN NEW.outcome<>'retry_wait' AND EXISTS (
  SELECT 1
  FROM automation_run AS settled
  JOIN automation_fire_frontier AS frontier ON frontier.fire_id=settled.fire_id
  WHERE settled.id=NEW.run_id
    AND NOT EXISTS (
      SELECT 1
      FROM automation_run AS candidate
      LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
        SELECT latest.id
        FROM automation_run_receipt AS latest
        WHERE latest.run_id=candidate.id
        ORDER BY latest.time_created DESC,latest.id DESC
        LIMIT 1
      )
      WHERE candidate.fire_id=settled.fire_id
        AND candidate.id<>NEW.run_id
        AND (receipt.id IS NULL OR receipt.outcome='retry_wait')
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: terminal settlement must advance the Fire frontier'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_terminal_mission_reservation_insert
BEFORE INSERT ON automation_run_receipt FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM automation_run AS run
  WHERE run.id=NEW.run_id
    AND run.mission_disposition='mission_closed'
    AND (
      NEW.outcome<>'disposition'
      OR NEW.disposition<>'mission_closed'
      OR NEW.closure_event_id IS NOT run.mission_closure_event_id
      OR NEW.error IS NOT NULL
      OR EXISTS (SELECT 1 FROM automation_run_receipt AS existing WHERE existing.run_id=run.id)
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: terminal Mission reservation requires its exact closure receipt'); END;

CREATE TRIGGER IF NOT EXISTS automation_fire_frontier_authority_insert
BEFORE INSERT ON automation_fire_frontier FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1
  FROM automation AS revision
  JOIN automation_fire AS fire
    ON fire.id=NEW.fire_id
    AND fire.automation_revision_id=revision.id
  WHERE revision.id=NEW.automation_revision_id
    AND revision.definition_id=NEW.definition_id
    AND (revision.status='active' OR fire.origin IN ('manual_api','manual_tool'))
    AND NEW.available_at>=fire.scheduled_due_at
    AND NOT EXISTS (
      SELECT 1 FROM automation AS later
      WHERE later.definition_id=revision.definition_id
        AND (
          later.revision>revision.revision
          OR (later.revision=revision.revision AND later.id>revision.id)
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM automation_definition_tombstone AS tombstone
      WHERE tombstone.definition_id=revision.definition_id
        AND tombstone.revision>=revision.revision
    )
    AND NOT (
      EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND NOT EXISTS (
        SELECT 1
        FROM automation_run AS run
        LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
          SELECT latest.id
          FROM automation_run_receipt AS latest
          WHERE latest.run_id=run.id
          ORDER BY latest.time_created DESC,latest.id DESC
          LIMIT 1
        )
        WHERE run.fire_id=fire.id
          AND (receipt.id IS NULL OR receipt.outcome='retry_wait')
      )
    )
    AND NOT (
      NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND EXISTS (
        SELECT 1
        FROM automation_fire_attempt AS attempt
        JOIN automation_fire_attempt_receipt AS receipt ON receipt.attempt_id=attempt.id
        WHERE attempt.fire_id=fire.id
          AND receipt.outcome='failed'
          AND NOT EXISTS (
            SELECT 1 FROM automation_fire_attempt AS later
            WHERE later.fire_id=fire.id
              AND (
                later.ordinal>attempt.ordinal
                OR (later.ordinal=attempt.ordinal AND later.id>attempt.id)
              )
          )
      )
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_fire_frontier: invalid current Fire authority'); END;

CREATE TRIGGER IF NOT EXISTS automation_fire_frontier_authority_update
BEFORE UPDATE ON automation_fire_frontier FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1
  FROM automation AS revision
  JOIN automation_fire AS fire
    ON fire.id=NEW.fire_id
    AND fire.automation_revision_id=revision.id
  WHERE revision.id=NEW.automation_revision_id
    AND revision.definition_id=NEW.definition_id
    AND (revision.status='active' OR fire.origin IN ('manual_api','manual_tool'))
    AND NEW.available_at>=fire.scheduled_due_at
    AND NOT EXISTS (
      SELECT 1 FROM automation AS later
      WHERE later.definition_id=revision.definition_id
        AND (
          later.revision>revision.revision
          OR (later.revision=revision.revision AND later.id>revision.id)
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM automation_definition_tombstone AS tombstone
      WHERE tombstone.definition_id=revision.definition_id
        AND tombstone.revision>=revision.revision
    )
    AND NOT (
      EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND NOT EXISTS (
        SELECT 1
        FROM automation_run AS run
        LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
          SELECT latest.id
          FROM automation_run_receipt AS latest
          WHERE latest.run_id=run.id
          ORDER BY latest.time_created DESC,latest.id DESC
          LIMIT 1
        )
        WHERE run.fire_id=fire.id
          AND (receipt.id IS NULL OR receipt.outcome='retry_wait')
      )
    )
    AND NOT (
      NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND EXISTS (
        SELECT 1
        FROM automation_fire_attempt AS attempt
        JOIN automation_fire_attempt_receipt AS receipt ON receipt.attempt_id=attempt.id
        WHERE attempt.fire_id=fire.id
          AND receipt.outcome='failed'
          AND NOT EXISTS (
            SELECT 1 FROM automation_fire_attempt AS later
            WHERE later.fire_id=fire.id
              AND (
                later.ordinal>attempt.ordinal
                OR (later.ordinal=attempt.ordinal AND later.id>attempt.id)
              )
          )
      )
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_fire_frontier: invalid current Fire authority'); END;`

export function migrateAutomationArchiveAndSideChatInheritedV36(sqlite: SQLite): void {
  const rows = sqlite
    .query<{ id: string; metadata: string }, []>(
      `SELECT id, metadata FROM session WHERE json_type(metadata, '$.sideChat.inheritedMessageIDs') = 'array'`,
    )
    .all()
  const existingStmt = sqlite.query<{ id: string }, [string]>(`SELECT id FROM message WHERE session_id = ?`)
  const updateStmt = sqlite.query<unknown, [string, string]>(`UPDATE session SET metadata = ? WHERE id = ?`)
  for (const row of rows) {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(row.metadata) as Record<string, unknown>
    } catch {
      continue
    }
    const sideChat = parsed?.sideChat
    if (!sideChat || typeof sideChat !== "object" || Array.isArray(sideChat)) continue
    const rawIDs = (sideChat as { inheritedMessageIDs?: unknown }).inheritedMessageIDs
    if (!Array.isArray(rawIDs)) continue
    const surviving = new Set(existingStmt.all(row.id).map((m) => m.id))
    const cleaned = rawIDs.filter((id): id is string => typeof id === "string" && surviving.has(id))
    if (cleaned.length === rawIDs.length) continue
    const nextMetadata = {
      ...parsed,
      sideChat: {
        ...(sideChat as Record<string, unknown>),
        inheritedMessageIDs: cleaned,
      },
    }
    updateStmt.run(JSON.stringify(nextMetadata), row.id)
  }
}
