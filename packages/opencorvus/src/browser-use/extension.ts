import type { ExtensionDescriptor } from "@/runtime/extension-host"
import { BROWSER_USE_TOOL_IDS } from "./protocol"
import { disposeBrowserRuntimeHost, getBrowserRuntimeHost } from "./runtime-host"
import { getBrowserUseService } from "./service"
import { BrowserUseTools } from "./tools"

export const BROWSER_USE_EXTENSION_ID = "builtin:browser-use" as const

export const BrowserUseExtension: ExtensionDescriptor = Object.freeze({
  id: BROWSER_USE_EXTENSION_ID,
  kind: "subsystem",
  requiredFeatures: ["browserUse"] as const,
  register(ctx) {
    ctx.registerService(
      BROWSER_USE_EXTENSION_ID,
      Object.freeze({
        host: getBrowserRuntimeHost(),
        service: getBrowserUseService(),
      }),
    )
    ctx.registerToolProvider(
      BROWSER_USE_EXTENSION_ID,
      Object.freeze({
        id: BROWSER_USE_EXTENSION_ID,
        listToolIDs: () => BROWSER_USE_TOOL_IDS,
        resolveTools: () => BrowserUseTools,
      }),
    )
    ctx.onDispose(async () => {
      await disposeBrowserRuntimeHost()
    })
  },
})
