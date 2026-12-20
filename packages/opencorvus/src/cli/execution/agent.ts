import { AgentRoleContract } from "../../agent/role-contract"
import { t } from "../interactive/i18n"

export function isRunAgent(id: string) {
  const role = AgentRoleContract.tryGet(id)
  return role?.controlSurface === "primary" && role.sessionKind === null && role.id !== "control"
}

export async function resolveRunAgent(agent?: string) {
  if (!agent) return undefined
  if (!isRunAgent(agent)) throw new Error(t("invalidAgent", { id: agent }))
  return agent
}
