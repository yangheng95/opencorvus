import { describe, expect, test } from "bun:test"
import { renderCapabilityBoundGuidance } from "../../src/prompt/capability-guidance"
import {
  CHAT_INTERACTIVE_ARTIFACT_EXAMPLE_INPUTS,
  CHAT_INTERACTIVE_ARTIFACT_GUIDANCE,
  CHART_ARTIFACT_BAR_SPACING_GUIDANCE,
  CHART_ARTIFACT_THEME_GUIDANCE,
  CHART_ARTIFACT_TIME_GUIDANCE,
  CHART_ARTIFACT_VALUE_LABEL_GUIDANCE,
  DASHBOARD_ARTIFACT_REVIEW_GUIDANCE,
  INTERACTIVE_ARTIFACT_NUMERIC_GUIDANCE,
  INTERACTIVE_ARTIFACT_MARKDOWN_RESOURCE_GUIDANCE,
  MODEL3D_ARTIFACT_VIEWING_GUIDANCE,
  PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION,
  TABLE_ARTIFACT_DOWNLOAD_GUIDANCE,
  WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
} from "../../src/prompt/fragments/interactive-artifact-guidance"
import {
  createPublishInteractiveArtifactAiTool,
  PublishInteractiveArtifactParameters,
  PublishInteractiveArtifactTool,
} from "../../src/tool/publish-interactive-artifact"
import { WorkArtifactDeliverTool } from "../../src/tool/work-artifact"

describe("interactive artifact prompt guidance", () => {
  test("projects renderer authoring rules through the single-source PublishInteractiveArtifact tool description", async () => {
    const initDesc = (await PublishInteractiveArtifactTool.init()).description
    const aiDesc = createPublishInteractiveArtifactAiTool().description
    for (const clause of [
      CHART_ARTIFACT_BAR_SPACING_GUIDANCE,
      CHART_ARTIFACT_THEME_GUIDANCE,
      CHART_ARTIFACT_VALUE_LABEL_GUIDANCE,
      CHART_ARTIFACT_TIME_GUIDANCE,
      DASHBOARD_ARTIFACT_REVIEW_GUIDANCE,
      INTERACTIVE_ARTIFACT_NUMERIC_GUIDANCE,
      TABLE_ARTIFACT_DOWNLOAD_GUIDANCE,
      INTERACTIVE_ARTIFACT_MARKDOWN_RESOURCE_GUIDANCE,
      MODEL3D_ARTIFACT_VIEWING_GUIDANCE,
      WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
    ]) {
      expect(PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION).toContain(clause)
      expect(initDesc).toContain(clause)
      expect(aiDesc).toContain(clause)
    }
  })

  test("projects the completed Office delivery presentation through both tools and capability-bound Chat and Work guidance", async () => {
    expect(PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION).toContain(WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE)
    expect((await WorkArtifactDeliverTool.init()).description).toContain(WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE)
    const chatGuidance = renderCapabilityBoundGuidance({
      agentID: "chat",
      permanentToolIDs: ["capability_search", "read"],
      deferredToolIDs: ["publish_interactive_artifact"],
    })
    const workGuidance = renderCapabilityBoundGuidance({
      agentID: "work",
      permanentToolIDs: ["capability_search", "read"],
      deferredToolIDs: ["publish_interactive_artifact"],
    })
    expect(chatGuidance).toContain(WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE)
    expect(workGuidance).toContain(WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE)
  })

  test("keeps every shared example executable through the current Tool schema", () => {
    expect(
      Object.values(CHAT_INTERACTIVE_ARTIFACT_EXAMPLE_INPUTS).map((input) =>
        PublishInteractiveArtifactParameters.parse(JSON.parse(input)),
      ),
    ).toHaveLength(2)
  })

  test("projects the concise role-level reveal and structured MCP presentation contract across Chat and Work", () => {
    expect(CHAT_INTERACTIVE_ARTIFACT_GUIDANCE.length).toBeLessThan(1_500)
    expect(CHAT_INTERACTIVE_ARTIFACT_GUIDANCE).toContain("reveal `publish_interactive_artifact` via `capability_search`")
    expect(CHAT_INTERACTIVE_ARTIFACT_GUIDANCE).toContain(
      "After a connected Model Context Protocol (MCP) tool returns structured multi-item data, prefer the appropriate native interactive artifact when filtering, comparison, or item-by-item review materially improves the response.",
    )
    expect(CHAT_INTERACTIVE_ARTIFACT_GUIDANCE).toContain(
      "Treat an automatically produced `mcp-app@1` as the sole interactive presentation for that tool result.",
    )
    const chatGuidance = renderCapabilityBoundGuidance({
      agentID: "chat",
      permanentToolIDs: ["capability_search", "read"],
      deferredToolIDs: ["publish_interactive_artifact"],
    })
    const workGuidance = renderCapabilityBoundGuidance({
      agentID: "work",
      permanentToolIDs: ["capability_search", "read"],
      deferredToolIDs: ["publish_interactive_artifact"],
    })
    expect(chatGuidance).toContain(CHAT_INTERACTIVE_ARTIFACT_GUIDANCE)
    expect(workGuidance).toContain(CHAT_INTERACTIVE_ARTIFACT_GUIDANCE)
  })
})
