import { BrowserPreviewToolID } from "@/tool/browser-preview-tool-ids"
import { WORKER_COMMUNICATION_TOOL_IDS } from "@/tool/tool-id-catalog"

const INTEGRITY_PREVIEW_TOOL_IDS = [BrowserPreviewToolID] as const
export const INTEGRITY_DECLARED_TOOL_IDS = [
  ...INTEGRITY_PREVIEW_TOOL_IDS,
  "skill",
  ...WORKER_COMMUNICATION_TOOL_IDS,
] as const
