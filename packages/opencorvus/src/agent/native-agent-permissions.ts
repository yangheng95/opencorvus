import type { Config } from "@/config/config"
import { WEBPAGE_EVIDENCE_DEFAULT_HOST_TOOL_IDS } from "@/tool/non-base-tool-ids"
import { CapabilityRules } from "@/capability/rules"

export function nativeAgentPermissionProfiles(config: Config.Info) {
  const defaults = CapabilityRules.fromConfig("allow")
  const webpageEvidenceDenied = CapabilityRules.fromConfig(
    Object.fromEntries(WEBPAGE_EVIDENCE_DEFAULT_HOST_TOOL_IDS.map((id) => [id, "deny"])),
  )
  return {
    nonDesign(...rulesets: CapabilityRules.Ruleset[]) {
      return CapabilityRules.merge(defaults, ...rulesets, webpageEvidenceDenied)
    },
  }
}
