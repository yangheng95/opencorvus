export function referenceWorkflowCounts(workflows: readonly { nodes: readonly unknown[] }[]) {
  return {
    workflowCount: workflows.length,
    nodeCount: workflows.reduce((total, workflow) => total + workflow.nodes.length, 0),
  }
}
