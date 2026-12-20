import { type ConversationExperience } from "../../services/conversation-capability"
import { createResourceScope } from "./skill-market/scope"
import { createSkillController } from "./skill-market/skill-controller"
import { createMcpController } from "./skill-market/mcp-controller"
import { PanelFeedback } from "./skill-market/PanelFeedback"
import { SkillSearch } from "./skill-market/SkillSearch"
import { InstalledSkills } from "./skill-market/InstalledSkills"
import { McpServers } from "./skill-market/McpServers"
import { type DirectoryProp } from "./skill-market/model"

export function SkillResourceManagementPanel(
  props: { active?: boolean; directory?: DirectoryProp; onResourcesChanged?: () => void } = {},
) {
  const scope = createResourceScope(props, "skill")
  const model = createSkillController(scope)
  return (
    <>
      <PanelFeedback model={scope} />
      <SkillSearch model={model} />
      <InstalledSkills model={model} />
    </>
  )
}

export function McpResourceManagementPanel(
  props: {
    active?: boolean
    directory?: DirectoryProp
    onResourcesChanged?: () => void
    onOpenMcpAssignment: (experience: ConversationExperience) => void
  },
) {
  const scope = createResourceScope(props, "mcp")
  const model = createMcpController(scope)
  return (
    <>
      <PanelFeedback model={scope} />
      <McpServers model={model} />
    </>
  )
}
