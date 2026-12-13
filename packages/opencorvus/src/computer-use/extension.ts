import type { ExtensionDescriptor } from "@/runtime/extension-host"
import { COMPUTER_USE_TOOL_IDS } from "./protocol"
import { disposeComputerUseService, getComputerUseService } from "./service"
import { ComputerUseTools } from "./tools"

export const COMPUTER_USE_EXTENSION_ID = "builtin:computer-use" as const

export const ComputerUseExtension: ExtensionDescriptor = Object.freeze({
  id: COMPUTER_USE_EXTENSION_ID,
  kind: "subsystem",
  requiredFeatures: ["computerUse"] as const,
  register(ctx) {
    ctx.registerService(
      COMPUTER_USE_EXTENSION_ID,
      Object.freeze({
        service: getComputerUseService(),
      }),
    )
    ctx.registerToolProvider(
      COMPUTER_USE_EXTENSION_ID,
      Object.freeze({
        id: COMPUTER_USE_EXTENSION_ID,
        listToolIDs: () => COMPUTER_USE_TOOL_IDS,
        resolveTools: () => ComputerUseTools,
      }),
    )
    ctx.onDispose(async () => {
      await disposeComputerUseService()
    })
  },
})
