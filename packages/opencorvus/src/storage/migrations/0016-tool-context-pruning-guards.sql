CREATE TRIGGER tool_context_pruning_insert_identity
BEFORE INSERT ON tool_context_pruning FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM tool_part_request AS request
  JOIN tool_part_outcome AS outcome ON outcome.request_part_id=request.id
  JOIN message AS tool_message ON tool_message.id=request.message_id
  JOIN message AS source ON source.id=NEW.source_message_id AND source.session_id=tool_message.session_id
  JOIN session AS owner_session ON owner_session.id=tool_message.session_id
  JOIN session_prompt_owner AS owner ON owner.session_id=owner_session.id
    AND owner.project_id=owner_session.project_id AND owner.generation=NEW.prompt_generation
  WHERE request.id=NEW.request_part_id AND json_extract(source.data,'$.role')='user'
)
BEGIN SELECT RAISE(ABORT, 'tool_context_pruning: exact terminal Tool, source input and Prompt owner required'); END;

CREATE TRIGGER tool_context_pruning_no_update
BEFORE UPDATE ON tool_context_pruning FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'tool_context_pruning: immutable context decision'); END;

CREATE TRIGGER tool_context_pruning_no_delete
BEFORE DELETE ON tool_context_pruning FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM tool_part_request AS request
  JOIN message ON message.id=request.message_id
  JOIN session ON session.id=message.session_id
  WHERE request.id=OLD.request_part_id
)
BEGIN SELECT RAISE(ABORT, 'tool_context_pruning: immutable context decision'); END;
