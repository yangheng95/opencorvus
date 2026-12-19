export async function resolveRunAgent(agent?: string) {
  if (!agent) return undefined
  const { PrimaryAssistantRegistry } = await import("../../agent/primary-assistant-registry")
  if (!PrimaryAssistantRegistry.isID(agent)) throw new Error(`agent "${agent}" is not a primary assistant`)
  return agent
}
