DROP TRIGGER IF EXISTS conversation_user_fts_part_delete;
CREATE TRIGGER conversation_user_fts_part_delete
AFTER DELETE ON part
FOR EACH ROW
BEGIN
  DELETE FROM conversation_user_fts WHERE rowid = OLD.rowid;
END;
