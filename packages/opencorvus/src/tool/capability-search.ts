import { CapabilitySearchInput } from "@/capability/descriptor"
import { CAPABILITY_REVEAL_OWNER_EXTRA_KEY, type CapabilityRevealOwner } from "@/capability/reveal-owner"
import { Tool } from "./tool"

export const CAPABILITY_SEARCH_TOOL_ID = "capability_search" as const
const CAPABILITY_SEARCH_DESCRIPTION =
  "Search for and activate deferred built-in specialist tools, MCP integrations, skills, or Expert Squads not already in your routine toolset. Pass exact deferred tool names (from your available capabilities list) or keywords in queries to automatically activate up to five matched authorized tools in one step (pass auto_reveal=false or empty queries to browse metadata only)."

export const CapabilitySearchTool = Tool.define(CAPABILITY_SEARCH_TOOL_ID, async () => {
  return {
    description: CAPABILITY_SEARCH_DESCRIPTION,
    executionMode: "after_siblings",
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
