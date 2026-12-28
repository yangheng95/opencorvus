import type { Database as SQLite } from "bun:sqlite"

export const USAGE_ATTRIBUTION_DIMENSIONS_V35_DDL = `ALTER TABLE "provider_usage_event" ADD COLUMN "provider_activity_id" text;
ALTER TABLE "provider_usage_event" ADD COLUMN "step_ordinal" integer;
CREATE INDEX IF NOT EXISTS "provider_usage_event_activity_idx" ON "provider_usage_event" ("provider_activity_id");
ALTER TABLE "provider_unmeasured_attempt" ADD COLUMN "provider_id" text;
ALTER TABLE "provider_unmeasured_attempt" ADD COLUMN "model_id" text;
ALTER TABLE "provider_unmeasured_attempt" ADD COLUMN "agent_id" text;
CREATE INDEX IF NOT EXISTS "provider_unmeasured_attempt_model_time_idx" ON "provider_unmeasured_attempt" ("provider_id", "model_id", "occurred_at", "request_id");`

export function migrateUsageAttributionDimensionsV35(sqlite: SQLite): void {
  sqlite.exec(`
    UPDATE "provider_unmeasured_attempt"
    SET
      "provider_id" = (
        SELECT json_extract(m."data", '$.providerID')
        FROM "provider_activity_request" r
        INNER JOIN "message" m ON m."id" = r."assistant_message_id"
        WHERE r."id" = "provider_unmeasured_attempt"."request_id"
      ),
      "model_id" = (
        SELECT json_extract(m."data", '$.modelID')
        FROM "provider_activity_request" r
        INNER JOIN "message" m ON m."id" = r."assistant_message_id"
        WHERE r."id" = "provider_unmeasured_attempt"."request_id"
      ),
      "agent_id" = (
        SELECT json_extract(m."data", '$.agent')
        FROM "provider_activity_request" r
        INNER JOIN "message" m ON m."id" = r."assistant_message_id"
        WHERE r."id" = "provider_unmeasured_attempt"."request_id"
      )
    WHERE "provider_id" IS NULL
      AND EXISTS (
        SELECT 1
        FROM "provider_activity_request" r
        INNER JOIN "message" m ON m."id" = r."assistant_message_id"
        WHERE r."id" = "provider_unmeasured_attempt"."request_id"
      );
  `)
}
