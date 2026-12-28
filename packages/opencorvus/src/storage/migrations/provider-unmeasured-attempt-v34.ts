import type { Database as SQLite } from "bun:sqlite"

export const PROVIDER_UNMEASURED_ATTEMPT_V34_DDL = `CREATE TABLE IF NOT EXISTS "provider_unmeasured_attempt" (
  "request_id" text PRIMARY KEY NOT NULL,
  "occurred_at" integer NOT NULL,
  "project_id" text,
  "session_id" text,
  "outcome" text NOT NULL,
  CONSTRAINT "provider_unmeasured_attempt_outcome_check" CHECK ("outcome" IN ('aborted', 'failed'))
);
CREATE INDEX IF NOT EXISTS "provider_unmeasured_attempt_time_idx" ON "provider_unmeasured_attempt" ("occurred_at", "request_id");
CREATE INDEX IF NOT EXISTS "provider_unmeasured_attempt_session_time_idx" ON "provider_unmeasured_attempt" ("session_id", "occurred_at", "request_id");
CREATE INDEX IF NOT EXISTS "provider_unmeasured_attempt_project_time_idx" ON "provider_unmeasured_attempt" ("project_id", "occurred_at", "request_id");`

export function migrateProviderUnmeasuredAttemptV34(sqlite: SQLite): void {
  sqlite.exec(`
    INSERT OR IGNORE INTO "provider_unmeasured_attempt" (
      "request_id",
      "occurred_at",
      "project_id",
      "session_id",
      "outcome"
    )
    SELECT
      o."request_id",
      o."time_created",
      s."project_id",
      m."session_id",
      json_extract(o."data", '$.outcome')
    FROM "provider_activity_outcome" o
    INNER JOIN "provider_activity_request" r ON r."id" = o."request_id"
    INNER JOIN "message" m ON m."id" = r."assistant_message_id"
    LEFT JOIN "session" s ON s."id" = m."session_id"
    WHERE json_extract(o."data", '$.outcome') IN ('aborted', 'failed');
  `)
}
