import type { ExtensionDescriptor } from "@/runtime/extension-host"
import { BROWSER_USE_TOOL_IDS } from "./protocol"
import { getBrowserUseService } from "./service"
import { BrowserUseTools } from "./tools"

export const BROWSER_USE_EXTENSION_ID = "builtin:browser-use" as const

export const BrowserUseExtension: ExtensionDescriptor = Object.freeze({
  id: BROWSER_USE_EXTENSION_ID,
  kind: "subsystem",
  requiredFeatures: ["browserUse"] as const,
  register(ctx) {
    const service = getBrowserUseService()
    ctx.registerService(BROWSER_USE_EXTENSION_ID, Object.freeze({ host: service.host, service }))
    ctx.registerToolProvider(
      BROWSER_USE_EXTENSION_ID,
      Object.freeze({
        id: BROWSER_USE_EXTENSION_ID,
        listToolIDs: () => BROWSER_USE_TOOL_IDS,
        conversationSessions: (conversationID: string) => ({
          metadataKey: "browser",
          ids: service.listSessionsForConversation(conversationID).map((session) => session.sessionId),
        }),
        resolveTools: () => BrowserUseTools,
      }),
    )
    ctx.onDispose(getBrowserUseService.reset)
  },
})
