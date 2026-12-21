// ── Tool utilities ──
// toolNameKey, toolInputCommand, shortRelativePath, relativePathFrom, shortPath

import { t } from "./i18n"
import {
  ReadToolResultFacts,
  ToolFailureCause,
  conversationToolIdentity,
  toolExecutionStatus,
} from "@opencorvus-ai/transport-protocol"
import {
  record,
  singleLine,
  firstNonEmptyString,
  toolNameKey,
  flattenToolArgumentValue,
  normalizeToolStatus,
  TODO_TOOLS,
  toolStatusLabel,
} from "./tool.values"
import { displayToolIconName, displayToolLabel } from "./tool.catalog"
import { normalizeToolPartRecord } from "./tool.normalize"
import { type ToolDisplayModel, completedCommand, readBatchCount, displayToolDetail } from "./tool.details"

export {
  toolPayloadText,
  toolNameKey,
  isAgentDispatchTool,
  toolInputCommand,
  relativePathFrom,
  shortPath,
  shortRelativePath,
  type ToolDisplayStatus,
  normalizeToolStatus,
  TODO_TOOLS,
  toolStatusLabel,
} from "./tool.values"
export { toolFailurePresentation } from "./tool.failure"
export { displayToolIconName, displayToolLabel } from "./tool.catalog"
export { normalizeToolPartRecord, toolInputProgress } from "./tool.normalize"
export {
  type ToolDisplayModel,
  requestedReadWindow,
  readToolResultSummary,
  displayToolDetail,
} from "./tool.details"

export function describeToolCall(name: string, input: unknown, state: unknown, base = ""): ToolDisplayModel {
  const toolName = typeof name === "string" && name.trim() ? name.trim() : "tool"
  const facts = record(state) ? state as Record<string, unknown> : {}
  const callStatus = normalizeToolStatus(facts.status)
  const status = callStatus === "completed"
    ? toolExecutionStatus({ status: callStatus, metadata: facts.metadata, output: facts.output }, toolName)
    : callStatus === "error"
      ? toolExecutionStatus({ status: callStatus, failure: ToolFailureCause.safeParse(facts.failure).data })
      : callStatus
  const command = completedCommand(toolName, input, state)
  const key = toolNameKey(toolName)
  const identity = conversationToolIdentity(toolName, input, facts.metadata)
  const mcp = identity?.kind === "mcp" ? identity : undefined
  const readFacts = status === "completed" && (key === "read" || key === "readfile")
    ? ReadToolResultFacts.safeParse(facts.metadata)
    : undefined
  const readsDirectory = readFacts?.success && readFacts.data.readType === "directory"
  const fields = record(input) ? input as Record<string, unknown> : undefined
  const skillDiscovery = (key === "skill" || key === "missionskill") && fields && !fields.name &&
    (status === "running" || status === "completed")
  return {
    name: toolName,
    icon: readsDirectory ? "folder-open" : skillDiscovery ? "search" : displayToolIconName(toolName),
    label: mcp ? `${t("tool.action.mcp")}${t("card.meta_separator")}${mcp.ref.slice(mcp.ref.lastIndexOf("/") + 1)}`
      : readBatchCount(key, input, facts) ? t("tool.action.read_batch")
      : readsDirectory ? t("tool.action.read_directory") : skillDiscovery
      ? t(firstNonEmptyString(fields?.query) ? "tool.action.skill_search" : "tool.action.skill_list")
      : displayToolLabel(toolName, fields?.action),
    detail: mcp
      ? [mcp.ref, status === "error" || status === "skipped" ? displayToolDetail(toolName, input, state, base) : ""].filter(Boolean).join(t("card.meta_separator"))
      : displayToolDetail(toolName, input, state, base),
    status,
    statusLabel: command?.label ?? (status ? toolStatusLabel(status) : ""),
    // Count the full live snapshot before the preview keeps only its tail.
    pendingInputChars: status === "pending" && typeof facts.raw === "string" ? facts.raw.length : undefined,
    command,
  }
}

export function toolHitText(part?: { type?: string; tool?: string; state?: { input?: unknown; status?: string } }): string {
  if (part?.type !== "tool" || typeof part.tool !== "string") return ""
  const key = toolNameKey(part.tool)
  if (!key || TODO_TOOLS.has(key) || key === "structuredoutput") return ""
  if (part.state?.status === "pending") return displayToolLabel(part.tool)
  const display = describeToolCall(part.tool, part.state?.input, part.state)
  return [display.label, singleLine(display.detail)].filter(Boolean).join(t("card.meta_separator"))
}

export function describeToolPart(part: unknown, base = ""): ToolDisplayModel | null {
  const normalized = normalizeToolPartRecord(part)
  if (!record(normalized)) return null
  const type = typeof (normalized as any).type === "string" ? (normalized as any).type : ""
  if (type !== "tool") {
    return null
  }

  const state = record((normalized as any).state) ? (normalized as any).state : {}
  const name =
    typeof (normalized as any).tool === "string" && (normalized as any).tool.trim()
      ? (normalized as any).tool.trim()
      : typeof (normalized as any).toolName === "string" && (normalized as any).toolName.trim()
        ? (normalized as any).toolName.trim()
        : "tool"
  const input =
    record(state) && "input" in state
      ? (state as any).input
      : "input" in (normalized as any)
        ? (normalized as any).input
        : "arguments" in (normalized as any)
          ? (normalized as any).arguments
          : "args" in (normalized as any)
            ? (normalized as any).args
            : {}

  return describeToolCall(name, input, state, base)
}

/** Project one execution run onto the actual Tool that currently owns visible
 * activity. A running or pending Tool wins over terminal history; once no Tool
 * is active, the latest real Tool remains as the historical disclosure label. */
export function describeCurrentToolPart(parts: readonly unknown[], base = ""): ToolDisplayModel | null {
  let latest: ToolDisplayModel | null = null
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const display = describeToolPart(parts[index], base)
    if (!display) continue
    if (!latest) latest = display
    if (display.status === "running" || display.status === "pending") return display
  }
  return latest
}

export function displayToolArguments(name: string, input: unknown, state?: unknown, base = ""): string {
  const detail = singleLine(displayToolDetail(name, input, state, base))
  if (detail) return detail
  return flattenToolArgumentValue(input)
}
