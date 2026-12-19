// ── Tool utilities ──
// toolNameKey, toolInputCommand, shortRelativePath, relativePathFrom, shortPath

import type { IconName } from "../components/ui/Icon"
import { shellTermination } from "@opencorvus-ai/util/shell-result"
import { localeTag, t, tc } from "./i18n"
import { extractTodos, summarizeTodos, todoProgressText } from "./todos"
import { continuousGoalReasonLabel } from "./continuous-goal-presentation"
import { isWindowsPath, normalizeServerPath } from "./server-path"
import {
  ReadToolResultFacts,
  ToolFailureCause,
  renderToolFailureCause,
  conversationToolIdentity,
  toolExecutionStatus,
} from "@opencorvus-ai/transport-protocol"

// ── Helpers ──

function record(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function toolPayloadText(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined) return ""
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

function nativeFailureText(name: string, code: unknown) {
  if (typeof code !== "string") return
  switch (`${name}/${code}`) {
    case "BrowserUseError/BROWSER_SESSION_NOT_FOUND":
      return { headline: t("tool.native.browser_missing"), message: t("tool.native.browser_missing_hint") }
    case "BrowserUseError/BROWSER_TAB_NOT_FOUND":
      return { headline: t("tool.native.tab_missing"), message: t("tool.native.tab_missing_hint") }
    case "ComputerUseError/COMPUTER_SESSION_NOT_FOUND":
      return { headline: t("tool.native.desktop_missing"), message: t("tool.native.desktop_missing_hint") }
    case "BrowserUseError/STALE_SNAPSHOT":
      return { headline: t("tool.native.page_changed"), message: t("tool.native.page_changed_hint") }
    case "ComputerUseError/STALE_OBSERVATION":
      return { headline: t("tool.native.target_changed"), message: t("tool.native.target_changed_hint") }
    case "ComputerUseError/COMPUTER_SESSION_IDENTITY_MISMATCH":
      return { headline: t("tool.native.wrong_session"), message: t("tool.native.wrong_session_hint") }
    case "BrowserUseError/BROWSER_HUMAN_TAKEOVER":
      return { headline: t("tool.native.takeover"), message: t("tool.native.takeover_hint") }
    case "ComputerUseError/COMPUTER_RUN_REVOKED":
    case "BrowserUseError/BROWSER_REQUEST_CANCELLED":
      return { headline: t("tool.native.stopped"), message: t("tool.native.stopped_hint") }
    case "BrowserUseError/BROWSER_OPERATION_TIMEOUT":
      return { headline: t("tool.native.timeout"), message: t("tool.native.timeout_hint") }
    case "ComputerUseError/COMPUTER_INPUT_OUT_OF_BOUNDS":
      return { headline: t("tool.native.input_bounds"), message: t("tool.native.input_bounds_hint") }
    case "ComputerUseError/COMPUTER_BACKGROUND_UNAVAILABLE":
      return { headline: t("tool.native.background"), message: t("tool.native.background_hint") }
    case "ComputerUseError/COMPUTER_OUTCOME_UNKNOWN":
      return { headline: t("tool.native.uncertain"), message: t("tool.native.uncertain_hint") }
    case "ComputerUseError/COMPUTER_TARGET_OCCLUDED":
      return { headline: t("tool.native.occluded"), message: t("tool.native.occluded_hint") }
    case "BrowserUseError/BROWSER_ATTACH_FAILED":
      return { headline: t("tool.native.attach"), message: t("tool.native.attach_hint") }
    case "BrowserUseError/BROWSER_DISABLED":
      return { headline: t("tool.native.browser_disabled"), message: t("tool.native.browser_disabled_hint") }
    case "ComputerUseError/COMPUTER_DISABLED":
      return { headline: t("tool.native.desktop_disabled"), message: t("tool.native.desktop_disabled_hint") }
  }
}

/** The summary and expanded body read the same canonical failure. */
export function toolFailurePresentation(value: unknown): {
  message: string
  headline?: string
  diagnostic?: string
  cancelled: boolean
} {
  if (value === undefined) return { message: "", cancelled: false }
  const parsed = ToolFailureCause.safeParse(value)
  if (parsed.success) {
    const missing = parsed.data.kind === "tool-execution" && parsed.data.name === "FileNotFoundError"
    const receiptSource = parsed.data.kind === "tool-execution" && parsed.data.name === "WorkArtifactReceiptSourceError"
    const textDecoding = parsed.data.kind === "tool-execution" && parsed.data.name === "TextDecodingError"
    const status = toolExecutionStatus({ status: "error", failure: parsed.data })
    if (status === "cancelled") {
      return {
        message: t("card.cancelled_reason_hint"),
        diagnostic: renderToolFailureCause(parsed.data),
        cancelled: true,
      }
    }
    if (status === "skipped") {
      return {
        headline: t("tool.repeat_call"),
        message: t("tool.repeat_skipped_hint"),
        diagnostic: renderToolFailureCause(parsed.data),
        cancelled: false,
      }
    }
    const metadata = parsed.data.data?.canonical_error_metadata
    if (parsed.data.kind === "tool-execution" && record(metadata)) {
      const text = nativeFailureText(parsed.data.name, (metadata as Record<string, unknown>).code)
      if (text) return { ...text, diagnostic: renderToolFailureCause(parsed.data), cancelled: false }
    }
    const path = record(metadata) ? (metadata as Record<string, unknown>).path : undefined
    const script = parsed.data.kind === "tool-execution" && parsed.data.name === "RunScriptWorkerError" && record(metadata)
      ? metadata as Record<string, unknown> : undefined
    const scriptExit = script?.reason === "worker_exit" && typeof script.exitCode === "number" && Number.isInteger(script.exitCode)
    const scriptResult = script?.reason === "worker_result"
    const interruption = parsed.data.kind === "repeated-tool-call-hard-break" ? t("tool.repeat_stopped")
      : parsed.data.kind === "process-execution-interrupted" ? t("tool.execution_interrupted") : undefined
    const headline = missing
      ? t("tool.file_not_found")
      : parsed.data.kind === "tool-execution" && parsed.data.name === "FileWriteConflictError"
        ? t("tool.file_write_conflict")
        : textDecoding
          ? t("tool.text_decoding_failed")
          : receiptSource
            ? t("tool.work_artifact_receipt_source")
            : scriptExit
              ? t("tool.script_worker_exit", { code: new Intl.NumberFormat(localeTag()).format(script!.exitCode as number) })
              : scriptResult ? t("tool.script_worker_result") : interruption
    const genericFailure = !headline
    return {
      message: missing
        ? typeof path === "string" ? t("explorer.error.not_found", { path }) : headline!
        : receiptSource ? t("tool.work_artifact_receipt_source_hint")
        : textDecoding ? t("tool.text_decoding_failed_hint")
        : genericFailure || scriptExit || scriptResult || interruption ? t("tool.failure_details_hint") : parsed.data.message,
      headline: headline ?? t("tool.failure_summary"),
      diagnostic: renderToolFailureCause(parsed.data),
      cancelled: false,
    }
  }
  return { message: toolPayloadText(value), cancelled: false }
}

function stableClone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stableClone(item))
  if (!record(value)) return value
  return Object.keys(value)
    .sort()
    .reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = stableClone((value as Record<string, unknown>)[key])
      return acc
    }, {})
}

function singleLine(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return ""
}

function parseDisplayRecord(value: unknown): Record<string, unknown> | undefined {
  if (record(value)) return value as Record<string, unknown>
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!text.startsWith("{") || !text.endsWith("}")) return undefined
  try {
    const parsed = JSON.parse(text)
    return record(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

function shortValue(value: unknown): string {
  const text = singleLine(value)
  return text
}


function displayToolResultDetail(name: string, state: Record<string, unknown>): string {
  const n = toolNameKey(name)
  if (state.status === "completed") {
    if (n === "panelcompletemission") return toolStatusLabel("completed")
    if (n === "panelblockmission") return t("tool.mission_blocker_recorded")
  }
  const output = parseDisplayRecord(state.output)
  if (!output) return ""
  const status = firstNonEmptyString(output.status)
  if (!status) return ""

  if (
    (n === "createcontinuousgoal" || n === "getcontinuousgoal" || n === "updatecontinuousgoal") &&
    ["active", "paused", "blocked", "complete", "budget_limited"].includes(status)
  ) {
    const label = t(`continuous_goal.status.${status}`)
    const reason = continuousGoalReasonLabel(status, firstNonEmptyString(output.reason))
    return reason ? `${label}${t("card.meta_separator")}${shortValue(reason)}` : label
  }
  if (n === "mergeback") {
    const primary = firstNonEmptyString(output.primary_branch)
    const branch = firstNonEmptyString(output.branch)
    const reason = firstNonEmptyString(output.reason)
    const count = (paths: unknown) => Array.isArray(paths)
      ? tc("tool.changed_file_count", paths.filter(path => typeof path === "string").length) : ""
    const join = (...parts: string[]) => parts.filter(Boolean).join(t("card.meta_separator"))
    switch (status) {
      case "merged":
        return t("tool.merge_back.merged", { branch: primary, head: firstNonEmptyString(output.primary_head) })
      case "conflict":
        return join(t("tool.merge_back.conflict", {
          branch: [primary, firstNonEmptyString(output.primary_tip)].filter(Boolean).join("@"),
        }), count(output.conflict_paths))
      case "blocked":
        return join(t("tool.merge_back.blocked", { branch }), primary, count(output.dirty_paths), reason)
      case "infra_error":
        return join(t("tool.merge_back.infra_error", { branch }), reason, firstNonEmptyString(output.stderr))
    }
  }

  const reason = firstNonEmptyString(output.reason, output.error, output.message, output.summary)
  return reason ? `${status}: ${shortValue(reason)}` : `status=${shortValue(status)}`
}

export function toolNameKey(name: string): string {
  return String(name || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "")
}

export function isAgentDispatchTool(name: string): boolean {
  return name === "dispatch_agent"
}

function normalizeToolPartKind(type: unknown): "tool" | "tool_call" | "tool_result" | null {
  const key = toolNameKey(typeof type === "string" ? type : "")
  if (key === "tool" || key === "toolinvocation") return "tool"
  if (key === "toolcall" || key === "tooluse") return "tool_call"
  if (key === "toolresult") return "tool_result"
  return null
}

function parseToolInputValue(value: unknown): unknown {
  if (Array.isArray(value)) return stableClone(value)
  if (record(value)) return stableClone(value)
  if (typeof value !== "string") return value

  const text = value.trim()
  if (!text) return {}
  if ((text.startsWith("{") && text.endsWith("}")) || (text.startsWith("[") && text.endsWith("]"))) {
    try {
      return stableClone(JSON.parse(text))
    } catch {
      // fall through to raw command text
    }
  }
  return { raw: value }
}

function serializeToolField(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (value == null) return undefined
  if (Array.isArray(value)) {
    const textItems = value.flatMap((item) => {
      if (typeof item === "string") return item ? [item] : []
      if (!record(item)) return []
      const text = firstNonEmptyString((item as any).text, (item as any).content)
      return text ? [text] : []
    })
    if (textItems.length === value.length && textItems.length > 0) {
      return textItems.join("\n\n").trim()
    }
    return JSON.stringify(stableClone(value), null, 2)
  }
  if (record(value)) {
    const text = firstNonEmptyString((value as any).text, (value as any).content)
    if (text) return text
    return JSON.stringify(stableClone(value), null, 2)
  }
  return String(value)
}

export function normalizeToolPartRecord(part: unknown, previous?: unknown): unknown {
  if (!record(part)) return part

  const kind = normalizeToolPartKind((part as any).type)
  if (!kind) return part

  const next = part as Record<string, any>
  const prev = record(previous) ? (previous as Record<string, any>) : {}
  const nextState = record(next.state) ? { ...next.state } : {}
  const prevState = record(prev.state) ? { ...prev.state } : {}
  const nextMeta = record(next.meta)
    ? (next.meta as Record<string, any>)
    : record(next.metadata)
      ? (next.metadata as Record<string, any>)
      : {}
  const prevMeta = record(prev.meta)
    ? (prev.meta as Record<string, any>)
    : record(prev.metadata)
      ? (prev.metadata as Record<string, any>)
      : {}

  const label =
    firstNonEmptyString(
      next.tool,
      next.toolName,
      next.name,
      nextMeta.tool_name,
      nextMeta.name,
      prev.tool,
      prev.toolName,
      prev.name,
      prevMeta.tool_name,
    ) || "tool"
  const callID = firstNonEmptyString(
    next.callID,
    next.toolUseID,
    next.tool_use_id,
    nextMeta.call_id,
    nextMeta.tool_use_id,
    prev.callID,
    prev.toolUseID,
    prev.tool_use_id,
    typeof next.id === "string" ? next.id : "",
  )

  const inputCandidate = nextState.input ?? next.input ?? next.arguments ?? next.args ?? prevState.input
  const outputCandidate = nextState.output ?? next.output ?? next.content ?? next.result ?? prevState.output
  const errorCandidate = nextState.error ?? next.error ?? next.stderr ?? prevState.error

  const input = inputCandidate === undefined ? undefined : parseToolInputValue(inputCandidate)
  const output = outputCandidate === undefined ? undefined : serializeToolField(outputCandidate)
  const error = errorCandidate === undefined ? undefined : serializeToolField(errorCandidate)

  let status =
    normalizeToolStatus(nextState.status) || normalizeToolStatus(next.status) || normalizeToolStatus(prevState.status)
  if (!status && kind === "tool_result") status = error ? "error" : "completed"
  if (!status && kind === "tool" && (output || error)) {
    status = error ? "error" : "completed"
  }

  const state: Record<string, unknown> = { ...prevState, ...nextState }
  if (input !== undefined) state.input = input
  if (output !== undefined) state.output = output
  if (error !== undefined) state.error = error
  if (status) state.status = status

  return {
    ...prev,
    ...next,
    type: "tool",
    tool: label,
    ...(callID ? { callID } : {}),
    state,
  }
}

export function toolInputCommand(input: any): string {
  if (!record(input)) return ""
  const value = (input as any).command ?? (input as any).argv ?? (input as any).cmd
  if (typeof value === "string") return value.trim()
  if (!Array.isArray(value)) return ""
  return (value as any[])
    .flatMap((item: any) => (typeof item === "string" && item.trim() ? [item.trim()] : []))
    .join(" ")
    .trim()
}

function flattenToolArgumentValue(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "string") return singleLine(value)
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => flattenToolArgumentValue(item))
      .filter(Boolean)
      .join(" ")
      .trim()
  }
  if (!record(value)) return singleLine(value)

  const stable = stableClone(value) as Record<string, unknown>
  const preferredKeys = [
    "command",
    "cmd",
    "argv",
    "args",
    "query",
    "pattern",
    "prompt",
    "description",
    "text",
    "title",
    "reason",
    "url",
    "filePath",
    "file_path",
    "path",
    "dirPath",
    "directory",
    "value",
  ]
  for (const key of preferredKeys) {
    const next = flattenToolArgumentValue(stable[key])
    if (next) return next
  }

  return Object.entries(stable)
    .flatMap(([key, item]) => {
      const next = flattenToolArgumentValue(item)
      return next ? [`${key}=${next}`] : []
    })
    .join(" ")
    .trim()
}

// ── Path helpers ──
// activeDirectory is provided externally (from board store) to avoid
// coupling this pure utility to the reactive store.

export function relativePathFrom(base: string, target: string): string {
  if (typeof base !== "string" || typeof target !== "string" || !base || !target) return ""
  // The server's path syntax, rather than the browser's platform, owns this comparison.
  const windows = isWindowsPath(base)
  const basePath = normalizeServerPath(base, windows)
  const baseText = basePath.replace(/\/+$/, "") || (basePath.startsWith("/") ? "/" : "")
  const targetText = normalizeServerPath(target, windows).replace(/\/+$/, "")
  const prefix = baseText === "/" ? "/" : baseText + "/"
  const comparablePrefix = windows ? prefix.toLowerCase() : prefix
  const comparableTarget = windows ? targetText.toLowerCase() : targetText
  return comparableTarget.startsWith(comparablePrefix) ? targetText.slice(prefix.length) : ""
}

export function shortPath(p: string): string {
  return p || ""
}

/** Shorten a path relative to a base directory.
 * Pass activeDirectory (e.g. boardStore.board?.task?.directory) as `base`. */
export function shortRelativePath(p: string, base = ""): string {
  if (!p) return ""
  const rel = relativePathFrom(base, p)
  return rel || shortPath(p)
}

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

const MANAGE_TASK_ACTION_LABELS = new Map([
  ["add_goal", "tool.manage_task.add_goal"],
  ["modify_goal", "tool.manage_task.modify_goal"],
  ["delete_goal", "tool.manage_task.delete_goal"],
])

const MEMORY_ACTION_LABELS = new Map([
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

export type ToolDisplayStatus = "pending" | "running" | ReturnType<typeof toolExecutionStatus>

export interface ToolDisplayModel {
  name: string
  icon: IconName
  label: string
  detail: string
  status?: ToolDisplayStatus
  statusLabel: string
  pendingInputChars?: number
  command?: ReturnType<typeof completedCommand>
}

export function toolInputProgress(label: string, chars = 0): string {
  if (!chars) return label
  return [label, t("tool.input_chars", { count: chars.toLocaleString(localeTag()) })].join(t("card.meta_separator"))
}

function completedCommand(name: string, input: unknown, state: any) {
  if (toolNameKey(name) !== "bash" || state?.status !== "completed") return undefined
  const exit = state.metadata?.exit
  const exitCode = typeof exit === "number" && Number.isInteger(exit) ? exit : undefined
  const termination = shellTermination(state.metadata)
  if (exitCode === undefined && !termination) return
  const reason = termination === "timeout" ? t("tool.command_timed_out")
    : termination === "cancelled" ? toolStatusLabel("cancelled") : ""
  const code = exitCode === undefined ? "" : commandExitLabel(exitCode)
  return {
    input: toolInputCommand(input),
    label: [reason, code].filter(Boolean).join(t("card.meta_separator")),
    exitCode,
    termination,
    nonzeroProgramExit: !termination && exitCode !== undefined && exitCode !== 0,
  }
}

function commandExitLabel(code: number): string {
  return t("tool.command_exit_code", { code: code.toLocaleString(localeTag()) })
}

export function normalizeToolStatus(status: unknown): Exclude<ToolDisplayStatus, "cancelled" | "skipped"> | undefined {
  const value = typeof status === "string" ? status.trim().toLowerCase() : ""
  if (value === "pending") return "pending"
  if (value === "running") return "running"
  if (value === "completed") return "completed"
  if (value === "error" || value === "failed") return "error"
  return undefined
}

// ── Tool detail ──

function readBatchCount(key: string, input: unknown, state: unknown) {
  if (key !== "read" && key !== "readfile") return
  const count = record(state) && state.status === "completed"
    ? record(state.metadata) && state.metadata.batchCount
    : record(input) && Array.isArray(input.files) && input.files.length
  return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : undefined
}

export function requestedReadWindow(input: unknown) {
  if (!record(input)) return ""
  const format = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value.toLocaleString(localeTag()) : undefined
  const start = format(input.startLine)
  const end = format(input.endLine)
  if (start && end) return t("tool.read_requested_range", { range: `${start}–${end}` })
  const offset = format(input.offset)
  const limit = format(input.limit)
  if (limit) return t("tool.read_requested_window", { offset: offset ?? 1, limit })
  return offset ? t("tool.read_requested_offset", { offset }) : ""
}

/** Format only the producer's validated read window, shared by summary and body. */
export function readToolResultSummary(metadata: unknown): string | undefined {
  const parsed = ReadToolResultFacts.safeParse(metadata)
  if (!parsed.success || parsed.data.readType === "binary") return undefined
  const facts = parsed.data
  if (facts.readType === "text" && facts.startColumn !== undefined && facts.endColumn !== undefined) {
    const columnRange = {
      start: facts.startColumn.toLocaleString(localeTag()), end: facts.endColumn.toLocaleString(localeTag()),
      line: facts.offset.toLocaleString(localeTag()), total: facts.totalLines.toLocaleString(localeTag()),
      startLine: facts.offset.toLocaleString(localeTag()), endLine: (facts.offset + facts.lines - 1).toLocaleString(localeTag()),
    }
    return tc(facts.lines === 1 ? "tool.read_line_columns_range" : "tool.read_lines_columns_range", facts.totalLines, columnRange)
  }
  const text = facts.readType === "text"
  const locale = localeTag()
  if (facts.lines === 0 || (facts.offset === 1 && facts.lines === facts.totalLines)) {
    return tc(text ? "tool.read_lines_count" : "tool.read_entries_count", facts.lines, {
      count: facts.lines.toLocaleString(locale),
    })
  }
  const first = facts.offset.toLocaleString(locale)
  const end = (facts.offset + facts.lines - 1).toLocaleString(locale)
  return tc(text ? "tool.read_lines_range" : "tool.read_entries_range", facts.lines, {
    range: facts.lines === 1 ? first : `${first}–${end}`,
    total: facts.totalLines.toLocaleString(locale),
  })
}

/** Returns a human-readable detail string for a tool invocation.
 * @param name Tool name
 * @param input Tool input object (from part.state.input)
 * @param state Tool state object (from part.state)
 * @param base Active working directory (for path shortening)
 */
function nativeToolDetail(name: string, input: Record<string, any>, state: Record<string, any>): string | undefined {
  const active = state.status === "pending" || state.status === "running"
  const browser = state.metadata?.browser
  const computer = state.metadata?.computer
  switch (name) {
    case "browser_session":
      if (active) return t("tool.native.managing_browser")
      switch (input.action) {
        case "open": return browser?.mode === "isolated" ? t("tool.native.browser_open_isolated") : t("tool.native.browser_open")
        case "tabs": return t("tool.native.browser_tabs")
        case "select": return t("tool.native.browser_select")
        case "new_tab": return t("tool.native.browser_new_tab")
        case "close": return input.tab_id ? t("tool.native.browser_close_tab") : t("tool.native.browser_close")
        case "status": return t("tool.native.browser_status")
        case "storage":
          if (input.storage_op === "import") return t("tool.native.browser_import")
          if (input.storage_op === "export") return t("tool.native.browser_export")
          break
      }
      return t("browser.live.session")
    case "browser_observe":
      if (active) return t("tool.native.reading_page")
      if (browser?.snapshotStatus === "target_missing") return t("tool.native.page_missing")
      switch (input.mode) {
        case "text": return t("tool.native.page_text")
        case "diagnostics": return t("tool.native.page_diagnostics")
        case "perf": return t("tool.native.page_perf")
        case "webmcp": return t("tool.native.page_webmcp")
        default: return t("tool.native.page_snapshot")
      }
    case "browser_eval":
      if (active) return t(input.read_only === false ? "tool.native.running_script" : "tool.native.reading_page")
      return input.read_only === false ? t("tool.native.page_eval") : t("tool.native.page_eval_read")
    case "computer_session":
      if (active) return t("tool.native.managing_desktop")
      switch (input.action) {
        case "attach": return t("tool.native.desktop_attach")
        case "status": return t("tool.native.desktop_status")
        case "health": return t("tool.native.desktop_health")
        case "destroy": return t("computer.control.closed")
        case "escalate_desktop": return t("tool.native.desktop_escalate")
      }
      return t("computer.control.computer")
    case "computer_discover": {
      if (active) return t("tool.native.discovering_desktop")
      if (input.action === "desktop_tree") return t("tool.native.desktop_tree")
      const apps = input.action === "list_apps"
      const count = apps ? computer?.appCount : computer?.windowCount
      const label = apps ? t("tool.native.desktop_apps") : t("tool.native.desktop_windows")
      return Number.isSafeInteger(count) ? [label, count.toLocaleString(localeTag())].join(t("card.meta_separator")) : label
    }
    case "computer_observe":
      if (active) {
        if (input.mode === "zoom") return t("tool.native.magnifying_region")
        return t(input.mode === "desktop" ? "tool.native.reading_desktop" : "tool.native.reading_window")
      }
      switch (input.mode) {
        case "desktop": return t("tool.native.desktop_screen")
        case "zoom": return t("tool.native.desktop_zoom")
        default: {
          const receipt = conversationToolIdentity(name, input, state.metadata, state.output)
          if (receipt?.kind !== "window_observation") return t("tool.native.desktop_window")
          const label = receipt.partial ? t("tool.native.desktop_partial") : t("tool.native.desktop_window")
          if (receipt.visited === undefined) return label
          const nodes = tc("tool.native.nodes_visited", receipt.visited, { count: receipt.visited.toLocaleString(localeTag()) })
          return [label, nodes].join(t("card.meta_separator"))
        }
      }
    case "browser_act":
    case "computer_act": {
      if (active) {
        const count = state.status === "running" && Array.isArray(input.actions) ? input.actions.length : 0
        return count
          ? tc("tool.native.batch_requested", count, { count: count.toLocaleString(localeTag()) })
          : toolStatusLabel(state.status)
      }
      const receipt = conversationToolIdentity(name, input, state.metadata, state.output)
      if (receipt?.kind !== "native_action") return
      if (!receipt.ok) {
        const errorName = name === "browser_act" ? "BrowserUseError" : "ComputerUseError"
        const cause = nativeFailureText(errorName, receipt.code)?.headline ?? t("tool.native.batch_failed")
        if (receipt.index === undefined) return cause
        const step = (receipt.index + 1).toLocaleString(localeTag())
        return [t("tool.native.batch_step", { step }), cause].join(t("card.meta_separator"))
      }
      if (receipt.readback === "failed") return t("tool.native.readback_error")
      if (receipt.readback === "partial") return t("tool.native.readback_partial")
      const count = receipt.completedCount
      if (count === undefined) return toolStatusLabel("completed")
      return tc("tool.native.batch_completed", count, { count: count.toLocaleString(localeTag()) })
    }
  }
}

export function displayToolDetail(name: string, input: any, state: any, base = ""): string {
  const safeInput = record(input) ? input : {}
  const safeState = record(state) ? state : {}
  const path =
    (safeInput as any).file_path ||
    (safeInput as any).filePath ||
    (safeInput as any).path ||
    (safeInput as any).filename ||
    ""
  if (toolNameKey(name) === "mergeback") {
    const receipt = displayToolResultDetail(name, safeState)
    if (receipt) return receipt
  }
  const failure = toolFailurePresentation((safeState as any).failure)
  if (failure.headline) {
    return typeof path === "string" && path.trim()
      ? `${failure.headline} · ${shortRelativePath(path, base)}`
      : failure.headline
  }
  if (!failure.cancelled) {
    const message = failure.message || shortValue((safeState as any).error)
    if (message) return singleLine(message)
  }
  const n = toolNameKey(name)
  const status = failure.cancelled ? "cancelled" : normalizeToolStatus(safeState.status)
  const statusLabel = status ? toolStatusLabel(status) : ""
  if (status === "completed" || status === "running" || status === "pending") {
    const native = nativeToolDetail(name, safeInput, safeState)
    if (native) return status === "pending" ? t("tool.receiving_input") : native
  }
  if (n === "teamcollab") {
    if (status === "cancelled") return statusLabel
    const action = typeof safeInput.action === "string" ? safeInput.action : ""
    if (action === "send_message") {
      const target =
        firstNonEmptyString(safeInput.to_member) ||
        (safeInput.to === "all"
          ? t("team.messages.recipient_all")
          : safeInput.to === "orchestrator"
            ? t("team.messages.recipient_orchestrator")
            : "")
      const subject = singleLine(firstNonEmptyString(safeInput.subject))
      return [target ? `→ ${target}` : "", subject].filter(Boolean).join(" · ") || statusLabel
    }
    if (action === "claim_item" || action === "update_item") {
      const itemID = firstNonEmptyString(safeInput.item_id)
      const nextStatus = typeof safeInput.status === "string" ? safeInput.status : ""
      return [itemID, nextStatus ? t(`team.board.status.${nextStatus}`) : ""].filter(Boolean).join(" → ") || statusLabel
    }
    if (action === "create_item" && Array.isArray(safeInput.items)) {
      const count = safeInput.items.length
      return t("tool.team_collab.created_items", { count: count.toLocaleString(localeTag()) })
    }
    if (action === "read_messages") {
      const count = safeState.metadata?.count
      if (typeof count === "number") {
        return t("tool.team_collab.read_count", { count: count.toLocaleString(localeTag()) })
      }
    }
    return statusLabel
  }
  if (n === "delegateagent") {
    if (status === "cancelled") return statusLabel
    const instruction = singleLine(firstNonEmptyString(safeInput.instruction))
    if (status !== "completed") return instruction || statusLabel
    // A wait result describes the instant the call returned. Later work
    // can finish while this entry remains visible in the conversation.
    const result = parseDisplayRecord(safeState.output)
    switch (result?.kind) {
      case "wait_pending":
        return t("tool.delegate.wait_pending")
      case "wait_settled":
        return t("tool.delegate.wait_settled")
      case "terminal_success":
        return instruction || t("tool.delegate.received")
      case "running":
        return instruction || t("tool.delegate.started")
      case "subagent_list":
        if (Array.isArray(result.subagents)) {
          const count = result.subagents.length
          return tc("tool.delegate.list_count", count, { count: count.toLocaleString(localeTag()) })
        }
        break
      case "cancelled":
        return t("tool.delegate.cancel_requested")
    }
    return instruction || statusLabel
  }
  if (TODO_TOOLS.has(n)) {
    if (status === "cancelled") return statusLabel
    const todos = extractTodos({ ...safeState, input: safeInput })
    return todos ? todoProgressText(summarizeTodos(todos)) : statusLabel
  }
  if (n === "runscript") {
    const description = singleLine(firstNonEmptyString(safeInput.description))
    if (description) return description
    const calls = safeState.metadata?.rpcCalls
    return status === "completed" && Number.isSafeInteger(calls) && calls >= 0
      ? tc("tool.script_call_count", calls, { count: calls.toLocaleString(localeTag()) })
      : statusLabel
  }
  if (n === "capabilitysearch" && status === "completed") {
    const identity = conversationToolIdentity(name, safeInput, safeState.metadata)
    if (identity?.kind === "capability_search") {
      return [
        tc("tool.capability.returned", identity.returned, { count: identity.returned.toLocaleString(localeTag()) }),
        tc("tool.capability.active", identity.active, { count: identity.active.toLocaleString(localeTag()) }),
      ].join(t("card.meta_separator"))
    }
  }
  if (n === "memory") {
    const action = firstNonEmptyString(safeInput.action)
    const label = MEMORY_ACTION_LABELS.get(action)
    if (!label) return statusLabel
    const recovery = action === "project_read" ? firstNonEmptyString(safeInput.recoveryOccurrenceID) : ""
    const target = recovery || (action === "write" ? firstNonEmptyString(safeInput.title)
      : action === "search" ? firstNonEmptyString(safeInput.query)
      : action === "get" || action === "delete" ? firstNonEmptyString(safeInput.fileId) : "")
    return [t(recovery ? "tool.memory.read_recovery" : label), target]
      .filter(Boolean)
      .join(t("card.meta_separator"))
  }
  if (n === "schedule") {
    const identity = conversationToolIdentity(name, safeInput, safeState.metadata, safeState.output)
    if (identity?.kind !== "schedule") return statusLabel
    const countKey = identity.action === "list" ? "tool.schedule.automation_count"
      : identity.action === "history" ? "tool.schedule.fire_count"
      : identity.action === "list_event" ? "tool.schedule.event_count" : undefined
    const label = countKey && identity.count !== undefined
      ? tc(countKey, identity.count, { count: identity.count.toLocaleString(localeTag()) })
      : t(`tool.schedule.action.${identity.action}`)
    return [label, identity.name ?? identity.id].filter(Boolean).join(t("card.meta_separator"))
  }
  if (n === "question") {
    const identity = conversationToolIdentity(name, safeInput, safeState.metadata)
    const detail = [
      identity?.kind === "question" ? tc("tool.question_count", identity.count) : "",
      identity?.kind === "question" && identity.status === "expired" ? t("interaction.expired") : "",
    ]
      .filter(Boolean)
      .join(t("card.meta_separator"))
    return detail || statusLabel
  }
  if (n === "readagentmessage") {
    const sources = safeInput.sources
    if ((status !== "running" && status !== "completed") || !Array.isArray(sources) || sources.length === 0) {
      return statusLabel
    }
    const reports = sources.filter((source) => source?.kind === "dispatch_result").length
    const origins = sources.filter((source) => source?.kind === "dispatch_origin").length
    if (reports + origins !== sources.length) return statusLabel
    const detail: string[] = []
    const excerpts = safeInput.evidence_reads
    if (Array.isArray(excerpts) && excerpts.length > 0) {
      detail.push(tc("tool.agent_evidence.excerpt_count", excerpts.length, { count: excerpts.length.toLocaleString(localeTag()) }))
    }
    if (Array.isArray(safeInput.inventory_before) && safeInput.inventory_before.length > 0) {
      detail.push(t("tool.agent_evidence.earlier_records"))
    }
    if (reports) detail.push(tc("tool.agent_evidence.report_count", reports, { count: reports.toLocaleString(localeTag()) }))
    if (origins) detail.push(tc("tool.agent_evidence.origin_count", origins, { count: origins.toLocaleString(localeTag()) }))
    return detail.filter(Boolean).join(t("card.meta_separator"))
  }
  if ((n === "skill" || n === "missionskill") && firstNonEmptyString(safeInput.name)) {
    return [firstNonEmptyString(safeInput.name), firstNonEmptyString(safeInput.file)]
      .filter(Boolean)
      .join(t("card.meta_separator"))
  }
  if ((n === "skill" || n === "missionskill") && (status === "running" || status === "completed")) {
    const count = safeState.metadata?.count
    const result = status === "completed" && Number.isSafeInteger(count) && count >= 0
      ? tc("tool.skill.result_count", count, { count: count.toLocaleString(localeTag()) })
      : ""
    return [firstNonEmptyString(safeInput.query), result].filter(Boolean).join(t("card.meta_separator")) || statusLabel
  }
  if (n === "panelcreatetask") {
    const title = firstNonEmptyString(safeInput.title)
    if (title) return title
  }
  if (n === "missionstate") {
    const action = firstNonEmptyString(safeInput.action)
    if (action === "snapshot" || action === "commit") {
      const label = t(`tool.mission_state.${action}`)
      const count = safeState.metadata?.count
      return safeState.status === "completed" && Number.isSafeInteger(count) && count >= 0
        ? `${label}${t("card.meta_separator")}${tc("tool.mission_state.file_count", count)}`
        : label
    }
  }
  if (n === "schedulermessage") {
    const kind = firstNonEmptyString(safeInput.kind)
    if (kind === "request" || kind === "reply" || kind === "notification") {
      return [t(`tool.scheduler_message.${kind}`), firstNonEmptyString(safeInput.subject)]
        .filter(Boolean)
        .join(t("card.meta_separator"))
    }
  }
  if (n === "requestorchestratordecision") {
    return status === "running" || status === "completed"
      ? firstNonEmptyString(safeInput.summary) || statusLabel
      : statusLabel
  }
  const batchCount = readBatchCount(n, safeInput, safeState)
  if (batchCount) {
    const missing = safeState.status === "completed" && safeState.metadata?.missingIndexes
    if (Array.isArray(missing) && missing.length && missing.length < batchCount) {
      return t("tool.read_batch_partial", {
        read: (batchCount - missing.length).toLocaleString(localeTag()),
        total: batchCount.toLocaleString(localeTag()),
        missing: missing.length.toLocaleString(localeTag()),
      })
    }
    return tc("tool.read_batch_count", batchCount, { count: batchCount.toLocaleString(localeTag()) })
  }
  if (n === "applypatch" && safeState.status === "completed") {
    const identity = conversationToolIdentity(name, safeInput, safeState.metadata)
    if (identity?.kind === "patch" && identity.path) return shortRelativePath(identity.path, base)
    return identity?.kind === "patch" ? tc("tool.changed_file_count", identity.count) : toolStatusLabel("completed")
  }
  if (n === "workartifactdeliver") return firstNonEmptyString(safeInput.title)
  if (n === "artifactselect") return firstNonEmptyString(safeInput.purpose) || statusLabel
  if (n === "artifactpublish") {
    return (
      firstNonEmptyString(status === "completed" ? safeState.metadata?.artifactType : safeInput.artifact_type) || statusLabel
    )
  }
  if (n === "artifactsnapshot") {
    const count = safeState.metadata?.resources
    return status === "completed" && Number.isSafeInteger(count) && count >= 0
      ? tc("tool.artifact.file_count", count, { count: count.toLocaleString(localeTag()) })
      : statusLabel
  }
  if (n === "artifactsearch" || n === "artifactread") {
    const requests = n === "artifactsearch" ? safeInput.queries : safeInput.reads
    const countKey = n === "artifactsearch" ? "tool.artifact.query_request_count" : "tool.artifact.read_request_count"
    return (status === "running" || status === "completed") && Array.isArray(requests) && requests.length > 0
      ? tc(countKey, requests.length, {
          count: requests.length.toLocaleString(localeTag()),
        })
      : statusLabel
  }
  if (n === "workartifactinspect" || n === "workartifactvalidate") {
    const formatLabels: Record<string, string> = {
      "office.spreadsheet@1": "tool.office.spreadsheet",
      "office.document@1": "tool.office.document",
      "office.presentation@1": "tool.office.presentation",
    }
    const label = formatLabels[firstNonEmptyString(safeInput.profile)]
    if (label) return t(label)
  }
  // The request URL identifies this fetch. Response media/encoding belongs to
  // the result disclosure rather than the compact transcript identity.
  if (n === "webfetch") return typeof safeInput.url === "string" ? safeInput.url : ""
  if (n === "dispatchagents") {
    const count = status === "completed"
      ? safeState.metadata?.frontier_size
      : (status === "pending" || status === "running") && Array.isArray(safeInput.dispatches)
        ? safeInput.dispatches.length
        : undefined
    const members = safeState.metadata?.dispatch_collection?.members
    const returned = Array.isArray(members) ? members.length : 0
    if ((status === "pending" || status === "running") && Number.isSafeInteger(count) && returned > 0 && returned <= count) {
      return t("tool.dispatch_collection.returned_count", {
        returned: returned.toLocaleString(localeTag()),
        total: count.toLocaleString(localeTag()),
      })
    }
    return Number.isSafeInteger(count) && count > 0
      ? tc(`tool.dispatch_collection.${status === "completed" ? "result_count" : "request_count"}`, count, {
          count: count.toLocaleString(localeTag()),
        })
      : statusLabel
  }
  if (n === "dispatchagent") {
    const dispatch = record((safeInput as any).dispatch) ? (safeInput as any).dispatch : {}
    const target = firstNonEmptyString((dispatch as any).target)
    return target ? `target=${target}` : ""
  }
  if (n === "managetask") {
    const action = firstNonEmptyString((safeInput as any).action)
    const label = MANAGE_TASK_ACTION_LABELS.get(action)
    return label ? t(label) : statusLabel
  }
  if (path) {
    // A completed read owns its resolved resource name. Keep the exact request
    // path in the disclosure, and use it here until a result supplies a title.
    const readTitle =
      (n === "read" || n === "readfile") &&
      (safeState as any).status === "completed" &&
      typeof (safeState as any).title === "string" &&
      (safeState as any).title.trim()
        ? (safeState as any).title
        : ""
    const shortPath = readTitle || shortRelativePath(path, base)
    // Completed windows come from the producer's actual result, including
    // byte-capped reads. In-flight arguments remain explicitly requested bounds.
    if (n === "read" || n === "readfile") {
      if ((safeState as any).status === "completed") {
        const summary = readToolResultSummary((safeState as any).metadata)
        return summary ? `${shortPath} · ${summary}` : shortPath
      }
      const requested = requestedReadWindow(safeInput)
      return requested ? `${shortPath} · ${requested}` : shortPath
    }
    return shortPath
  }
  if (n === "bash" || n === "shellcommand" || n === "runcommand") {
    const command = completedCommand(name, safeInput, safeState)
    return command ? [command.label, command.input].filter(Boolean).join(t("card.meta_separator")) : toolInputCommand(safeInput)
  }
  if (n === "process") {
    const action = firstNonEmptyString((safeInput as any).action)
    const metadata = record((safeState as any).metadata) ? ((safeState as any).metadata as Record<string, unknown>) : {}
    const snapshot = record(metadata.snapshot) ? (metadata.snapshot as Record<string, unknown>) : undefined
    const targetLabel = snapshot ? firstNonEmptyString(snapshot.description, snapshot.command) : ""
    if (action === "list") {
      const count = metadata.count
      return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
        ? tc("tool.process.list_count", count, { count: count.toLocaleString(localeTag()) })
        : statusLabel
    }
    if (action === "stop") {
      return targetLabel || t("tool.process.stopping")
    }
    if (action === "output") {
      const exitCode = snapshot?.exitCode
      const exitText =
        typeof exitCode === "number" && Number.isInteger(exitCode) ? commandExitLabel(exitCode) : ""
      const label = targetLabel || t("tool.process.reading_output")
      return exitText ? [exitText, label].join(t("card.meta_separator")) : label
    }
    return targetLabel || statusLabel
  }
  if (n === "grep" || n === "searchcode")
    return (safeInput as any).pattern || (safeInput as any).query || (safeInput as any).q || ""
  if (n === "glob" || n === "findfiles") return (safeInput as any).pattern || (safeInput as any).glob || ""
  if (n === "agent" || n === "spawnagent") return (safeInput as any).description || (safeInput as any).prompt || ""
  if (typeof (safeInput as any).raw === "string" && (safeInput as any).raw.trim()) return (safeInput as any).raw.trim()
  if (typeof (safeState as any).raw === "string" && (safeState as any).raw.trim())
    return shortValue((safeState as any).raw)
  const resultDetail = displayToolResultDetail(name, safeState as Record<string, unknown>)
  if (resultDetail) return resultDetail
  if (
    ((safeState as any).status === "completed" || (safeState as any).status === "running") &&
    typeof (safeState as any).title === "string" &&
    (safeState as any).title.trim()
  )
    return (safeState as any).title
  // Generic detail extraction for tools outside the named handlers.
  // Failures have already supplied their canonical message above; successful
  // result text takes precedence over generic input fields.
  const outputText = shortValue((safeState as any).output)
  if (outputText) return outputText
  for (const value of Object.values(safeInput)) {
    if (typeof value === "string" && value.trim()) return shortValue(value)
  }
  return ""
}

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

// Both card-tree readers use the same compact label. Plans have their own
// progress row and structured output is a transport wrapper.
export const TODO_TOOLS: ReadonlySet<string> = new Set(["todo", "todoupdate", "updateplan"])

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

// ── Tool status label ──

export function toolStatusLabel(status: string): string {
  if (status === "cancelled") return t("task.status.cancelled")
  if (status === "skipped") return t("tool.skipped")
  const normalized = normalizeToolStatus(status)
  if (normalized === "completed") return t("task.status.completed")
  if (normalized === "running") return t("common.active")
  if (normalized === "error") return t("common.error")
  if (normalized === "pending") return t("tool.receiving_input")
  return t("checks.pending")
}
