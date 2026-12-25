export const coordination = /* sql */ `CREATE TRIGGER IF NOT EXISTS engine_agent_coordination_fact_no_update
BEFORE UPDATE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind IN (
  'agent_coordination_request','agent_coordination_response','agent_coordination_action',
  'agent_coordination_action_outcome'
)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: agent coordination facts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS engine_agent_coordination_fact_no_delete
BEFORE DELETE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind IN (
  'agent_coordination_request','agent_coordination_response','agent_coordination_action',
  'agent_coordination_action_outcome'
)
AND EXISTS (SELECT 1 FROM engine_task task WHERE task.id=OLD.task_id)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: agent coordination facts are immutable until Task retention');
END;

-- Architect ContractGraph and GoalGraphProjection rows are immutable
-- execution facts. Mutable coordination and ingress artifacts keep their dedicated
-- update protocols; these two kinds can only be superseded by appending a new
-- exact Artifact.
CREATE TRIGGER IF NOT EXISTS engine_goal_graph_artifact_immutable
BEFORE UPDATE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind IN ('architect_contract_graph', 'goal_graph_projection', 'goal_workload')
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: domain publication facts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS engine_goal_exact_artifact_binding_insert
BEFORE INSERT ON engine_goal
FOR EACH ROW
WHEN
  (NEW.requirement_set_artifact_id IS NULL) != (NEW.requirement_set_artifact_sha256 IS NULL)
  OR (NEW.requirement_set_artifact_id IS NULL) != (NEW.requirement_set_artifact_revision IS NULL)
  OR (NEW.contract_graph_artifact_id IS NULL) != (NEW.contract_graph_artifact_sha256 IS NULL)
  OR (NEW.contract_graph_artifact_id IS NULL) != (NEW.contract_graph_artifact_revision IS NULL)
  OR (
    NEW.requirement_set_artifact_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM engine_artifact
      WHERE id = NEW.requirement_set_artifact_id
        AND task_id = NEW.task_id
        AND kind = 'requirement_set'
        AND catalog_revision = NEW.requirement_set_artifact_revision
        AND payload_sha256 = NEW.requirement_set_artifact_sha256
    )
    AND NOT EXISTS (
      SELECT 1 FROM engine_artifact_version
      WHERE artifact_id = NEW.requirement_set_artifact_id
        AND task_id = NEW.task_id
        AND kind = 'requirement_set'
        AND catalog_revision = NEW.requirement_set_artifact_revision
        AND payload_sha256 = NEW.requirement_set_artifact_sha256
    )
  )
  OR (
    NEW.contract_graph_artifact_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM engine_artifact
      WHERE id = NEW.contract_graph_artifact_id
        AND task_id = NEW.task_id
        AND kind = 'architect_contract_graph'
        AND catalog_revision = NEW.contract_graph_artifact_revision
        AND payload_sha256 = NEW.contract_graph_artifact_sha256
    )
    AND NOT EXISTS (
      SELECT 1 FROM engine_artifact_version
      WHERE artifact_id = NEW.contract_graph_artifact_id
        AND task_id = NEW.task_id
        AND kind = 'architect_contract_graph'
        AND catalog_revision = NEW.contract_graph_artifact_revision
        AND payload_sha256 = NEW.contract_graph_artifact_sha256
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_goal: Artifact bindings must be exact same-Task locators');
END;

CREATE TRIGGER IF NOT EXISTS engine_goal_immutable
BEFORE UPDATE ON engine_goal
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'engine_goal: Goal revisions are immutable; append a new revision fact');
END;

CREATE TRIGGER IF NOT EXISTS engine_goal_supersede_same_task_insert
BEFORE INSERT ON engine_goal
FOR EACH ROW
WHEN
  NEW.supersede_of IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM engine_goal
    WHERE id = NEW.supersede_of
      AND task_id = NEW.task_id
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_goal: supersede_of must reference an existing Goal in the same Task');
END;

CREATE TRIGGER IF NOT EXISTS automation_definition_revision_no_update
BEFORE UPDATE ON automation
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'automation: definition revisions are immutable; append a revision');
END;

CREATE TRIGGER IF NOT EXISTS automation_definition_revision_no_delete
BEFORE DELETE ON automation
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'automation: definition revisions are immutable; append a tombstone revision');
END;

CREATE TRIGGER IF NOT EXISTS automation_definition_tombstone_no_update
BEFORE UPDATE ON automation_definition_tombstone FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_definition_tombstone: immutable deletion fact'); END;
CREATE TRIGGER IF NOT EXISTS automation_definition_tombstone_no_delete
BEFORE DELETE ON automation_definition_tombstone FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_definition_tombstone: immutable deletion fact'); END;

CREATE TRIGGER IF NOT EXISTS automation_fire_no_update
BEFORE UPDATE ON automation_fire FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_fire: immutable logical occurrence'); END;
CREATE TRIGGER IF NOT EXISTS automation_fire_no_delete
BEFORE DELETE ON automation_fire FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_fire: immutable logical occurrence'); END;

CREATE TRIGGER IF NOT EXISTS automation_fire_frontier_authority_insert
BEFORE INSERT ON automation_fire_frontier FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1
  FROM automation AS revision
  JOIN automation_fire AS fire
    ON fire.id=NEW.fire_id
    AND fire.automation_revision_id=revision.id
  WHERE revision.id=NEW.automation_revision_id
    AND revision.definition_id=NEW.definition_id
    AND (revision.status='active' OR fire.origin IN ('manual_api','manual_tool'))
    AND NEW.available_at>=fire.scheduled_due_at
    AND NOT EXISTS (
      SELECT 1 FROM automation AS later
      WHERE later.definition_id=revision.definition_id
        AND (
          later.revision>revision.revision
          OR (later.revision=revision.revision AND later.id>revision.id)
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM automation_definition_tombstone AS tombstone
      WHERE tombstone.definition_id=revision.definition_id
        AND tombstone.revision>=revision.revision
    )
    AND NOT (
      EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND NOT EXISTS (
        SELECT 1
        FROM automation_run AS run
        LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
          SELECT latest.id
          FROM automation_run_receipt AS latest
          WHERE latest.run_id=run.id
          ORDER BY latest.time_created DESC,latest.id DESC
          LIMIT 1
        )
        WHERE run.fire_id=fire.id
          AND (receipt.id IS NULL OR receipt.outcome='retry_wait')
      )
    )
    AND NOT (
      NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND EXISTS (
        SELECT 1
        FROM automation_fire_attempt AS attempt
        JOIN automation_fire_attempt_receipt AS receipt ON receipt.attempt_id=attempt.id
        WHERE attempt.fire_id=fire.id
          AND receipt.outcome='failed'
          AND NOT EXISTS (
            SELECT 1 FROM automation_fire_attempt AS later
            WHERE later.fire_id=fire.id
              AND (
                later.ordinal>attempt.ordinal
                OR (later.ordinal=attempt.ordinal AND later.id>attempt.id)
              )
          )
      )
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_fire_frontier: invalid current Fire authority'); END;

CREATE TRIGGER IF NOT EXISTS automation_fire_frontier_authority_update
BEFORE UPDATE ON automation_fire_frontier FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1
  FROM automation AS revision
  JOIN automation_fire AS fire
    ON fire.id=NEW.fire_id
    AND fire.automation_revision_id=revision.id
  WHERE revision.id=NEW.automation_revision_id
    AND revision.definition_id=NEW.definition_id
    AND (revision.status='active' OR fire.origin IN ('manual_api','manual_tool'))
    AND NEW.available_at>=fire.scheduled_due_at
    AND NOT EXISTS (
      SELECT 1 FROM automation AS later
      WHERE later.definition_id=revision.definition_id
        AND (
          later.revision>revision.revision
          OR (later.revision=revision.revision AND later.id>revision.id)
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM automation_definition_tombstone AS tombstone
      WHERE tombstone.definition_id=revision.definition_id
        AND tombstone.revision>=revision.revision
    )
    AND NOT (
      EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND NOT EXISTS (
        SELECT 1
        FROM automation_run AS run
        LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
          SELECT latest.id
          FROM automation_run_receipt AS latest
          WHERE latest.run_id=run.id
          ORDER BY latest.time_created DESC,latest.id DESC
          LIMIT 1
        )
        WHERE run.fire_id=fire.id
          AND (receipt.id IS NULL OR receipt.outcome='retry_wait')
      )
    )
    AND NOT (
      NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=fire.id)
      AND EXISTS (
        SELECT 1
        FROM automation_fire_attempt AS attempt
        JOIN automation_fire_attempt_receipt AS receipt ON receipt.attempt_id=attempt.id
        WHERE attempt.fire_id=fire.id
          AND receipt.outcome='failed'
          AND NOT EXISTS (
            SELECT 1 FROM automation_fire_attempt AS later
            WHERE later.fire_id=fire.id
              AND (
                later.ordinal>attempt.ordinal
                OR (later.ordinal=attempt.ordinal AND later.id>attempt.id)
              )
          )
      )
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_fire_frontier: invalid current Fire authority'); END;

CREATE TRIGGER IF NOT EXISTS automation_delay_settlement_no_update
BEFORE UPDATE ON automation_delay_settlement FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_delay_settlement: immutable admission settlement'); END;
CREATE TRIGGER IF NOT EXISTS automation_delay_settlement_no_delete
BEFORE DELETE ON automation_delay_settlement FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_delay_settlement: immutable admission settlement'); END;
CREATE TRIGGER IF NOT EXISTS automation_delay_settlement_lineage_insert
BEFORE INSERT ON automation_delay_settlement FOR EACH ROW
WHEN
  json_type(NEW.accepted_input_message_ids)<>'array'
  OR json_array_length(NEW.accepted_input_message_ids)=0
  OR NOT EXISTS (
    SELECT 1
    FROM automation AS definition
    JOIN message AS assistant
      ON assistant.id=NEW.assistant_message_id
      AND assistant.session_id=definition.session_id
      AND json_extract(assistant.data,'$.role')='assistant'
    WHERE definition.definition_id=NEW.definition_id
      AND definition.kind='delay'
      AND definition.session_id IS NOT NULL
      AND json_type(assistant.data,'$.acceptedInputMessageIDs')='array'
      AND json(json_extract(assistant.data,'$.acceptedInputMessageIDs'))=json(NEW.accepted_input_message_ids)
  )
  OR EXISTS (
    SELECT 1
    FROM json_each(NEW.accepted_input_message_ids) AS accepted
    LEFT JOIN message AS input ON input.id=accepted.value
    JOIN automation AS definition ON definition.definition_id=NEW.definition_id
    WHERE input.id IS NULL
      OR input.session_id<>definition.session_id
      OR json_extract(input.data,'$.role')<>'user'
  )
  OR (
    NEW.disposition='due_accepted'
    AND NOT EXISTS (
      SELECT 1
      FROM json_each(NEW.accepted_input_message_ids) AS accepted
      JOIN message AS wake
        ON wake.id=accepted.value
        AND json_extract(wake.data,'$.role')='user'
      JOIN automation_fire AS fire
        ON fire.id=NEW.fire_id
      JOIN automation AS definition
        ON definition.id=fire.automation_revision_id
      JOIN automation_run AS run
        ON run.fire_id=fire.id
        AND run.automation_revision_id=fire.automation_revision_id
      WHERE definition.definition_id=NEW.definition_id
        AND definition.kind='delay'
        AND wake.session_id=definition.session_id
        AND json_extract(wake.data,'$.extra.wake_reason.source')='scheduler.automation'
        AND json_extract(wake.data,'$.extra.wake_reason.jobID')=definition.definition_id
        AND json_extract(wake.data,'$.extra.wake_reason.fireID')=fire.id
        AND (
          SELECT count(*) FROM automation_run AS exact_run
          WHERE exact_run.fire_id=fire.id
            AND exact_run.automation_revision_id=fire.automation_revision_id
        )=1
    )
  )
BEGIN SELECT RAISE(ABORT, 'automation_delay_settlement: invalid Session delay admission lineage'); END;

CREATE TRIGGER IF NOT EXISTS automation_fire_attempt_no_update
BEFORE UPDATE ON automation_fire_attempt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_fire_attempt: immutable physical attempt'); END;
CREATE TRIGGER IF NOT EXISTS automation_fire_attempt_no_delete
BEFORE DELETE ON automation_fire_attempt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_fire_attempt: immutable physical attempt'); END;
CREATE TRIGGER IF NOT EXISTS engine_control_activation_lease_grant_no_update
BEFORE UPDATE ON engine_control_activation_lease_grant FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_control_activation_lease_grant: immutable lease grant'); END;
CREATE TRIGGER IF NOT EXISTS engine_control_activation_lease_grant_no_delete
BEFORE DELETE ON engine_control_activation_lease_grant FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'engine_control_activation_lease_grant: immutable lease grant'); END;
CREATE TRIGGER IF NOT EXISTS engine_control_activation_lease_grant_insert
BEFORE INSERT ON engine_control_activation_lease_grant FOR EACH ROW
WHEN NEW.ordinal<>(
    SELECT COALESCE(max(existing.ordinal),0)+1
    FROM engine_control_activation_lease_grant AS existing
    WHERE existing.lease_id=NEW.lease_id
  )
  OR NOT EXISTS (
    SELECT 1
    FROM engine_control_activation_lease AS lease
    WHERE lease.id=NEW.lease_id
      AND lease.expires_at=NEW.expires_at
      AND lease.time_activated<=NEW.time_created
      AND NEW.expires_at>NEW.time_created
  )
BEGIN SELECT RAISE(ABORT, 'engine_control_activation_lease_grant: invalid grant authority'); END;
CREATE TRIGGER IF NOT EXISTS automation_fire_attempt_admission_insert
BEFORE INSERT ON automation_fire_attempt FOR EACH ROW
WHEN
  NEW.ordinal<>(
    SELECT COALESCE(max(existing.ordinal),0)+1
    FROM automation_fire_attempt AS existing
    WHERE existing.fire_id=NEW.fire_id
  )
  OR NOT EXISTS (
    SELECT 1
    FROM automation_fire AS fire
    JOIN automation AS definition ON definition.id=fire.automation_revision_id
    JOIN engine_control_activation_lease AS lease
      ON lease.target='automation'
      AND lease.id=NEW.lease_id
      AND lease.target_id=definition.definition_id
      AND lease.owner_occurrence_id=NEW.owner_occurrence_id
      AND NEW.lease_expires_at=lease.expires_at
      AND NEW.lease_expires_at>NEW.time_created
    JOIN engine_control_activation_lease_grant AS grant_authority
      ON grant_authority.lease_id=lease.id
      AND grant_authority.ordinal=NEW.lease_grant_ordinal
      AND grant_authority.expires_at=NEW.lease_expires_at
      AND grant_authority.time_created<=NEW.time_created
      AND NOT EXISTS (
        SELECT 1 FROM engine_control_activation_lease_grant AS later_grant
        WHERE later_grant.lease_id=grant_authority.lease_id
          AND later_grant.ordinal>grant_authority.ordinal
      )
    WHERE fire.id=NEW.fire_id
      AND NOT EXISTS (
        SELECT 1
        FROM engine_control_activation_lease AS later
        WHERE later.target='automation'
          AND later.target_id=definition.definition_id
          AND (
            later.time_activated>lease.time_activated
            OR (later.time_activated=lease.time_activated AND later.id>lease.id)
          )
      )
  )
BEGIN SELECT RAISE(ABORT, 'automation_fire_attempt: invalid ordinal or owner admission'); END;
CREATE TRIGGER IF NOT EXISTS automation_fire_attempt_receipt_no_update
BEFORE UPDATE ON automation_fire_attempt_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_fire_attempt_receipt: immutable attempt receipt'); END;
CREATE TRIGGER IF NOT EXISTS automation_fire_attempt_receipt_no_delete
BEFORE DELETE ON automation_fire_attempt_receipt FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'automation_fire_attempt_receipt: immutable attempt receipt'); END;
CREATE TRIGGER IF NOT EXISTS automation_fire_attempt_terminal_frontier_insert
BEFORE INSERT ON automation_fire_attempt_receipt FOR EACH ROW
WHEN NEW.outcome='failed' AND EXISTS (
  SELECT 1
  FROM automation_fire_attempt AS attempt
  JOIN automation_fire_frontier AS frontier ON frontier.fire_id=attempt.fire_id
  WHERE attempt.id=NEW.attempt_id
    AND NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=attempt.fire_id)
    AND NOT EXISTS (
      SELECT 1 FROM automation_fire_attempt AS later
      WHERE later.fire_id=attempt.fire_id
        AND (
          later.ordinal>attempt.ordinal
          OR (later.ordinal=attempt.ordinal AND later.id>attempt.id)
        )
    )
)
BEGIN SELECT RAISE(ABORT, 'automation_fire_attempt_receipt: terminal settlement must advance the Fire frontier'); END;

CREATE TRIGGER IF NOT EXISTS automation_run_no_update
BEFORE UPDATE ON automation_run
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'automation_run: execution input is immutable; append a receipt');
END;

CREATE TRIGGER IF NOT EXISTS automation_run_no_delete
BEFORE DELETE ON automation_run
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'automation_run: execution history is immutable');
END;

CREATE TRIGGER IF NOT EXISTS automation_run_fire_revision_insert
BEFORE INSERT ON automation_run
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM automation_fire
  WHERE id=NEW.fire_id AND automation_revision_id=NEW.automation_revision_id
)
BEGIN
  SELECT RAISE(ABORT, 'automation_run: logical fire belongs to another definition revision');
END;

CREATE TRIGGER IF NOT EXISTS automation_run_mission_reservation_insert
BEFORE INSERT ON automation_run
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1
  FROM automation AS definition
  LEFT JOIN session AS target ON target.id=definition.session_id
  LEFT JOIN protocol_event AS opened ON opened.id=NEW.mission_opened_event_id
  LEFT JOIN protocol_event AS closure ON closure.id=NEW.mission_closure_event_id
  WHERE definition.id=NEW.automation_revision_id
    AND (
      (
        target.kind='mission'
        AND (
          (
            NEW.mission_opened_event_id IS NOT NULL
            AND NEW.mission_disposition IS NULL
            AND NEW.mission_closure_event_id IS NULL
            AND opened.aggregate_type='session'
            AND opened.aggregate_id=definition.session_id
            AND opened.type='mission.execution.opened'
          )
          OR (
            NEW.mission_opened_event_id IS NULL
            AND NEW.mission_disposition='mission_closed'
            AND NEW.mission_closure_event_id IS NOT NULL
            AND closure.aggregate_type='session'
            AND closure.aggregate_id=definition.session_id
            AND closure.type IN ('mission.execution.closing','mission.execution.closed')
          )
        )
      )
      OR (
        COALESCE(target.kind,'')<>'mission'
        AND NEW.mission_opened_event_id IS NULL
        AND NEW.mission_disposition IS NULL
        AND NEW.mission_closure_event_id IS NULL
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'automation_run: Mission target requires one exact active or terminal reservation');
END;

-- An accepted Task-root Message is frozen in content, not in place. Delivery
-- moves it from the Task-root Session into the Orchestrator Session, which
-- rewrites only its Session, its timeline position, and the matching \`time\`
-- and \`orderKey\` inside \`data\` -- not one word of what was said. Freezing
-- the row outright made that move impossible, so a Message accepted before it
-- was delivered could never be delivered at all: every wake replayed the same
-- refused relocation and the Task died holding it. The exemption is therefore
-- exactly one shape -- a relocation that leaves the causal content identical --
-- and every other update, including a bare timestamp bump in place, still aborts.
CREATE TRIGGER IF NOT EXISTS task_root_source_message_no_update
BEFORE UPDATE ON message
FOR EACH ROW
WHEN (
    EXISTS (SELECT 1 FROM engine_task_root_ingress WHERE source='message' AND source_id=OLD.id)
    OR EXISTS (SELECT 1 FROM protocol_event WHERE json_extract(payload,'$.inputMessageID')=OLD.id)
  )
  AND NOT (
    NEW.id = OLD.id
    AND NEW.session_id <> OLD.session_id
    AND json_remove(NEW.data, '$.time', '$.orderKey') IS json_remove(OLD.data, '$.time', '$.orderKey')
  )
BEGIN
  SELECT RAISE(ABORT, 'message: accepted Task-root causal facts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS deleted_task_no_update
BEFORE UPDATE ON engine_task FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=OLD.id AND type='task.deleted')
BEGIN SELECT RAISE(ABORT, 'engine_task: deleted aggregate is immutable'); END;

CREATE TRIGGER IF NOT EXISTS engine_task_project_no_update
BEFORE UPDATE OF project_id ON engine_task FOR EACH ROW
WHEN NEW.project_id IS NOT OLD.project_id
BEGIN SELECT RAISE(ABORT, 'engine_task: Project authority is immutable'); END;

CREATE TRIGGER IF NOT EXISTS deleted_task_protocol_no_insert
BEFORE INSERT ON protocol_event FOR EACH ROW
WHEN NEW.aggregate_type='task' AND NEW.type<>'task.deleted'
  AND EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=NEW.aggregate_id AND type='task.deleted')
BEGIN SELECT RAISE(ABORT, 'protocol_event: deleted Task rejects new lifecycle facts'); END;

CREATE TRIGGER IF NOT EXISTS deleted_task_ingress_no_insert
BEFORE INSERT ON engine_task_root_ingress FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=NEW.task_id AND type='task.deleted')
BEGIN SELECT RAISE(ABORT, 'engine_task_root_ingress: deleted Task rejects new input'); END;

CREATE TRIGGER IF NOT EXISTS deleted_task_artifact_no_insert
BEFORE INSERT ON engine_artifact FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=NEW.task_id AND type='task.deleted')
BEGIN SELECT RAISE(ABORT, 'engine_artifact: deleted Task rejects new facts'); END;

CREATE TRIGGER IF NOT EXISTS deleted_task_interaction_no_insert
BEFORE INSERT ON engine_interaction_request FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=NEW.task_id AND type='task.deleted')
  OR (
    NEW.source_kind='permission_request' AND EXISTS (
      SELECT 1 FROM permission_ledger
      JOIN protocol_event ON protocol_event.aggregate_type='task'
        AND protocol_event.aggregate_id=permission_ledger.task_id
        AND protocol_event.type='task.deleted'
      WHERE permission_ledger.id=NEW.source_id
    )
  )
  OR (
    NEW.source_kind='bus_question' AND EXISTS (
      WITH RECURSIVE source_session(id,parent_id) AS (
        SELECT session.id,session.parent_id
        FROM bus_publication_outbox
        JOIN session ON session.id=json_extract(bus_publication_outbox.properties,'$.sessionID')
        WHERE bus_publication_outbox.occurrence_id=NEW.source_id
        UNION ALL
        SELECT session.id,session.parent_id FROM session
        JOIN source_session ON session.id=source_session.parent_id
      )
      SELECT 1 FROM source_session
      JOIN engine_task ON engine_task.session_id=source_session.id
      JOIN protocol_event ON protocol_event.aggregate_type='task'
        AND protocol_event.aggregate_id=engine_task.id
        AND protocol_event.type='task.deleted'
    )
  )
BEGIN SELECT RAISE(ABORT, 'engine_interaction_request: deleted Task rejects new facts'); END;

CREATE TRIGGER IF NOT EXISTS deleted_task_progress_no_insert
BEFORE INSERT ON engine_progress_snapshot FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=NEW.task_id AND type='task.deleted')
BEGIN SELECT RAISE(ABORT, 'engine_progress_snapshot: deleted Task rejects new facts'); END;

CREATE TRIGGER IF NOT EXISTS deleted_task_goal_no_insert
BEFORE INSERT ON engine_goal FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=NEW.task_id AND type='task.deleted')
BEGIN SELECT RAISE(ABORT, 'engine_goal: deleted Task rejects new facts'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_no_update
BEFORE UPDATE ON session FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=OLD.id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'session: deleted aggregate is immutable'); END;

CREATE TRIGGER IF NOT EXISTS deleted_session_protocol_no_insert
BEFORE INSERT ON protocol_event FOR EACH ROW
WHEN NEW.aggregate_type='session' AND NEW.type<>'session.deleted'
  AND EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=NEW.aggregate_id AND type='session.deleted')
BEGIN SELECT RAISE(ABORT, 'protocol_event: deleted Session rejects new lifecycle facts'); END;

`
