import type { IconName } from "../components/ui/Icon"
import { shellTermination } from "@opencorvus-ai/util/shell-result"
import { localeTag, t, tc } from "./i18n"
import { extractTodos, summarizeTodos, todoProgressText } from "./todos"
import { continuousGoalReasonLabel } from "./continuous-goal-presentation"
import { ReadToolResultFacts, conversationToolIdentity } from "@opencorvus-ai/transport-protocol"
import {
  record,
  singleLine,
  firstNonEmptyString,
  parseDisplayRecord,
  shortValue,
  toolNameKey,
  toolInputCommand,
  shortRelativePath,
  type ToolDisplayStatus,
  normalizeToolStatus,
  TODO_TOOLS,
  toolStatusLabel,
} from "./tool.values"
import { nativeFailureText, summarizeFailureMessage, toolFailurePresentation } from "./tool.failure"
import { MANAGE_TASK_ACTION_LABELS, MEMORY_ACTION_LABELS } from "./tool.catalog"
import { pathWithForwardSeparators } from "./server-path"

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

export function completedCommand(name: string, input: unknown, state: unknown) {
  if (toolNameKey(name) !== "bash" || !record(state) || state.status !== "completed") return undefined
  const exit = record(state.metadata) ? state.metadata.exit : undefined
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

// ── Tool detail ──

export function readBatchCount(key: string, input: unknown, state: unknown) {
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
function nativeToolDetail(name: string, input: Record<string, unknown>, state: Record<string, unknown>): string | undefined {
  const active = state.status === "pending" || state.status === "running"
  const meta = record(state.metadata) ? state.metadata : {}
  const browser = record(meta.browser) ? meta.browser : undefined
  const computer = record(meta.computer) ? meta.computer : undefined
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
      return t(active ? "tool.native.running_script" : "tool.native.page_eval")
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
      return typeof count === "number" && Number.isSafeInteger(count) ? [label, count.toLocaleString(localeTag())].join(t("card.meta_separator")) : label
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
          : toolStatusLabel(String(state.status))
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

export function displayToolDetail(name: string, input: unknown, state: unknown, base = ""): string {
  const safeInput = record(input) ? input : {}
  const safeState = record(state) ? state : {}
  const meta = record(safeState.metadata) ? safeState.metadata : {}
  const path = firstNonEmptyString(safeInput.file_path, safeInput.filePath, safeInput.path, safeInput.filename)
  if (toolNameKey(name) === "mergeback") {
    const receipt = displayToolResultDetail(name, safeState)
    if (receipt) return receipt
  }
  const failure = toolFailurePresentation(safeState.failure)
  if (failure.headline) {
    return typeof path === "string" && path.trim()
      ? `${failure.headline} · ${shortRelativePath(path, base)}`
      : failure.headline
  }
  if (!failure.cancelled) {
    const message = failure.message || (typeof safeState.error === "string" ? safeState.error : shortValue(safeState.error))
    if (message) return summarizeFailureMessage(message) ?? t("tool.failure_summary")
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
      const count = meta.count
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
    const calls = meta.rpcCalls
    return status === "completed" && typeof calls === "number" && Number.isSafeInteger(calls) && calls >= 0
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
    const count = meta.count
    const result = status === "completed" && typeof count === "number" && Number.isSafeInteger(count) && count >= 0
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
      const count = meta.count
      return safeState.status === "completed" && typeof count === "number" && Number.isSafeInteger(count) && count >= 0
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
    const missing = safeState.status === "completed" && meta.missingIndexes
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
      firstNonEmptyString(status === "completed" ? meta.artifactType : safeInput.artifact_type) || statusLabel
    )
  }
  if (n === "artifactsnapshot") {
    const count = meta.resources
    return status === "completed" && typeof count === "number" && Number.isSafeInteger(count) && count >= 0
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
      ? meta.frontier_size
      : (status === "pending" || status === "running") && Array.isArray(safeInput.dispatches)
        ? safeInput.dispatches.length
        : undefined
    const members = record(meta.dispatch_collection) ? meta.dispatch_collection.members : undefined
    const returned = Array.isArray(members) ? members.length : 0
    if ((status === "pending" || status === "running") && typeof count === "number" && Number.isSafeInteger(count) && returned > 0 && returned <= count) {
      return t("tool.dispatch_collection.returned_count", {
        returned: returned.toLocaleString(localeTag()),
        total: count.toLocaleString(localeTag()),
      })
    }
    return typeof count === "number" && Number.isSafeInteger(count) && count > 0
      ? tc(`tool.dispatch_collection.${status === "completed" ? "result_count" : "request_count"}`, count, {
          count: count.toLocaleString(localeTag()),
        })
      : statusLabel
  }
  if (n === "dispatchagent") {
    const dispatch = record(safeInput.dispatch) ? safeInput.dispatch : {}
    const target = firstNonEmptyString(dispatch.target)
    return target ? `target=${target}` : ""
  }
  if (n === "managetask") {
    const action = firstNonEmptyString(safeInput.action)
    const label = MANAGE_TASK_ACTION_LABELS.get(action)
    return label ? t(label) : statusLabel
  }
  if (path) {
    // A completed read owns its resolved resource name. Keep the exact request
    // path in the disclosure, and use it here until a result supplies a title.
    const readTitle =
      (n === "read" || n === "readfile") &&
      safeState.status === "completed" &&
      typeof safeState.title === "string" &&
      safeState.title.trim()
        ? pathWithForwardSeparators(safeState.title.trim(), base || path)
        : ""
    const shortPath = readTitle || shortRelativePath(path, base)
    // Completed windows come from the producer's actual result, including
    // byte-capped reads. In-flight arguments remain explicitly requested bounds.
    if (n === "read" || n === "readfile") {
      if (safeState.status === "completed") {
        const summary = readToolResultSummary(safeState.metadata)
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
    const action = firstNonEmptyString(safeInput.action)
    const metadata = meta
    const snapshot = record(metadata.snapshot) ? metadata.snapshot : undefined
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
    return firstNonEmptyString(safeInput.pattern, safeInput.query, safeInput.q)
  if (n === "glob" || n === "findfiles") return firstNonEmptyString(safeInput.pattern, safeInput.glob)
  if (n === "agent" || n === "spawnagent") return firstNonEmptyString(safeInput.description, safeInput.prompt)
  const resultDetail = displayToolResultDetail(name, safeState)
  if (resultDetail) return resultDetail
  if (
    (safeState.status === "completed" || safeState.status === "running") &&
    typeof safeState.title === "string" &&
    safeState.title.trim()
  ) {
    return localizeStructuredToolTitle(safeState.title) ?? safeState.title
  }
  if (n === "publishinteractiveartifact") {
    const artifact = record(safeInput.artifact) ? safeInput.artifact : undefined
    const artifactTitle = firstNonEmptyString(artifact?.title, safeInput.title)
    if (artifactTitle) return shortValue(artifactTitle)
  }
  if (safeState.status !== "completed") {
    if (typeof safeInput.raw === "string" && safeInput.raw.trim()) return shortValue(safeInput.raw)
    if (typeof safeState.raw === "string" && safeState.raw.trim()) return shortValue(safeState.raw)
  }
  // Generic detail extraction for tools outside the named handlers.
  // Failures have already supplied their canonical message above; successful
  // result text takes precedence over generic input fields.
  const outputText = shortValue(safeState.output)
  if (outputText) return outputText
  for (const [key, value] of Object.entries(safeInput)) {
    if (key === "raw" && safeState.status === "completed") continue
    if (typeof value === "string" && value.trim()) return shortValue(value)
  }
  return ""
}

const STRUCTURED_TOOL_TITLE_KEYS: Record<string, string> = {
  "Task created": "tool.panel_task.created",
  "Task resumed": "tool.panel_task.resumed",
  "Task paused": "tool.panel_task.paused",
  "Task cancelled": "tool.panel_task.cancelled",
  "Task stopped": "tool.panel_task.stopped",
  "Task completed": "tool.panel_task.completed",
  "Tasks": "tool.panel_task.tasks",
  "Mission Tasks": "tool.panel_task.mission_tasks",
  "Task dispatch evidence": "tool.panel_task.dispatch_evidence",
  "Task evidence Messages": "tool.panel_task.evidence_messages",
  "Task Artifact": "tool.panel_task.artifact",
  "Task message": "tool.panel_task.message",
  "Checks updated": "tool.panel_task.checks_updated",
  "Mission started": "tool.panel_task.mission_started",
  "Mission completed": "tool.panel_task.mission_completed",
  "Mission blocked": "tool.panel_task.mission_blocked",
  "Expert Squad": "tool.panel_task.expert_squad",
  "Multica Squads": "tool.panel_task.squads",
  "Work started": "tool.panel_task.work_started",
  "Session created": "tool.panel_task.session_created",
  "Session forked": "tool.panel_task.session_forked",
  "Session selected": "tool.panel_task.session_selected",
  "Task selected": "tool.panel_task.task_selected",
  "Interaction replied": "tool.panel_task.interaction_replied",
  "Interaction rejected": "tool.panel_task.interaction_rejected",
}

export function localizeStructuredToolTitle(rawTitle: string): string | undefined {
  const trimmed = rawTitle.trim()
  if (!trimmed) return undefined
  const directKey = STRUCTURED_TOOL_TITLE_KEYS[trimmed]
  if (directKey) return t(directKey)
  const artifactsMatch = /^Artifacts \((\d+)\)$/.exec(trimmed)
  if (artifactsMatch) {
    return t("tool.artifact_batch.artifacts_count", { count: Number(artifactsMatch[1]).toLocaleString(localeTag()) })
  }
  const queriesMatch = /^Artifact queries \((\d+)\)$/.exec(trimmed)
  if (queriesMatch) {
    return t("tool.artifact_batch.queries_count", { count: Number(queriesMatch[1]).toLocaleString(localeTag()) })
  }
  return undefined
}
