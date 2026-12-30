import { localeTag, t, tc } from "./i18n"
import { extractTodos, summarizeTodos, todoProgressText } from "./todos"
import { conversationToolIdentity } from "@opencorvus-ai/transport-protocol"
import {
  record,
  singleLine,
  firstNonEmptyString,
  parseDisplayRecord,
  shortValue,
  toolNameKey,
  toolInputCommand,
  shortRelativePath,
  normalizeToolStatus,
  TODO_TOOLS,
  toolStatusLabel,
} from "./tool.values"
import { summarizeFailureMessage, toolFailurePresentation } from "./tool.failure"
import { MANAGE_TASK_ACTION_LABELS, MEMORY_ACTION_LABELS } from "./tool.catalog"
import { pathWithForwardSeparators } from "./server-path"
import {
  displayToolResultDetail,
  completedCommand,
  commandExitLabel,
  readBatchCount,
  requestedReadWindow,
  readToolResultSummary,
  nativeToolDetail,
} from "./tool.receipts"

export {
  type ToolDisplayModel,
  completedCommand,
  readBatchCount,
  requestedReadWindow,
  readToolResultSummary,
} from "./tool.receipts"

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
      case "subagent_list": {
        const { count, returned } = result
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0 &&
            typeof returned === "number" && Number.isSafeInteger(returned) && returned >= 0 && returned <= count) {
          const total = count.toLocaleString(localeTag())
          const label = tc("tool.delegate.list_count", count, { count: total })
          if (returned === count) return label
          const page = t("tool.dispatch_collection.returned_count", { returned: returned.toLocaleString(localeTag()), total })
          return label + t("card.meta_separator") + page
        }
        break
      }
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
  if (n === "panelcompletemission" || n === "panelblockmission") {
    if (status === "completed" && n === "panelblockmission") return t("tool.mission_blocker_recorded")
    if (status === "running") return singleLine(firstNonEmptyString(safeInput.summary)) || statusLabel
    return statusLabel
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
  if (n === "applypatch") {
    const identity = conversationToolIdentity(name, safeInput, safeState.metadata)
    if (identity?.kind === "patch") {
      return identity.path ? shortRelativePath(identity.path, base) : tc("tool.changed_file_count", identity.count)
    }
    const patchText = typeof safeInput.patchText === "string" ? safeInput.patchText : ""
    if (patchText) {
      const paths = new Set<string>()
      let pendingPath: string | undefined
      for (const rawLine of patchText.split(/\r?\n/)) {
        const fileMatch = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/.exec(rawLine.trim())
        if (fileMatch?.[1]?.trim()) {
          if (pendingPath) paths.add(pendingPath)
          pendingPath = fileMatch[1].trim()
          continue
        }
        const moveMatch = /^\*\*\*\s+Move to:\s*(.+)$/.exec(rawLine.trim())
        if (moveMatch?.[1]?.trim()) {
          pendingPath = moveMatch[1].trim()
        }
      }
      if (pendingPath) paths.add(pendingPath)
      if (paths.size === 1) return shortRelativePath([...paths][0]!, base)
      if (paths.size > 1) return tc("tool.changed_file_count", paths.size)
    }
    return statusLabel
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

function localizeStructuredToolTitle(rawTitle: string): string | undefined {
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
