// Keep the query and index expressions identical. SQLite can then read the
// projected value directly, without fetching multi-megabyte overflow pages.
export const INCIDENT_MESSAGE_LIMIT = 640
export const INCIDENT_INDEX = "engine_artifact_incident_idx"
const side = Math.floor((INCIDENT_MESSAGE_LIMIT - 48) / 2)
const reason = "json_extract(payload, '$.reason')"
export const INCIDENT_PAYLOAD_SQL = `CASE
  WHEN payload_bytes > ${INCIDENT_MESSAGE_LIMIT} AND json_type(payload, '$.reason') = 'text'
    AND length(${reason}) > ${INCIDENT_MESSAGE_LIMIT}
  THEN json_set(payload, '$.reason',
    substr(${reason}, 1, ${side}) || ' ...[truncated ' || (length(${reason}) - ${2 * side}) ||
    ' chars]... ' || substr(${reason}, ${-side}))
  ELSE payload END`

export const INCIDENT_INDEX_V25_DDL = `CREATE INDEX ${INCIDENT_INDEX}
  ON engine_artifact(task_id, time_created, id, ${INCIDENT_PAYLOAD_SQL})
  WHERE kind = 'task-infrastructure-error';`
