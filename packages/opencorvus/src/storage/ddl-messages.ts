export const messages = /* sql */ `CREATE TRIGGER IF NOT EXISTS deleted_session_message_no_insert
BEFORE INSERT ON message FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=NEW.session_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'message: deleted Session rejects new facts'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_message_no_update
BEFORE UPDATE ON message FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=OLD.session_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'message: deleted Session facts are immutable'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_part_no_insert
BEFORE INSERT ON part FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message JOIN protocol_event
    ON protocol_event.aggregate_type='session'
   AND protocol_event.aggregate_id=message.session_id
   AND protocol_event.type='session.deleted'
  WHERE message.id=NEW.message_id
)
BEGIN SELECT RAISE(ABORT, 'part: deleted Session rejects new facts'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_part_no_update
BEFORE UPDATE ON part FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message JOIN protocol_event
    ON protocol_event.aggregate_type='session'
   AND protocol_event.aggregate_id=message.session_id
   AND protocol_event.type='session.deleted'
  WHERE message.id=OLD.message_id
)
BEGIN SELECT RAISE(ABORT, 'part: deleted Session facts are immutable'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_tool_request_no_insert
BEFORE INSERT ON tool_part_request FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message JOIN protocol_event
    ON protocol_event.aggregate_type='session'
   AND protocol_event.aggregate_id=message.session_id
   AND protocol_event.type='session.deleted'
  WHERE message.id=NEW.message_id
)
BEGIN SELECT RAISE(ABORT, 'tool_part_request: deleted Session rejects new effects'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_provider_request_no_insert
BEFORE INSERT ON provider_activity_request FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message JOIN protocol_event
    ON protocol_event.aggregate_type='session'
   AND protocol_event.aggregate_id=message.session_id
   AND protocol_event.type='session.deleted'
  WHERE message.id=NEW.assistant_message_id
)
BEGIN SELECT RAISE(ABORT, 'provider_activity_request: deleted Session rejects new effects'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_control_no_insert
BEFORE INSERT ON session_control_record FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=NEW.session_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'session_control_record: deleted Session rejects new controls'); END;

CREATE TRIGGER IF NOT EXISTS assistant_effect_identity_immutable
BEFORE UPDATE ON message
FOR EACH ROW
WHEN json_extract(OLD.data,'$.role')='assistant'
  AND (
    json_type(OLD.data,'$.activationID')='text'
    OR EXISTS (SELECT 1 FROM provider_activity_request WHERE assistant_message_id=OLD.id)
    OR EXISTS (SELECT 1 FROM tool_part_request WHERE message_id=OLD.id)
  )
  AND (
    OLD.session_id IS NOT NEW.session_id
    OR json_extract(OLD.data,'$.role') IS NOT json_extract(NEW.data,'$.role')
    OR json_extract(OLD.data,'$.author') IS NOT json_extract(NEW.data,'$.author')
    OR json_extract(OLD.data,'$.parentID') IS NOT json_extract(NEW.data,'$.parentID')
    OR json_extract(OLD.data,'$.activationID') IS NOT json_extract(NEW.data,'$.activationID')
    OR json_extract(OLD.data,'$.agent') IS NOT json_extract(NEW.data,'$.agent')
    OR json_extract(OLD.data,'$.modelID') IS NOT json_extract(NEW.data,'$.modelID')
    OR json_extract(OLD.data,'$.providerID') IS NOT json_extract(NEW.data,'$.providerID')
  )
BEGIN
  SELECT RAISE(ABORT, 'message: assistant effect causal/model identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS completed_assistant_message_immutable
BEFORE UPDATE ON message
FOR EACH ROW
WHEN json_extract(OLD.data,'$.role')='assistant'
  AND json_type(OLD.data,'$.time.completed') IN ('integer','real')
  AND OLD.data <> NEW.data
BEGIN
  SELECT RAISE(ABORT, 'message: completed assistant is immutable');
END;

CREATE TRIGGER IF NOT EXISTS task_root_source_message_no_delete
BEFORE DELETE ON message
FOR EACH ROW
WHEN (
  EXISTS (SELECT 1 FROM engine_task_root_ingress WHERE source='message' AND source_id=OLD.id)
  OR json_type(OLD.data, '$.activationID')='text'
  OR EXISTS (SELECT 1 FROM protocol_event WHERE json_extract(payload,'$.inputMessageID')=OLD.id)
  OR EXISTS (SELECT 1 FROM message child WHERE json_extract(child.data,'$.parentID')=OLD.id AND json_extract(child.data,'$.role')='assistant')
)
  AND EXISTS (SELECT 1 FROM session WHERE id=OLD.session_id)
BEGIN
  SELECT RAISE(ABORT, 'message: Task-root causal facts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS task_root_source_part_no_insert
BEFORE INSERT ON part
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task_root_ingress WHERE source='message' AND source_id=NEW.message_id)
  OR EXISTS (SELECT 1 FROM protocol_event WHERE json_extract(payload,'$.inputMessageID')=NEW.message_id)
BEGIN
  SELECT RAISE(ABORT, 'part: accepted Task-root input bundle is immutable');
END;

CREATE TRIGGER IF NOT EXISTS task_root_causal_part_no_delete
BEFORE DELETE ON part
FOR EACH ROW
WHEN (
  EXISTS (SELECT 1 FROM message WHERE id=OLD.message_id AND json_type(data,'$.activationID')='text')
  OR EXISTS (SELECT 1 FROM engine_task_root_ingress WHERE source='message' AND source_id=OLD.message_id)
  OR EXISTS (SELECT 1 FROM protocol_event WHERE json_extract(payload,'$.inputMessageID')=OLD.message_id)
)
  AND EXISTS (
    SELECT 1 FROM message JOIN session ON session.id=message.session_id WHERE message.id=OLD.message_id
  )
BEGIN
  SELECT RAISE(ABORT, 'part: Task-root causal facts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS completed_assistant_part_no_insert
BEFORE INSERT ON part
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message
  WHERE id=NEW.message_id
    AND json_extract(data,'$.role')='assistant'
    AND json_type(data,'$.time.completed') IN ('integer','real')
    AND NOT (
      (
        json_extract(NEW.data,'$.type')='compaction'
        AND json_extract(data,'$.summary')=1
        AND json_extract(data,'$.author')='compaction'
      )
      OR (
        json_extract(NEW.data,'$.type') IN ('source-url','source-document','source-file','interactive-artifact')
        AND EXISTS (
          SELECT 1 FROM tool_part_request request
          JOIN tool_part_outcome outcome ON outcome.request_part_id=request.id
          WHERE request.id=json_extract(NEW.data,'$.toolPartID')
            AND request.message_id=NEW.message_id
            AND json_extract(outcome.data,'$.outcome')='completed'
        )
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'part: completed assistant content is immutable');
END;

CREATE TRIGGER IF NOT EXISTS part_tool_result_binding_insert
BEFORE INSERT ON part
FOR EACH ROW
WHEN json_type(NEW.data,'$.toolPartID') IS NOT NULL
  AND NOT (
    json_extract(NEW.data,'$.type') IN ('source-url','source-document','source-file','interactive-artifact')
    AND json_type(NEW.data,'$.toolPartID')='text'
    AND EXISTS (
      SELECT 1 FROM tool_part_request request
      JOIN tool_part_outcome outcome ON outcome.request_part_id=request.id
      WHERE request.id=json_extract(NEW.data,'$.toolPartID') AND request.message_id=NEW.message_id
        AND json_extract(outcome.data,'$.outcome')='completed'
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'part: Tool result binding requires its completed invocation');
END;

CREATE TRIGGER IF NOT EXISTS part_tool_result_binding_update
BEFORE UPDATE ON part
FOR EACH ROW
WHEN json_type(NEW.data,'$.toolPartID') IS NOT NULL
  AND NOT (
    json_extract(NEW.data,'$.type') IN ('source-url','source-document','source-file','interactive-artifact')
    AND json_type(NEW.data,'$.toolPartID')='text'
    AND EXISTS (
      SELECT 1 FROM tool_part_request request
      JOIN tool_part_outcome outcome ON outcome.request_part_id=request.id
      WHERE request.id=json_extract(NEW.data,'$.toolPartID') AND request.message_id=NEW.message_id
        AND json_extract(outcome.data,'$.outcome')='completed'
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'part: Tool result binding requires its completed invocation');
END;

CREATE TRIGGER IF NOT EXISTS completed_assistant_part_no_update
BEFORE UPDATE ON part
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message
  WHERE id=OLD.message_id
    AND json_extract(data,'$.role')='assistant'
    AND json_type(data,'$.time.completed') IN ('integer','real')
)
  AND OLD.data <> NEW.data
BEGIN
  SELECT RAISE(ABORT, 'part: completed assistant content is immutable');
END;

CREATE TRIGGER IF NOT EXISTS completed_assistant_tool_request_no_insert
BEFORE INSERT ON tool_part_request
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message
  WHERE id=NEW.message_id
    AND json_extract(data,'$.role')='assistant'
    AND json_type(data,'$.time.completed') IN ('integer','real')
)
BEGIN
  SELECT RAISE(ABORT, 'tool_part_request: cannot append after assistant completion');
END;

CREATE TRIGGER IF NOT EXISTS task_root_source_artifact_no_update
BEFORE UPDATE ON engine_artifact
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task_root_ingress WHERE source='engine_artifact' AND source_id=OLD.id)
  AND EXISTS (SELECT 1 FROM engine_task WHERE id=OLD.task_id)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: accepted Task-root source is immutable');
END;

CREATE TRIGGER IF NOT EXISTS task_root_source_artifact_no_delete
BEFORE DELETE ON engine_artifact
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task_root_ingress WHERE source='engine_artifact' AND source_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: accepted Task-root source is immutable');
END;

CREATE TRIGGER IF NOT EXISTS tool_part_request_no_update
BEFORE UPDATE ON tool_part_request FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'tool_part_request: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS tool_part_request_no_delete
BEFORE DELETE ON tool_part_request FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message JOIN session ON session.id=message.session_id WHERE message.id=OLD.message_id
)
BEGIN SELECT RAISE(ABORT, 'tool_part_request: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS tool_part_progress_running_insert
BEFORE INSERT ON tool_part_progress FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM tool_part_outcome WHERE request_part_id=NEW.request_part_id)
  OR EXISTS (
    SELECT 1 FROM tool_part_request
    JOIN message ON message.id=tool_part_request.message_id
    WHERE tool_part_request.id=NEW.request_part_id
      AND json_type(message.data,'$.time.completed') IN ('integer','real')
  )
  OR EXISTS (
    SELECT 1 FROM tool_part_request
    JOIN message ON message.id=tool_part_request.message_id
    JOIN protocol_event
      ON protocol_event.aggregate_type='session'
     AND protocol_event.aggregate_id=message.session_id
     AND protocol_event.type='session.deleted'
    WHERE tool_part_request.id=NEW.request_part_id
  )
BEGIN SELECT RAISE(ABORT, 'tool_part_progress: request is no longer running'); END;
CREATE TRIGGER IF NOT EXISTS tool_part_progress_no_update
BEFORE UPDATE ON tool_part_progress FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'tool_part_progress: immutable progress fact'); END;
CREATE TRIGGER IF NOT EXISTS tool_part_progress_no_delete
BEFORE DELETE ON tool_part_progress FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM tool_part_request
  JOIN message ON message.id=tool_part_request.message_id
  JOIN session ON session.id=message.session_id
  WHERE tool_part_request.id=OLD.request_part_id
)
BEGIN SELECT RAISE(ABORT, 'tool_part_progress: immutable progress fact'); END;
CREATE TRIGGER IF NOT EXISTS tool_part_outcome_no_update
BEFORE UPDATE ON tool_part_outcome FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'tool_part_outcome: immutable outcome fact'); END;
CREATE TRIGGER IF NOT EXISTS tool_part_outcome_no_delete
BEFORE DELETE ON tool_part_outcome FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM tool_part_request
  JOIN message ON message.id=tool_part_request.message_id
  JOIN session ON session.id=message.session_id
  WHERE tool_part_request.id=OLD.request_part_id
)
BEGIN SELECT RAISE(ABORT, 'tool_part_outcome: immutable outcome fact'); END;
CREATE TRIGGER IF NOT EXISTS provider_activity_request_no_update
BEFORE UPDATE ON provider_activity_request FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'provider_activity_request: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS provider_activity_request_no_delete
BEFORE DELETE ON provider_activity_request FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM message JOIN session ON session.id=message.session_id WHERE message.id=OLD.assistant_message_id
)
BEGIN SELECT RAISE(ABORT, 'provider_activity_request: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS provider_activity_outcome_no_update
BEFORE UPDATE ON provider_activity_outcome FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'provider_activity_outcome: immutable outcome fact'); END;
CREATE TRIGGER IF NOT EXISTS provider_activity_outcome_no_delete
BEFORE DELETE ON provider_activity_outcome FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM provider_activity_request
  JOIN message ON message.id=provider_activity_request.assistant_message_id
  JOIN session ON session.id=message.session_id
  WHERE provider_activity_request.id=OLD.request_id
)
BEGIN SELECT RAISE(ABORT, 'provider_activity_outcome: immutable outcome fact'); END;

-- Permission evidence is immutable for as long as the Project it describes
-- exists. Both tables cascade from project, so the delete guards must yield to
-- that cascade the way provider_activity_outcome does: without the parent
-- probe the trigger aborts Project deletion itself and the row becomes
-- undeletable evidence of an unreachable Project. Ledger rows carrying no
-- project_id are outcome facts that no cascade ever reaches, so they stay
-- unconditionally immutable.
CREATE TRIGGER IF NOT EXISTS permission_policy_no_update
BEFORE UPDATE ON permission_policy FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'permission_policy: immutable policy fact'); END;
CREATE TRIGGER IF NOT EXISTS permission_policy_no_delete
BEFORE DELETE ON permission_policy FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM project WHERE id=OLD.project_id)
BEGIN SELECT RAISE(ABORT, 'permission_policy: immutable policy fact'); END;
CREATE TRIGGER IF NOT EXISTS permission_ledger_no_update
BEFORE UPDATE ON permission_ledger FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'permission_ledger: immutable authorization fact'); END;
CREATE TRIGGER IF NOT EXISTS permission_ledger_no_delete
BEFORE DELETE ON permission_ledger FOR EACH ROW
WHEN OLD.project_id IS NULL OR EXISTS (SELECT 1 FROM project WHERE id=OLD.project_id)
BEGIN SELECT RAISE(ABORT, 'permission_ledger: immutable authorization fact'); END;
CREATE TRIGGER IF NOT EXISTS permission_execution_result_no_update
BEFORE UPDATE ON permission_execution_result FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'permission_execution_result: immutable effect receipt'); END;
CREATE TRIGGER IF NOT EXISTS permission_execution_result_no_delete
BEFORE DELETE ON permission_execution_result FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'permission_execution_result: immutable effect receipt'); END;

CREATE TRIGGER IF NOT EXISTS channel_ingress_accepted_no_update
BEFORE UPDATE ON channel_ingress_accepted FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'channel_ingress_accepted: immutable input fact'); END;
CREATE TRIGGER IF NOT EXISTS channel_ingress_accepted_no_delete
BEFORE DELETE ON channel_ingress_accepted FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'channel_ingress_accepted: immutable input fact'); END;
CREATE TRIGGER IF NOT EXISTS channel_ingress_outcome_no_update
BEFORE UPDATE ON channel_ingress_outcome FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'channel_ingress_outcome: immutable effect receipt'); END;
CREATE TRIGGER IF NOT EXISTS channel_ingress_outcome_no_delete
BEFORE DELETE ON channel_ingress_outcome FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'channel_ingress_outcome: immutable effect receipt'); END;

CREATE TRIGGER IF NOT EXISTS engine_git_checkpoint_request_no_update
BEFORE UPDATE ON engine_git_checkpoint_request FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_git_checkpoint_request: immutable effect request'); END;
CREATE TRIGGER IF NOT EXISTS engine_git_checkpoint_request_no_delete
BEFORE DELETE ON engine_git_checkpoint_request FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task WHERE id=OLD.task_id)
BEGIN SELECT RAISE(ABORT, 'engine_git_checkpoint_request: immutable effect request'); END;
CREATE TRIGGER IF NOT EXISTS engine_git_checkpoint_outcome_no_update
BEFORE UPDATE ON engine_git_checkpoint_outcome FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_git_checkpoint_outcome: immutable effect receipt'); END;
CREATE TRIGGER IF NOT EXISTS engine_git_checkpoint_outcome_no_delete
BEFORE DELETE ON engine_git_checkpoint_outcome FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_git_checkpoint_request WHERE id=OLD.request_id)
BEGIN SELECT RAISE(ABORT, 'engine_git_checkpoint_outcome: immutable effect receipt'); END;

CREATE TRIGGER IF NOT EXISTS event_job_definition_revision_no_update
BEFORE UPDATE ON event_job FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job: definition revisions are immutable; append a revision'); END;
CREATE TRIGGER IF NOT EXISTS event_job_definition_revision_no_delete
BEFORE DELETE ON event_job FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job: definition revisions are immutable; append a tombstone revision'); END;
CREATE TRIGGER IF NOT EXISTS event_job_definition_tombstone_no_update
BEFORE UPDATE ON event_job_definition_tombstone FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_definition_tombstone: immutable deletion fact'); END;
CREATE TRIGGER IF NOT EXISTS event_job_definition_tombstone_no_delete
BEFORE DELETE ON event_job_definition_tombstone FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_definition_tombstone: immutable deletion fact'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_no_update
BEFORE UPDATE ON event_job_fire FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_fire: occurrence input is immutable; append a receipt'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_no_delete
BEFORE DELETE ON event_job_fire FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_fire: occurrence history is immutable'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_definition_insert
BEFORE INSERT ON event_job_fire FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM event_job AS definition
  WHERE definition.id=NEW.event_job_revision_id
    AND definition.definition_id=NEW.definition_id
)
BEGIN SELECT RAISE(ABORT, 'event_job_fire: definition queue authority mismatch'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_mission_reservation_insert
BEFORE INSERT ON event_job_fire FOR EACH ROW
WHEN (
  EXISTS (
    SELECT 1 FROM event_job AS definition
    JOIN session AS target ON target.id=definition.session_id
    WHERE definition.id=NEW.event_job_revision_id AND target.kind='mission'
  )
  AND NEW.mission_opened_event_id IS NULL
  AND NEW.mission_disposition IS NULL
  AND NEW.mission_closure_event_id IS NULL
) OR (
  NOT EXISTS (
    SELECT 1 FROM event_job AS definition
    JOIN session AS target ON target.id=definition.session_id
    WHERE definition.id=NEW.event_job_revision_id AND target.kind='mission'
  )
  AND (
    NEW.mission_opened_event_id IS NOT NULL
    OR NEW.mission_disposition IS NOT NULL
    OR NEW.mission_closure_event_id IS NOT NULL
  )
)
BEGIN
  SELECT RAISE(ABORT, 'event_job_fire: Mission target requires one exact active or terminal reservation');
END;
CREATE TRIGGER IF NOT EXISTS event_occurrence_no_update
BEFORE UPDATE ON event_occurrence FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_occurrence: input fact is immutable'); END;
CREATE TRIGGER IF NOT EXISTS event_occurrence_no_delete
BEFORE DELETE ON event_occurrence FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_occurrence: input history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS bus_publication_outbox_no_update
BEFORE UPDATE ON bus_publication_outbox FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_outbox: publication input is immutable'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_outbox_no_delete
BEFORE DELETE ON bus_publication_outbox FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_outbox: publication history is immutable'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_owner_no_update
BEFORE UPDATE ON bus_publication_owner FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_owner: immutable original Project occurrence'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_owner_no_delete
BEFORE DELETE ON bus_publication_owner FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_owner: original owner history is immutable'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_owner_insert
BEFORE INSERT ON bus_publication_owner FOR EACH ROW
WHEN NEW.project_generation IS NULL OR NOT EXISTS (
  SELECT 1 FROM bus_publication_outbox AS source JOIN project ON project.id=source.project_id
  WHERE source.occurrence_id=NEW.occurrence_id AND project.generation=NEW.project_generation
)
BEGIN SELECT RAISE(ABORT, 'bus_publication_owner: new source must bind its exact current Project'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_delivery_no_update
BEFORE UPDATE ON bus_publication_delivery FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_delivery: effect request is immutable'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_delivery_no_delete
BEFORE DELETE ON bus_publication_delivery FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_delivery: effect request history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS protocol_event_task_project_insert
BEFORE INSERT ON protocol_event FOR EACH ROW
WHEN NEW.aggregate_type='task'
  AND NOT EXISTS (
    SELECT 1 FROM engine_task task
    WHERE task.id=NEW.aggregate_id AND task.project_id=NEW.project_id
  )
BEGIN SELECT RAISE(ABORT, 'protocol_event: Task Project authority mismatch'); END;
CREATE TRIGGER IF NOT EXISTS worker_turn_descriptor_task_project_insert
BEFORE INSERT ON worker_turn_descriptor FOR EACH ROW
WHEN json_extract(NEW.payload,'$.lifecycle.taskID') IS NOT NEW.task_id
  OR EXISTS (
    SELECT 1 FROM engine_artifact settlement
    WHERE settlement.task_id=NEW.task_id AND settlement.kind='dispatch_settlement'
      AND json_extract(settlement.payload,'$.dispatch_id')=json_extract(NEW.payload,'$.dispatchTurn.current_dispatch_id')
      AND json_extract(settlement.payload,'$.outcome.kind')='infrastructure_failure'
      AND json_type(settlement.payload,'$.outcome.session_id') IS NULL
  )
  OR NOT EXISTS (
    SELECT 1
    FROM engine_task task
    JOIN session ON session.id=NEW.session_id
    WHERE task.id=NEW.task_id
      AND task.project_id=NEW.project_id
      AND session.project_id=NEW.project_id
  )
  OR NOT EXISTS (
    SELECT 1 FROM engine_artifact lineage
    WHERE lineage.kind='dispatch_lineage'
      AND lineage.task_id=NEW.task_id
      AND json_extract(lineage.payload,'$.child_session_id')=NEW.session_id
      AND json_extract(lineage.payload,'$.dispatch_id')
        = json_extract(NEW.payload,'$.dispatchTurn.current_dispatch_id')
  )
BEGIN SELECT RAISE(ABORT, 'worker_turn_descriptor: Task Project or dispatch lineage authority mismatch'); END;
CREATE TRIGGER IF NOT EXISTS worker_turn_descriptor_no_update
BEFORE UPDATE ON worker_turn_descriptor FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'worker_turn_descriptor: immutable dispatch authority'); END;
CREATE TRIGGER IF NOT EXISTS worker_turn_descriptor_no_delete
BEFORE DELETE ON worker_turn_descriptor FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM session WHERE id=OLD.session_id)
BEGIN SELECT RAISE(ABORT, 'worker_turn_descriptor: immutable dispatch authority'); END;
CREATE TRIGGER IF NOT EXISTS protocol_event_no_update
BEFORE UPDATE ON protocol_event FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'protocol_event: immutable domain fact'); END;
CREATE TRIGGER IF NOT EXISTS protocol_event_no_delete
BEFORE DELETE ON protocol_event FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'protocol_event: immutable domain fact'); END;
CREATE TRIGGER IF NOT EXISTS protocol_inbox_no_update
BEFORE UPDATE ON protocol_inbox FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'protocol_inbox: immutable delivery request'); END;
CREATE TRIGGER IF NOT EXISTS protocol_inbox_no_delete
BEFORE DELETE ON protocol_inbox FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'protocol_inbox: immutable delivery request'); END;
CREATE TRIGGER IF NOT EXISTS protocol_delivery_receipt_no_update
BEFORE UPDATE ON protocol_delivery_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'protocol_delivery_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS protocol_delivery_receipt_no_delete
BEFORE DELETE ON protocol_delivery_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'protocol_delivery_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_receipt_no_update
BEFORE UPDATE ON automation_run_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_receipt_no_delete
BEFORE DELETE ON automation_run_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_terminal_frontier_insert
BEFORE INSERT ON automation_run_receipt FOR EACH ROW
WHEN NEW.outcome<>'retry_wait' AND EXISTS (
  SELECT 1
  FROM automation_run AS settled
  JOIN automation_fire_frontier AS frontier ON frontier.fire_id=settled.fire_id
  WHERE settled.id=NEW.run_id
    AND NOT EXISTS (
      SELECT 1
      FROM automation_run AS candidate
      LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
        SELECT latest.id
        FROM automation_run_receipt AS latest
        WHERE latest.run_id=candidate.id
        ORDER BY latest.time_created DESC,latest.id DESC
        LIMIT 1
      )
      WHERE candidate.fire_id=settled.fire_id
        AND candidate.id<>NEW.run_id
        AND (receipt.id IS NULL OR receipt.outcome='retry_wait')
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: terminal settlement must advance the Fire frontier'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_terminal_mission_reservation_insert
BEFORE INSERT ON automation_run_receipt FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM automation_run AS run
  WHERE run.id=NEW.run_id
    AND run.mission_disposition='mission_closed'
    AND (
      NEW.outcome<>'disposition'
      OR NEW.disposition<>'mission_closed'
      OR NEW.closure_event_id IS NOT run.mission_closure_event_id
      OR NEW.error IS NOT NULL
      OR EXISTS (SELECT 1 FROM automation_run_receipt AS existing WHERE existing.run_id=run.id)
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_run_receipt: terminal Mission reservation requires its exact closure receipt'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_receipt_no_update
BEFORE UPDATE ON event_job_fire_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_receipt_no_delete
BEFORE DELETE ON event_job_fire_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_receipt_frontier_insert
BEFORE INSERT ON event_job_fire_receipt FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM event_job_fire AS fire
  WHERE fire.id=NEW.fire_id
    AND fire.definition_id=NEW.definition_id
    AND fire.queue_position=NEW.queue_position
)
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: Fire frontier authority mismatch'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_terminal_fifo_insert
BEFORE INSERT ON event_job_fire_receipt FOR EACH ROW
WHEN NEW.outcome<>'retry_wait' AND NEW.queue_position<>(
  COALESCE((
    SELECT terminal.queue_position
    FROM event_job_fire_receipt AS terminal
    WHERE terminal.definition_id=NEW.definition_id
      AND terminal.outcome<>'retry_wait'
    ORDER BY terminal.queue_position DESC
    LIMIT 1
  ), 0) + 1
)
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: terminal settlement must advance the FIFO frontier'); END;
CREATE TRIGGER IF NOT EXISTS event_job_fire_terminal_mission_reservation_insert
BEFORE INSERT ON event_job_fire_receipt FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM event_job_fire AS fire
  WHERE fire.id=NEW.fire_id
    AND fire.mission_disposition='mission_closed'
    AND (
      NEW.outcome<>'disposition'
      OR NEW.disposition<>'mission_closed'
      OR NEW.closure_event_id IS NOT fire.mission_closure_event_id
      OR NEW.error IS NOT NULL
    )
)
BEGIN SELECT RAISE(ABORT, 'event_job_fire_receipt: terminal Mission reservation requires its exact closure receipt'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_root_ingress_project_insert
BEFORE INSERT ON engine_task_root_ingress FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM engine_task task
  WHERE task.id=NEW.task_id AND task.project_id=NEW.project_id
)
BEGIN SELECT RAISE(ABORT, 'engine_task_root_ingress: Task Project authority mismatch'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_root_ingress_no_update
BEFORE UPDATE ON engine_task_root_ingress FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_task_root_ingress: immutable input fact'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_root_ingress_no_delete
BEFORE DELETE ON engine_task_root_ingress FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task WHERE id = OLD.task_id)
BEGIN SELECT RAISE(ABORT, 'engine_task_root_ingress: immutable input fact'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_root_ingress_policy_no_update
BEFORE UPDATE ON engine_task_root_ingress_policy FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_task_root_ingress_policy: immutable policy fact'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_root_ingress_policy_no_delete
BEFORE DELETE ON engine_task_root_ingress_policy FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_task_root_ingress_policy: immutable policy fact'); END;

CREATE TRIGGER IF NOT EXISTS engine_task_wait_registration_no_update
BEFORE UPDATE ON engine_task_wait_registration FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_task_wait_registration: immutable wait intent'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_wait_registration_no_delete
BEFORE DELETE ON engine_task_wait_registration FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task WHERE id=OLD.task_id)
BEGIN SELECT RAISE(ABORT, 'engine_task_wait_registration: immutable wait intent'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_wait_registration_lineage_insert
BEFORE INSERT ON engine_task_wait_registration FOR EACH ROW
WHEN NOT EXISTS (
    SELECT 1
    FROM tool_part_request AS request
    JOIN message AS creator
      ON creator.id=request.message_id
      AND json_extract(creator.data,'$.role')='assistant'
      AND json_extract(creator.data,'$.activationID')=NEW.creator_activation_id
    JOIN engine_control_activation_lease AS lease
      ON lease.id=NEW.creator_activation_id
      AND lease.target='task_root_ingress'
      AND lease.target_id=NEW.creator_ingress_id
      AND lease.expires_at>NEW.time_created
    JOIN engine_task_root_ingress AS ingress
      ON ingress.id=NEW.creator_ingress_id
      AND ingress.task_id=NEW.task_id
      AND ingress.project_id=NEW.project_id
      AND ingress.execution_epoch=NEW.execution_epoch
    JOIN engine_task AS task
      ON task.id=NEW.task_id
      AND task.project_id=NEW.project_id
    WHERE request.id=NEW.tool_part_id
      AND json_extract(request.data,'$.tool')='wait'
  )
BEGIN SELECT RAISE(ABORT, 'engine_task_wait_registration: invalid Tool creator lineage'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_wait_settlement_no_update
BEFORE UPDATE ON engine_task_wait_settlement FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_task_wait_settlement: immutable settlement'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_wait_settlement_lineage_insert
BEFORE INSERT ON engine_task_wait_settlement FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1
  FROM engine_task_wait_registration AS wait
  JOIN engine_task_root_ingress AS ingress ON ingress.id=NEW.ingress_id
  WHERE wait.id=NEW.wait_id
    AND wait.task_id=ingress.task_id
    AND wait.execution_epoch=ingress.execution_epoch
    AND (
      (
        NEW.disposition='superseded'
        AND ingress.time_accepted>=wait.time_created
        AND NOT (
          ingress.source='inline'
          AND ingress.source_id=wait.id
          AND json_extract(ingress.inline_payload,'$.taskWaitWake.jobID')=wait.id
        )
        AND ingress.sequence>(
          SELECT creator.sequence
          FROM engine_task_root_ingress AS creator
          WHERE creator.id=wait.creator_ingress_id
        )
      )
      OR (
        NEW.disposition='due_ingress_accepted'
        AND ingress.source='inline'
        AND ingress.source_id=wait.id
        AND json_type(ingress.inline_payload,'$.taskWaitWake')='object'
        AND json_extract(ingress.inline_payload,'$.taskWaitWake.jobID')=wait.id
        AND json_extract(ingress.inline_payload,'$.taskWaitWake.fireID')=wait.id
        AND json_extract(ingress.inline_payload,'$.taskWaitWake.dueAt')=wait.due_at
        AND ingress.time_accepted>=wait.due_at
        AND NEW.time_created>=ingress.time_accepted
      )
    )
)
BEGIN SELECT RAISE(ABORT, 'engine_task_wait_settlement: wait and ingress lineage must match'); END;
CREATE TRIGGER IF NOT EXISTS engine_task_wait_settlement_no_delete
BEFORE DELETE ON engine_task_wait_settlement FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM engine_task_wait_registration AS wait
  JOIN engine_task AS task ON task.id=wait.task_id
  WHERE wait.id=OLD.wait_id
)
BEGIN SELECT RAISE(ABORT, 'engine_task_wait_settlement: immutable settlement'); END;

CREATE TRIGGER IF NOT EXISTS automation_project_target_no_update
BEFORE UPDATE ON automation_project_target FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_project_target: immutable definition input'); END;
CREATE TRIGGER IF NOT EXISTS automation_project_target_no_delete
BEFORE DELETE ON automation_project_target FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_project_target: immutable definition input'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_delivery_receipt_no_update
BEFORE UPDATE ON bus_publication_delivery_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_delivery_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_delivery_receipt_no_delete
BEFORE DELETE ON bus_publication_delivery_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_delivery_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_phase_receipt_no_update
BEFORE UPDATE ON bus_publication_phase_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_phase_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_phase_receipt_no_delete
BEFORE DELETE ON bus_publication_phase_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_phase_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_attempt_receipt_no_update
BEFORE UPDATE ON bus_publication_attempt_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_attempt_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS bus_publication_attempt_receipt_no_delete
BEFORE DELETE ON bus_publication_attempt_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'bus_publication_attempt_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS engine_interaction_request_no_update
BEFORE UPDATE ON engine_interaction_request FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_interaction_request: immutable input fact'); END;
CREATE TRIGGER IF NOT EXISTS engine_interaction_request_no_delete
BEFORE DELETE ON engine_interaction_request FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_interaction_request: immutable input fact'); END;
CREATE TRIGGER IF NOT EXISTS engine_interaction_outcome_no_update
BEFORE UPDATE ON engine_interaction_outcome FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_interaction_outcome: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS engine_interaction_outcome_no_delete
BEFORE DELETE ON engine_interaction_outcome FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_interaction_outcome: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS engine_build_observation_cleanup_no_update
BEFORE UPDATE ON engine_build_observation_cleanup FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_build_observation_cleanup: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS engine_build_observation_cleanup_no_delete
BEFORE DELETE ON engine_build_observation_cleanup FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task WHERE id = OLD.task_id)
BEGIN SELECT RAISE(ABORT, 'engine_build_observation_cleanup: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS engine_build_observation_cleanup_receipt_no_update
BEFORE UPDATE ON engine_build_observation_cleanup_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_build_observation_cleanup_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS engine_build_observation_cleanup_receipt_no_delete
BEFORE DELETE ON engine_build_observation_cleanup_receipt FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_build_observation_cleanup WHERE observation_id = OLD.observation_id)
BEGIN SELECT RAISE(ABORT, 'engine_build_observation_cleanup_receipt: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS session_control_record_no_update
BEFORE UPDATE ON session_control_record FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_control_record: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS session_control_record_no_delete
BEFORE DELETE ON session_control_record FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM session WHERE id=OLD.session_id)
BEGIN SELECT RAISE(ABORT, 'session_control_record: immutable request fact'); END;
CREATE TRIGGER IF NOT EXISTS session_control_event_no_update
BEFORE UPDATE ON session_control_event FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_control_event: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS session_control_event_no_delete
BEFORE DELETE ON session_control_event FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM session_control_record
  JOIN session ON session.id=session_control_record.session_id
  WHERE session_control_record.id=OLD.control_id
)
BEGIN SELECT RAISE(ABORT, 'session_control_event: immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS engine_progress_snapshot_no_update
BEFORE UPDATE ON engine_progress_snapshot FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_progress_snapshot: immutable authored checkpoint'); END;
CREATE TRIGGER IF NOT EXISTS engine_progress_snapshot_no_delete
BEFORE DELETE ON engine_progress_snapshot FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task WHERE id=OLD.task_id)
BEGIN SELECT RAISE(ABORT, 'engine_progress_snapshot: immutable authored checkpoint'); END;

CREATE TRIGGER IF NOT EXISTS task_operator_message_request_insert
BEFORE INSERT ON message
FOR EACH ROW
WHEN json_type(NEW.data, '$.extra.task_root_message.operatorRequest') IS NOT NULL
  AND (
    json_extract(NEW.data, '$.role') IS NOT 'user'
    OR json_extract(NEW.data, '$.author') IS NOT 'user'
    OR json_extract(NEW.data, '$.extra.task_root_message.protocol') IS NOT 'task-root-message'
    OR json_extract(NEW.data, '$.extra.task_root_message.kind') IS NOT 'operator'
    OR json_type(NEW.data, '$.extra.task_root_message.schedulerDelivery') IS NOT NULL
    OR json_type(NEW.data, '$.extra.task_root_message.operatorRequest') IS NOT 'object'
    OR json_type(NEW.data, '$.extra.task_root_message.operatorRequest.version') IS NOT 'integer'
    OR json_extract(NEW.data, '$.extra.task_root_message.operatorRequest.version') IS NOT 1
    OR json_type(NEW.data, '$.extra.task_root_message.operatorRequest.requestID') IS NOT 'text'
    OR length(trim(json_extract(NEW.data, '$.extra.task_root_message.operatorRequest.requestID'))) NOT BETWEEN 1 AND 200
    OR json_type(NEW.data, '$.extra.task_root_message.operatorRequest.fingerprint') IS NOT 'text'
    OR length(json_extract(NEW.data, '$.extra.task_root_message.operatorRequest.fingerprint')) != 64
    OR json_extract(NEW.data, '$.extra.task_root_message.operatorRequest.fingerprint') GLOB '*[^0-9a-f]*'
    OR NOT EXISTS (
      SELECT 1 FROM engine_task t JOIN session s ON s.id=t.session_id
      WHERE t.id=json_extract(NEW.data, '$.extra.task_root_message.taskID')
        AND s.id=NEW.session_id AND s.project_id=t.project_id AND s.kind='root'
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'message: invalid Task operator request binding');
END;

CREATE TRIGGER IF NOT EXISTS task_operator_message_request_immutable_update
BEFORE UPDATE ON message
FOR EACH ROW
WHEN json_extract(NEW.data, '$.extra.task_root_message.operatorRequest')
  IS NOT json_extract(OLD.data, '$.extra.task_root_message.operatorRequest')
BEGIN
  SELECT RAISE(ABORT, 'message: Task operator request binding is immutable');
END;

CREATE TRIGGER IF NOT EXISTS session_inbox_item_no_update
BEFORE UPDATE ON session_inbox_item FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_inbox_item: immutable submitted item'); END;

CREATE TRIGGER IF NOT EXISTS session_inbox_event_no_update
BEFORE UPDATE ON session_inbox_event FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_inbox_event: immutable inbox event'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_inbox_item_no_insert
BEFORE INSERT ON session_inbox_item FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=NEW.session_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'session_inbox_item: deleted Session rejects new items'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_inbox_event_no_insert
BEFORE INSERT ON session_inbox_event FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=NEW.session_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'session_inbox_event: deleted Session rejects new events'); END;

CREATE TRIGGER IF NOT EXISTS session_event_no_update
BEFORE UPDATE ON session_event FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'session_event: immutable event log'); END;

CREATE TRIGGER IF NOT EXISTS session_event_no_delete
BEFORE DELETE ON session_event FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM session WHERE id = OLD.session_id)
BEGIN SELECT RAISE(ABORT, 'session_event: immutable event log'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_event_no_insert
BEFORE INSERT ON session_event FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type = 'session' AND aggregate_id = NEW.session_id AND type = 'session.deleted')
BEGIN SELECT RAISE(ABORT, 'session_event: deleted Session rejects new events'); END;
`
