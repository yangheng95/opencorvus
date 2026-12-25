// Both immutable release-evidence checks must classify the actual dispatch
// result, including deferred Permission receipts, just like the live reducer.
function dispatchDecisionReceiptSQL(request: string, outcome: string): string {
  const outputExpression = `(CASE WHEN json_type(${outcome}.data, '$.resultAttemptID') = 'text' THEN (
    SELECT CASE WHEN json_extract(receipt.result, '$.kind') = 'json' THEN
      CASE WHEN json_type(receipt.result, '$.value.output') = 'text' THEN json_extract(receipt.result, '$.value.output')
        WHEN json_type(receipt.result, '$.value.text') = 'text' THEN json_extract(receipt.result, '$.value.text')
        ELSE json_extract(receipt.result, '$.value') END
      END
    FROM permission_execution_result receipt
    WHERE receipt.attempt_id = json_extract(${outcome}.data, '$.resultAttemptID')
  ) ELSE json_extract(${outcome}.data, '$.output') END)`
  // Bind the receipt once: recursively embedding this CASE into every JSON
  // predicate exceeds the fixed parser stack of system SQLite on macOS.
  const output = "dispatch_output.value"
  const witness = (value: string, member?: string) => `EXISTS (
    SELECT 1 FROM engine_artifact lineage
    WHERE lineage.task_id = NEW.task_id AND lineage.kind = 'dispatch_lineage'
      AND json_extract(lineage.payload, '$.tool_part_id') = ${request}.id
      AND json_extract(lineage.payload, '$.tool_call_id') = json_extract(${request}.data, '$.callID')
      AND json_extract(lineage.payload, '$.child_session_id') = json_extract(${value}, '$.session_id')
      ${
        member
          ? `AND json_extract(lineage.payload, '$.collection_member_index') = json_extract(${member}, '$.member_index')
        AND json_extract(lineage.payload, '$.target_agent_id') = json_extract(${member}, '$.target')`
          : ""
      }
      AND (
        (json_extract(${value}, '$.kind') = 'accepted'
          AND (SELECT COUNT(*) FROM json_each(${value})) = 3
          AND json_type(${value}, '$.session_id') = 'text'
          AND json_type(${value}, '$.dispatch_lineage_id') = 'text'
          AND json_extract(${value}, '$.dispatch_lineage_id') = lineage.id
          AND EXISTS (SELECT 1 FROM worker_turn_descriptor descriptor
            WHERE descriptor.session_id = json_extract(${value}, '$.session_id')
              AND json_extract(descriptor.payload, '$.dispatchTurn.current_dispatch_id') = json_extract(lineage.payload, '$.dispatch_id')))
        OR (json_extract(${value}, '$.kind') IN ('terminal_success','domain_incomplete','domain_blocked','coordination','partial')
          AND EXISTS (SELECT 1 FROM engine_artifact settlement
            WHERE settlement.task_id = NEW.task_id AND settlement.kind = 'dispatch_settlement'
              AND json_extract(settlement.payload, '$.dispatch_lineage_id') = lineage.id
              AND NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(${value}) EXCEPT SELECT fullkey,type,atom FROM json_tree(json_extract(settlement.payload, '$.outcome')))
              AND NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(json_extract(settlement.payload, '$.outcome')) EXCEPT SELECT fullkey,type,atom FROM json_tree(${value}))))
      )
  )`
  const memberOutcome = "json_extract(member.value, '$.outcome')"
  const matchingSettlement = `EXISTS (SELECT 1 FROM engine_artifact settled
    WHERE settled.task_id=NEW.task_id AND settled.kind='dispatch_settlement'
      AND json_extract(settled.payload,'$.dispatch_lineage_id')=json_extract(${memberOutcome},'$.recovery_authority.dispatch_lineage_id')
      AND NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(${memberOutcome}) EXCEPT SELECT fullkey,type,atom FROM json_tree(json_extract(settled.payload,'$.outcome')))
      AND NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(json_extract(settled.payload,'$.outcome')) EXCEPT SELECT fullkey,type,atom FROM json_tree(${memberOutcome})))`
  const stringField = (value: string, field: string, maximum?: number) =>
    `(json_type(${value}, '$.${field}')='text' AND length(json_extract(${value}, '$.${field}')) BETWEEN 1 AND ${maximum ?? 9007199254740991})`
  const optionalString = (value: string, field: string, maximum: number) =>
    `(json_type(${value}, '$.${field}') IS NULL OR ${stringField(value, field, maximum)})`
  const uncommittedFailure = `(json_type(${memberOutcome})='object'
    AND json_extract(${memberOutcome},'$.kind')='infrastructure_failure'
    AND ${stringField(memberOutcome, "operation", 512)} AND ${stringField(memberOutcome, "message", 4096)}
    AND json_type(${memberOutcome},'$.recovery_authority')='object'
    AND (SELECT COUNT(*) FROM json_each(${memberOutcome},'$.recovery_authority'))=1
    AND json_extract(${memberOutcome},'$.recovery_authority.occurrence_status')='occurrence_not_committed'
    AND NOT EXISTS (SELECT 1 FROM json_each(${memberOutcome}) f WHERE f.key NOT IN ('kind','operation','message','recovery_authority','session_id','final_message_id','error_name','failure_issues','infrastructure_error','worker_turn'))
    AND ${["session_id", "final_message_id", "error_name"].map((key) => optionalString(memberOutcome, key, 512)).join(" AND ")}
    AND (json_type(${memberOutcome},'$.failure_issues') IS NULL OR (json_type(${memberOutcome},'$.failure_issues')='array' AND json_array_length(${memberOutcome},'$.failure_issues')>0
      AND NOT EXISTS (SELECT 1 FROM json_each(${memberOutcome},'$.failure_issues') issue WHERE NOT COALESCE((json_type(issue.value)='object'
        AND NOT EXISTS (SELECT 1 FROM json_each(issue.value) f WHERE f.key NOT IN ('code','path','message'))
        AND ${optionalString("issue.value", "code", 512)} AND ${stringField("issue.value", "message", 4096)}
        AND json_type(issue.value,'$.path')='array'
        AND NOT EXISTS (SELECT 1 FROM json_each(issue.value,'$.path') p WHERE p.type NOT IN ('text','integer') OR (p.type='integer' AND p.atom NOT BETWEEN -9007199254740991 AND 9007199254740991))),0))))
    AND (json_type(${memberOutcome},'$.worker_turn') IS NULL OR (json_type(${memberOutcome},'$.worker_turn')='object'
      AND NOT EXISTS (SELECT 1 FROM json_each(${memberOutcome},'$.worker_turn') f WHERE f.key NOT IN ('descriptor_id','descriptor_hash','input_message_id','current_dispatch_id'))
      AND ${["descriptor_id", "descriptor_hash", "input_message_id"].map((key) => stringField(memberOutcome, `worker_turn.${key}`, 512)).join(" AND ")}
      AND ${optionalString(memberOutcome, "worker_turn.current_dispatch_id", 512)}))
    AND (json_type(${memberOutcome},'$.infrastructure_error') IS NULL OR (json_type(${memberOutcome},'$.infrastructure_error')='object'
      AND (SELECT COUNT(*) FROM json_each(${memberOutcome},'$.infrastructure_error'))=4
      AND json_extract(${memberOutcome},'$.infrastructure_error.source')='engine_artifact'
      AND ${stringField(memberOutcome, "infrastructure_error.artifact_id", 512)}
      AND json_type(${memberOutcome},'$.infrastructure_error.catalog_revision')='integer' AND json_extract(${memberOutcome},'$.infrastructure_error.catalog_revision') BETWEEN 1 AND 9007199254740991
      AND json_type(${memberOutcome},'$.infrastructure_error.expected_sha256')='text'
      AND length(json_extract(${memberOutcome},'$.infrastructure_error.expected_sha256'))=64
      AND json_extract(${memberOutcome},'$.infrastructure_error.expected_sha256') NOT GLOB '*[^a-f0-9]*')))`
  const memberShape = `(CASE WHEN member.type='object' THEN (json_type(member.value)='object' AND (SELECT COUNT(*) FROM json_each(member.value))=5
    AND json_type(member.value,'$.member_index')='integer' AND json_extract(member.value,'$.member_index') BETWEEN 0 AND 9007199254740991
    AND ${stringField("member.value", "name")} AND ${stringField("member.value", "target")}
    AND ((json_extract(member.value,'$.status')='completed' AND CASE WHEN json_type(member.value,'$.outcome')='object' THEN (member.witnessed OR member.settled OR member.uncommitted_failure) ELSE 0 END)
      OR (json_extract(member.value,'$.status')='failed' AND json_type(member.value,'$.failure')='object'
        AND ${["kind", "name", "message", "originSite"].map((key) => stringField("member.value", `failure.${key}`)).join(" AND ")}
        AND json_extract(member.value,'$.failure.classification') IN ('tool-input-invalid','tool-execution','llm-activity','processor-contract')
        AND (json_type(member.value,'$.failure.data') IS NULL OR json_type(member.value,'$.failure.data')='object')))) ELSE 0 END)`
  return `(WITH dispatch_output AS (SELECT ${outputExpression} AS value),
    dispatch_members AS (
      SELECT member.value, member.type,
        CASE WHEN member.type='object' THEN CASE WHEN json_type(member.value,'$.outcome')='object' THEN ${witness(memberOutcome, "member.value")} ELSE 0 END ELSE 0 END AS witnessed,
        CASE WHEN member.type='object' THEN CASE WHEN json_type(member.value,'$.outcome')='object' THEN ${matchingSettlement} ELSE 0 END ELSE 0 END AS settled,
        CASE WHEN member.type='object' THEN CASE WHEN json_type(member.value,'$.outcome')='object' THEN ${uncommittedFailure} ELSE 0 END ELSE 0 END AS uncommitted_failure
      FROM dispatch_output, json_each(CASE WHEN json_valid(${output}) THEN ${output} ELSE '{}' END,'$.members') member
    ),
    dispatch_member_shapes AS (SELECT ${memberShape} AS valid FROM dispatch_members member)
    SELECT CASE WHEN json_valid(${output}) THEN CASE json_extract(${request}.data, '$.tool')
    WHEN 'dispatch_agent' THEN ${witness(output)}
    WHEN 'dispatch_agents' THEN CASE WHEN json_type(${output},'$.members')='array'
      AND NOT EXISTS (SELECT 1 FROM dispatch_member_shapes WHERE NOT COALESCE(valid,0))
      THEN EXISTS (
        SELECT 1 FROM dispatch_members member
        WHERE json_extract(member.value, '$.status') = 'completed'
          AND json_extract(member.value, '$.name') = json_extract(${request}.data, '$.input.team[' || json_extract(member.value, '$.member_index') || '].name')
          AND member.witnessed
      ) ELSE 0 END ELSE 0 END ELSE 0 END FROM dispatch_output)`
}

export const ApplicationSchemaSQLTestHooks = Object.freeze({
  dispatchDecisionReceipt: () =>
    dispatchDecisionReceiptSQL("request", "outcome").replaceAll("NEW.task_id", "(SELECT task_id FROM input_task)"),
})

export function taskRootDispositionTrigger(waitReceipt: (request: string, outcome: string) => string) {
  return /* sql */ `CREATE TRIGGER IF NOT EXISTS engine_task_root_ingress_disposition_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN NEW.kind = 'task_root_ingress_disposition'
  AND NOT (
    WITH dispatch_receipts AS (
      SELECT request.id, ${dispatchDecisionReceiptSQL("request", "outcome")} AS accepted
      FROM tool_part_request request
      JOIN tool_part_outcome outcome ON outcome.request_part_id = request.id
      WHERE request.message_id = json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
    )
    SELECT
    json_type(NEW.payload) = 'object'
    AND (SELECT COUNT(*) FROM json_each(NEW.payload)) = CASE
      WHEN json_extract(NEW.payload, '$.disposition') = 'resolved' THEN 7
      ELSE 6
    END
    AND json_type(NEW.payload, '$.task_id') = 'text'
    AND json_extract(NEW.payload, '$.task_id') = NEW.task_id
    AND json_type(NEW.payload, '$.ingress_id') = 'text'
    AND length(json_extract(NEW.payload, '$.ingress_id')) = 24
    AND substr(json_extract(NEW.payload, '$.ingress_id'), 1, 5) = 'art_h'
    AND substr(json_extract(NEW.payload, '$.ingress_id'), 6) NOT GLOB '*[^A-Za-z0-9]*'
    AND json_type(NEW.payload, '$.execution_epoch') = 'integer'
    AND json_extract(NEW.payload, '$.execution_epoch') BETWEEN 1 AND 9007199254740991
    AND json_extract(NEW.payload, '$.disposition') IN ('resolved','terminal_inapplicable','exhausted','operator_abandoned','input_rejected')
    AND json_type(NEW.payload, '$.evidence_ids') = 'array'
    AND json_array_length(NEW.payload, '$.evidence_ids') > 0
    AND NOT EXISTS (
      SELECT 1 FROM json_each(NEW.payload, '$.evidence_ids') evidence
      WHERE evidence.type IS NOT 'text' OR length(evidence.value) = 0
    )
    AND json_type(NEW.payload, '$.time_created') = 'integer'
    AND json_extract(NEW.payload, '$.time_created') BETWEEN 1 AND 9007199254740991
    AND EXISTS (
      SELECT 1 FROM engine_task_root_ingress ingress
      WHERE ingress.id = json_extract(NEW.payload, '$.ingress_id')
        AND ingress.task_id = NEW.task_id
        AND ingress.execution_epoch = json_extract(NEW.payload, '$.execution_epoch')
    )
    AND (
      (
        json_extract(NEW.payload, '$.disposition') = 'resolved'
        AND json_type(NEW.payload, '$.decision_occurrence') = 'object'
        AND (SELECT COUNT(*) FROM json_each(NEW.payload, '$.decision_occurrence')) = 4
        AND json_type(NEW.payload, '$.decision_occurrence.assistant_message_id') = 'text'
        AND json_type(NEW.payload, '$.decision_occurrence.control_message_id') = 'text'
        AND json_type(NEW.payload, '$.decision_occurrence.predecessor_id') = 'text'
        AND length(json_extract(NEW.payload, '$.decision_occurrence.predecessor_id')) = 24
        AND substr(json_extract(NEW.payload, '$.decision_occurrence.predecessor_id'), 1, 4) IN ('art_','msg_')
        AND substr(json_extract(NEW.payload, '$.decision_occurrence.predecessor_id'), 5, 1) IN ('g','h','-')
        AND substr(json_extract(NEW.payload, '$.decision_occurrence.predecessor_id'), 6) NOT GLOB '*[^A-Za-z0-9]*'
        AND json_type(NEW.payload, '$.decision_occurrence.activation_id') = 'text'
        AND (SELECT COUNT(DISTINCT value) FROM json_each(NEW.payload, '$.evidence_ids'))
          = json_array_length(NEW.payload, '$.evidence_ids')
        AND (
          (
            json_array_length(NEW.payload, '$.evidence_ids') = 1
            AND json_extract(NEW.payload, '$.evidence_ids[0]') = json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
            AND EXISTS (
              SELECT 1
              FROM message assistant
              JOIN message control
                ON control.id = json_extract(assistant.data, '$.parentID')
               AND control.session_id = assistant.session_id
              JOIN engine_control_activation_lease activation
                ON activation.id = json_extract(assistant.data, '$.activationID')
               AND activation.target = 'task_root_ingress'
               AND activation.target_id = json_extract(NEW.payload, '$.ingress_id')
              JOIN engine_task task ON task.id = NEW.task_id
              JOIN session orchestrator
                ON orchestrator.id = assistant.session_id
               AND orchestrator.parent_id = task.session_id
               AND orchestrator.project_id = task.project_id
               AND orchestrator.kind = 'orchestrator'
              WHERE assistant.id = json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
                AND json_extract(assistant.data, '$.role') = 'assistant'
                AND json_extract(assistant.data, '$.author') = 'orchestrator'
                AND json_extract(assistant.data, '$.parentID')
                  = json_extract(NEW.payload, '$.decision_occurrence.control_message_id')
                AND json_extract(assistant.data, '$.activationID')
                  = json_extract(NEW.payload, '$.decision_occurrence.activation_id')
                AND json_type(assistant.data, '$.time.completed') IN ('integer','real')
                AND json_type(assistant.data, '$.finish') = 'text'
                AND length(json_extract(assistant.data, '$.finish')) > 0
                AND json_extract(assistant.data, '$.finish') NOT IN ('tool-calls','error')
                AND coalesce(json_extract(assistant.data, '$.summary'), 0) <> 1
                AND json_type(assistant.data, '$.error') IS NULL
                AND control.id = json_extract(NEW.payload, '$.decision_occurrence.control_message_id')
                AND control.id = 'msg_task-root-control_'
                  || json_extract(NEW.payload, '$.ingress_id')
                  || '_'
                  || json_extract(NEW.payload, '$.decision_occurrence.predecessor_id')
                AND json_extract(control.data, '$.role') = 'user'
                AND json_extract(control.data, '$.author') = 'orchestrator'
                AND json_extract(control.data, '$.agent') = 'orchestrator'
                AND json_extract(control.data, '$.extra.orchestrator_control_ingress.ingress_id')
                  = json_extract(NEW.payload, '$.ingress_id')
                AND json_extract(control.data, '$.extra.orchestrator_control_ingress.predecessor_id')
                  = json_extract(NEW.payload, '$.decision_occurrence.predecessor_id')
                AND activation.id = json_extract(NEW.payload, '$.decision_occurrence.activation_id')
                AND NOT EXISTS (
                  SELECT 1 FROM tool_part_request pending_tool
                  LEFT JOIN tool_part_outcome pending_outcome ON pending_outcome.request_part_id = pending_tool.id
                  WHERE pending_tool.message_id = assistant.id
                    AND pending_outcome.id IS NULL
                )
            )
          )
          OR (
            NOT EXISTS (
              SELECT 1 FROM json_each(NEW.payload, '$.evidence_ids') evidence
              WHERE NOT EXISTS (
                SELECT 1
                FROM tool_part_request request
                JOIN tool_part_outcome outcome ON outcome.request_part_id = request.id
                JOIN message assistant ON assistant.id = request.message_id
                JOIN message control
                  ON control.id = json_extract(assistant.data, '$.parentID')
                 AND control.session_id = assistant.session_id
                JOIN engine_control_activation_lease activation
                  ON activation.id = json_extract(assistant.data, '$.activationID')
                 AND activation.target = 'task_root_ingress'
                 AND activation.target_id = json_extract(NEW.payload, '$.ingress_id')
                JOIN engine_task task ON task.id = NEW.task_id
                JOIN session orchestrator
                  ON orchestrator.id = assistant.session_id
                 AND orchestrator.parent_id = task.session_id
                 AND orchestrator.project_id = task.project_id
                 AND orchestrator.kind = 'orchestrator'
                WHERE request.id = evidence.value
                  AND request.message_id = json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
                  AND assistant.id = json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
                  AND json_extract(assistant.data, '$.role') = 'assistant'
                  AND json_extract(assistant.data, '$.author') = 'orchestrator'
                  AND json_extract(assistant.data, '$.parentID')
                    = json_extract(NEW.payload, '$.decision_occurrence.control_message_id')
                  AND json_extract(assistant.data, '$.activationID')
                    = json_extract(NEW.payload, '$.decision_occurrence.activation_id')
                  AND json_extract(outcome.data, '$.outcome') = 'completed'
                  AND json_type(assistant.data, '$.time.completed') IN ('integer','real')
                  AND control.id = json_extract(NEW.payload, '$.decision_occurrence.control_message_id')
                  AND control.id = 'msg_task-root-control_'
                    || json_extract(NEW.payload, '$.ingress_id')
                    || '_'
                    || json_extract(NEW.payload, '$.decision_occurrence.predecessor_id')
                  AND json_extract(control.data, '$.role') = 'user'
                  AND json_extract(control.data, '$.author') = 'orchestrator'
                  AND json_extract(control.data, '$.agent') = 'orchestrator'
                  AND json_extract(control.data, '$.extra.orchestrator_control_ingress.ingress_id')
                    = json_extract(NEW.payload, '$.ingress_id')
                  AND json_extract(control.data, '$.extra.orchestrator_control_ingress.predecessor_id')
                    = json_extract(NEW.payload, '$.decision_occurrence.predecessor_id')
                  AND activation.id = json_extract(NEW.payload, '$.decision_occurrence.activation_id')
                  AND (
                    ${waitReceipt("request", "outcome")}
                    OR (SELECT accepted FROM dispatch_receipts WHERE id = request.id)
                    OR (
                      json_extract(request.data, '$.tool') = 'respond_agent_coordination'
                      AND json_extract(request.data, '$.input.decision') = 'cancel_worker'
                    )
                  )
              )
            )
            AND (
              json_array_length(NEW.payload, '$.evidence_ids') = 1
              OR NOT EXISTS (
                SELECT 1
                FROM json_each(NEW.payload, '$.evidence_ids') evidence
                JOIN tool_part_request request ON request.id = evidence.value
                WHERE json_extract(request.data, '$.tool') != 'dispatch_agent'
              )
            )
            AND (
              SELECT COUNT(DISTINCT request.message_id)
              FROM json_each(NEW.payload, '$.evidence_ids') evidence
              JOIN tool_part_request request ON request.id = evidence.value
            ) = 1
            AND NOT EXISTS (
              SELECT 1
              FROM tool_part_request candidate
              JOIN tool_part_outcome candidate_outcome ON candidate_outcome.request_part_id = candidate.id
              WHERE candidate.message_id = (
                  SELECT request.message_id
                  FROM json_each(NEW.payload, '$.evidence_ids') evidence
                  JOIN tool_part_request request ON request.id = evidence.value
                  LIMIT 1
                )
                AND json_extract(candidate_outcome.data, '$.outcome') = 'completed'
                AND (
                  ${waitReceipt("candidate", "candidate_outcome")}
                  OR (SELECT accepted FROM dispatch_receipts WHERE id = candidate.id)
                  OR (
                    json_extract(candidate.data, '$.tool') = 'respond_agent_coordination'
                    AND json_extract(candidate.data, '$.input.decision') = 'cancel_worker'
                  )
                )
                AND candidate.id NOT IN (SELECT value FROM json_each(NEW.payload, '$.evidence_ids'))
            )
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM message conflicting_assistant
          WHERE conflicting_assistant.id != json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
            AND json_extract(conflicting_assistant.data, '$.role') = 'assistant'
            AND (
              json_extract(conflicting_assistant.data, '$.activationID')
                = json_extract(NEW.payload, '$.decision_occurrence.activation_id')
              OR (
                conflicting_assistant.session_id = (
                  SELECT assistant.session_id FROM message assistant
                  WHERE assistant.id = json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
                )
                AND EXISTS (
                  SELECT 1 FROM engine_control_activation_lease conflicting_activation
                  WHERE conflicting_activation.id = json_extract(conflicting_assistant.data, '$.activationID')
                    AND conflicting_activation.target = 'task_root_ingress'
                    AND conflicting_activation.target_id = json_extract(NEW.payload, '$.ingress_id')
                )
                AND json_extract(conflicting_assistant.data, '$.parentID')
                  = json_extract(NEW.payload, '$.decision_occurrence.control_message_id')
              )
            )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM tool_part_request malformed
          JOIN tool_part_outcome malformed_outcome ON malformed_outcome.request_part_id = malformed.id
          WHERE malformed.message_id = json_extract(NEW.payload, '$.decision_occurrence.assistant_message_id')
            AND json_extract(malformed_outcome.data, '$.outcome') = 'completed'
            AND json_extract(malformed.data, '$.tool') = 'respond_agent_coordination'
            AND (
              json_type(malformed.data, '$.input') IS NOT 'object'
              OR COALESCE(
                json_extract(malformed.data, '$.input.decision') NOT IN (
                  'cancel_worker','redispatch','ask_user'
                ),
                1
              )
            )
        )
      )
      OR (
        json_extract(NEW.payload, '$.disposition') = 'terminal_inapplicable'
        AND json_array_length(NEW.payload, '$.evidence_ids') = 1
        AND EXISTS (
          SELECT 1 FROM protocol_event lifecycle
          JOIN engine_task_root_ingress ingress
            ON ingress.id = json_extract(NEW.payload, '$.ingress_id')
          WHERE lifecycle.id = json_extract(NEW.payload, '$.evidence_ids[0]')
            AND lifecycle.aggregate_type = 'task'
            AND lifecycle.aggregate_id = NEW.task_id
            AND lifecycle.type IN ('task.stop.settled','task.deleted')
            AND (
              (
                lifecycle.type = 'task.stop.settled'
                AND (
                  ingress.execution_epoch < json_extract(lifecycle.payload, '$.stopped_through_epoch')
                  OR (
                    ingress.execution_epoch = json_extract(lifecycle.payload, '$.stopped_through_epoch')
                    AND ingress.sequence <= json_extract(lifecycle.payload, '$.stopped_through_sequence')
                  )
                )
              )
              OR (lifecycle.type = 'task.deleted' AND lifecycle.emitted_at >= ingress.time_accepted)
            )
        )
      )
      OR (
        json_extract(NEW.payload, '$.disposition') = 'exhausted'
        AND json_array_length(NEW.payload, '$.evidence_ids') = 1
        AND EXISTS (
          SELECT 1 FROM engine_artifact gate
          WHERE gate.id = json_extract(NEW.payload, '$.evidence_ids[0]')
            AND gate.task_id = NEW.task_id
            AND gate.kind = 'task-infrastructure-error'
            AND json_extract(gate.payload, '$.operation') = 'surface-operator-gated-ingress'
            AND json_extract(gate.payload, '$.context.ingressID') = json_extract(NEW.payload, '$.ingress_id')
            AND json_extract(gate.payload, '$.context.state') = 'exhausted'
        )
      )
      OR (
        json_extract(NEW.payload, '$.disposition') = 'input_rejected'
        AND json_array_length(NEW.payload, '$.evidence_ids') = 1
        AND EXISTS (
          SELECT 1 FROM engine_artifact outcome
          JOIN engine_artifact request ON request.id = json_extract(outcome.payload, '$.request_artifact_id')
          WHERE outcome.id = json_extract(NEW.payload, '$.evidence_ids[0]')
            AND outcome.task_id = NEW.task_id AND request.task_id = NEW.task_id
            AND outcome.kind = 'mission_acceptance_extension_outcome'
            AND request.kind = 'mission_acceptance_extension_request'
            AND json_extract(outcome.payload, '$.result.kind') = 'rejected'
            AND json_extract(outcome.payload, '$.ingress_artifact_id') = json_extract(NEW.payload, '$.ingress_id')
            AND json_extract(request.payload, '$.ingress_artifact_id') = json_extract(NEW.payload, '$.ingress_id')
        )
      )
      OR (
        json_extract(NEW.payload, '$.disposition') = 'operator_abandoned'
        AND json_array_length(NEW.payload, '$.evidence_ids') = 1
        AND EXISTS (
          SELECT 1 FROM engine_artifact gate
          WHERE gate.id = json_extract(NEW.payload, '$.evidence_ids[0]')
            AND gate.task_id = NEW.task_id
            AND gate.kind = 'task-infrastructure-error'
            AND json_extract(gate.payload, '$.operation') = 'surface-operator-gated-ingress'
            AND json_extract(gate.payload, '$.context.ingressID') = json_extract(NEW.payload, '$.ingress_id')
            AND json_extract(gate.payload, '$.context.state') = 'host_fault'
            AND json_type(gate.payload, '$.context.gateReason') = 'text'
        )
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: Task-root ingress disposition requires exact immutable release evidence');
END;`
}
