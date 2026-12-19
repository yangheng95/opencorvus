export const RSI_CONVERSATION_V22_DDL = `CREATE TABLE rsi_conversation_message (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  correlation_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool', 'gateway')),
  participant TEXT NOT NULL CHECK(participant IN ('user', 'curator', 'proposer', 'crystallizer', 'critic', 'tool', 'gateway')),
  kind TEXT NOT NULL CHECK(kind IN ('request', 'assistant_turn', 'tool_call', 'evaluation', 'outcome')),
  status TEXT NOT NULL CHECK(status IN ('streaming', 'completed', 'error')),
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  metadata TEXT CHECK(metadata IS NULL OR json_valid(metadata)),
  time_created INTEGER NOT NULL,
  time_updated INTEGER NOT NULL
) STRICT;

CREATE INDEX rsi_conversation_corr_seq_idx
ON rsi_conversation_message (correlation_id, seq);

CREATE INDEX rsi_conversation_scope_time_idx
ON rsi_conversation_message (scope_key, time_updated);`
