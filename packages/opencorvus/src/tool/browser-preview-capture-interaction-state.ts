import { exactEngineArtifactLocator } from "@/artifact-catalog"
import {
  BrowserPreviewInteractionCaptureRequest,
  persistBrowserPreviewInteractionCapture,
} from "@/browser-preview/interaction-capture"
import { taskBrowserPreviewTarget } from "@/browser-preview/target"
import { readBrowserPreviewEvidenceByID, findBrowserPreviewTargetByID } from "@/browser-preview/persist"
import { browserPreviewTaskEvidenceRoot } from "@/browser-preview/task-evidence-root"
import { BROWSER_USE_SCREENSHOT_TOOL_IDS } from "@/browser-use/protocol"
import { requireTask } from "@/engine/store"
import type { Message } from "@/session/message"
import { BrowserScreenshotError, parseBrowserScreenshotMetadata, resolveBrowserScreenshotAttachment } from "@/browser-use/screenshot"
import { BrowserPreviewCaptureInteractionStateToolID } from "./browser-preview-tool-ids"
import { materializeBrowserPreviewCaptureResult } from "./browser-preview-capture"
import { Tool } from "./tool"
import { taskExecutionID } from "./execution-files"

const BrowserPreviewCaptureInteractionStateToolParameters = BrowserPreviewInteractionCaptureRequest

export async function resolveBrowserInteractionScreenshot(input: {
  projectID: string
  signal?: AbortSignal
  sessionID: string
  sourceToolPartID: string
  messages: Message.WithParts[]
}) {
  const part = input.messages
    .flatMap((message) => message.parts)
    .find((candidate) => candidate.id === input.sourceToolPartID)
  if (
    !part ||
    part.type !== "tool" ||
    part.sessionID !== input.sessionID ||
    part.state.status !== "completed"
  ) {
    throw new Error(`Browser interaction source tool part is not completed in this Session: ${input.sourceToolPartID}`)
  }
  const metadata = part.state.metadata
  const nativeTool = part.tool
  const isNativeBrowserProducer = (BROWSER_USE_SCREENSHOT_TOOL_IDS as readonly string[]).includes(nativeTool)
  if (!isNativeBrowserProducer) {
    throw new Error(`Tool part ${part.id} is not a canonical Browser Use screenshot producer.`)
  }
  const toolRef = `capability:tool:platform:tool-registry:${nativeTool}`
  const screenshot = parseBrowserScreenshotMetadata(metadata)
  if (!screenshot || !part.state.attachments?.some(file =>
    file.url === screenshot.attachmentUrl && file.mime === screenshot.mime
  )) {
    throw new BrowserScreenshotError({
      code: "BROWSER_SCREENSHOT_ATTACHMENT_INVALID",
      message: `Browser Use tool part ${part.id} has no matching PNG screenshot attachment.`,
    })
  }
  const { reference, bytes } = await resolveBrowserScreenshotAttachment(input.projectID, screenshot, input.signal)
  return {
    messageID: part.messageID,
    partID: part.id,
    callID: part.callID,
    toolRef,
    attachmentUrl: reference.url,
    attachmentSha: reference.sha,
    sourceUrl: screenshot.url,
    screenshotBytes: bytes,
  }
}

export const BrowserPreviewCaptureInteractionStateTool = Tool.define(
  BrowserPreviewCaptureInteractionStateToolID,
  {
    description:
      "Promote one exact PNG produced by a completed Browser Use screenshot or observe tool part in this Visual QA Session into task-scoped Browser Preview evidence for an explicit persisted viewport and interaction state. The source part, canonical Browser URL against the target origin/path boundary, AttachmentStore bytes, SHA-256, viewport dimensions, target, and state identity are strictly validated.",
    parameters: BrowserPreviewCaptureInteractionStateToolParameters,
    async execute(params, ctx: Tool.Context) {
      const taskID = taskExecutionID(ctx, "browser_preview_capture_interaction_state")
      const target = findBrowserPreviewTargetByID({ taskID, targetID: params.targetID })
      if (!target) throw new Error(`Browser preview target not found: ${params.targetID}`)
      const source = await resolveBrowserInteractionScreenshot({
        signal: ctx.abort,
        projectID: requireTask(taskID).project_id,
        sessionID: ctx.sessionID,
        sourceToolPartID: params.sourceToolPartID,
        messages: ctx.messages,
      })
      const persisted = await persistBrowserPreviewInteractionCapture({
        target,
        signal: ctx.abort,
        taskID,
        targetID: params.targetID,
        viewportID: params.viewportID,
        stateID: params.stateID,
        summary: params.summary,
        screenshotBytes: source.screenshotBytes,
        source: {
          sessionID: ctx.sessionID,
          messageID: source.messageID,
          partID: source.partID,
          callID: source.callID,
          toolRef: source.toolRef,
          attachmentUrl: source.attachmentUrl,
          attachmentSha: source.attachmentSha,
          sourceUrl: source.sourceUrl,
        },
      })
      const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
      const evidence = await readBrowserPreviewEvidenceByID({
        projectRoot,
        taskID,
        evidenceID: persisted.evidenceID,
      })
      if (!evidence) throw new Error(`Persisted interaction evidence is not readable: ${persisted.evidenceID}`)
      const materialized = await materializeBrowserPreviewCaptureResult({
        taskID,
        targetID: params.targetID,
        verification: {
          status: "passed",
          projectRoot,
          target: taskBrowserPreviewTarget({
            id: target.id,
            taskID,
            projectRoot,
            url: target.url,
            viewports: target.viewports,
            diagnostics: [`Using task browser preview target ${target.id}.`],
          }),
          viewports: target.viewports.filter((viewport) => viewport.id === params.viewportID),
          captures: {},
          evidenceIDs: { [params.viewportID]: persisted.evidenceID },
          diagnostics: evidence.evidence.diagnostics,
        },
      })
      return {
        title: "Browser interaction state evidence captured",
        output: JSON.stringify(materialized.output, null, 2),
        attachments: materialized.attachments,
        metadata: {
          status: "passed",
          taskID,
          targetID: params.targetID,
          stateID: params.stateID,
          sourceToolPartID: params.sourceToolPartID,
          evidenceID: persisted.evidenceID,
          evidenceLocator: exactEngineArtifactLocator({
            taskID,
            artifactID: persisted.evidenceID,
          }),
          attachmentCount: materialized.attachments.length,
        },
      }
    },
  },
)
