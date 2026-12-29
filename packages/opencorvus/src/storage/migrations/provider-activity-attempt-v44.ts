export const PROVIDER_ACTIVITY_ATTEMPT_V44_DDL = `CREATE TABLE IF NOT EXISTS "provider_activity_attempt" (
  "request_id" text NOT NULL,
  "attempt" integer NOT NULL,
  "time_started" integer NOT NULL,
  PRIMARY KEY ("request_id", "attempt"),
  FOREIGN KEY ("request_id") REFERENCES "provider_activity_request"("id") ON DELETE CASCADE,
  CONSTRAINT "provider_activity_attempt_ordinal_check" CHECK ("attempt" >= 1)
);`

export const PROVIDER_ACTIVITY_ATTEMPT_V44_SQL = `
${PROVIDER_ACTIVITY_ATTEMPT_V44_DDL}
INSERT OR IGNORE INTO "provider_activity_attempt" ("request_id", "attempt", "time_started")
SELECT "id", 1, "time_created"
FROM "provider_activity_request";
`
