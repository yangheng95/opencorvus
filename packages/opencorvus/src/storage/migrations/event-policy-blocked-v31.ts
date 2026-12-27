/**
 * OCV2 v31 migration: extend `event_job_fire_receipt_shape` CHECK constraint
 * with the terminal `policy_blocked` disposition while preserving all existing
 * receipt rows, indexes, and immutability/FIFO triggers verbatim.
 */
export const EVENT_POLICY_BLOCKED_V31_DDL = `CREATE TABLE "event_job_fire_receipt__v31" (
  "id" text PRIMARY KEY NOT NULL,
  "fire_id" text NOT NULL,
  "definition_id" text NOT NULL,
  "queue_position" integer NOT NULL,
  "outcome" text NOT NULL,
  "disposition" text,
  "closure_event_id" text,
  "message_id" text,
  "retry_at" integer,
  "error" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("fire_id") REFERENCES "event_job_fire"("id") ON DELETE CASCADE,
  FOREIGN KEY ("closure_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  CONSTRAINT "event_job_fire_receipt_shape" CHECK (
      ("outcome"='retry_wait' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "message_id" IS NULL AND "retry_at" IS NOT NULL AND "error" IS NOT NULL)
      OR ("outcome"='succeeded' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "message_id" IS NOT NULL AND "retry_at" IS NULL AND "error" IS NULL)
      OR ("outcome"='disposition' AND "disposition" IN ('causal_cycle','cooldown','job_disabled','policy_blocked','target_deleted','owner_unresolved') AND "closure_event_id" IS NULL AND "message_id" IS NULL AND "retry_at" IS NULL)
      OR ("outcome"='disposition' AND "disposition"='mission_closed' AND "closure_event_id" IS NOT NULL AND "message_id" IS NULL AND "retry_at" IS NULL AND "error" IS NULL)
    ),
  CONSTRAINT "event_job_fire_receipt_queue_position_positive" CHECK ("queue_position">0)
);

INSERT INTO "event_job_fire_receipt__v31" (
  "id", "fire_id", "definition_id", "queue_position", "outcome",
  "disposition", "closure_event_id", "message_id", "retry_at", "error", "time_created"
)
SELECT
  "id", "fire_id", "definition_id", "queue_position", "outcome",
  "disposition", "closure_event_id", "message_id", "retry_at", "error", "time_created"
FROM "event_job_fire_receipt";

DROP TABLE "event_job_fire_receipt";
ALTER TABLE "event_job_fire_receipt__v31" RENAME TO "event_job_fire_receipt";

CREATE INDEX IF NOT EXISTS "event_job_fire_receipt_fire_idx" ON "event_job_fire_receipt" ("fire_id", "outcome", "time_created", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_fire_terminal_receipt_idx" ON "event_job_fire_receipt" ("fire_id") WHERE "outcome" <> 'retry_wait';
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_fire_terminal_frontier_idx" ON "event_job_fire_receipt" ("definition_id", "queue_position") WHERE "outcome" <> 'retry_wait';
CREATE INDEX IF NOT EXISTS "event_job_fire_success_frontier_idx" ON "event_job_fire_receipt" ("definition_id", "queue_position") WHERE "outcome" = 'succeeded';

CREATE TRIGGER IF NOT EXISTS event_job_fire_receipt_no_update
BEFORE UPDATE ON event_job_fire_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_receipt_no_delete
BEFORE DELETE ON event_job_fire_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_receipt_frontier_insert
BEFORE INSERT ON event_job_fire_receipt FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM event_job_fire AS fire
  WHERE fire.id=NEW.fire_id
    AND fire.definition_id=NEW.definition_id
    AND fire.queue_position=NEW.queue_position
)
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: Fire frontier authority mismatch'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_terminal_fifo_insert
BEFORE INSERT ON event_job_fire_receipt FOR EACH ROW
WHEN NEW.outcome<>'retry_wait' AND NEW.queue_position<>(
  COALESCE((
    SELECT terminal.queue_position
    FROM event_job_fire_receipt AS terminal
    WHERE terminal.definition_id=NEW.definition_id
      AND terminal.outcome<>'retry_wait'
    ORDER BY terminal.queue_position DESC
    LIMIT 1
  ), 0) + 1
)
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: terminal settlement must advance the FIFO frontier'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_terminal_mission_reservation_insert
BEFORE INSERT ON event_job_fire_receipt FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM event_job_fire AS fire
  WHERE fire.id=NEW.fire_id
    AND fire.mission_disposition='mission_closed'
    AND (
      NEW.outcome<>'disposition'
      OR NEW.disposition<>'mission_closed'
      OR NEW.closure_event_id IS NOT fire.mission_closure_event_id
      OR NEW.error IS NOT NULL
    )
)
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: terminal Mission reservation requires its exact closure receipt'); END;`
