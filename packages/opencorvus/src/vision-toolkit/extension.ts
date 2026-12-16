import type { ExtensionDescriptor } from "@/runtime/extension-host"
import { VISION_TOOLKIT_TOOL_IDS } from "./protocol"
import { getVisionToolkitService } from "./service"
import { VisionToolkitTools } from "./tools"

export const VISION_TOOLKIT_EXTENSION_ID = "builtin:vision-toolkit" as const

export const VisionToolkitExtension: ExtensionDescriptor = Object.freeze({
  id: VISION_TOOLKIT_EXTENSION_ID,
  kind: "tool-group",
  requiredFeatures: ["coreTools"] as const,
  register(ctx) {
    const service = getVisionToolkitService()
    ctx.registerService(VISION_TOOLKIT_EXTENSION_ID, Object.freeze({ service }))
    ctx.registerToolProvider(
      VISION_TOOLKIT_EXTENSION_ID,
      Object.freeze({
        id: VISION_TOOLKIT_EXTENSION_ID,
        listToolIDs: () => VISION_TOOLKIT_TOOL_IDS,
        resolveTools: () => VisionToolkitTools,
      }),
    )
    ctx.onDispose(getVisionToolkitService.reset)
  },
})
