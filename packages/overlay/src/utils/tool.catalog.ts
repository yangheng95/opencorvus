import type { IconName } from "../components/ui/Icon"
import { t } from "./i18n"
import { toolNameKey } from "./tool.values"

// Display names and icons share one exact-ID registry. Protocol names remain
// available in disclosures and continue to drive argument/result parsing.
const TOOL_PRESENTATIONS: { names: string[]; icon: IconName; label: string }[] = [
  { names: ["browser_session", "browser_observe", "browser_act", "browser_eval"], icon: "web-search", label: "browser.live.browser" },
  { names: ["computer_session", "computer_discover", "computer_observe", "computer_act"], icon: "inspect", label: "tool.native.desktop" },
  { names: ["read", "read_file"], icon: "file-document", label: "tool.action.read" },
  { names: ["edit", "edit_file", "apply_patch"], icon: "edit", label: "tool.action.edit" },
  { names: ["write", "write_file"], icon: "file-document", label: "tool.action.write" },
  { names: ["work_artifact_author"], icon: "file-document", label: "tool.action.work_artifact_author" },
  { names: ["work_artifact_inspect"], icon: "file-document", label: "tool.action.work_artifact_inspect" },
  { names: ["work_artifact_validate"], icon: "file-document", label: "tool.action.work_artifact_validate" },
  { names: ["work_artifact_deliver"], icon: "file-document", label: "tool.action.work_artifact_deliver" },
  { names: ["bash", "shell_command", "run_command"], icon: "terminal", label: "tool.action.command" },
  { names: ["run_script"], icon: "terminal", label: "tool.action.run_script" },
  { names: ["process"], icon: "terminal", label: "tool.action.process" },
  { names: ["grep", "search_code"], icon: "search", label: "tool.action.search_code" },
  { names: ["glob", "find_files"], icon: "folder-open", label: "tool.action.find_files" },
  { names: ["list"], icon: "folder-open", label: "tool.action.list" },
  { names: ["webfetch"], icon: "file-document", label: "tool.action.webfetch" },
  { names: ["websearch"], icon: "search", label: "tool.action.websearch" },
  { names: ["external_code_search"], icon: "search", label: "tool.action.external_code_search" },
  { names: ["agent", "spawn_agent", "delegate_agent", "dispatch_agent"], icon: "avatar-assistant", label: "tool.action.delegate" },
  { names: ["dispatch_agents"], icon: "avatar-assistant", label: "tool.action.delegate_many" },
  { names: ["read_agent_message"], icon: "avatar-assistant", label: "tool.action.read_agent_message" },
  { names: ["read_task_message"], icon: "file-document", label: "tool.action.read_task_message" },
  { names: ["read_context"], icon: "file-document", label: "tool.action.read_context" },
  { names: ["cancel_subagent"], icon: "avatar-assistant", label: "tool.action.cancel_agent" },
  { names: ["respond_agent_coordination"], icon: "avatar-assistant", label: "tool.action.respond_coordination" },
  { names: ["request_orchestrator_decision"], icon: "avatar-assistant", label: "tool.action.request_decision" },
  { names: ["send_mailbox_message"], icon: "avatar-assistant", label: "tool.action.send_notification" },
  { names: ["team_collab"], icon: "avatar-assistant", label: "tool.action.team_collab" },
  { names: ["scheduler_message"], icon: "avatar-assistant", label: "tool.action.scheduler_message" },
  { names: ["manage_task"], icon: "tasks", label: "tool.action.manage_task" },
  { names: ["mission_state"], icon: "tasks", label: "tool.action.mission_state" },
  { names: ["artifact_search"], icon: "search", label: "tool.action.artifact_search" },
  { names: ["artifact_read"], icon: "file-document", label: "tool.action.artifact_read" },
  { names: ["artifact_select"], icon: "file-document", label: "tool.action.artifact_select" },
  { names: ["artifact_snapshot"], icon: "folder-open", label: "tool.action.artifact_snapshot" },
  { names: ["artifact_publish"], icon: "file-document", label: "tool.action.artifact_publish" },
  { names: ["publish_interactive_artifact"], icon: "file-document", label: "tool.action.interactive_artifact" },
  { names: ["panel_query_task"], icon: "tasks", label: "tool.action.query_task" },
  { names: ["panel_query_task_artifacts"], icon: "search", label: "tool.action.query_task_artifacts" },
  { names: ["panel_read_task_artifact"], icon: "file-document", label: "tool.action.read_task_artifact" },
  { names: ["panel_read_task_message"], icon: "file-document", label: "tool.action.read_task_evidence" },
  { names: ["panel_read_task_dispatch_evidence"], icon: "file-document", label: "tool.action.read_dispatch_evidence" },
  { names: ["panel_create_task"], icon: "tasks", label: "tool.action.create_task" },
  { names: ["panel_resume_task"], icon: "tasks", label: "tool.action.resume_task" },
  { names: ["panel_expert_squad_inspect"], icon: "avatar-assistant", label: "tool.action.inspect_squad" },
  { names: ["panel_complete_mission"], icon: "tasks", label: "tool.action.complete_mission" },
  { names: ["panel_block_mission"], icon: "tasks", label: "tool.action.block_mission" },
  { names: ["capability_search"], icon: "search", label: "tool.action.capability_search" },
  { names: ["todo", "todo_update", "update_plan"], icon: "tasks", label: "tool.action.todo" },
  { names: ["question"], icon: "config-tool", label: "tool.action.question" },
  { names: ["skill", "mission_skill"], icon: "config-tool", label: "tool.action.skill" },
  { names: ["memory"], icon: "file-document", label: "tool.action.memory" },
  { names: ["schedule"], icon: "tasks", label: "tool.action.schedule" },
  { names: ["planner"], icon: "tasks", label: "tool.action.planner" },
  { names: ["wait"], icon: "config-tool", label: "tool.action.wait" },
  { names: ["create_continuous_goal"], icon: "tasks", label: "tool.action.goal_create" },
  { names: ["get_continuous_goal"], icon: "tasks", label: "tool.action.goal_get" },
  { names: ["update_continuous_goal"], icon: "tasks", label: "tool.action.goal_update" },
]
const toolPresentations = new Map(
  TOOL_PRESENTATIONS.flatMap((entry) => entry.names.map((name) => [toolNameKey(name), entry] as const)),
)

export const MANAGE_TASK_ACTION_LABELS = new Map([
  ["add_goal", "tool.manage_task.add_goal"],
  ["modify_goal", "tool.manage_task.modify_goal"],
  ["delete_goal", "tool.manage_task.delete_goal"],
])

export const MEMORY_ACTION_LABELS = new Map([
  ["session_read", "tool.memory.session_read"],
  ["project_read", "tool.memory.project_read"],
  ["project_organize", "tool.memory.project_organize"],
  ["search", "tool.memory.search"],
  ["history_search", "tool.memory.history_search"],
  ["history_context", "tool.memory.history_context"],
  ["get", "tool.memory.get"],
  ["write", "tool.memory.write"],
  ["list", "tool.memory.list"],
  ["delete", "tool.memory.delete"],
])

const TEAM_COLLAB_ACTION_LABELS = new Map([
  ["roster", "tool.team_collab.roster"],
  ["send_message", "tool.team_collab.send_message"],
  ["read_messages", "tool.team_collab.read_messages"],
  ["create_item", "tool.team_collab.create_item"],
  ["claim_item", "tool.team_collab.claim_item"],
  ["update_item", "tool.team_collab.update_item"],
])

export function displayToolIconName(name: string): IconName {
  return toolPresentations.get(toolNameKey(name))?.icon ?? "config-tool"
}

export function displayToolLabel(name: string, action?: unknown): string {
  const key = toolNameKey(name)
  if (key === "delegateagent") {
    if (action === "wait") return t("tool.action.delegate_wait")
    if (action === "list") return t("tool.action.delegate_list")
    if (action === "resume") return t("tool.action.delegate_resume")
    if (action === "cancel") return t("tool.action.cancel_agent")
  }
  if (key === "teamcollab" && typeof action === "string") {
    const labelKey = TEAM_COLLAB_ACTION_LABELS.get(action)
    if (labelKey) return t(labelKey)
  }
  const presentation = toolPresentations.get(key)
  return presentation ? t(presentation.label) : name
}
