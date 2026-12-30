import { type McpProjectStatusResponse, type SkillInstalledResponse } from "@opencorvus-ai/sdk"
import { type ApiAuthority } from "../../../services/api"
import { type SkillInventoryScope } from "../../../store/app"
import { type SkillLoadIssue } from "../../../services/extensions"
import { type ConversationExperience } from "../../../services/conversation-capability"
import { type SelectFieldOption } from "../../ui/SelectField"

export type SkillItem = SkillInstalledResponse[number]
export type ProjectMcpConnection = McpProjectStatusResponse[string]
export type ExtensionPanelMode = "skill" | "mcp"
export interface ResourceNotice {
  key: string
  vars?: () => Record<string, string>
  tone: "success" | "error" | "warning"
  details?: string | (() => string | undefined)
  origin: "panel" | "skill-install" | "skill-drop" | "mcp-add"
  refreshIssues?: string[]
  directory?: string
}

export interface McpReadScope {
  directory: string
  authority: ApiAuthority
}

export type McpStatusRead = McpReadScope & ({ status: "ready" } | { status: "failed"; error: unknown })

interface SkillReadStatus {
  pending: boolean
  failure?: { error: unknown }
}

export type SkillLibraryRead = SkillInventoryScope & {
  inventory: SkillReadStatus
  matrix: SkillReadStatus
  discovery: SkillReadStatus & { issues?: SkillLoadIssue[] }
}

export const MCP_STATUS_REFRESH_INTERVAL_MS = 1_000
export interface FormSelectOption extends SelectFieldOption {}
export type DirectoryProp = string | (() => string | undefined)
export type ResourceProps = {
  active?: boolean
  directory?: DirectoryProp
  onResourcesChanged?: () => void
  onOpenMcpAssignment?: (experience: ConversationExperience) => void
}
