import type { IconName } from "../components/ui/Icon"
import { shellTermination } from "@opencorvus-ai/util/shell-result"
import { localeTag, t, tc } from "./i18n"
import { continuousGoalReasonLabel } from "./continuous-goal-presentation"
import { ReadToolResultFacts, conversationToolIdentity } from "@opencorvus-ai/transport-protocol"
import {
  record,
  firstNonEmptyString,
  parseDisplayRecord,
  shortValue,
  toolNameKey,
  toolInputCommand,
  type ToolDisplayStatus,
  toolStatusLabel,
} from "./tool.values"
import { nativeFailureText } from "./tool.failure"

export function displayToolResultDetail(name: string, state: Record<string, unknown>): string {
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

export function commandExitLabel(code: number): string {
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
export function nativeToolDetail(name: string, input: Record<string, unknown>, state: Record<string, unknown>): string | undefined {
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
