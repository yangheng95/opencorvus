// Existing accepted outcomes predate provider receipts. Never infer a new send from historical data.
export const CHANNEL_DELIVERY_V24_DDL = `
CREATE TABLE channel_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  project_generation TEXT NOT NULL,
  occurrence TEXT NOT NULL,
  result_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  channel TEXT NOT NULL,
  thread TEXT NOT NULL,
  reply_to TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  part TEXT NOT NULL CHECK (json_valid(part)),
  status TEXT NOT NULL,
  attempt TEXT,
  receipt TEXT,
  provider_id TEXT,
  time_updated INTEGER NOT NULL,
  CHECK ((status='pending' AND attempt IS NULL AND receipt IS NULL)
    OR (status='ambiguous' AND attempt IS NOT NULL AND receipt IS NULL)
    OR (status='confirmed' AND attempt IS NOT NULL AND receipt IS NOT NULL)),
  CHECK (provider_id IS NULL OR status='confirmed')
);
CREATE UNIQUE INDEX channel_delivery_identity ON channel_delivery(project_id,project_generation,occurrence,result_id,platform,channel,thread,ordinal);
CREATE INDEX channel_delivery_pending ON channel_delivery(project_id,project_generation,platform,status,id);
CREATE INDEX channel_delivery_order ON channel_delivery(project_id,project_generation,platform,channel,thread,id);
CREATE INDEX channel_delivery_reply ON channel_delivery(project_id,project_generation,platform,channel,provider_id);
`
