// Version 20. The old schema has no explicit retention class. Only the
// automatic UUID namespace and fully reconstructible event types qualify.
// A new exact/caller-owned publication always records retain_history = 1.
const age = "(unixepoch('now') - 6 * 3600) * 1000"
const leaseTarget = "d.occurrence_id || char(0) || d.phase || char(0) || d.subscriber_id"

function protect(table: string, id: string, message: string) {
  return `
DROP TRIGGER ${table}_no_delete;
CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table}
WHEN NOT EXISTS (SELECT 1 FROM bus_projection_retirement WHERE occurrence_id = OLD.${id})
BEGIN SELECT RAISE(ABORT, '${table}: ${message}'); END;`
}

export const BUS_RETENTION_V20_DDL = `
ALTER TABLE bus_publication_owner ADD COLUMN retain_history INTEGER CHECK(retain_history IN (0,1));

-- An invalidation has no transcript payload. Keep the latest position per
-- writer and session lane so a local write cannot mask an unseen peer write.
CREATE TABLE session_peer_change (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  session_id TEXT NOT NULL,
  writer TEXT NOT NULL,
  lane TEXT NOT NULL CHECK(lane IN ('assistant','tool','refresh')),
  message_id TEXT,
  previous_other INTEGER NOT NULL,
  UNIQUE (project_id,generation,session_id,writer,lane)
);

CREATE INDEX event_occurrence_outbox_idx ON event_occurrence(bus_outbox_id);
CREATE INDEX event_job_fire_source_idx ON event_job_fire(event_occurrence_id);

-- Calendar visibility is consulted on every new input. Extract the sparse
-- discriminator at write time rather than parsing every historical output.
CREATE INDEX tool_part_outcome_calendar_idx ON tool_part_outcome(request_part_id)
  WHERE json_extract(data,'$.metadata.runtime_context.kind')='calendar'
    AND json_extract(data,'$.outcome')='completed';
CREATE INDEX part_calendar_idx ON part(message_id)
  WHERE json_extract(data,'$.metadata.runtime_context.kind')='calendar'
    AND json_extract(data,'$.type')='text';
CREATE INDEX message_summary_idx ON message(session_id,time_created,id)
  WHERE json_extract(data,'$.role')='assistant' AND json_extract(data,'$.summary')=1;

-- The predicate is evaluated again by the authorizing trigger under the
-- writer lock. A phase receipt alone does not prove every request settled.
CREATE VIEW bus_retirable_projection AS
SELECT b.rowid AS source_position, b.occurrence_id
FROM bus_publication_outbox b
JOIN bus_publication_owner o ON o.occurrence_id = b.occurrence_id
WHERE b.time_created <= ${age} AND o.time_created <= ${age}
  AND b.rowid < (SELECT max(rowid) FROM bus_publication_outbox)
  AND o.project_generation IS NOT NULL
  AND b.causation IS NULL
  AND (o.retain_history = 0 OR (o.retain_history IS NULL
    AND b.occurrence_id GLOB 'bus-occurrence:????????-????-4???-????-????????????'))
  AND b.event_type IN ('message.created','message.updated','message.part.updated','session.updated')
  AND (SELECT count(*) FROM bus_publication_phase_receipt p
       WHERE p.occurrence_id=b.occurrence_id AND p.time_created <= ${age}
         AND p.phase IN ('exact','wildcard','global')) = 3
  AND NOT EXISTS (SELECT 1 FROM bus_publication_attempt_receipt a WHERE a.occurrence_id=b.occurrence_id)
  AND NOT EXISTS (SELECT 1 FROM bus_publication_delivery_receipt r WHERE r.occurrence_id=b.occurrence_id
                  AND (r.outcome <> 'succeeded' OR r.time_created > ${age}))
  AND NOT EXISTS (
    SELECT 1 FROM bus_publication_delivery d WHERE d.occurrence_id=b.occurrence_id AND (
      d.time_created > ${age}
      OR (d.effect_contract IS NOT NULL AND NOT (d.phase='wildcard' AND d.subscriber_id='scheduler.event-service'))
      OR NOT EXISTS (SELECT 1 FROM bus_publication_delivery_receipt r
        WHERE r.occurrence_id=d.occurrence_id AND r.phase=d.phase AND r.subscriber_id=d.subscriber_id
          AND r.outcome='succeeded')
      OR EXISTS (SELECT 1 FROM engine_control_activation_lease l
        WHERE l.target='bus_delivery' AND l.target_id=${leaseTarget}
          AND (l.expires_at > ${age} OR l.time_activated > ${age}))
    )
  )
  AND NOT EXISTS (SELECT 1 FROM event_occurrence e WHERE e.bus_outbox_id=b.occurrence_id
    AND (e.id<>b.occurrence_id OR e.time_created > ${age}
      OR EXISTS (SELECT 1 FROM event_job_fire f WHERE f.event_occurrence_id=e.id)));

-- A command exists only during this statement. No persistent cleanup state,
-- trigger disabling or partial ledger is visible to any other connection.
CREATE TABLE bus_projection_retirement (occurrence_id TEXT PRIMARY KEY NOT NULL) WITHOUT ROWID;
CREATE TRIGGER bus_projection_retirement_authorize BEFORE INSERT ON bus_projection_retirement
WHEN NOT EXISTS (SELECT 1 FROM bus_retirable_projection WHERE occurrence_id=NEW.occurrence_id)
BEGIN SELECT RAISE(ABORT, 'bus_projection_retirement: projection is still protected'); END;

${protect("bus_publication_outbox", "occurrence_id", "publication history is immutable")}
${protect("bus_publication_owner", "occurrence_id", "original owner history is immutable")}
${protect("bus_publication_delivery", "occurrence_id", "effect request history is immutable")}
${protect("bus_publication_delivery_receipt", "occurrence_id", "immutable receipt")}
${protect("bus_publication_phase_receipt", "occurrence_id", "immutable receipt")}
${protect("event_occurrence", "bus_outbox_id", "input history is immutable")}

DROP TRIGGER engine_control_activation_lease_grant_no_delete;
CREATE TRIGGER engine_control_activation_lease_grant_no_delete
BEFORE DELETE ON engine_control_activation_lease_grant
WHEN NOT EXISTS (
  SELECT 1 FROM bus_projection_retirement c
  CROSS JOIN bus_publication_delivery d
  JOIN engine_control_activation_lease l ON l.id=OLD.lease_id
  WHERE d.occurrence_id=c.occurrence_id AND l.target='bus_delivery' AND l.target_id=${leaseTarget}
)
BEGIN SELECT RAISE(ABORT, 'engine_control_activation_lease_grant: immutable lease grant'); END;

CREATE TRIGGER bus_projection_retire AFTER INSERT ON bus_projection_retirement
BEGIN
  DELETE FROM engine_control_activation_lease_grant WHERE lease_id IN (
    SELECT l.id FROM bus_publication_delivery d CROSS JOIN engine_control_activation_lease l
    WHERE d.occurrence_id=NEW.occurrence_id AND l.target='bus_delivery' AND l.target_id=${leaseTarget}
  );
  DELETE FROM engine_control_activation_lease WHERE target='bus_delivery' AND target_id IN (
    SELECT ${leaseTarget} FROM bus_publication_delivery d WHERE d.occurrence_id=NEW.occurrence_id
  );
  DELETE FROM event_occurrence WHERE bus_outbox_id=NEW.occurrence_id;
  DELETE FROM bus_publication_delivery_receipt WHERE occurrence_id=NEW.occurrence_id;
  DELETE FROM bus_publication_delivery WHERE occurrence_id=NEW.occurrence_id;
  DELETE FROM bus_publication_phase_receipt WHERE occurrence_id=NEW.occurrence_id;
  DELETE FROM bus_publication_owner WHERE occurrence_id=NEW.occurrence_id;
  DELETE FROM bus_publication_outbox WHERE occurrence_id=NEW.occurrence_id;
  DELETE FROM bus_projection_retirement WHERE occurrence_id=NEW.occurrence_id;
END;`

