import { Identifier } from "@/id/id"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { materializeToolResultInlineAttachments } from "@/tool/result-attachment-materialization"
import { Session } from "."
import { Message } from "./message"
import { toolFailureCauseFromUnknown } from "./tool-failure-cause"
import { completedToolExecutionResult, deniedToolPermissionDecision } from "./tool-outcome-facts"
import { toolResultControl } from "./tool-result-control"
import { normalizeToolResult } from "./tool-result-normalization"

/** Recover the result already produced by this invocation; never execute it. */
export async function recoverCompletedToolResult(part: Message.ToolPart): Promise<Message.ToolPart | undefined> {
  if (part.state.status !== "running") return undefined
  const receipt = Database.use((db) => completedToolExecutionResult(db, part))
  if (!receipt) return undefined
  if (receipt.projectID !== Instance.project.id) {
    throw new HostProcessingFaultError(`Tool ${part.id} result belongs to a different Project`)
  }
  const result = await materializeToolResultInlineAttachments({
    projectID: receipt.projectID, owner: part, value: normalizeToolResult(receipt.value),
  })
  toolResultControl(result.metadata)
  const binding = () => ({ id: Identifier.ascending("part"), sessionID: part.sessionID, messageID: part.messageID })
  const attachments = Array.isArray(result.attachments)
    ? result.attachments.map((file) => Message.FilePart.parse({ ...file, ...binding() })) : undefined
  const display = Array.isArray(result.display)
    ? result.display.map((value) => Message.InteractiveArtifactPart.parse({ ...value, ...binding() })) : []
  const completed = await Session.persistCompletedToolResult({
    tool: { ...part, state: {
      status: "completed", input: part.state.input, output: result.output, title: result.title,
      metadata: result.metadata, attachments,
      time: Message.completedToolTime(part.state.time.start, receipt.completedAt),
    } },
    publications: result.publications,
    display, sources: Array.isArray(result.sources) ? result.sources : [],
    expectedResultAttemptID: receipt.attemptID,
  })
  return completed.tool
}

/** Settle a durably denied invocation directly as canonical PermissionRejectedError; never execute it. */
export async function recoverDeniedToolPermission(
  part: Message.ToolPart,
  writeOutcome?: (part: Message.ToolPart) => void | Promise<void>,
): Promise<Message.ToolPart | undefined> {
  if (part.state.status !== "running") return undefined
  const decision = Database.use((db) => deniedToolPermissionDecision(db, part))
  if (!decision) return undefined
  if (decision.projectID !== Instance.project.id) {
    throw new HostProcessingFaultError(`Tool ${part.id} Permission denial belongs to a different Project`)
  }
  const rejected = new PermissionAuthority.RejectedError(
    decision.requestID,
    decision.reason,
    decision.eventType === "cancelled" ? "cancelled" : decision.automatic ? "automatic" : "operator",
  )
  const failure = toolFailureCauseFromUnknown({
    error: rejected,
    originSite: "session.processor.tool-error",
    classification: "tool-execution",
    kind: "tool-execution",
    data: {
      toolCallId: part.callID,
      toolName: part.tool,
    },
  })
  const failedPart: Message.ToolPart = {
    ...part,
    state: {
      status: "error",
      input: part.state.input,
      failure,
      time: Message.completedToolTime(part.state.time.start, decision.decidedAt),
    },
  }
  if (writeOutcome) {
    await writeOutcome(failedPart)
    return failedPart
  }
  return (await Session.updatePart(failedPart)) as Message.ToolPart
}
