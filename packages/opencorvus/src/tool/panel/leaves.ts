import { PANEL_ACTIONS, panelLeafToolID } from "@/panel/action-ids"
import { Tool } from "../tool"
import { panelLeafActionSchemaForAgent, panelLeafCapability } from "@/panel/capability"
import { PanelTool } from "./dispatch"

/** Model-facing Panel leaves. The umbrella remains only for the non-model UI route. */
export const PanelLeafTools = Object.freeze(
  PANEL_ACTIONS.map(({ action }) =>
    Tool.define(panelLeafToolID(action), async (initCtx) => {
      const capability = panelLeafCapability(action)
      const umbrella = await PanelTool.init(initCtx)
      return {
        description: capability.description,
        parameters: panelLeafActionSchemaForAgent(action, initCtx?.agentID),
        executionMode:
          initCtx?.agentID === "mission" && capability.kind === "mutation"
            ? ("turn_control_exclusive" as const)
            : ("ordinary" as const),
        async execute(params: Record<string, unknown>, ctx: Tool.Context) {
          return umbrella.execute({ action, ...params } as never, ctx)
        },
      }
    }),
  ),
)
