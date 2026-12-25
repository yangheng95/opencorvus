function revisionTrigger(table: "rsi_conversation_message" | "rsi_operation", event: "INSERT" | "UPDATE") {
  const condition = table === "rsi_operation" ? "WHEN NEW.kind NOT IN ('observe','import')" : ""
  return `CREATE TRIGGER ${table}_revision_${event.toLowerCase()}
AFTER ${event} ON ${table}
${condition}
BEGIN
  INSERT INTO rsi_conversation_revision(correlation_id,revision) VALUES(NEW.correlation_id,1)
  ON CONFLICT(correlation_id) DO UPDATE SET revision=revision+1;
END;`
}

export const RSI_RECEIPTS_V27_DDL = `ALTER TABLE rsi_budget_resolution
ADD COLUMN priced_usage_id TEXT REFERENCES provider_usage_event(id);

-- Only an unambiguous system receipt with matching provider, model and owner
-- can establish historical identity. Keep all original events and resolutions.
WITH candidates AS (
  SELECT s.id, e.id usage_id, count(*) OVER (PARTITION BY e.id) matches
  FROM rsi_budget_resolution s
  JOIN rsi_budget_reservation r ON r.call_id=s.call_id
  JOIN rsi_operation o ON o.id=r.op_id AND o.scope_key=s.scope_key
  JOIN rsi_usage_link l ON l.call_id=s.call_id AND l.micro IS NULL
  JOIN provider_usage_event e ON e.id=substr(s.reason,length('late_priced_usage:')+1)
  WHERE s.kind='settle_uncertain' AND s.actor='system'
    AND s.reason='late_priced_usage:'||e.id AND e.billing_status='priced'
    AND e.provider_id=json_extract(r.quote,'$.providerID') AND e.model_id=json_extract(r.quote,'$.modelID')
    AND NOT EXISTS (SELECT 1 FROM rsi_usage_link WHERE usage_id=e.id)
)
UPDATE rsi_budget_resolution SET priced_usage_id=c.usage_id
FROM candidates c WHERE rsi_budget_resolution.id=c.id AND c.matches=1;

CREATE UNIQUE INDEX rsi_resolution_usage ON rsi_budget_resolution(priced_usage_id)
WHERE priced_usage_id IS NOT NULL;

CREATE TRIGGER rsi_resolution_insert BEFORE INSERT ON rsi_budget_resolution
BEGIN
  SELECT RAISE(ABORT,'resolution scope mismatch') WHERE NOT EXISTS (
    SELECT 1 FROM rsi_budget_reservation r JOIN rsi_operation o ON o.id=r.op_id
    WHERE r.call_id=NEW.call_id AND o.scope_key=NEW.scope_key
  );
  SELECT RAISE(ABORT,'duplicate resolution') WHERE EXISTS (
    SELECT 1 FROM rsi_budget_resolution WHERE (call_id=NEW.call_id AND kind=NEW.kind)
      OR id=NEW.id OR priced_usage_id=NEW.priced_usage_id
  );
  SELECT RAISE(ABORT,'invalid priced usage') WHERE NEW.priced_usage_id IS NOT NULL AND (
    NEW.kind!='settle_uncertain' OR EXISTS (SELECT 1 FROM rsi_usage_link WHERE usage_id=NEW.priced_usage_id)
    OR NOT EXISTS (
      SELECT 1 FROM provider_usage_event e JOIN rsi_budget_reservation r ON r.call_id=NEW.call_id
      JOIN rsi_usage_link l ON l.call_id=r.call_id AND l.micro IS NULL
      WHERE e.id=NEW.priced_usage_id AND e.billing_status='priced'
        AND e.provider_id=json_extract(r.quote,'$.providerID') AND e.model_id=json_extract(r.quote,'$.modelID')
    )
  );
END;
CREATE TRIGGER rsi_resolution_no_update BEFORE UPDATE ON rsi_budget_resolution
BEGIN SELECT RAISE(ABORT,'immutable resolution'); END;
CREATE TRIGGER rsi_resolution_no_delete BEFORE DELETE ON rsi_budget_resolution
BEGIN SELECT RAISE(ABORT,'immutable resolution'); END;

CREATE TABLE rsi_conversation_revision (
  correlation_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL
) STRICT;
INSERT INTO rsi_conversation_revision(correlation_id,revision)
SELECT correlation_id,count(*) FROM (
  SELECT correlation_id FROM rsi_conversation_message
  UNION ALL SELECT correlation_id FROM rsi_operation WHERE kind NOT IN ('observe','import')
) GROUP BY correlation_id;

${revisionTrigger("rsi_conversation_message", "INSERT")}
${revisionTrigger("rsi_conversation_message", "UPDATE")}
${revisionTrigger("rsi_operation", "INSERT")}
${revisionTrigger("rsi_operation", "UPDATE")}`
