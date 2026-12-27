import type { Database as SQLite } from "bun:sqlite"

export const PROVIDER_USAGE_PROJECT_ATTRIBUTION_V33_DDL = `ALTER TABLE "provider_usage_event" ADD COLUMN "project_id" text;
CREATE INDEX IF NOT EXISTS "provider_usage_event_project_time_idx" ON "provider_usage_event" ("project_id", "occurred_at", "id");`

export function migrateProviderUsageProjectAttributionV33(sqlite: SQLite): void {
  // Backfill durable project attribution for existing usage receipts whose owning session still exists.
  sqlite.exec(`
    UPDATE "provider_usage_event"
    SET "project_id" = (
      SELECT s."project_id"
      FROM "session" s
      WHERE s."id" = "provider_usage_event"."session_id"
    )
    WHERE "project_id" IS NULL
      AND "session_id" IS NOT NULL;
  `)

  // Repair completed assistant messages that previously sealed with open timed text/reasoning parts (BO2-01).
  sqlite.exec(`
    UPDATE "part"
    SET "data" = json_set(
      "data",
      '$.time.end',
      max(
        json_extract("data", '$.time.start'),
        (
          SELECT json_extract(m."data", '$.time.completed')
          FROM "message" m
          WHERE m."id" = "part"."message_id"
        )
      )
    )
    WHERE json_extract("data", '$.type') IN ('text', 'reasoning')
      AND json_extract("data", '$.time.start') IS NOT NULL
      AND json_extract("data", '$.time.end') IS NULL
      AND EXISTS (
        SELECT 1
        FROM "message" m
        WHERE m."id" = "part"."message_id"
          AND json_extract(m."data", '$.role') = 'assistant'
          AND json_extract(m."data", '$.time.completed') IS NOT NULL
      );
  `)
}
