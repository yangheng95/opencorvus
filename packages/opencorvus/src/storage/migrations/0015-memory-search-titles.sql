DROP TABLE memory_fts;
CREATE VIRTUAL TABLE memory_fts USING fts5(
  content,
  chunk_id UNINDEXED,
  project_id UNINDEXED,
  title
);
