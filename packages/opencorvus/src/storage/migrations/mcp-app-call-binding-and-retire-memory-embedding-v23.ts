// SQLite records the exact ALTER spelling in sqlite_schema. Use the same
// column and partial index statements on fresh databases and upgrades.
export const MCP_APP_CALL_BINDING_DDL = `ALTER TABLE interactive_artifact ADD COLUMN mcp_tool_call_id TEXT;
CREATE UNIQUE INDEX interactive_artifact_mcp_call_idx ON interactive_artifact(message_id, mcp_tool_call_id) WHERE mcp_tool_call_id IS NOT NULL;`

export const MCP_APP_CALL_BINDING_AND_RETIRE_MEMORY_EMBEDDING_V23_DDL = `${MCP_APP_CALL_BINDING_DDL}
DROP TABLE IF EXISTS memory_embedding;`
