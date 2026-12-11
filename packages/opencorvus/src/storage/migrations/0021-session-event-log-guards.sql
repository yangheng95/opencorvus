CREATE TRIGGER session_event_no_update
BEFORE UPDATE ON session_event FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_event: immutable event log'); END;

CREATE TRIGGER session_event_no_delete
BEFORE DELETE ON session_event FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM session WHERE id = OLD.session_id)
BEGIN SELECT RAISE(ABORT, 'session_event: immutable event log'); END;

CREATE TRIGGER deleted_session_event_no_insert
BEFORE INSERT ON session_event FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type = 'session' AND aggregate_id = NEW.session_id AND type = 'session.deleted')
BEGIN SELECT RAISE(ABORT, 'session_event: deleted Session rejects new events'); END;
