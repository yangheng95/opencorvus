// Both explicit deletion and identity consolidation can retire a Project.
// Only invalidations belong to the retired generation. SQLite owns the
// AUTOINCREMENT high-water mark independently of the surviving rows.
export const PEER_CHANGE_RETIREMENT_V40_DDL = `
CREATE TRIGGER project_retire_peer_changes
AFTER DELETE ON project
BEGIN
  DELETE FROM session_peer_change
  WHERE project_id = OLD.id AND generation = OLD.generation;
END;
`

export const PEER_CHANGE_RETIREMENT_V40_SQL = `
${PEER_CHANGE_RETIREMENT_V40_DDL}
DELETE FROM session_peer_change
WHERE NOT EXISTS (
  SELECT 1 FROM project
  WHERE project.id = session_peer_change.project_id
    AND project.generation = session_peer_change.generation
);
`
