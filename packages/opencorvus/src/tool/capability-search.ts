import { CapabilitySearchInput } from "@/capability/descriptor"
import { CAPABILITY_REVEAL_OWNER_EXTRA_KEY, type CapabilityRevealOwner } from "@/capability/reveal-owner"
import { Tool } from "./tool"

export const CAPABILITY_SEARCH_TOOL_ID = "capability_search" as const
const CAPABILITY_SEARCH_DESCRIPTION =
  'Discover and activate specialist or extension capabilities not already callable. Use available routine tools directly. Non-empty queries automatically activate up to five matched visible authorized extension leaves in one call (pass auto_reveal=false to browse metadata only, or pass exact_refs directly). Deactivate unused extensions with deactivate_refs. Non-empty structural filters are ANDed; queries=[] or [""] browses without activating. For held Expert Squads use kinds=["expert_squad"] and omit next_owner_kinds or use ["create_task_with_expert_squad"].'

export const CapabilitySearchTool = Tool.define(CAPABILITY_SEARCH_TOOL_ID, async () => {
  return {
    description: CAPABILITY_SEARCH_DESCRIPTION,
    parameters: CapabilitySearchInput,
    async execute(params, ctx) {
      const owner = ctx.extra?.[CAPABILITY_REVEAL_OWNER_EXTRA_KEY] as CapabilityRevealOwner | undefined
      const toolPartID = typeof ctx.extra?.toolPartID === "string" ? ctx.extra.toolPartID : undefined
      if (!owner || !toolPartID) {
        throw new Error("capability_search requires its occurrence-bound reveal owner and ToolPart identity.")
      }
      return owner.execute(params, {
        callID: ctx.callID,
        messageID: ctx.messageID,
        sessionID: ctx.sessionID,
        toolPartID,
      })
    },
  }
})
