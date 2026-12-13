import type { ExtensionDescriptor } from "@/runtime/extension-host"
import { COMPUTER_USE_TOOL_IDS } from "./protocol"
import { getComputerUseService } from "./service"
import { ComputerUseTools } from "./tools"

export const COMPUTER_USE_EXTENSION_ID = "builtin:computer-use" as const

export const ComputerUseExtension: ExtensionDescriptor = Object.freeze({
  id: COMPUTER_USE_EXTENSION_ID,
  kind: "subsystem",
  requiredFeatures: ["computerUse"] as const,
  register(ctx) {
    const service = getComputerUseService()
    ctx.registerService(COMPUTER_USE_EXTENSION_ID, Object.freeze({ service }))
    ctx.registerToolProvider(
      COMPUTER_USE_EXTENSION_ID,
      Object.freeze({
        id: COMPUTER_USE_EXTENSION_ID,
        listToolIDs: () => COMPUTER_USE_TOOL_IDS,
        conversationSessions: (conversationID: string) => ({
          metadataKey: "computer",
          ids: service.listStatuses()
            .filter((session) => session.ownerSessionID === conversationID)
            .map((session) => session.sessionId),
        }),
        resolveTools: () => ComputerUseTools,
      }),
    )
    ctx.onDispose(getComputerUseService.reset)
  },
})
