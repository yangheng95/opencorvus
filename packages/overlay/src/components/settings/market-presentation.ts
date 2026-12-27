import type { ExpertSquadInstallationScope } from "../../services/expert-squad"

export type MarketInstallBadgeKey =
  | "expert_squad.market_installed_global"
  | "expert_squad.market_installed_project"
  | "expert_squad.market_installed_both"

export type MarketInstallActionKey =
  | "expert_squad.installing"
  | "expert_squad.market_installed"
  | "expert_squad.market_install"
  | "expert_squad.market_install_global"
  | "expert_squad.market_install_project"

export function marketInstalledBadgeKey(
  scopes: readonly ExpertSquadInstallationScope[],
): MarketInstallBadgeKey | null {
  const hasGlobal = scopes.includes("global")
  const hasProject = scopes.includes("project")
  if (hasGlobal && hasProject) return "expert_squad.market_installed_both"
  if (hasGlobal) return "expert_squad.market_installed_global"
  if (hasProject) return "expert_squad.market_installed_project"
  return null
}

export function marketInstallActionKey(input: {
  scopes: readonly ExpertSquadInstallationScope[]
  targetScope: ExpertSquadInstallationScope
  busy: boolean
}): MarketInstallActionKey {
  if (input.busy) return "expert_squad.installing"
  if (input.scopes.includes(input.targetScope)) return "expert_squad.market_installed"
  if (input.scopes.length > 0) {
    return input.targetScope === "global"
      ? "expert_squad.market_install_global"
      : "expert_squad.market_install_project"
  }
  return "expert_squad.market_install"
}
