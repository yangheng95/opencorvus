import { t } from "../interactive/i18n"

export async function resolveRunAgent(agent?: string) {
  if (!agent) return undefined
  const { PrimaryAssistantRegistry } = await import("../../agent/primary-assistant-registry")
  if (!PrimaryAssistantRegistry.isID(agent)) throw new Error(t("invalidAgent", { id: agent }))
  return agent
}
