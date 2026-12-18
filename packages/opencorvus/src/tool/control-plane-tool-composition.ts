import { configureControlPlaneToolLoaders, type ControlPlaneToolLoaders } from "./control-plane-tool-provider"

const defaultControlPlaneToolLoaders: ControlPlaneToolLoaders = {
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
