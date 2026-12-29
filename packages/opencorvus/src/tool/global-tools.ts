import type { Config } from "@/config/config"
import type { Tool } from "./tool"
import { Flag } from "@/flag/flag"
import { Plugin } from "@/plugin"
import { BROWSER_USE_TOOL_ID_SET } from "@/browser-use/protocol"
import { COMPUTER_USE_TOOL_ID_SET } from "@/computer-use/protocol"
import { VISION_TOOLKIT_TOOL_ID_SET } from "@/vision-toolkit/protocol"
import { requireControlPlaneToolLoaders } from "./control-plane-tool-provider"
import { isSkillFamilyToolID } from "./skill"

export type BuiltInToolProviderState = "available" | "deferred" | "unavailable"

export function builtInToolProviderState(
  toolID: string,
  config?: Pick<Config.Info, "browser" | "computer">,
): BuiltInToolProviderState {
  if (isSkillFamilyToolID(toolID)) return "deferred"
  if (BROWSER_USE_TOOL_ID_SET.has(toolID)) {
    return config?.browser?.enabled !== false && Plugin.activeRuntimeProfile().features.browserUse ? "available" : "unavailable"
  }
  if (COMPUTER_USE_TOOL_ID_SET.has(toolID)) {
    return config?.computer?.enabled !== false && Plugin.activeRuntimeProfile().features.computerUse ? "available" : "unavailable"
  }
  if (VISION_TOOLKIT_TOOL_ID_SET.has(toolID)) {
    return Plugin.activeRuntimeProfile().features.coreTools ? "available" : "unavailable"
  }
  if (toolID === "question") {
    if (Flag.OPENCORVUS_CLIENT === "acp") return "unavailable"
    return ["app", "cli", "desktop"].includes(Flag.OPENCORVUS_CLIENT) || Flag.OPENCORVUS_ENABLE_QUESTION_TOOL
      ? "available"
      : "unavailable"
  }
  return "available"
}

let builtInGlobalToolLoad: Promise<readonly Tool.Info[]> | undefined

async function loadBuiltInGlobalTools(RunScriptTool: Tool.Info): Promise<readonly Tool.Info[]> {
  const controlPlaneToolLoaders = requireControlPlaneToolLoaders()
  const ContinuousGoalTools = await controlPlaneToolLoaders.continuousGoal()
  const [
    DelegateAgentTool,
    { QuestionTool },
    BashTool,
    ProcessTool,
    { CodeIntelTool },
    BrowserPreviewTool,
    { BrowserPreviewCaptureTool },
    { BrowserPreviewCaptureInteractionStateTool },
    { ReadTool },
    { GlobTool },
    { SearchCodeTool },
    { ListTool },
    { EditTool },
    { WriteTool },
    { WebFetchTool },
    { TodoTool },
    { WebSearchTool },
    { ExternalCodeSearchTool },
    { MissionSkillTool, SkillTool },
    { ApplyPatchTool },
    MemoryTool,
    { MissionStateTool },
    SchedulerMessageTool,
    { AnalyticsTool },
    { PublishInteractiveArtifactTool },
    { WorkArtifactInspectTool, WorkArtifactAuthorTool, WorkArtifactValidateTool, WorkArtifactDeliverTool },
    { ArtifactSearchTool, ArtifactReadTool, ArtifactSelectTool, ArtifactSnapshotTool, ArtifactPublishTool },
    { ReadAgentMessageTool },
    { ExpertSquadAuthorTool },
    { CapabilitySearchTool },
    { SkillMarketTool },
    PanelLeafTools,
  ] = await Promise.all([
    controlPlaneToolLoaders.delegateAgent(),
    import("./question"),
    controlPlaneToolLoaders.bash(),
    controlPlaneToolLoaders.process(),
    import("./code-intel"),
    controlPlaneToolLoaders.browserPreview(),
    import("./browser-preview-capture"),
    import("./browser-preview-capture-interaction-state"),
    import("./read"),
    import("./glob"),
    import("./grep"),
    import("./ls"),
    import("./edit"),
    import("./write"),
    import("./webfetch"),
    import("./todo"),
    import("./websearch"),
    import("./codesearch"),
    import("./skill"),
    import("./apply_patch"),
    controlPlaneToolLoaders.memory(),
    import("./mission-state"),
    controlPlaneToolLoaders.schedulerMessage(),
    import("./analytics"),
    import("./publish-interactive-artifact"),
    import("./work-artifact"),
    import("./artifact-catalog"),
    import("./read-agent-message"),
    import("./expert-squad-author"),
    import("./capability-search"),
    import("./skill-market"),
    controlPlaneToolLoaders.panel(),
  ])
  const [ScheduleTool, WaitTool, RequestOrchestratorDecisionTool, SendMailboxMessageTool, TeamCollabTool] =
    await Promise.all([
      controlPlaneToolLoaders.schedule(),
      controlPlaneToolLoaders.wait(),
      controlPlaneToolLoaders.requestOrchestratorDecision(),
      controlPlaneToolLoaders.sendMailboxMessage(),
      controlPlaneToolLoaders.teamCollab(),
    ])

  return Object.freeze([
    ...ContinuousGoalTools,
    DelegateAgentTool,
    QuestionTool,
    BashTool,
    ProcessTool,
    CodeIntelTool,
    RunScriptTool,
    BrowserPreviewTool,
    BrowserPreviewCaptureTool,
    BrowserPreviewCaptureInteractionStateTool,
    ReadTool,
    GlobTool,
    SearchCodeTool,
    ListTool,
    EditTool,
    WriteTool,
    WebFetchTool,
    TodoTool,
    WebSearchTool,
    ExternalCodeSearchTool,
    SkillTool,
    MissionSkillTool,
    ApplyPatchTool,
    MemoryTool,
    ScheduleTool,
    ...PanelLeafTools,
    MissionStateTool,
    SchedulerMessageTool,
    WaitTool,
    RequestOrchestratorDecisionTool,
    SendMailboxMessageTool,
    TeamCollabTool,
    AnalyticsTool,
    ArtifactSearchTool,
    ArtifactReadTool,
    ArtifactSelectTool,
    ArtifactSnapshotTool,
    ArtifactPublishTool,
    ReadAgentMessageTool,
    ExpertSquadAuthorTool,
    CapabilitySearchTool,
    SkillMarketTool,
    PublishInteractiveArtifactTool,
    WorkArtifactInspectTool,
    WorkArtifactAuthorTool,
    WorkArtifactValidateTool,
    WorkArtifactDeliverTool,
  ])
}

export function builtInGlobalTools(script: Tool.Info): Promise<readonly Tool.Info[]> {
  if (builtInGlobalToolLoad) return builtInGlobalToolLoad
  const operation = loadBuiltInGlobalTools(script).catch(error => {
    if (builtInGlobalToolLoad === operation) builtInGlobalToolLoad = undefined
    throw error
  })
  builtInGlobalToolLoad = operation
  return operation
}
