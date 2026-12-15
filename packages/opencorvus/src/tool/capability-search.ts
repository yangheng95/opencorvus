import { CAPABILITY_SEARCH_MAX_ITEMS, CapabilitySearchInput } from "@/capability/descriptor"
import { CAPABILITY_REVEAL_OWNER_EXTRA_KEY, type CapabilityRevealOwner } from "@/capability/reveal-owner"
import { Tool } from "./tool"

export const CAPABILITY_SEARCH_TOOL_ID = "capability_search" as const
const CAPABILITY_SEARCH_DESCRIPTION =
  `Search deferred tools, MCP servers, skills or Expert Squads. Group up to ${CAPABILITY_SEARCH_MAX_ITEMS} exact names in queries to activate them. Keywords browse by default. Pass selected results[].ref values in exact_refs to activate those leaves. With exact_refs alone, results show their details.`

export const CapabilitySearchTool = Tool.define(CAPABILITY_SEARCH_TOOL_ID, async () => {
  return {
    description: CAPABILITY_SEARCH_DESCRIPTION,
    executionMode: "after_siblings",
    selfCommittedCompletion: true,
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
