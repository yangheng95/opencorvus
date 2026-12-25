export const dispatch = /* sql */ `-- Dispatch lineage is immutable physical-execution authority. Adapter input
-- and the exact delivery-owner disposition are required JSON (JavaScript
-- Object Notation) objects; changing this trigger is also the physical schema
-- breakpoint for any future breaking lineage-payload contract.
CREATE TRIGGER IF NOT EXISTS engine_dispatch_lineage_payload_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN NEW.kind = 'dispatch_lineage'
  AND (
    json_type(NEW.payload) IS NOT 'object'
    OR EXISTS (
      SELECT 1
      FROM json_each(NEW.payload) AS field
      WHERE field.key NOT IN (
        'dispatch_id','task_id','execution_epoch','orchestrator_session_id','orchestrator_message_id',
        'tool_part_id','tool_call_id','tool_name','collection_member_index','collection_member_count',
        'child_session_id','target_agent_id','projected_worker_identity','work_scope',
        'delivery_slice_revision_ids','workflow_binding','workflow_node_id','workflow_occurrence_id',
        'coordination_action_id','continuation_of_dispatch_id','delivery_owner','adapter_input','time_created'
      )
    )
    OR (SELECT count(*) FROM json_each(NEW.payload))
      != (SELECT count(DISTINCT field.key) FROM json_each(NEW.payload) AS field)
    OR json_type(NEW.payload, '$.adapter_input') IS NOT 'object'
    OR (SELECT count(*) FROM json_each(NEW.payload, '$.adapter_input'))
      != (SELECT count(DISTINCT field.key) FROM json_each(NEW.payload, '$.adapter_input') AS field)
    OR json_type(NEW.payload, '$.delivery_owner') IS NOT 'object'
    OR json_type(NEW.payload, '$.orchestrator_session_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.orchestrator_session_id'))) = 0
    OR json_type(NEW.payload, '$.orchestrator_message_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.orchestrator_message_id'))) = 0
    OR json_type(NEW.payload, '$.tool_part_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.tool_part_id'))) = 0
    OR json_type(NEW.payload, '$.tool_call_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.tool_call_id'))) = 0
    OR json_type(NEW.payload, '$.tool_name') IS NOT 'text'
    OR NOT (
      COALESCE((
        json_extract(NEW.payload, '$.tool_name') = 'dispatch_agent'
        AND json_type(NEW.payload, '$.collection_member_index') IS NULL
        AND json_type(NEW.payload, '$.collection_member_count') IS NULL
      ), 0)
      OR COALESCE((
        json_extract(NEW.payload, '$.tool_name') = 'dispatch_agents'
        AND json_type(NEW.payload, '$.collection_member_index') = 'integer'
        AND json_extract(NEW.payload, '$.collection_member_index') >= 0
        AND json_extract(NEW.payload, '$.collection_member_index') <= 9007199254740991
        AND json_type(NEW.payload, '$.collection_member_count') = 'integer'
        AND json_extract(NEW.payload, '$.collection_member_count') > 0
        AND json_extract(NEW.payload, '$.collection_member_count') <= 9007199254740991
        AND json_extract(NEW.payload, '$.collection_member_index') < json_extract(NEW.payload, '$.collection_member_count')
      ), 0)
    )
    OR json_extract(NEW.payload, '$.delivery_owner.kind') != 'runtime_process'
    OR json_type(NEW.payload, '$.delivery_owner.process_occurrence_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.delivery_owner.process_occurrence_id'))) = 0
    OR (SELECT count(*) FROM json_each(NEW.payload, '$.delivery_owner')) != 2
    OR json_type(NEW.payload, '$.dispatch_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.dispatch_id'))) = 0
    OR json_type(NEW.payload, '$.child_session_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.child_session_id'))) = 0
    OR json_type(NEW.payload, '$.target_agent_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.target_agent_id'))) = 0
    OR json_type(NEW.payload, '$.projected_worker_identity') IS NOT 'object'
    OR (SELECT count(*) FROM json_each(NEW.payload, '$.projected_worker_identity')) != 7
    OR EXISTS (
      SELECT 1
      FROM json_each(NEW.payload, '$.projected_worker_identity') AS field
      WHERE field.key NOT IN (
        'agentID','baseRole','sessionKind','dispatchAdapterID','runtimeTemplateABIVersion',
        'dispatchAdapterABIVersion','projectionHash'
      )
    )
    OR json_type(NEW.payload, '$.projected_worker_identity.agentID') IS NOT 'text'
    OR json_extract(NEW.payload, '$.projected_worker_identity.agentID') IN ('orchestrator','shared')
    OR substr(json_extract(NEW.payload, '$.projected_worker_identity.agentID'), 1, 1) NOT GLOB '[a-z]'
    OR json_extract(NEW.payload, '$.projected_worker_identity.agentID') GLOB '*[^a-z0-9-]*'
    OR json_extract(NEW.payload, '$.projected_worker_identity.agentID') GLOB '*--*'
    OR json_extract(NEW.payload, '$.projected_worker_identity.agentID') GLOB '*-'
    OR json_type(NEW.payload, '$.projected_worker_identity.baseRole') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.projected_worker_identity.baseRole'))) = 0
    OR json_type(NEW.payload, '$.projected_worker_identity.sessionKind') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.projected_worker_identity.sessionKind'))) = 0
    OR json_type(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID'))) = 0
    OR NOT (
      (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'delegated-worker'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'delegated-worker'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'delegated_worker')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'intent-analysis'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'intent-analysis'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'analyze_intent')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'requirements'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'requirements'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'requirements')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'architect'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'architect'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'architect')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'goal-workload-analyst'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'goal-workload-analyst'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'workload_analysis')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'build'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'build'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'build')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'explore'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'explore'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'explore')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'deep-research'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'deep-research'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'deep_research')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'frontend-research'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'frontend-research'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'frontend_research')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'frontend-design'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'frontend-design'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'frontend_design')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'visual-qa'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'visual-qa'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'visual_qa')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'integrity'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'integrity'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'integrity')
      OR (json_extract(NEW.payload, '$.projected_worker_identity.baseRole') = 'fact-check'
        AND json_extract(NEW.payload, '$.projected_worker_identity.sessionKind') = 'fact-check'
        AND json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterID') = 'fact_check')
    )
    OR json_type(NEW.payload, '$.projected_worker_identity.runtimeTemplateABIVersion') IS NOT 'integer'
    OR json_extract(NEW.payload, '$.projected_worker_identity.runtimeTemplateABIVersion') != 1
    OR json_type(NEW.payload, '$.projected_worker_identity.dispatchAdapterABIVersion') IS NOT 'integer'
    OR json_extract(NEW.payload, '$.projected_worker_identity.dispatchAdapterABIVersion') != 1
    OR json_type(NEW.payload, '$.projected_worker_identity.projectionHash') IS NOT 'text'
    OR length(json_extract(NEW.payload, '$.projected_worker_identity.projectionHash')) != 64
    OR json_extract(NEW.payload, '$.projected_worker_identity.projectionHash') GLOB '*[^0-9a-f]*'
    OR json_type(NEW.payload, '$.work_scope') IS NOT 'object'
    OR (SELECT count(*) FROM json_each(NEW.payload, '$.work_scope')) != 1
    OR json_extract(NEW.payload, '$.work_scope.kind') IS NOT 'task'
    OR json_extract(NEW.payload, '$.target_agent_id') IS NOT json_extract(NEW.payload, '$.projected_worker_identity.agentID')
    OR json_type(NEW.payload, '$.delivery_slice_revision_ids') IS NOT 'array'
    OR EXISTS (
      SELECT 1
      FROM json_each(NEW.payload, '$.delivery_slice_revision_ids') AS revision
      WHERE revision.type != 'text' OR substr(revision.value, 1, 3) != 'gol'
    )
    OR json_type(NEW.payload, '$.workflow_occurrence_id') IS NOT 'text'
    OR length(trim(json_extract(NEW.payload, '$.workflow_occurrence_id'))) = 0
    OR json_type(NEW.payload, '$.task_id') IS NOT 'text'
    OR json_extract(NEW.payload, '$.task_id') != NEW.task_id
    OR json_type(NEW.payload, '$.execution_epoch') IS NOT 'integer'
    OR json_extract(NEW.payload, '$.execution_epoch') NOT BETWEEN 1 AND 9007199254740991
    OR json_type(NEW.payload, '$.time_created') NOT IN ('integer','real')
    OR json_extract(NEW.payload, '$.time_created') <= 0
    OR json_extract(NEW.payload, '$.time_created') > 9007199254740991
    OR json_extract(NEW.payload, '$.time_created') IS NOT NEW.time_created
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: dispatch_lineage requires exact Tool occurrence, workflow lineage, adapter_input and delivery_owner objects');
END;

CREATE TRIGGER IF NOT EXISTS engine_dispatch_lineage_creator_occurrence_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN NEW.kind = 'dispatch_lineage'
  AND NOT EXISTS (
    SELECT 1
    FROM tool_part_request request
    JOIN message creator
      ON creator.id = request.message_id
     AND creator.id = json_extract(NEW.payload, '$.orchestrator_message_id')
     AND creator.session_id = json_extract(NEW.payload, '$.orchestrator_session_id')
     AND json_extract(creator.data, '$.role') = 'assistant'
     AND json_extract(creator.data, '$.author') = 'orchestrator'
    JOIN engine_control_activation_lease activation
      ON activation.id = json_extract(creator.data, '$.activationID')
     AND activation.target = 'task_root_ingress'
    JOIN engine_task_root_ingress ingress
      ON ingress.id = activation.target_id
     AND ingress.task_id = NEW.task_id
     AND ingress.execution_epoch = json_extract(NEW.payload, '$.execution_epoch')
    WHERE request.id = json_extract(NEW.payload, '$.tool_part_id')
      AND json_extract(request.data, '$.callID') = json_extract(NEW.payload, '$.tool_call_id')
      AND json_extract(request.data, '$.tool') = json_extract(NEW.payload, '$.tool_name')
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: dispatch_lineage requires exact Task-root Tool creator occurrence');
END;

CREATE TRIGGER IF NOT EXISTS engine_dispatch_lineage_workflow_binding_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN NEW.kind = 'dispatch_lineage'
  AND NOT (
    json_type(NEW.payload, '$.workflow_binding') = 'object'
    AND json_type(NEW.payload, '$.workflow_binding.package_revision') = 'object'
    AND (SELECT count(*) FROM json_each(NEW.payload, '$.workflow_binding.package_revision')) = 6
    AND json_extract(NEW.payload, '$.workflow_binding.package_revision.scope') IN ('built_in','project','global')
    AND (
      (
        json_extract(NEW.payload, '$.workflow_binding.package_revision.scope') = 'project'
        AND json_type(NEW.payload, '$.workflow_binding.package_revision.project_id') = 'text'
        AND length(trim(json_extract(NEW.payload, '$.workflow_binding.package_revision.project_id'))) > 0
      )
      OR (
        json_extract(NEW.payload, '$.workflow_binding.package_revision.scope') IN ('built_in','global')
        AND json_type(NEW.payload, '$.workflow_binding.package_revision.project_id') = 'null'
      )
    )
    AND json_type(NEW.payload, '$.workflow_binding.package_revision.namespace') = 'text'
    AND length(trim(json_extract(NEW.payload, '$.workflow_binding.package_revision.namespace'))) > 0
    AND json_type(NEW.payload, '$.workflow_binding.package_revision.id') = 'text'
    AND length(trim(json_extract(NEW.payload, '$.workflow_binding.package_revision.id'))) > 0
    AND json_type(NEW.payload, '$.workflow_binding.package_revision.version') = 'text'
    AND length(trim(json_extract(NEW.payload, '$.workflow_binding.package_revision.version'))) > 0
    AND json_type(NEW.payload, '$.workflow_binding.package_revision.package_digest') = 'text'
    AND length(json_extract(NEW.payload, '$.workflow_binding.package_revision.package_digest')) = 64
    AND json_extract(NEW.payload, '$.workflow_binding.package_revision.package_digest') NOT GLOB '*[^0-9a-f]*'
    AND (
      (
        json_extract(NEW.payload, '$.workflow_binding.kind') = 'direct'
        AND (SELECT count(*) FROM json_each(NEW.payload, '$.workflow_binding')) = 2
        AND json_type(NEW.payload, '$.workflow_node_id') = 'null'
      )
      OR (
        json_extract(NEW.payload, '$.workflow_binding.kind') = 'virtual_workflow'
        AND (SELECT count(*) FROM json_each(NEW.payload, '$.workflow_binding')) = 4
        AND json_type(NEW.payload, '$.workflow_binding.workflow_id') = 'text'
        AND length(trim(json_extract(NEW.payload, '$.workflow_binding.workflow_id'))) > 0
        AND json_type(NEW.payload, '$.workflow_binding.nodes') = 'array'
        AND json_array_length(json_extract(NEW.payload, '$.workflow_binding.nodes')) > 0
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.workflow_binding.nodes') AS node
          WHERE node.type != 'object'
            OR (SELECT count(*) FROM json_each(node.value)) != 3
            OR json_type(node.value, '$.node_id') != 'text'
            OR length(trim(json_extract(node.value, '$.node_id'))) = 0
            OR json_type(node.value, '$.agent_id') != 'text'
            OR length(trim(json_extract(node.value, '$.agent_id'))) = 0
            OR json_type(node.value, '$.depends_on') != 'array'
            OR EXISTS (SELECT 1 FROM json_each(node.value, '$.depends_on') WHERE type != 'text' OR length(trim(value)) = 0)
        )
        AND (
          SELECT count(*) FROM json_each(NEW.payload, '$.workflow_binding.nodes')
        ) = (
          SELECT count(DISTINCT json_extract(value, '$.node_id'))
          FROM json_each(NEW.payload, '$.workflow_binding.nodes')
        )
        AND json_type(NEW.payload, '$.workflow_node_id') = 'text'
        AND length(trim(json_extract(NEW.payload, '$.workflow_node_id'))) > 0
        AND EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.workflow_binding.nodes') AS selected
          WHERE json_extract(selected.value, '$.node_id') = json_extract(NEW.payload, '$.workflow_node_id')
            AND json_extract(selected.value, '$.agent_id') = json_extract(NEW.payload, '$.target_agent_id')
        )
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: dispatch_lineage workflow binding is incomplete or selects the wrong target');
END;

CREATE TRIGGER IF NOT EXISTS engine_dispatch_lineage_source_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN NEW.kind = 'dispatch_lineage'
  AND NOT (
    (
      json_type(NEW.payload, '$.continuation_of_dispatch_id') IS NULL
      AND json_type(NEW.payload, '$.coordination_action_id') IS NULL
      AND json_extract(NEW.payload, '$.workflow_occurrence_id') = json_extract(NEW.payload, '$.dispatch_id')
    )
    OR (
      json_type(NEW.payload, '$.continuation_of_dispatch_id') = 'text'
      AND length(trim(json_extract(NEW.payload, '$.continuation_of_dispatch_id'))) > 0
      AND json_type(NEW.payload, '$.coordination_action_id') IS NULL
      AND EXISTS (
        SELECT 1 FROM engine_artifact AS source
        WHERE source.task_id = NEW.task_id
          AND source.kind = 'dispatch_lineage'
          AND json_extract(source.payload, '$.dispatch_id') = json_extract(NEW.payload, '$.continuation_of_dispatch_id')
          AND json_extract(source.payload, '$.child_session_id') = json_extract(NEW.payload, '$.child_session_id')
          AND json_extract(source.payload, '$.target_agent_id') = json_extract(NEW.payload, '$.target_agent_id')
          AND json_extract(source.payload, '$.workflow_binding') = json_extract(NEW.payload, '$.workflow_binding')
          AND json_extract(source.payload, '$.workflow_node_id') IS json_extract(NEW.payload, '$.workflow_node_id')
          AND json_extract(source.payload, '$.workflow_occurrence_id') = json_extract(NEW.payload, '$.workflow_occurrence_id')
      )
    )
    OR (
      json_type(NEW.payload, '$.continuation_of_dispatch_id') = 'text'
      AND length(trim(json_extract(NEW.payload, '$.continuation_of_dispatch_id'))) > 0
      AND json_type(NEW.payload, '$.coordination_action_id') = 'text'
      AND length(trim(json_extract(NEW.payload, '$.coordination_action_id'))) > 0
      AND EXISTS (
        SELECT 1
        FROM engine_artifact AS action
        JOIN engine_artifact AS request
          ON request.task_id = action.task_id
          AND request.id = json_extract(action.payload, '$.request_id')
          AND request.kind = 'agent_coordination_request'
        JOIN engine_artifact AS source
          ON source.task_id = action.task_id
          AND source.id = json_extract(request.payload, '$.dispatch_lineage_id')
          AND source.kind = 'dispatch_lineage'
        WHERE action.task_id = NEW.task_id
          AND action.id = json_extract(NEW.payload, '$.coordination_action_id')
          AND action.kind = 'agent_coordination_action'
          AND json_extract(action.payload, '$.action') = 'redispatch_worker'
          AND json_extract(action.payload, '$.execution_epoch') = json_extract(NEW.payload, '$.execution_epoch')
          AND NOT EXISTS (
            SELECT 1 FROM protocol_event boundary
            WHERE boundary.aggregate_type='task'
              AND boundary.aggregate_id=NEW.task_id
              AND boundary.type='task.deleted'
          )
          AND NOT EXISTS (
            SELECT 1 FROM protocol_event pending_stop
            WHERE pending_stop.aggregate_type='task'
              AND pending_stop.aggregate_id=NEW.task_id
              AND pending_stop.type='task.stop.requested'
              AND NOT EXISTS (
                SELECT 1 FROM protocol_event settled_stop
                WHERE settled_stop.aggregate_type='task'
                  AND settled_stop.aggregate_id=NEW.task_id
                  AND settled_stop.type='task.stop.settled'
                  AND settled_stop.causation_id=pending_stop.id
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM engine_artifact outcome
            WHERE outcome.task_id=action.task_id
              AND outcome.kind='agent_coordination_action_outcome'
              AND json_extract(outcome.payload,'$.action_id')=action.id
              AND json_extract(outcome.payload,'$.status') IN ('completed','failed')
          )
          AND json_extract(action.payload, '$.target_session_id') = json_extract(NEW.payload, '$.child_session_id')
          AND json_extract(action.payload, '$.target_agent') = json_extract(NEW.payload, '$.target_agent_id')
          AND json_extract(request.payload, '$.session_id') = json_extract(NEW.payload, '$.child_session_id')
          AND json_extract(source.payload, '$.dispatch_id') = json_extract(NEW.payload, '$.continuation_of_dispatch_id')
          AND json_extract(source.payload, '$.child_session_id') = json_extract(NEW.payload, '$.child_session_id')
          AND json_extract(source.payload, '$.target_agent_id') = json_extract(NEW.payload, '$.target_agent_id')
          AND json_extract(source.payload, '$.workflow_binding') = json_extract(NEW.payload, '$.workflow_binding')
          AND json_extract(source.payload, '$.workflow_node_id') IS json_extract(NEW.payload, '$.workflow_node_id')
          AND json_extract(source.payload, '$.workflow_occurrence_id') = json_extract(NEW.payload, '$.workflow_occurrence_id')
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: dispatch_lineage source authority is incomplete or unrelated');
END;

CREATE TRIGGER IF NOT EXISTS engine_dispatch_lineage_immutable
BEFORE UPDATE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind IN ('dispatch_lineage','dispatch_settlement','dispatch_delivery_disposition','task_root_ingress_disposition')
  OR NEW.kind IN ('dispatch_lineage','dispatch_settlement','dispatch_delivery_disposition','task_root_ingress_disposition')
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: scheduling occurrence facts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS engine_dispatch_settlement_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN NEW.kind = 'dispatch_settlement'
  AND NOT (
    json_type(NEW.payload) = 'object'
    AND (SELECT COUNT(*) FROM json_each(NEW.payload)) = 6
    AND json_type(NEW.payload, '$.task_id') = 'text'
    AND json_extract(NEW.payload, '$.task_id') = NEW.task_id
    AND length(json_extract(NEW.payload, '$.task_id')) BETWEEN 1 AND 512
    AND json_type(NEW.payload, '$.dispatch_lineage_id') = 'text'
    AND length(json_extract(NEW.payload, '$.dispatch_lineage_id')) BETWEEN 1 AND 512
    AND json_type(NEW.payload, '$.dispatch_id') = 'text'
    AND length(json_extract(NEW.payload, '$.dispatch_id')) BETWEEN 1 AND 512
    AND json_type(NEW.payload, '$.session_id') = 'text'
    AND length(json_extract(NEW.payload, '$.session_id')) BETWEEN 1 AND 512
    AND json_type(NEW.payload, '$.time_created') = 'integer'
    AND json_extract(NEW.payload, '$.time_created') BETWEEN 1 AND 9007199254740991
    AND EXISTS (
      SELECT 1 FROM engine_artifact lineage
      WHERE lineage.id = json_extract(NEW.payload, '$.dispatch_lineage_id')
        AND lineage.task_id = NEW.task_id
        AND lineage.kind = 'dispatch_lineage'
        AND json_extract(lineage.payload, '$.dispatch_id') = json_extract(NEW.payload, '$.dispatch_id')
        AND json_extract(lineage.payload, '$.child_session_id') = json_extract(NEW.payload, '$.session_id')
    )
    AND json_type(NEW.payload, '$.outcome') = 'object'
    AND json_extract(NEW.payload, '$.outcome.kind') IN (
      'terminal_success','domain_incomplete','domain_blocked','coordination','partial','infrastructure_failure'
    )
    AND (
      json_extract(NEW.payload, '$.outcome.session_id') = json_extract(NEW.payload, '$.session_id')
      OR (
        json_extract(NEW.payload, '$.outcome.kind') = 'infrastructure_failure'
        AND json_type(NEW.payload, '$.outcome.session_id') IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM worker_turn_descriptor descriptor
          WHERE descriptor.session_id = json_extract(NEW.payload, '$.session_id')
            AND json_extract(descriptor.payload, '$.dispatchTurn.current_dispatch_id') = json_extract(NEW.payload, '$.dispatch_id')
        )
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM json_each(NEW.payload, '$.outcome') field
      WHERE field.key NOT IN (
        'kind','session_id','final_message_id','domain','domain_artifact','blocking_question',
        'coordination_request','dispatch_lineage_id','failed_operation','operation','message',
        'recovery_authority','error_name','failure_issues','infrastructure_error','worker_turn'
      )
    )
    AND (
      (
        json_extract(NEW.payload, '$.outcome.kind') = 'terminal_success'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome')) = 3
        AND json_type(NEW.payload, '$.outcome.final_message_id') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.session_id')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.final_message_id')) BETWEEN 1 AND 512
      )
      OR (
        json_extract(NEW.payload, '$.outcome.kind') = 'domain_incomplete'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome')) = 5
        AND json_type(NEW.payload, '$.outcome.final_message_id') = 'text'
        AND json_type(NEW.payload, '$.outcome.domain') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.session_id')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.final_message_id')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.domain')) BETWEEN 1 AND 512
        AND json_type(NEW.payload, '$.outcome.domain_artifact') = 'object'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.domain_artifact')) = 4
        AND json_extract(NEW.payload, '$.outcome.domain_artifact.source') = 'engine_artifact'
        AND json_type(NEW.payload, '$.outcome.domain_artifact.artifact_id') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.domain_artifact.artifact_id')) BETWEEN 1 AND 512
        AND json_type(NEW.payload, '$.outcome.domain_artifact.catalog_revision') = 'integer'
        AND json_extract(NEW.payload, '$.outcome.domain_artifact.catalog_revision') BETWEEN 1 AND 9007199254740991
        AND json_type(NEW.payload, '$.outcome.domain_artifact.expected_sha256') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.domain_artifact.expected_sha256')) = 64
        AND json_extract(NEW.payload, '$.outcome.domain_artifact.expected_sha256') NOT GLOB '*[^a-f0-9]*'
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome.domain_artifact') field
          WHERE field.key NOT IN ('source','artifact_id','catalog_revision','expected_sha256')
        )
        AND EXISTS (
          SELECT 1 FROM engine_artifact domain_artifact
          WHERE domain_artifact.id = json_extract(NEW.payload, '$.outcome.domain_artifact.artifact_id')
            AND domain_artifact.task_id = NEW.task_id
            AND domain_artifact.catalog_revision = json_extract(NEW.payload, '$.outcome.domain_artifact.catalog_revision')
            AND domain_artifact.payload_sha256 = json_extract(NEW.payload, '$.outcome.domain_artifact.expected_sha256')
        )
      )
      OR (
        json_extract(NEW.payload, '$.outcome.kind') = 'domain_blocked'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome')) = 6
        AND json_type(NEW.payload, '$.outcome.final_message_id') = 'text'
        AND json_type(NEW.payload, '$.outcome.domain') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.session_id')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.final_message_id')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.domain')) BETWEEN 1 AND 512
        AND json_type(NEW.payload, '$.outcome.domain_artifact') = 'object'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.domain_artifact')) = 4
        AND json_extract(NEW.payload, '$.outcome.domain_artifact.source') = 'engine_artifact'
        AND json_type(NEW.payload, '$.outcome.domain_artifact.artifact_id') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.domain_artifact.artifact_id')) BETWEEN 1 AND 512
        AND json_type(NEW.payload, '$.outcome.domain_artifact.catalog_revision') = 'integer'
        AND json_extract(NEW.payload, '$.outcome.domain_artifact.catalog_revision') BETWEEN 1 AND 9007199254740991
        AND json_type(NEW.payload, '$.outcome.domain_artifact.expected_sha256') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.domain_artifact.expected_sha256')) = 64
        AND json_extract(NEW.payload, '$.outcome.domain_artifact.expected_sha256') NOT GLOB '*[^a-f0-9]*'
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome.domain_artifact') field
          WHERE field.key NOT IN ('source','artifact_id','catalog_revision','expected_sha256')
        )
        AND EXISTS (
          SELECT 1 FROM engine_artifact domain_artifact
          WHERE domain_artifact.id = json_extract(NEW.payload, '$.outcome.domain_artifact.artifact_id')
            AND domain_artifact.task_id = NEW.task_id
            AND domain_artifact.catalog_revision = json_extract(NEW.payload, '$.outcome.domain_artifact.catalog_revision')
            AND domain_artifact.payload_sha256 = json_extract(NEW.payload, '$.outcome.domain_artifact.expected_sha256')
        )
        AND json_type(NEW.payload, '$.outcome.blocking_question') = 'object'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.blocking_question')) = 2
        AND json_type(NEW.payload, '$.outcome.blocking_question.request_id') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.blocking_question.request_id')) BETWEEN 5 AND 512
        AND substr(json_extract(NEW.payload, '$.outcome.blocking_question.request_id'),1,4) = 'que_'
        AND substr(json_extract(NEW.payload, '$.outcome.blocking_question.request_id'),5,1) GLOB '[A-Za-z0-9-]'
        AND substr(json_extract(NEW.payload, '$.outcome.blocking_question.request_id'),-1,1) GLOB '[A-Za-z0-9]'
        AND json_extract(NEW.payload, '$.outcome.blocking_question.request_id') NOT GLOB '*[^A-Za-z0-9._-]*'
        AND json_extract(NEW.payload, '$.outcome.blocking_question.status') IN ('rejected','expired')
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome.blocking_question') field
          WHERE field.key NOT IN ('request_id','status')
        )
      )
      OR (
        json_extract(NEW.payload, '$.outcome.kind') = 'coordination'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome')) = 4
        AND json_extract(NEW.payload, '$.outcome.dispatch_lineage_id') = json_extract(NEW.payload, '$.dispatch_lineage_id')
        AND json_type(NEW.payload, '$.outcome.coordination_request') = 'object'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.coordination_request')) = 2
        AND json_extract(NEW.payload, '$.outcome.coordination_request.source') = 'coordination_request'
        AND json_type(NEW.payload, '$.outcome.coordination_request.request_id') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.coordination_request.request_id')) BETWEEN 5 AND 512
        AND substr(json_extract(NEW.payload, '$.outcome.coordination_request.request_id'),1,4) = 'art_'
        AND substr(json_extract(NEW.payload, '$.outcome.coordination_request.request_id'),5,1) GLOB '[A-Za-z0-9-]'
        AND substr(json_extract(NEW.payload, '$.outcome.coordination_request.request_id'),-1,1) GLOB '[A-Za-z0-9]'
        AND json_extract(NEW.payload, '$.outcome.coordination_request.request_id') NOT GLOB '*[^A-Za-z0-9._-]*'
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome.coordination_request') field
          WHERE field.key NOT IN ('source','request_id')
        )
      )
      OR (
        json_extract(NEW.payload, '$.outcome.kind') = 'partial'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome')) IN (4,5)
        AND json_type(NEW.payload, '$.outcome.final_message_id') = 'text'
        AND json_type(NEW.payload, '$.outcome.failed_operation') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.session_id')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.final_message_id')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.failed_operation')) BETWEEN 1 AND 512
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome') field
          WHERE field.key NOT IN ('kind','session_id','final_message_id','failed_operation','infrastructure_error')
        )
        AND (
          json_type(NEW.payload, '$.outcome.infrastructure_error') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.infrastructure_error') = 'object'
            AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.infrastructure_error')) = 4
            AND json_extract(NEW.payload, '$.outcome.infrastructure_error.source') = 'engine_artifact'
            AND json_type(NEW.payload, '$.outcome.infrastructure_error.artifact_id') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.infrastructure_error.artifact_id')) BETWEEN 1 AND 512
            AND json_type(NEW.payload, '$.outcome.infrastructure_error.catalog_revision') = 'integer'
            AND json_extract(NEW.payload, '$.outcome.infrastructure_error.catalog_revision') BETWEEN 1 AND 9007199254740991
            AND json_type(NEW.payload, '$.outcome.infrastructure_error.expected_sha256') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.infrastructure_error.expected_sha256')) = 64
            AND json_extract(NEW.payload, '$.outcome.infrastructure_error.expected_sha256') NOT GLOB '*[^a-f0-9]*'
            AND NOT EXISTS (
              SELECT 1 FROM json_each(NEW.payload, '$.outcome.infrastructure_error') field
              WHERE field.key NOT IN ('source','artifact_id','catalog_revision','expected_sha256')
            )
            AND EXISTS (
              SELECT 1 FROM engine_artifact source
              WHERE source.id = json_extract(NEW.payload, '$.outcome.infrastructure_error.artifact_id')
                AND source.task_id = NEW.task_id
                AND source.catalog_revision = json_extract(NEW.payload, '$.outcome.infrastructure_error.catalog_revision')
                AND source.payload_sha256 = json_extract(NEW.payload, '$.outcome.infrastructure_error.expected_sha256')
            )
          )
        )
      )
      OR (
        json_extract(NEW.payload, '$.outcome.kind') = 'infrastructure_failure'
        AND json_type(NEW.payload, '$.outcome.operation') = 'text'
        AND json_type(NEW.payload, '$.outcome.message') = 'text'
        AND length(json_extract(NEW.payload, '$.outcome.operation')) BETWEEN 1 AND 512
        AND length(json_extract(NEW.payload, '$.outcome.message')) BETWEEN 1 AND 4096
        AND length(json_extract(NEW.payload, '$.outcome.session_id')) BETWEEN 1 AND 512
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome') field
          WHERE field.key NOT IN (
            'kind','operation','message','recovery_authority','session_id','final_message_id',
            'error_name','failure_issues','infrastructure_error','worker_turn'
          )
        )
        AND json_type(NEW.payload, '$.outcome.recovery_authority') = 'object'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.recovery_authority')) = 3
        AND NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payload, '$.outcome.recovery_authority') field
          WHERE field.key NOT IN ('occurrence_status','dispatch_lineage_id','dispatch_id')
        )
        AND json_extract(NEW.payload, '$.outcome.recovery_authority.occurrence_status') = 'occurrence_committed'
        AND json_extract(NEW.payload, '$.outcome.recovery_authority.dispatch_lineage_id')
          = json_extract(NEW.payload, '$.dispatch_lineage_id')
        AND json_extract(NEW.payload, '$.outcome.recovery_authority.dispatch_id')
          = json_extract(NEW.payload, '$.dispatch_id')
        AND (
          json_type(NEW.payload, '$.outcome.final_message_id') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.final_message_id') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.final_message_id')) BETWEEN 1 AND 512
          )
        )
        AND (
          json_type(NEW.payload, '$.outcome.error_name') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.error_name') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.error_name')) BETWEEN 1 AND 512
          )
        )
        AND (
          json_type(NEW.payload, '$.outcome.failure_issues') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.failure_issues') = 'array'
            AND json_array_length(NEW.payload, '$.outcome.failure_issues') > 0
            AND NOT EXISTS (
              SELECT 1 FROM json_each(NEW.payload, '$.outcome.failure_issues') issue
              WHERE json_type(issue.value) <> 'object'
                OR (SELECT COUNT(*) FROM json_each(issue.value)) NOT IN (2,3)
                OR EXISTS (
                  SELECT 1 FROM json_each(issue.value) field
                  WHERE field.key NOT IN ('code','path','message')
                )
                OR json_type(issue.value, '$.path') <> 'array'
                OR EXISTS (
                  SELECT 1 FROM json_each(issue.value, '$.path') segment
                  WHERE segment.type NOT IN ('text','integer')
                    OR (segment.type = 'integer' AND segment.atom NOT BETWEEN -9007199254740991 AND 9007199254740991)
                )
                OR json_type(issue.value, '$.message') <> 'text'
                OR length(json_extract(issue.value, '$.message')) NOT BETWEEN 1 AND 4096
                OR (
                  json_type(issue.value, '$.code') IS NOT NULL
                  AND (
                    json_type(issue.value, '$.code') <> 'text'
                    OR length(json_extract(issue.value, '$.code')) NOT BETWEEN 1 AND 512
                  )
                )
            )
          )
        )
        AND (
          json_type(NEW.payload, '$.outcome.worker_turn') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.worker_turn') = 'object'
            AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.worker_turn')) IN (3,4)
            AND NOT EXISTS (
              SELECT 1 FROM json_each(NEW.payload, '$.outcome.worker_turn') field
              WHERE field.key NOT IN ('descriptor_id','descriptor_hash','input_message_id','current_dispatch_id')
            )
            AND json_type(NEW.payload, '$.outcome.worker_turn.descriptor_id') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.worker_turn.descriptor_id')) BETWEEN 1 AND 512
            AND json_type(NEW.payload, '$.outcome.worker_turn.descriptor_hash') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.worker_turn.descriptor_hash')) BETWEEN 1 AND 512
            AND json_type(NEW.payload, '$.outcome.worker_turn.input_message_id') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.worker_turn.input_message_id')) BETWEEN 1 AND 512
            AND (
              json_type(NEW.payload, '$.outcome.worker_turn.current_dispatch_id') IS NULL
              OR (
                json_type(NEW.payload, '$.outcome.worker_turn.current_dispatch_id') = 'text'
                AND length(json_extract(NEW.payload, '$.outcome.worker_turn.current_dispatch_id')) BETWEEN 1 AND 512
              )
            )
          )
        )
        AND (
          json_type(NEW.payload, '$.outcome.infrastructure_error') IS NULL
          OR (
            json_type(NEW.payload, '$.outcome.infrastructure_error') = 'object'
            AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.outcome.infrastructure_error')) = 4
            AND json_extract(NEW.payload, '$.outcome.infrastructure_error.source') = 'engine_artifact'
            AND json_type(NEW.payload, '$.outcome.infrastructure_error.artifact_id') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.infrastructure_error.artifact_id')) BETWEEN 1 AND 512
            AND json_type(NEW.payload, '$.outcome.infrastructure_error.catalog_revision') = 'integer'
            AND json_extract(NEW.payload, '$.outcome.infrastructure_error.catalog_revision') BETWEEN 1 AND 9007199254740991
            AND json_type(NEW.payload, '$.outcome.infrastructure_error.expected_sha256') = 'text'
            AND length(json_extract(NEW.payload, '$.outcome.infrastructure_error.expected_sha256')) = 64
            AND json_extract(NEW.payload, '$.outcome.infrastructure_error.expected_sha256') NOT GLOB '*[^a-f0-9]*'
            AND NOT EXISTS (
              SELECT 1 FROM json_each(NEW.payload, '$.outcome.infrastructure_error') field
              WHERE field.key NOT IN ('source','artifact_id','catalog_revision','expected_sha256')
            )
            AND EXISTS (
              SELECT 1 FROM engine_artifact source
              WHERE source.id = json_extract(NEW.payload, '$.outcome.infrastructure_error.artifact_id')
                AND source.task_id = NEW.task_id
                AND source.kind = 'task-infrastructure-error'
                AND source.catalog_revision = json_extract(NEW.payload, '$.outcome.infrastructure_error.catalog_revision')
                AND source.payload_sha256 = json_extract(NEW.payload, '$.outcome.infrastructure_error.expected_sha256')
            )
          )
        )
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: dispatch settlement requires exact final outcome and lineage authority');
END;

CREATE TRIGGER IF NOT EXISTS engine_dispatch_delivery_disposition_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN NEW.kind = 'dispatch_delivery_disposition'
  AND NOT (
    json_type(NEW.payload) = 'object'
    AND (SELECT COUNT(*) FROM json_each(NEW.payload)) = 8
    AND json_type(NEW.payload, '$.task_id') = 'text'
    AND json_extract(NEW.payload, '$.task_id') = NEW.task_id
    AND json_type(NEW.payload, '$.dispatch_lineage_id') = 'text'
    AND json_type(NEW.payload, '$.dispatch_id') = 'text'
    AND json_type(NEW.payload, '$.infrastructure_source_artifact_id') = 'text'
    AND json_type(NEW.payload, '$.execution_epoch') = 'integer'
    AND json_extract(NEW.payload, '$.execution_epoch') BETWEEN 1 AND 9007199254740991
    AND json_type(NEW.payload, '$.budget_artifact_id') = 'text'
    AND json_extract(NEW.payload, '$.disposition') = 'budget_suppressed'
    AND json_type(NEW.payload, '$.time_created') = 'integer'
    AND json_extract(NEW.payload, '$.time_created') BETWEEN 1 AND 9007199254740991
    AND EXISTS (
      SELECT 1 FROM engine_artifact lineage
      WHERE lineage.id = json_extract(NEW.payload, '$.dispatch_lineage_id')
        AND lineage.task_id = NEW.task_id
        AND lineage.kind = 'dispatch_lineage'
        AND json_extract(lineage.payload, '$.dispatch_id') = json_extract(NEW.payload, '$.dispatch_id')
    )
    AND EXISTS (
      SELECT 1 FROM engine_artifact source
      WHERE source.id = json_extract(NEW.payload, '$.infrastructure_source_artifact_id')
        AND source.task_id = NEW.task_id
        AND source.kind = 'task-infrastructure-error'
    )
    AND EXISTS (
      SELECT 1 FROM engine_artifact settlement
      JOIN engine_artifact lineage
        ON lineage.id = json_extract(NEW.payload, '$.dispatch_lineage_id')
       AND lineage.task_id = NEW.task_id
       AND lineage.kind = 'dispatch_lineage'
      JOIN engine_artifact settlement_source
        ON settlement_source.id = json_extract(NEW.payload, '$.infrastructure_source_artifact_id')
       AND settlement_source.task_id = NEW.task_id
       AND settlement_source.kind = 'task-infrastructure-error'
      WHERE settlement.task_id = NEW.task_id
        AND settlement.kind = 'dispatch_settlement'
        AND json_extract(settlement.payload, '$.dispatch_id') = json_extract(NEW.payload, '$.dispatch_id')
        AND json_extract(settlement.payload, '$.dispatch_lineage_id') = json_extract(NEW.payload, '$.dispatch_lineage_id')
        AND json_extract(settlement.payload, '$.session_id') = json_extract(lineage.payload, '$.child_session_id')
        AND json_extract(settlement.payload, '$.outcome.kind') = 'infrastructure_failure'
        AND json_extract(settlement.payload, '$.outcome.recovery_authority.occurrence_status') = 'occurrence_committed'
        AND json_extract(settlement.payload, '$.outcome.recovery_authority.dispatch_lineage_id')
          = json_extract(NEW.payload, '$.dispatch_lineage_id')
        AND json_extract(settlement.payload, '$.outcome.recovery_authority.dispatch_id')
          = json_extract(NEW.payload, '$.dispatch_id')
        AND json_extract(settlement.payload, '$.outcome.infrastructure_error.artifact_id') = json_extract(NEW.payload, '$.infrastructure_source_artifact_id')
        AND json_extract(settlement.payload, '$.outcome.infrastructure_error.source') = 'engine_artifact'
        AND json_extract(settlement.payload, '$.outcome.infrastructure_error.catalog_revision') = settlement_source.catalog_revision
        AND json_extract(settlement.payload, '$.outcome.infrastructure_error.expected_sha256') = settlement_source.payload_sha256
    )
    AND EXISTS (
      SELECT 1 FROM engine_artifact budget
      WHERE budget.id = json_extract(NEW.payload, '$.budget_artifact_id')
        AND budget.task_id = NEW.task_id
        AND budget.kind = 'task-infrastructure-error'
        AND json_extract(budget.payload, '$.operation') = 'infrastructure-failure-budget-exhausted'
        AND json_extract(budget.payload, '$.context.epoch') = json_extract(NEW.payload, '$.execution_epoch')
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: dispatch delivery disposition requires exact lineage, settlement, source, epoch, and budget authority');
END;

`
