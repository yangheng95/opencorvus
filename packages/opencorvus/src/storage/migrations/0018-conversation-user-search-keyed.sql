DROP TABLE IF EXISTS conversation_user_fts;
CREATE VIRTUAL TABLE conversation_user_fts USING fts5(
  content,
  part_id UNINDEXED,
  message_id UNINDEXED
);
