CREATE TRIGGER IF NOT EXISTS conversation_user_fts_part_delete
AFTER DELETE ON part
FOR EACH ROW
BEGIN
  DELETE FROM conversation_user_fts WHERE part_id = OLD.id;
END;
