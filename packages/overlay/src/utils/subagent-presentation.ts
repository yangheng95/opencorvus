import type { CardNode } from "../store/card-tree"
import type { AgentActivityRecord, AgentActivityStatus } from "./agent-activity"
import type { IconName } from "../components/ui/Icon"
import { fileIconName } from "./file-icon"
import { CONVERSATION_AGENT_ACTIVITY_LIMIT } from "@opencorvus-ai/transport-protocol"
import { compareTimelineOrderKeys, requireTimelineOrderKey } from "./timeline-order"
import { describeCurrentToolPart, type ToolDisplayStatus } from "./tool"
import { distinctIdentitySuffix } from "./identity-suffix"
import { isHiddenConversationCard } from "./chat-bubble"
import { normalizeAgentRole, type AgentRole } from "./message"

const SUBAGENT_PROGRESS_CARD_PREFIX = "subagent-session:"
const SUBAGENT_PROGRESS_GRID_PREFIX = "subagent-grid:"

export interface SubagentProgressGridItem {
  id: string
  kind: "subagent-grid"
  sessionIDs: string[]
}

interface ConversationCardItem {
  id: string
  kind: "card"
  cardID: string
}

export type SubagentConversationItem = SubagentProgressGridItem | ConversationCardItem

export type SubagentProgressEvent =
  | {
      id: string
      kind: "text"
      text: string
    }
  | {
      id: string
      kind: "tool"
      icon: IconName
      label: string
      detail: string
      status?: ToolDisplayStatus
    }
  | {
      id: string
      kind: "patch"
      files: string[]
    }
  | {
      id: string
      kind: "file"
      filename: string
    }
  | {
      id: string
      kind: "error"
      text: string
    }

interface TimelineEntry {
  id: string
  kind: "card" | "subagent"
  orderKey: string
  sessionID?: string
}

function compactProgressText(value: unknown, limit = 180): string {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return ""
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 1)).trim()}…`
}

export function isSubagentActivityRecord(record: AgentActivityRecord): boolean {
  return Boolean(record.parentSessionID.trim()) && record.stage !== "orchestrator"
}

export function subagentDisplayRole(record: Pick<AgentActivityRecord, "stage" | "agentID">): AgentRole {
  const stageRole = normalizeAgentRole(record.stage)
  if (stageRole !== "assistant") return stageRole
  const agentID = String(record.agentID || "").trim()
  if (!agentID) return stageRole
  const agentRole = normalizeAgentRole(agentID)
  return agentRole === "user" ? stageRole : agentRole
}

/**
 * One record per sub-agent Session, newest occurrence first-come order.
 *
 * A Session that ran more than once carries one activity record per execution
 * occurrence, so the raw list repeats a sessionID. Every sub-agent surface is
 * keyed by Session — the selector tabs, the overflow menu, and the progress
 * grid all address one agent — so they must agree on which occurrence speaks
 * for it. That is the newest one, matching how the store resolves a Session
 * without an exact occurrence. Order follows each Session's first appearance so
 * the surfaces stay stable as later occurrences arrive.
 * Recovery may observe an older input later; its canonical timeline key still
 * precedes the reusable Session's subsequent input occurrences.
 */
function subagentSessionRecords(records: readonly AgentActivityRecord[]): AgentActivityRecord[] {
  const bySession = new Map<string, AgentActivityRecord>()
  for (const record of records) {
    if (!isSubagentActivityRecord(record)) continue
    const current = bySession.get(record.sessionID)
    if (!current) {
      bySession.set(record.sessionID, record)
      continue
    }
    const newer = compareTimelineOrderKeys(record.orderKey, current.orderKey, "subagent session occurrence") > 0
    if (newer) bySession.set(record.sessionID, record)
  }
  return [...bySession.values()]
}

export interface SubagentSessionIdentity {
  sessionID: string
  agentID: string
  memberName?: string
  capabilityLabel?: string
  suffix: string
  label: string
}

/** Disambiguate same-role Sessions using their actual identity, independent of execution status. */
export function subagentSessionIdentity(
  record: Pick<AgentActivityRecord, "sessionID" | "agentID" | "memberName">,
  records: readonly Pick<AgentActivityRecord, "sessionID" | "agentID" | "memberName">[],
): SubagentSessionIdentity {
  const memberName = record.memberName?.trim() || undefined
  const primaryName = memberName || record.agentID
  const suffix = distinctIdentitySuffix(
    record.sessionID,
    records
      .filter((peer) => (peer.memberName?.trim() || peer.agentID) === primaryName)
      .map((peer) => peer.sessionID),
  )
  const capabilityLabel = memberName && memberName !== record.agentID ? record.agentID : undefined
  return {
    sessionID: record.sessionID,
    agentID: record.agentID,
    ...(memberName ? { memberName } : {}),
    ...(capabilityLabel ? { capabilityLabel } : {}),
    suffix,
    label: suffix ? `${primaryName} · ${suffix}` : primaryName,
  }
}

export interface SubagentSessionRow extends SubagentSessionIdentity {
  activity: AgentActivityRecord
}

/** One snapshot supplies the row key, display identity and latest activity. */
export function subagentSessionRows(records: readonly AgentActivityRecord[]): SubagentSessionRow[] {
  const sessions = subagentSessionRecords(records)
  return sessions.map((activity) => ({ ...subagentSessionIdentity(activity, sessions), activity }))
}

export function subagentProgressCardID(sessionID: string): string {
  const value = String(sessionID || "").trim()
  if (!value) throw new Error("subagent progress card requires a sessionID")
  return `${SUBAGENT_PROGRESS_CARD_PREFIX}${value}`
}

export function subagentSessionIDFromProgressCardID(cardID: string): string | undefined {
  return cardID.startsWith(SUBAGENT_PROGRESS_CARD_PREFIX)
    ? cardID.slice(SUBAGENT_PROGRESS_CARD_PREFIX.length) || undefined
    : undefined
}

function subagentProgressGridID(sessionID: string): string {
  return `${SUBAGENT_PROGRESS_GRID_PREFIX}${sessionID}`
}

export function buildSubagentConversationItems(input: {
  order: string[]
  cards: Record<string, CardNode>
  records: AgentActivityRecord[]
}): SubagentConversationItem[] {
  const records = subagentSessionRecords(input.records)
  const recordsBySession = new Map(records.map((record) => [record.sessionID, record]))
  const timeline: TimelineEntry[] = []
  const appendCard = (cardID: string) => {
    const card = input.cards[cardID]
    if (!card) throw new Error(`subagent conversation projection references missing card ${cardID}`)
    if (isHiddenConversationCard(card, input.cards)) {
      for (const childID of card.childIDs) appendCard(childID)
      return
    }
    timeline.push({
      id: cardID,
      kind: "card",
      orderKey: requireTimelineOrderKey(card.orderKey, `conversation card ${cardID}`),
    })
  }
  for (const cardID of input.order) {
    const card = input.cards[cardID]
    if (!card) throw new Error(`subagent conversation projection references missing card ${cardID}`)
    if (card.sessionID && recordsBySession.has(card.sessionID)) {
      // The progress tile replaces the member's transcript, while its real
      // interaction children retain their own timeline and reply surface.
      for (const childID of card.childIDs) appendCard(childID)
      continue
    }
    appendCard(cardID)
  }
  for (const record of records) {
    timeline.push({
      id: subagentProgressCardID(record.sessionID),
      kind: "subagent",
      orderKey: requireTimelineOrderKey(record.orderKey, `subagent session ${record.sessionID}`),
      sessionID: record.sessionID,
    })
  }
  timeline.sort((left, right) => compareTimelineOrderKeys(left.orderKey, right.orderKey, "subagent progress grid"))

  const items: SubagentConversationItem[] = []
  let pendingSessionIDs: string[] = []
  const flushGrid = () => {
    if (pendingSessionIDs.length === 0) return
    items.push({
      id: subagentProgressGridID(pendingSessionIDs[0]!),
      kind: "subagent-grid",
      sessionIDs: pendingSessionIDs,
    })
    pendingSessionIDs = []
  }
  for (const entry of timeline) {
    if (entry.kind === "subagent") {
      if (!entry.sessionID) throw new Error(`subagent timeline entry ${entry.id} is missing sessionID`)
      pendingSessionIDs.push(entry.sessionID)
      if (pendingSessionIDs.length === 8) flushGrid()
      continue
    }
    flushGrid()
    items.push({ id: entry.id, kind: "card", cardID: entry.id })
  }
  flushGrid()
  return items
}

export function subagentProgressEvents(input: {
  record: AgentActivityRecord
  directory: string
}): SubagentProgressEvent[] {
  const events: SubagentProgressEvent[] = []
  for (let index = 0; index < input.record.activity.length; index += 1) {
    const part = input.record.activity[index]
    const id = String(part?.id || `${input.record.sessionID}:${index}`)
    if (part?.type === "text") {
      const text = compactProgressText(part.text)
      if (text) events.push({ id, kind: "text", text })
      continue
    }
    if (part?.type === "tool") {
      const display = describeCurrentToolPart([part], input.directory)
      if (!display) throw new Error(`subagent progress tool ${id} could not be described`)
      events.push({
        id,
        kind: "tool",
        icon: display.icon,
        label: display.label,
        detail: display.status === "pending" ? "" : compactProgressText(display.detail, 120),
        status: display.status,
      })
      continue
    }
    if (part?.type === "patch") {
      const files = Array.isArray(part.files)
        ? part.files
            .map((file: unknown) => {
              if (!file || typeof file !== "object") return compactProgressText(file, 96)
              const entry = file as Record<string, unknown>
              return compactProgressText(entry.file || entry.path || entry.filename, 96)
            })
            .filter(Boolean)
        : []
      if (files.length > 0) events.push({ id, kind: "patch", files })
      continue
    }
    if (part?.type === "file") {
      const filename = compactProgressText(part.filename, 120)
      if (filename) events.push({ id, kind: "file", filename })
      continue
    }
    if (part?.type === "part-error") {
      const text = compactProgressText(part.message || part.title, 160)
      if (text) events.push({ id, kind: "error", text })
    }
  }
  if (input.record.status === "error" && input.record.errorReason) {
    events.push({
      id: `${input.record.sessionID}:error`,
      kind: "error",
      text: compactProgressText(input.record.errorReason, 160),
    })
  }
  return events.slice(-CONVERSATION_AGENT_ACTIVITY_LIMIT)
}

interface SubagentStatusLine {
  text: string
  tone: "neutral" | "error"
  mono?: boolean
  icon?: IconName
}

export interface SubagentRowSummary {
  objective: string
  primary: SubagentStatusLine
  secondary: SubagentStatusLine | null
}

export interface SubagentStatusCounts {
  total: number
  running: number
  pending: number
  idle: number
  completed: number
  error: number
  skipped: number
}

const CANONICAL_DISPATCH_SECTIONS: readonly RegExp[] = [
  /^#{1,3}\s+Current(?:\s+\w+)*\s+guidance\s*$/i,
  /^#{1,3}\s+Delegated instruction\s*$/i,
  /^#{1,3}\s+Why this was dispatched\s*$/i,
  /^#{1,3}\s+Request\s*$/i,
]

const DISPATCH_BOILERPLATE_LINES: readonly RegExp[] = [
  /^Complete the following delegated instruction using the capabilities exposed in this session\.?$/i,
  /^Continue the existing physical worker Session\b/i,
  /^Execute this independent responsibility within the fixed Task capability authority\b/i,
  /^Implement this request, verify it, and finish with a visible assistant message\.?$/i,
  /^Semantic authority follows real participant provenance\b/i,
  /^Task request:\s*$/i,
  /^Incremental continuation$/i,
  /^Initial responsibility authority$/i,
  /^Delegation$/i,
]

function cleanHeadlineLine(line: string): string {
  const trimmed = line.trim()
  if (!trimmed) return ""
  if (/^```/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) return ""
  if (/^<\/?[a-zA-Z][\w-]*(\s[^>]*)?>$/.test(trimmed)) return ""
  const withoutMarkup = trimmed
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim()
  if (!withoutMarkup) return ""
  if (/^Title:\s+/i.test(withoutMarkup)) {
    return withoutMarkup.replace(/^Title:\s+/i, "").trim()
  }
  if (/^[a-z0-9_]+:\s+\S/.test(withoutMarkup)) return ""
  if (DISPATCH_BOILERPLATE_LINES.some((pattern) => pattern.test(withoutMarkup))) return ""
  return withoutMarkup
}

function firstMeaningfulLine(lines: readonly string[]): string {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (/^```/.test(trimmed)) {
      let closing = -1
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^```/.test(lines[j]!.trim())) {
          closing = j
          break
        }
      }
      if (closing !== -1) i = closing
      continue
    }
    const cleaned = cleanHeadlineLine(line)
    if (cleaned) return cleaned
  }
  return ""
}

function extractCanonicalDispatchSection(lines: readonly string[], headingPattern: RegExp): string[] | null {
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (!headingPattern.test(trimmed)) continue
    const headingMatch = trimmed.match(/^(#{1,6})\s+/)
    const level = headingMatch ? headingMatch[1]!.length : 2
    const body: string[] = []
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j]!
      const nextHeading = next.trim().match(/^(#{1,6})\s+/)
      if (nextHeading && nextHeading[1]!.length <= level) break
      body.push(next)
    }
    return body
  }
  return null
}

export function subagentTaskObjective(
  record: Pick<AgentActivityRecord, "inputPreview">,
): string {
  const raw = String(record.inputPreview?.text || "")
  if (!raw.trim()) return ""
  const lines = raw.split(/\r?\n/)
  for (const headingPattern of CANONICAL_DISPATCH_SECTIONS) {
    const section = extractCanonicalDispatchSection(lines, headingPattern)
    if (!section) continue
    const text = section.join("\n").trim()
    if (text) return text
  }
  return raw.trim()
}

export function subagentTaskHeadline(
  record: Pick<AgentActivityRecord, "inputPreview">,
  limit = 140,
): string {
  const raw = String(record.inputPreview?.text || "")
  if (!raw.trim()) return ""
  const lines = raw.split(/\r?\n/)
  for (const headingPattern of CANONICAL_DISPATCH_SECTIONS) {
    const section = extractCanonicalDispatchSection(lines, headingPattern)
    if (!section) continue
    const picked = firstMeaningfulLine(section)
    if (picked) return compactProgressText(picked, limit)
  }
  const picked = firstMeaningfulLine(lines)
  return picked ? compactProgressText(picked, limit) : ""
}

function subagentLatestStatusLine(
  events: readonly SubagentProgressEvent[],
  status: AgentActivityStatus,
  formatEditedFiles: (files: string) => string,
): SubagentStatusLine | null {
  if (events.length === 0) return null
  const formatEvent = (event: SubagentProgressEvent): SubagentStatusLine => {
    if (event.kind === "error") return { text: event.text, tone: "error" }
    if (event.kind === "tool") {
      const joined = event.detail ? `${event.label} · ${event.detail}` : event.label
      return { text: compactProgressText(joined, 140), tone: "neutral", mono: true, icon: event.icon }
    }
    if (event.kind === "patch") {
      return {
        text: compactProgressText(formatEditedFiles(event.files.join(", ")), 140),
        tone: "neutral",
        mono: true,
        icon: "edit",
      }
    }
    if (event.kind === "file") {
      return { text: compactProgressText(event.filename, 140), tone: "neutral", mono: true, icon: fileIconName(event.filename) }
    }
    return { text: compactProgressText(event.text, 160), tone: "neutral" }
  }

  if (status === "error") {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i]!.kind === "error") return formatEvent(events[i]!)
    }
  }
  if (status === "running" || status === "pending") {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]!
      if (event.kind === "tool" && event.status === "running") return formatEvent(event)
    }
    return formatEvent(events[events.length - 1]!)
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!
    if (event.kind === "text" || event.kind === "error") return formatEvent(event)
  }
  return formatEvent(events[events.length - 1]!)
}

export function subagentRowPresentation(input: {
  record: Pick<AgentActivityRecord, "status" | "inputPreview">
  events: readonly SubagentProgressEvent[]
  formatEditedFiles: (files: string) => string
  emptyLabel: string
  limit?: number
}): SubagentRowSummary {
  const limit = input.limit ?? 150
  const objective = subagentTaskHeadline(input.record, 260)
  const shortObjective = objective ? compactProgressText(objective, limit) : ""
  const latest = subagentLatestStatusLine(input.events, input.record.status, input.formatEditedFiles)
  const fallbackLine: SubagentStatusLine = { text: input.emptyLabel, tone: "neutral" }

  if (input.record.status === "error") {
    if (shortObjective) {
      return {
        objective,
        primary: { text: shortObjective, tone: "neutral" },
        secondary: latest && latest.text !== shortObjective ? latest : null,
      }
    }
    return {
      objective,
      primary: latest ?? fallbackLine,
      secondary: null,
    }
  }

  if (input.record.status === "running" || input.record.status === "pending" || input.record.status === "idle") {
    if (shortObjective) {
      return {
        objective,
        primary: { text: shortObjective, tone: "neutral" },
        secondary: latest && latest.text !== shortObjective ? latest : null,
      }
    }
    return {
      objective,
      primary: latest ?? fallbackLine,
      secondary: null,
    }
  }

  // Completed / stopped / unobserved: lead with the agent's concrete conclusion
  // when available, then fall back to its parsed delegated objective so every
  // finished row stays uniform, scannable, and never blank.
  if (latest && latest.tone === "neutral" && !latest.mono) {
    return {
      objective,
      primary: { ...latest, text: compactProgressText(latest.text, limit) },
      secondary: null,
    }
  }
  if (shortObjective) {
    return {
      objective,
      primary: { text: shortObjective, tone: "neutral" },
      secondary: null,
    }
  }
  return {
    objective,
    primary: latest ? { ...latest, text: compactProgressText(latest.text, limit) } : fallbackLine,
    secondary: null,
  }
}

export function subagentElapsedDurationMs(
  record: Pick<AgentActivityRecord, "status" | "startedAt" | "completedAt" | "lastObservedAt">,
  nowMs: number,
): number | null {
  const start = Number(record.startedAt)
  if (!Number.isFinite(start) || start <= 0) return null
  if (record.status === "completed" || record.status === "error" || record.status === "skipped") {
    const end = Number(record.completedAt ?? record.lastObservedAt ?? 0)
    if (!Number.isFinite(end) || end < start) return null
    return Math.max(0, end - start)
  }
  if (record.status === "running" || record.status === "pending" || record.status === "idle") {
    if (!Number.isFinite(nowMs) || nowMs < start) return null
    return Math.max(0, nowMs - start)
  }
  return null
}

export function summarizeSubagentStatuses(
  rows: readonly Pick<SubagentSessionRow, "activity">[],
): SubagentStatusCounts {
  const counts: SubagentStatusCounts = {
    total: rows.length,
    running: 0,
    pending: 0,
    idle: 0,
    completed: 0,
    error: 0,
    skipped: 0,
  }
  for (const row of rows) {
    const status = row.activity.status
    if (status === "running") counts.running += 1
    else if (status === "pending") counts.pending += 1
    else if (status === "idle") counts.idle += 1
    else if (status === "completed") counts.completed += 1
    else if (status === "error") counts.error += 1
    else if (status === "skipped") counts.skipped += 1
  }
  return counts
}

export function subagentGridItemForSession(
  items: SubagentConversationItem[],
  sessionID: string,
): SubagentProgressGridItem | undefined {
  return items.find(
    (item): item is SubagentProgressGridItem => item.kind === "subagent-grid" && item.sessionIDs.includes(sessionID),
  )
}
