import type { Session } from "@/session"
import type { SessionPrompt } from "@/session/prompt"
import { PANEL_LEAF_TOOL_IDS, RIGHT_SIDEBAR_PANEL_LEAF_TOOL_IDS } from "@/panel/action-ids"
import z from "zod"

export const RIGHT_SIDEBAR_CHAT_DEFAULT_TITLE = "Chat"
export const RIGHT_SIDEBAR_WORK_DEFAULT_TITLE = "Work"
export const ConversationExperience = z.enum(["chat", "work"])
export type ConversationExperience = z.output<typeof ConversationExperience>

export const RightSidebarConversationMetadata = z
  .object({
    experience: ConversationExperience,
    surface: z.literal("right-sidebar"),
    selectedTaskID: z.string().trim().min(1).nullable().optional(),
  })
  .strict()

export type RightSidebarConversationIdentityInput = {
  kind: Session.Info["kind"]
  /** Persisted JSON may be malformed; identity classification validates it before reading it. */
  metadata?: unknown
}

export function rightSidebarConversationMetadata(experience: ConversationExperience) {
  return {
    conversation: {
      experience,
      surface: "right-sidebar",
    },
  } as const
}

export function rightSidebarConversationExperience(
  session: RightSidebarConversationIdentityInput,
): ConversationExperience | undefined {
  if (session.kind !== "assistant") return undefined
  const metadata = session.metadata
  const conversation =
    metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>).conversation : undefined
  const parsed = RightSidebarConversationMetadata.safeParse(conversation)
  return parsed.success ? parsed.data.experience : undefined
}

export function isRightSidebarConversationSession(session: RightSidebarConversationIdentityInput): boolean {
  return rightSidebarConversationExperience(session) !== undefined
}

export function rightSidebarConversationAgentID(
  session: RightSidebarConversationIdentityInput,
): ConversationExperience | undefined {
  return rightSidebarConversationExperience(session)
}

export function rightSidebarConversationSelectedTaskID(
  session: RightSidebarConversationIdentityInput,
): string | undefined {
  if (!isRightSidebarConversationSession(session)) return undefined
  const metadata = session.metadata as Record<string, unknown>
  const parsed = RightSidebarConversationMetadata.parse(metadata.conversation)
  return parsed.selectedTaskID ?? undefined
}

export function rightSidebarConversationDefaultTitle(experience: ConversationExperience): string {
  return experience === "work" ? RIGHT_SIDEBAR_WORK_DEFAULT_TITLE : RIGHT_SIDEBAR_CHAT_DEFAULT_TITLE
}

/** Canonical runtime source shared by right-sidebar Chat and Work conversations. */
export const RIGHT_SIDEBAR_CONVERSATION_SOURCE = "right-sidebar-conversation"

const RIGHT_SIDEBAR_CONVERSATION_REQUIRED_TOOLS = [
  "delegate_agent",
  "question",
  "bash",
  "read",
  "glob",
  "search_code",
  "edit",
  "write",
  "apply_patch",
  "todo",
  "schedule",
] as const

export function conversationExecutionAgent(session: RightSidebarConversationIdentityInput, requested?: string) {
  return rightSidebarConversationAgentID(session) ?? requested
}

export function conversationExecutionPrompt<T extends Omit<SessionPrompt.PromptInput, "sessionID">>(
  session: RightSidebarConversationIdentityInput, prompt: T, taskID?: string,
): T {
  const experience = rightSidebarConversationAgentID(session)
  return experience ? applyRightSidebarConversationPromptOverlay(prompt, { experience, taskID }) : prompt
}

export function applyRightSidebarConversationPromptOverlay<T extends Omit<SessionPrompt.PromptInput, "sessionID">>(
  prompt: T,
  context: { experience: ConversationExperience; taskID?: string },
): T {
  const { tools, ...rest } = prompt
  const { taskID: _requestedTaskID, ...extra } = prompt.extra ?? {}
  const required = [...RIGHT_SIDEBAR_CONVERSATION_REQUIRED_TOOLS, ...RIGHT_SIDEBAR_PANEL_LEAF_TOOL_IDS[context.experience]]
  const switches = { ...tools }
  for (const leaf of PANEL_LEAF_TOOL_IDS) delete switches[leaf]
  for (const tool of required) switches[tool] = true
  return {
    ...rest,
    agent: context.experience,
    tools: switches,
    extra: {
      ...extra,
      surface: "right-sidebar",
      source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
      experience: context.experience,
      ...(context.taskID ? { taskID: context.taskID } : {}),
    },
  } as unknown as T
}
