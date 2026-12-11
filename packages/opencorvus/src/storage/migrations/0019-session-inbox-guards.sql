CREATE TRIGGER session_inbox_item_no_update
BEFORE UPDATE ON session_inbox_item FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_inbox_item: immutable submitted item'); END;

CREATE TRIGGER session_inbox_event_no_update
BEFORE UPDATE ON session_inbox_event FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_inbox_event: immutable inbox event'); END;

CREATE TRIGGER deleted_session_inbox_item_no_insert
BEFORE INSERT ON session_inbox_item FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=NEW.session_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'session_inbox_item: deleted Session rejects new items'); END;

CREATE TRIGGER deleted_session_inbox_event_no_insert
BEFORE INSERT ON session_inbox_event FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=NEW.session_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'session_inbox_event: deleted Session rejects new events'); END;
