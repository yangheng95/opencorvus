import { ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS } from "@/engine/artifact-catalog-constants"

export const artifacts = /* sql */ `

CREATE TRIGGER IF NOT EXISTS engine_acceptance_extension_no_update
BEFORE UPDATE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind IN ('mission_acceptance_extension_request','mission_acceptance_extension_outcome')
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: Mission acceptance extension facts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS engine_acceptance_extension_no_delete
BEFORE DELETE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind IN ('mission_acceptance_extension_request','mission_acceptance_extension_outcome')
  AND EXISTS (SELECT 1 FROM engine_task task WHERE task.id = OLD.task_id)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: Mission acceptance extension facts require Task retention');
END;

CREATE TRIGGER IF NOT EXISTS engine_scheduling_disposition_no_delete
BEFORE DELETE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind IN ('dispatch_settlement','dispatch_delivery_disposition','task_root_ingress_disposition')
  AND EXISTS (SELECT 1 FROM engine_task task WHERE task.id = OLD.task_id)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: scheduling settlement or disposition is immutable until Task retention');
END;

CREATE TRIGGER IF NOT EXISTS engine_dispatch_lineage_no_delete
BEFORE DELETE ON engine_artifact
FOR EACH ROW
WHEN OLD.kind = 'dispatch_lineage'
  AND EXISTS (SELECT 1 FROM engine_task task WHERE task.id = OLD.task_id)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: dispatch lineage is immutable until Task retention');
END;

CREATE TRIGGER IF NOT EXISTS engine_scheduling_disposition_evidence_no_update
BEFORE UPDATE ON engine_artifact
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM engine_artifact disposition
  WHERE disposition.task_id = OLD.task_id
    AND (
      (
        disposition.kind = 'dispatch_delivery_disposition'
        AND (
          OLD.id = json_extract(disposition.payload, '$.dispatch_lineage_id')
          OR OLD.id = json_extract(disposition.payload, '$.infrastructure_source_artifact_id')
          OR OLD.id = json_extract(disposition.payload, '$.budget_artifact_id')
          OR (
            OLD.kind = 'dispatch_settlement'
            AND json_extract(OLD.payload, '$.dispatch_id') = json_extract(disposition.payload, '$.dispatch_id')
          )
        )
      )
      OR (
        disposition.kind = 'task_root_ingress_disposition'
        AND EXISTS (
          SELECT 1 FROM json_each(disposition.payload, '$.evidence_ids') evidence
          WHERE evidence.value = OLD.id
        )
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: scheduling disposition evidence is immutable');
END;

CREATE TRIGGER IF NOT EXISTS engine_scheduling_disposition_evidence_no_delete
BEFORE DELETE ON engine_artifact
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM engine_task task WHERE task.id = OLD.task_id)
  AND EXISTS (
    SELECT 1 FROM engine_artifact disposition
    WHERE disposition.task_id = OLD.task_id
      AND (
        (
          disposition.kind = 'dispatch_delivery_disposition'
          AND (
            OLD.id = json_extract(disposition.payload, '$.dispatch_lineage_id')
            OR OLD.id = json_extract(disposition.payload, '$.infrastructure_source_artifact_id')
            OR OLD.id = json_extract(disposition.payload, '$.budget_artifact_id')
            OR (
              OLD.kind = 'dispatch_settlement'
              AND json_extract(OLD.payload, '$.dispatch_id') = json_extract(disposition.payload, '$.dispatch_id')
            )
          )
        )
        OR (
          disposition.kind = 'task_root_ingress_disposition'
          AND EXISTS (
            SELECT 1 FROM json_each(disposition.payload, '$.evidence_ids') evidence
            WHERE evidence.value = OLD.id
          )
        )
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: scheduling disposition evidence is immutable until Task retention');
END;

CREATE TRIGGER IF NOT EXISTS task_root_disposition_activation_identity_no_update
BEFORE UPDATE ON engine_control_activation_lease
FOR EACH ROW
WHEN (
  OLD.id != NEW.id
  OR OLD.target != NEW.target
  OR OLD.target_id != NEW.target_id
  OR OLD.owner_occurrence_id != NEW.owner_occurrence_id
  OR OLD.time_activated != NEW.time_activated
)
AND EXISTS (
  SELECT 1
  FROM engine_artifact disposition
  JOIN json_each(disposition.payload, '$.evidence_ids') evidence
  JOIN tool_part_request request ON request.id = evidence.value
  JOIN message assistant ON assistant.id = request.message_id
  WHERE disposition.kind = 'task_root_ingress_disposition'
    AND disposition.task_id = (
      SELECT ingress.task_id FROM engine_task_root_ingress ingress WHERE ingress.id = OLD.target_id
    )
    AND json_extract(assistant.data, '$.activationID') = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'engine_control_activation_lease: disposition causal identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS dispatch_lineage_activation_identity_no_update
BEFORE UPDATE ON engine_control_activation_lease
FOR EACH ROW
WHEN (
  OLD.id != NEW.id
  OR OLD.target != NEW.target
  OR OLD.target_id != NEW.target_id
  OR OLD.owner_occurrence_id != NEW.owner_occurrence_id
  OR OLD.time_activated != NEW.time_activated
)
AND EXISTS (
    SELECT 1
    FROM engine_artifact lineage
    JOIN engine_task task ON task.id = lineage.task_id
    JOIN tool_part_request request ON request.id = json_extract(lineage.payload, '$.tool_part_id')
    JOIN message assistant ON assistant.id = request.message_id
    WHERE lineage.kind = 'dispatch_lineage'
      AND json_extract(assistant.data, '$.activationID') = OLD.id
      AND OLD.target = 'task_root_ingress'
      AND OLD.target_id = (
        SELECT ingress.id
        FROM engine_task_root_ingress ingress
        WHERE ingress.task_id = lineage.task_id
          AND ingress.execution_epoch = json_extract(lineage.payload, '$.execution_epoch')
          AND ingress.id = OLD.target_id
      )
)
BEGIN
  SELECT RAISE(ABORT, 'engine_control_activation_lease: dispatch lineage causal identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS task_root_disposition_activation_no_delete
BEFORE DELETE ON engine_control_activation_lease
FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM engine_artifact disposition
  JOIN json_each(disposition.payload, '$.evidence_ids') evidence
  JOIN tool_part_request request ON request.id = evidence.value
  JOIN message assistant ON assistant.id = request.message_id
  JOIN engine_task_root_ingress ingress ON ingress.id = OLD.target_id
  JOIN engine_task task ON task.id = ingress.task_id
  WHERE disposition.kind = 'task_root_ingress_disposition'
    AND disposition.task_id = task.id
    AND json_extract(assistant.data, '$.activationID') = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'engine_control_activation_lease: disposition causal identity is immutable until Task retention');
END;

CREATE TRIGGER IF NOT EXISTS dispatch_lineage_activation_no_delete
BEFORE DELETE ON engine_control_activation_lease
FOR EACH ROW
WHEN EXISTS (
    SELECT 1
    FROM engine_artifact lineage
    JOIN engine_task task ON task.id = lineage.task_id
    JOIN tool_part_request request ON request.id = json_extract(lineage.payload, '$.tool_part_id')
    JOIN message assistant ON assistant.id = request.message_id
    WHERE lineage.kind = 'dispatch_lineage'
      AND json_extract(assistant.data, '$.activationID') = OLD.id
      AND OLD.target = 'task_root_ingress'
      AND OLD.target_id = (
        SELECT ingress.id
        FROM engine_task_root_ingress ingress
        WHERE ingress.task_id = lineage.task_id
          AND ingress.execution_epoch = json_extract(lineage.payload, '$.execution_epoch')
          AND ingress.id = OLD.target_id
      )
)
BEGIN
  SELECT RAISE(ABORT, 'engine_control_activation_lease: dispatch lineage causal identity is immutable until Task retention');
END;

CREATE TRIGGER IF NOT EXISTS task_root_disposition_control_message_no_update
BEFORE UPDATE ON message
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM engine_artifact disposition
  JOIN engine_task task ON task.id = disposition.task_id
  WHERE disposition.kind = 'task_root_ingress_disposition'
    AND json_extract(disposition.payload, '$.disposition') = 'resolved'
    AND json_extract(disposition.payload, '$.decision_occurrence.control_message_id') = OLD.id
)
AND (OLD.session_id IS NOT NEW.session_id OR OLD.data IS NOT NEW.data)
BEGIN
  SELECT RAISE(ABORT, 'message: Task-root disposition control lineage is immutable');
END;

-- Baseline metric definitions are immutable measurement facts. The SQL layer
-- protects comparability; it does not grant them scheduling authority.
CREATE TRIGGER IF NOT EXISTS engine_metric_spec_baseline_no_update
BEFORE UPDATE ON engine_metric_spec
FOR EACH ROW
WHEN OLD.source = 'baseline'
BEGIN
  SELECT RAISE(ABORT, 'engine_metric_spec: baseline row is frozen (no UPDATE)');
END;

-- SHA-256 means Secure Hash Algorithm 256-bit. SQLite has no built-in SHA-256
-- function and Bun's SQLite binding does not expose user-defined SQL
-- functions. The canonical Engine Artifact writer computes the digest. These
-- triggers enforce the part SQLite can prove independently: the byte count is
-- exact, digests have canonical shape, fixed-block coverage is complete, and
-- payload/index identities cannot be changed separately. Directory reads
-- verify only the bounded index digest. Exact reads verify covered blocks;
-- complete consumers additionally verify the locator's full payload digest.
CREATE TRIGGER IF NOT EXISTS engine_artifact_catalog_metadata_insert
BEFORE INSERT ON engine_artifact
FOR EACH ROW
WHEN
  typeof(NEW.catalog_revision) != 'integer'
  OR NEW.catalog_revision < 1
  OR NOT EXISTS (
    SELECT 1 FROM engine_artifact_catalog_revision
    WHERE revision = NEW.catalog_revision
  )
  OR EXISTS (
    SELECT 1 FROM engine_artifact
    WHERE catalog_revision = NEW.catalog_revision
  )
  OR EXISTS (
    SELECT 1 FROM engine_artifact_version
    WHERE catalog_revision = NEW.catalog_revision
  )
  OR typeof(NEW.payload) != 'text'
  OR json_valid(NEW.payload) != 1
  OR NEW.payload_bytes != octet_length(NEW.payload)
  OR typeof(NEW.payload_sha256) != 'text'
  OR octet_length(NEW.payload_sha256) != 64
  OR NEW.payload_sha256 GLOB '*[^0-9a-f]*'
  OR json_valid(NEW.payload_block_sha256s) != 1
  OR json_type(NEW.payload_block_sha256s) != 'array'
  OR json_array_length(NEW.payload_block_sha256s) != ((NEW.payload_bytes + 65535) / 65536)
  OR EXISTS (
    SELECT 1
    FROM json_each(NEW.payload_block_sha256s)
    WHERE type != 'text'
      OR octet_length(value) != 64
      OR value GLOB '*[^0-9a-f]*'
  )
  OR typeof(NEW.payload_block_index_sha256) != 'text'
  OR octet_length(NEW.payload_block_index_sha256) != 64
  OR NEW.payload_block_index_sha256 GLOB '*[^0-9a-f]*'
  OR (
    NEW.catalog_import_source_task_id IS NOT NULL
    AND (
      typeof(NEW.catalog_import_source_task_id) != 'text'
      OR octet_length(NEW.catalog_import_source_task_id) < 1
    )
  )
  OR typeof(NEW.catalog_metadata_sha256) != 'text'
  OR octet_length(NEW.catalog_metadata_sha256) != 64
  OR NEW.catalog_metadata_sha256 GLOB '*[^0-9a-f]*'
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: payload catalog metadata is inconsistent');
END;

CREATE TRIGGER IF NOT EXISTS engine_artifact_catalog_metadata_update
BEFORE UPDATE OF
  payload,
  task_id,
  kind,
  label,
  time_created,
  time_updated,
  payload_sha256,
  payload_bytes,
  payload_block_sha256s,
  payload_block_index_sha256,
  catalog_artifact_type,
  catalog_schema_diagnostic,
  catalog_producer,
  catalog_import_source_task_id,
  catalog_resource_count,
  catalog_resource_media_types,
  catalog_search_text,
  catalog_search_text_truncated,
  catalog_metadata_sha256,
  catalog_revision
ON engine_artifact
FOR EACH ROW
WHEN
  typeof(NEW.catalog_revision) != 'integer'
  OR NEW.catalog_revision <= OLD.catalog_revision
  OR NEW.task_id IS NOT OLD.task_id
  OR NEW.kind IS NOT OLD.kind
  OR NEW.time_created IS NOT OLD.time_created
  OR NOT EXISTS (
    SELECT 1 FROM engine_artifact_catalog_revision
    WHERE revision = NEW.catalog_revision
  )
  OR EXISTS (
    SELECT 1 FROM engine_artifact
    WHERE catalog_revision = NEW.catalog_revision
      AND id != OLD.id
  )
  OR EXISTS (
    SELECT 1 FROM engine_artifact_version
    WHERE catalog_revision = NEW.catalog_revision
  )
  OR typeof(NEW.payload) != 'text'
  OR json_valid(NEW.payload) != 1
  OR NEW.payload_bytes != octet_length(NEW.payload)
  OR typeof(NEW.payload_sha256) != 'text'
  OR octet_length(NEW.payload_sha256) != 64
  OR NEW.payload_sha256 GLOB '*[^0-9a-f]*'
  OR json_valid(NEW.payload_block_sha256s) != 1
  OR json_type(NEW.payload_block_sha256s) != 'array'
  OR json_array_length(NEW.payload_block_sha256s) != ((NEW.payload_bytes + 65535) / 65536)
  OR EXISTS (
    SELECT 1
    FROM json_each(NEW.payload_block_sha256s)
    WHERE type != 'text'
      OR octet_length(value) != 64
      OR value GLOB '*[^0-9a-f]*'
  )
  OR typeof(NEW.payload_block_index_sha256) != 'text'
  OR octet_length(NEW.payload_block_index_sha256) != 64
  OR NEW.payload_block_index_sha256 GLOB '*[^0-9a-f]*'
  OR (
    NEW.catalog_import_source_task_id IS NOT NULL
    AND (
      typeof(NEW.catalog_import_source_task_id) != 'text'
      OR octet_length(NEW.catalog_import_source_task_id) < 1
    )
  )
  OR typeof(NEW.catalog_metadata_sha256) != 'text'
  OR octet_length(NEW.catalog_metadata_sha256) != 64
  OR NEW.catalog_metadata_sha256 GLOB '*[^0-9a-f]*'
  OR (
    CAST(COALESCE(NEW.payload, 'null') AS TEXT) IS NOT CAST(COALESCE(OLD.payload, 'null') AS TEXT)
    AND (
      NEW.payload_sha256 = OLD.payload_sha256
      OR NEW.payload_block_sha256s IS OLD.payload_block_sha256s
      OR NEW.payload_block_index_sha256 = OLD.payload_block_index_sha256
      OR NEW.catalog_metadata_sha256 = OLD.catalog_metadata_sha256
    )
  )
  OR (
    CAST(COALESCE(NEW.payload, 'null') AS TEXT) IS CAST(COALESCE(OLD.payload, 'null') AS TEXT)
    AND (
      NEW.payload_sha256 != OLD.payload_sha256
      OR NEW.payload_bytes != OLD.payload_bytes
      OR NEW.payload_block_sha256s IS NOT OLD.payload_block_sha256s
      OR NEW.payload_block_index_sha256 != OLD.payload_block_index_sha256
    )
  )
  OR (
    (
      NEW.payload_sha256 IS NOT OLD.payload_sha256
      OR NEW.payload_bytes IS NOT OLD.payload_bytes
      OR NEW.payload_block_index_sha256 IS NOT OLD.payload_block_index_sha256
      OR NEW.catalog_artifact_type IS NOT OLD.catalog_artifact_type
      OR NEW.catalog_schema_diagnostic IS NOT OLD.catalog_schema_diagnostic
      OR NEW.catalog_producer IS NOT OLD.catalog_producer
      OR NEW.catalog_import_source_task_id IS NOT OLD.catalog_import_source_task_id
      OR NEW.catalog_resource_count IS NOT OLD.catalog_resource_count
      OR NEW.catalog_resource_media_types IS NOT OLD.catalog_resource_media_types
      OR NEW.catalog_search_text IS NOT OLD.catalog_search_text
      OR NEW.catalog_search_text_truncated IS NOT OLD.catalog_search_text_truncated
    )
    AND NEW.catalog_metadata_sha256 = OLD.catalog_metadata_sha256
  )
  OR (
    NEW.task_id IS OLD.task_id
    AND NEW.kind IS OLD.kind
    AND substr(NEW.label, 1, ${ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS})
      IS substr(OLD.label, 1, ${ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS})
    AND NEW.time_created IS OLD.time_created
    AND NEW.time_updated IS OLD.time_updated
    AND NEW.payload_sha256 IS OLD.payload_sha256
    AND NEW.payload_bytes IS OLD.payload_bytes
    AND NEW.payload_block_index_sha256 IS OLD.payload_block_index_sha256
    AND NEW.catalog_artifact_type IS OLD.catalog_artifact_type
    AND NEW.catalog_schema_diagnostic IS OLD.catalog_schema_diagnostic
    AND NEW.catalog_producer IS OLD.catalog_producer
    AND NEW.catalog_import_source_task_id IS OLD.catalog_import_source_task_id
    AND NEW.catalog_resource_count IS OLD.catalog_resource_count
    AND NEW.catalog_resource_media_types IS OLD.catalog_resource_media_types
    AND NEW.catalog_search_text IS OLD.catalog_search_text
    AND NEW.catalog_search_text_truncated IS OLD.catalog_search_text_truncated
    AND NEW.catalog_metadata_sha256 != OLD.catalog_metadata_sha256
  )
  OR (
    (
      NEW.task_id IS NOT OLD.task_id
      OR NEW.kind IS NOT OLD.kind
      OR substr(NEW.label, 1, ${ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS})
        IS NOT substr(OLD.label, 1, ${ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS})
      OR NEW.time_created IS NOT OLD.time_created
      OR NEW.time_updated IS NOT OLD.time_updated
    )
    AND NEW.catalog_metadata_sha256 = OLD.catalog_metadata_sha256
  )
  OR NEW.catalog_import_source_task_id IS NOT OLD.catalog_import_source_task_id
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact: payload and bounded catalog identities must change atomically');
END;

CREATE TRIGGER IF NOT EXISTS engine_artifact_catalog_revision_no_update
BEFORE UPDATE ON engine_artifact_catalog_revision
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact_catalog_revision: revisions are append-only');
END;

CREATE TRIGGER IF NOT EXISTS engine_artifact_catalog_revision_no_delete
BEFORE DELETE ON engine_artifact_catalog_revision
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact_catalog_revision: revisions are append-only');
END;

CREATE TRIGGER IF NOT EXISTS engine_artifact_version_integrity_insert
BEFORE INSERT ON engine_artifact_version
FOR EACH ROW
WHEN
  typeof(NEW.catalog_revision) != 'integer'
  OR NEW.catalog_revision < 1
  OR NOT EXISTS (
    SELECT 1 FROM engine_artifact_catalog_revision
    WHERE revision = NEW.catalog_revision
  )
  OR EXISTS (
    SELECT 1 FROM engine_artifact
    WHERE catalog_revision = NEW.catalog_revision
  )
  OR EXISTS (
    SELECT 1 FROM engine_artifact_version
    WHERE catalog_revision = NEW.catalog_revision
  )
  OR NOT EXISTS (
    SELECT 1
    FROM engine_artifact AS current
    WHERE current.id = NEW.artifact_id
      AND current.task_id IS NEW.task_id
      AND current.kind IS NEW.kind
      AND NEW.catalog_revision < current.catalog_revision
  )
  OR typeof(NEW.payload) != 'text'
  OR json_valid(NEW.payload) != 1
  OR NEW.payload_bytes != octet_length(NEW.payload)
  OR typeof(NEW.payload_sha256) != 'text'
  OR octet_length(NEW.payload_sha256) != 64
  OR NEW.payload_sha256 GLOB '*[^0-9a-f]*'
  OR json_valid(NEW.payload_block_sha256s) != 1
  OR json_type(NEW.payload_block_sha256s) != 'array'
  OR json_array_length(NEW.payload_block_sha256s) != ((NEW.payload_bytes + 65535) / 65536)
  OR EXISTS (
    SELECT 1
    FROM json_each(NEW.payload_block_sha256s)
    WHERE type != 'text'
      OR octet_length(value) != 64
      OR value GLOB '*[^0-9a-f]*'
  )
  OR typeof(NEW.payload_block_index_sha256) != 'text'
  OR octet_length(NEW.payload_block_index_sha256) != 64
  OR NEW.payload_block_index_sha256 GLOB '*[^0-9a-f]*'
  OR typeof(NEW.catalog_metadata_sha256) != 'text'
  OR octet_length(NEW.catalog_metadata_sha256) != 64
  OR NEW.catalog_metadata_sha256 GLOB '*[^0-9a-f]*'
BEGIN
  SELECT RAISE(ABORT, 'engine_artifact_version: prior catalog version is inconsistent');
END;

CREATE TRIGGER IF NOT EXISTS engine_artifact_archive_previous_version
AFTER UPDATE ON engine_artifact
FOR EACH ROW
BEGIN
  INSERT INTO engine_artifact_version (
    artifact_id, task_id, kind, label, payload,
    payload_sha256, payload_bytes, payload_block_sha256s, payload_block_index_sha256,
    catalog_artifact_type, catalog_schema_diagnostic, catalog_producer,
    catalog_import_source_task_id, catalog_resource_count, catalog_resource_media_types,
    catalog_search_text, catalog_search_text_truncated, catalog_metadata_sha256,
    catalog_revision, time_created, time_updated
  ) VALUES (
    OLD.id, OLD.task_id, OLD.kind, OLD.label, OLD.payload,
    OLD.payload_sha256, OLD.payload_bytes, OLD.payload_block_sha256s, OLD.payload_block_index_sha256,
    OLD.catalog_artifact_type, OLD.catalog_schema_diagnostic, OLD.catalog_producer,
    OLD.catalog_import_source_task_id, OLD.catalog_resource_count, OLD.catalog_resource_media_types,
    OLD.catalog_search_text, OLD.catalog_search_text_truncated, OLD.catalog_metadata_sha256,
    OLD.catalog_revision, OLD.time_created, OLD.time_updated
  );
END;

`
