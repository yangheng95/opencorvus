export const MISSION_DRAFT_DISPATCH_IMPORT_V43_TRIGGERS = `CREATE TRIGGER IF NOT EXISTS session_mission_draft_creation_insert
BEFORE INSERT ON session
FOR EACH ROW
WHEN NEW.kind = 'mission'
  AND json_type(NEW.metadata, '$.mission.draftCreation') IS NOT NULL
  AND (
    json_type(NEW.metadata, '$.mission.draftCreation') IS NOT 'object'
    OR json_type(NEW.metadata, '$.mission.draftCreation.version') IS NOT 'integer'
    OR json_extract(NEW.metadata, '$.mission.draftCreation.version') IS NOT 1
    OR json_type(NEW.metadata, '$.mission.draftCreation.requestID') IS NOT 'text'
    OR length(trim(json_extract(NEW.metadata, '$.mission.draftCreation.requestID'))) NOT BETWEEN 1 AND 200
    OR json_type(NEW.metadata, '$.mission.draftCreation.fingerprint') IS NOT 'text'
    OR length(json_extract(NEW.metadata, '$.mission.draftCreation.fingerprint')) != 64
    OR json_extract(NEW.metadata, '$.mission.draftCreation.fingerprint') GLOB '*[^0-9a-f]*'
    OR length(trim(NEW.title)) NOT BETWEEN 1 AND 200
    OR NOT (
      (
        json_type(NEW.metadata, '$.mission.pendingPrompt.text') IS 'text'
        AND length(trim(json_extract(NEW.metadata, '$.mission.pendingPrompt.text'))) BETWEEN 1 AND 32000
        AND json_type(NEW.metadata, '$.mission.draftDispatched') IS NULL
      )
      OR (
        json_type(NEW.metadata, '$.mission.pendingPrompt') IS NULL
        AND json_type(NEW.metadata, '$.mission.draftDispatched') IS 'object'
        AND json_type(NEW.metadata, '$.mission.draftDispatched.version') IS 'integer'
        AND json_extract(NEW.metadata, '$.mission.draftDispatched.version') IS 1
        AND json_type(NEW.metadata, '$.mission.draftDispatched.requestID') IS 'text'
        AND length(trim(json_extract(NEW.metadata, '$.mission.draftDispatched.requestID'))) BETWEEN 1 AND 200
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'session: Mission draft creation must contain its immutable binding, title and either pending prompt or dispatch receipt');
END;

CREATE TRIGGER IF NOT EXISTS session_mission_draft_dispatched_immutable_update
BEFORE UPDATE ON session
FOR EACH ROW
WHEN OLD.kind = 'mission'
  AND json_type(OLD.metadata, '$.mission.draftDispatched') IS NOT NULL
  AND json_extract(NEW.metadata, '$.mission.draftDispatched') IS NOT json_extract(OLD.metadata, '$.mission.draftDispatched')
BEGIN
  SELECT RAISE(ABORT, 'session: Mission draft dispatch receipt is immutable');
END;`

export const MISSION_DRAFT_DISPATCH_IMPORT_V43_DDL = `DROP TRIGGER IF EXISTS session_mission_draft_creation_insert;
${MISSION_DRAFT_DISPATCH_IMPORT_V43_TRIGGERS}`

export const MISSION_DRAFT_DISPATCH_IMPORT_V43_SQL = `
UPDATE "session"
SET "metadata" = json_set(
  "metadata",
  '$.mission.draftDispatched',
  json_object(
    'version', 1,
    'requestID', coalesce(
      (
        SELECT json_extract(e."payload", '$.requestID')
        FROM "protocol_event" e
        WHERE e."aggregate_type" = 'session'
          AND e."aggregate_id" = "session"."id"
          AND e."type" = 'mission.execution.closure'
          AND json_extract(e."payload", '$.source') = 'mission.dispatch'
          AND json_type(e."payload", '$.requestID') = 'text'
          AND length(trim(json_extract(e."payload", '$.requestID'))) BETWEEN 1 AND 200
        ORDER BY e."seq" ASC
        LIMIT 1
      ),
      json_extract("metadata", '$.mission.draftCreation.requestID')
    )
  )
)
WHERE "kind" = 'mission'
  AND json_type("metadata", '$.mission.draftCreation') = 'object'
  AND json_type("metadata", '$.mission.pendingPrompt') IS NULL
  AND json_type("metadata", '$.mission.draftDispatched') IS NULL
  AND json_type("metadata", '$.mission.draftCreation.requestID') = 'text'
  AND length(trim(json_extract("metadata", '$.mission.draftCreation.requestID'))) BETWEEN 1 AND 200;
${MISSION_DRAFT_DISPATCH_IMPORT_V43_DDL}
`
