import type { MulticaSnapshot, MulticaOpenCorvusMapping } from "./contracts"
import { mcpReplacementKey } from "./mcp-analysis"

export function validateMapping(snapshot: MulticaSnapshot, mapping: MulticaOpenCorvusMapping): void {
  const sourceAgentIDs = new Set(snapshot.agents.map((agent) => agent.id))
  const mappedAgentIDs = new Set(Object.keys(mapping.agents))
  for (const sourceAgentID of sourceAgentIDs) {
    if (!mappedAgentIDs.has(sourceAgentID)) {
      throw new Error(`OpenCorvus mapping is missing an Agent runtime mapping for Multica agent ${sourceAgentID}.`)
    }
  }
  for (const mappedAgentID of mappedAgentIDs) {
    if (!sourceAgentIDs.has(mappedAgentID)) {
      throw new Error(`OpenCorvus mapping references unknown Multica agent ${mappedAgentID}.`)
    }
  }

  for (const replacement of mapping.mcp_replacements) {
    if (!sourceAgentIDs.has(replacement.source_agent_id)) {
      throw new Error(
        `OpenCorvus mapping mcp_replacements references unknown Multica agent ${replacement.source_agent_id}.`,
      )
    }
  }

  const replacementKeys = new Set(
    mapping.mcp_replacements.map((replacement) =>
      mcpReplacementKey(replacement.source_agent_id, replacement.source_server_name),
    ),
  )
  for (const omission of mapping.mcp_omissions) {
    if (!sourceAgentIDs.has(omission.source_agent_id)) {
      throw new Error(`OpenCorvus mapping mcp_omissions references unknown Multica agent ${omission.source_agent_id}.`)
    }
    const key = mcpReplacementKey(omission.source_agent_id, omission.source_server_name)
    if (replacementKeys.has(key)) {
      throw new Error(
        `OpenCorvus mapping cannot both replace and omit Multica MCP server ${omission.source_agent_id}/${JSON.stringify(omission.source_server_name)}.`,
      )
    }
  }

  for (const [workflowID, workflow] of Object.entries(mapping.virtual_workflows)) {
    const nodeIDs = new Set(Object.keys(workflow.nodes))
    for (const [nodeID, node] of Object.entries(workflow.nodes)) {
      const context = `OpenCorvus mapping virtual_workflows.${workflowID}.nodes.${nodeID}`
      if (!sourceAgentIDs.has(node.source_agent_id)) {
        throw new Error(`${context} references unknown Multica agent ${node.source_agent_id}.`)
      }
      for (const dependencyID of node.depends_on) {
        if (workflow.strategy === "dag" && dependencyID === nodeID)
          throw new Error(`${context}.depends_on cannot reference itself.`)
        if (!nodeIDs.has(dependencyID)) {
          throw new Error(`${context}.depends_on references unknown node ${dependencyID}.`)
        }
      }
    }
    const visiting = new Set<string>()
    const visited = new Set<string>()
    const visit = (nodeID: string): void => {
      if (visiting.has(nodeID)) {
        if (workflow.strategy === "dag")
          throw new Error(`OpenCorvus mapping virtual_workflows.${workflowID} contains a cycle.`)
        return
      }
      if (visited.has(nodeID)) return
      visiting.add(nodeID)
      for (const dependencyID of workflow.nodes[nodeID]!.depends_on) visit(dependencyID)
      visiting.delete(nodeID)
      visited.add(nodeID)
    }
    for (const nodeID of nodeIDs) visit(nodeID)
  }
}
