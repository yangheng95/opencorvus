import type { Tool } from "./tool"
import type { Message } from "@/session/message"

type RecoveredControlPlaneToolResult = {
  title: string
  output: string
  metadata: Record<string, unknown>
}

type ControlPlaneToolRecovery = (input: {
  sessionID: string
  messageID: string
  agent: string
  part: Message.ToolPart
}) => Promise<RecoveredControlPlaneToolResult | undefined>

export interface ControlPlaneToolLoaders {
  continuousGoal: () => Promise<typeof import("./continuous-goal").ContinuousGoalTools>
  bash: () => Promise<typeof import("./bash").BashTool>
  process: () => Promise<typeof import("./process").ProcessTool>
  browserPreview: () => Promise<typeof import("./browser-preview").BrowserPreviewTool>
  schedulerMessage: () => Promise<typeof import("./scheduler-message").SchedulerMessageTool>
  memory: () => Promise<typeof import("./memory").MemoryTool>
  panel: () => Promise<typeof import("./panel").PanelLeafTools>
  delegateAgent: () => Promise<typeof import("./delegate-agent").DelegateAgentTool>
  schedule: () => Promise<Tool.Info>
  wait: () => Promise<Tool.Info>
  requestOrchestratorDecision: () => Promise<Tool.Info>
  sendMailboxMessage: () => Promise<Tool.Info>
  teamCollab: () => Promise<Tool.Info>
  recoverPanelCreation: ControlPlaneToolRecovery
}

let installedLoaders: ControlPlaneToolLoaders | undefined

export function configureControlPlaneToolLoaders(loaders: ControlPlaneToolLoaders): void {
  if (installedLoaders && installedLoaders !== loaders) {
    throw new Error("Control-plane tool loaders are already configured")
  }
  installedLoaders = loaders
}

export function requireControlPlaneToolLoaders(): ControlPlaneToolLoaders {
  if (!installedLoaders) throw new Error("Control-plane tool loaders are not configured")
  return installedLoaders
}
