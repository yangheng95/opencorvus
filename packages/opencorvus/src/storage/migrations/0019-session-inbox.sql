CREATE TABLE "session_inbox_item" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL,
  "request_id" text,
  "source_kind" text NOT NULL,
  "author" text NOT NULL,
  "agent" text NOT NULL,
  "model" text,
  "parts" text NOT NULL,
  "metadata" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  CONSTRAINT "session_inbox_item_shape" CHECK (
      "source_kind" IN ('user', 'mission', 'goal_controller', 'subagent', 'tool_context')
      AND length(trim("author")) > 0
      AND length(trim("agent")) > 0
      AND json_type("parts") = 'array'
      AND ("model" IS NULL OR (
        json_type("model") = 'object'
        AND json_type("model", '$.providerID') = 'text'
        AND json_type("model", '$.modelID') = 'text'
      ))
      AND ("metadata" IS NULL OR json_type("metadata") = 'object')
    )
);

CREATE INDEX "session_inbox_item_session_idx" ON "session_inbox_item" ("session_id", "time_created", "id");

CREATE UNIQUE INDEX "session_inbox_item_request_idx" ON "session_inbox_item" ("session_id", "request_id") WHERE "request_id" IS NOT NULL;

CREATE TABLE "session_inbox_event" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL,
  "seq" integer NOT NULL,
  "kind" text NOT NULL,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  CONSTRAINT "session_inbox_event_shape" CHECK (
      "seq" >= 1
      AND "kind" IN ('enqueued', 'edited', 'moved', 'promoted', 'removed', 'cleared', 'claimed', 'admitted', 'returned')
      AND json_type("payload") = 'object'
    )
);

CREATE UNIQUE INDEX "session_inbox_event_session_seq_idx" ON "session_inbox_event" ("session_id", "seq");
