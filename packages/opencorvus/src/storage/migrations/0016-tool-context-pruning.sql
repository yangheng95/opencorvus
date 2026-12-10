CREATE TABLE "tool_context_pruning" (
  "request_part_id" text PRIMARY KEY NOT NULL,
  "source_message_id" text NOT NULL,
  "prompt_generation" text NOT NULL,
  "data" text NOT NULL,
  FOREIGN KEY ("request_part_id") REFERENCES "tool_part_request"("id") ON DELETE CASCADE,
  FOREIGN KEY ("source_message_id") REFERENCES "message"("id") ON DELETE CASCADE,
  CONSTRAINT "tool_context_pruning_shape" CHECK (COALESCE(
      json_extract("data", '$.version') = 1
      AND json_extract("data", '$.actor') = 'orchestrator'
      AND json_type("data", '$.policy') = 'object'
      AND json_type("data", '$.providerID') = 'text'
      AND json_type("data", '$.modelID') = 'text'
      AND json_type("data", '$.charsBefore') = 'integer'
      AND json_type("data", '$.charsAfter') = 'integer'
      AND json_type("data", '$.timeCreated') IN ('integer', 'real')
      AND json_type("data", '$.policy.threshold_chars') = 'integer'
      AND json_type("data", '$.policy.head_chars') = 'integer'
      AND json_type("data", '$.policy.tail_chars') = 'integer'
      AND json_extract("data", '$.policy.head_chars') >= 0
      AND json_extract("data", '$.policy.tail_chars') >= 0
      AND json_extract("data", '$.charsBefore') > json_extract("data", '$.policy.threshold_chars')
      AND json_extract("data", '$.charsAfter') = json_extract("data", '$.policy.head_chars') + 39 + json_extract("data", '$.policy.tail_chars')
      AND json_extract("data", '$.charsAfter') <= json_extract("data", '$.policy.threshold_chars')
    , 0))
);

CREATE INDEX "tool_context_pruning_source_idx" ON "tool_context_pruning" ("source_message_id");
