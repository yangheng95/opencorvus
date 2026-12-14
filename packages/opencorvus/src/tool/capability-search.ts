import { CAPABILITY_SEARCH_MAX_ITEMS, CapabilitySearchInput } from "@/capability/descriptor"
import { CAPABILITY_REVEAL_OWNER_EXTRA_KEY, type CapabilityRevealOwner } from "@/capability/reveal-owner"
import { Tool } from "./tool"

export const CAPABILITY_SEARCH_TOOL_ID = "capability_search" as const
const CAPABILITY_SEARCH_DESCRIPTION =
  `Search deferred tools, MCP servers, skills or Expert Squads. Group up to ${CAPABILITY_SEARCH_MAX_ITEMS} exact names needed together in one \`queries\` array to activate them. Keywords browse candidates. \`exact_refs\` selects leaves and, without keywords, returns their details. Set \`auto_reveal=true\` for fuzzy activation or false to browse.`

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
