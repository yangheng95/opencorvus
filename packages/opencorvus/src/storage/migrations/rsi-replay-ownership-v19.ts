// A replay retains its transcript after the checkout is released. Only a
// matching plan, session and exclusive project prove historical ownership.
export const RSI_REPLAY_OWNERSHIP_V19_DDL = `ALTER TABLE project
ADD COLUMN replay_run_id TEXT REFERENCES rsi_capsule_run(id);

UPDATE project AS p
SET replay_run_id = (
  SELECT r.id
  FROM rsi_capsule_run r JOIN session s ON s.id=r.session_id
  WHERE s.project_id=p.id AND s.directory=p.worktree
    AND json_extract(s.metadata,'$.rsiRunID')=r.id
    AND json_extract(s.metadata,'$.rsiPlanID')=r.plan_id
    AND NOT EXISTS (SELECT 1 FROM session other WHERE other.project_id=p.id AND other.id!=s.id)
    AND NOT EXISTS (SELECT 1 FROM engine_task t WHERE t.project_id=p.id)
)
WHERE json_array_length(p.sandboxes)=0;
`
