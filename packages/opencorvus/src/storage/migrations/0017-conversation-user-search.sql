CREATE VIRTUAL TABLE IF NOT EXISTS conversation_user_fts USING fts5(
  content,
  part_id UNINDEXED,
  message_id UNINDEXED,
  project_id UNINDEXED
);
