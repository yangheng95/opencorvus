CREATE TABLE IF NOT EXISTS "session_event" (
  "session_id" text NOT NULL,
  "seq" integer NOT NULL,
  "kind" text NOT NULL,
  "ref_id" text NOT NULL,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  PRIMARY KEY ("session_id", "seq"),
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  CONSTRAINT "session_event_shape" CHECK (
      "seq" >= 1
      AND "kind" IN ('user_input', 'assistant_turn', 'tool_call', 'tool_result', 'compaction_checkpoint', 'permission_decision', 'session_control')
      AND length(trim("ref_id")) > 0
      AND json_type("payload") = 'object'
    )
);
CREATE INDEX IF NOT EXISTS "session_event_kind_idx" ON "session_event" ("session_id", "kind", "seq");
CREATE INDEX IF NOT EXISTS "session_event_ref_idx" ON "session_event" ("session_id", "ref_id");
