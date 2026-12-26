import type { Tool } from "@/tool/tool"
import "./tool-ids"

export async function loadIntegrityPreviewToolInfos(): Promise<readonly Tool.Info[]> {
  const { BrowserPreviewTool } = await import("@/tool/browser-preview")
  return [BrowserPreviewTool] as const
}
