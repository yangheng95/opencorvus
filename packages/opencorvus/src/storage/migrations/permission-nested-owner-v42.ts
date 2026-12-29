export const PERMISSION_NESTED_OWNER_V42_DDL = `CREATE TABLE IF NOT EXISTS "permission_nested_owner" (
  "request_id" text PRIMARY KEY NOT NULL,
  "parent_tool_call_id" text NOT NULL,
  "parent_tool_name" text NOT NULL,
  "time_created" integer NOT NULL
);`

export const PERMISSION_NESTED_OWNER_V42_SQL = `
${PERMISSION_NESTED_OWNER_V42_DDL}
INSERT OR IGNORE INTO "permission_nested_owner" (
  "request_id",
  "parent_tool_call_id",
  "parent_tool_name",
  "time_created"
)
SELECT
  l."request_id",
  substr(l."tool_call_id", 1, instr(l."tool_call_id", ':ptc:') - 1),
  'run_script',
  l."time_created"
FROM "permission_ledger" l
WHERE l."event_type" = 'requested'
  AND instr(l."tool_call_id", ':ptc:') > 1
  AND EXISTS (
    SELECT 1 FROM "tool_part_request" r
    WHERE r."message_id" = l."message_id"
      AND json_extract(r."data", '$.callID') = substr(l."tool_call_id", 1, instr(l."tool_call_id", ':ptc:') - 1)
      AND json_extract(r."data", '$.tool') = 'run_script'
  );
`
