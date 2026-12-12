import { Icon, type IconName } from "./ui/Icon"
import { normalizeAgentRole, type AgentRole } from "../utils/message"

const UNIFIED_AGENT_ICON: IconName = "config-agent-models"

export const AVATAR_ICON_BY_ROLE: Record<AgentRole, IconName> = {
  user: "avatar-user",
  assistant: UNIFIED_AGENT_ICON,
  system: "avatar-system",
  orchestrator: UNIFIED_AGENT_ICON,
  mission: UNIFIED_AGENT_ICON,
  "intent-analysis": UNIFIED_AGENT_ICON,
  spec: UNIFIED_AGENT_ICON,
  requirements: UNIFIED_AGENT_ICON,
  "frontend-design": UNIFIED_AGENT_ICON,
  "frontend-research": UNIFIED_AGENT_ICON,
  "visual-qa": UNIFIED_AGENT_ICON,
  architect: UNIFIED_AGENT_ICON,
  "goal-workload-analyst": UNIFIED_AGENT_ICON,
  planner: UNIFIED_AGENT_ICON,
  executor: UNIFIED_AGENT_ICON,
  build: UNIFIED_AGENT_ICON,
  explore: UNIFIED_AGENT_ICON,
  "deep-research": UNIFIED_AGENT_ICON,
  integrity: UNIFIED_AGENT_ICON,
  "fact-check": UNIFIED_AGENT_ICON,
}

export function avatarRole(role: string): AgentRole {
  return normalizeAgentRole(role)
}

export function avatarIconName(role: string): IconName {
  return AVATAR_ICON_BY_ROLE[avatarRole(role)]
}

export function Avatar(props: { role: string; status?: string; class?: string }) {
  const normalizedRole = () => avatarRole(props.role)
  const classes = () => ["chat-avatar", props.class].filter(Boolean).join(" ")

  return (
    <span class={classes()} data-role={normalizedRole()} data-status={props.status || undefined} aria-hidden="true">
      <Icon class="chat-avatar__icon" name={avatarIconName(props.role)} size="large" />
    </span>
  )
}
