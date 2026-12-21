import { configureControlPlaneToolLoaders, type ControlPlaneToolLoaders } from "./control-plane-tool-provider"

const defaultControlPlaneToolLoaders: ControlPlaneToolLoaders = {
  continuousGoal: async () => (await import("./continuous-goal")).ContinuousGoalTools,
  bash: async () => (await import("./bash")).BashTool,
  process: async () => (await import("./process")).ProcessTool,
  browserPreview: async () => (await import("./browser-preview")).BrowserPreviewTool,
  schedulerMessage: async () => (await import("./scheduler-message")).SchedulerMessageTool,
  memory: async () => (await import("./memory")).MemoryTool,
  panel: async () => (await import("./panel")).PanelLeafTools,
  delegateAgent: async () => (await import("./delegate-agent")).DelegateAgentTool,
  schedule: async () => (await import("./schedule")).ScheduleTool,
  wait: async () => (await import("./wait")).WaitTool,
  requestOrchestratorDecision: async () =>
    (await import("./request-orchestrator-decision")).RequestOrchestratorDecisionTool,
  sendMailboxMessage: async () => (await import("./send-mailbox-message")).SendMailboxMessageTool,
  teamCollab: async () => (await import("./team-collab")).TeamCollabTool,
  recoverPanelCreation: async (input) => (await import("./panel")).recoverPanelCreationToolPart(input),
}

export function installDefaultControlPlaneToolLoaders(): void {
  configureControlPlaneToolLoaders(defaultControlPlaneToolLoaders)
}
