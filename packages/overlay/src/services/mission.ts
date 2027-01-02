// ── Mission Service ──
//
// Thin client over the server APIs the Mission activity calls: the Mission
// agent wake, Mission ledger, and task bindings. Every helper returns
// the parsed JSON body and lets failures propagate as ApiError; the page
// renders explicit error states (template §14 — no silent fallbacks).
//
// The Mission activity reads the same task sources as the panel — boardStore
// for tasks, settingsStore for the active directory — so this service does
// not duplicate task storage.

import type {
  MissionCreateDraftData,
  MissionCreateDraftResponse,
  MissionDispatchData,
  MissionDispatchResponse,
  MissionEditDraftData,
  MissionEditDraftResponse,
  MissionListResponse,
  MissionRenameResponse,
  MissionSetArchivedResponse,
  MissionStatusResponse,
  MissionWakeData,
  MissionWakeResponse,
} from "@opencorvus-ai/sdk"
import {
  TaskArchiveRequestBody,
  TaskCancellationRequestBody,
  ExecutionStopRequestBody,
  type TaskCancellationRequestBody as TaskCancellationRequestBodyValue,
} from "@opencorvus-ai/transport-protocol"
import { apiJson, ApiError, assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent, serverSettledRequest, type ApiAuthority } from "./api"
import { matchesArchiveState, settleArchiveState, requestDeletion, type ArchiveDeletionOptions } from "./archive-state"
import { settleMutationReceipt } from "./mutation-receipt"
import { loadWorkLedgerSelection, verifyWorkLedgerArchiveState } from "./work-ledger"
import { projectDirectoryKey } from "../utils/project-directory"
import { composerSubmission } from "./composer-draft"
import type { DownloadBlobOutcome } from "./file-download"
import { downloadZipArchive } from "./project-archive"
import type { BoardSource } from "../store/board"
import type { WorkLedgerStreamEvent } from "./sse"
import { randomUUID } from "../utils/random-id"

// Mission input — dispatch a reviewed draft or wake an ordinary Mission
// session for one mission. The generated SDK body is the request contract;
// the Overlay adds only transport ownership fields.
type MissionWakeBody = MissionWakeData["body"]
export type MissionWakeInput = MissionWakeBody & {
  reviewedRequest?: string
  retainedSubmission?: string
  authority?: ApiAuthority
  /** Project directory that owns the Mission session and wake request. */
  directory: string
  signal?: AbortSignal
  composerDraftKey?: string
  onDispatch?: (requestID: string | undefined) => void
  onAccepted?: () => void
}

export type MissionWakeResult = MissionWakeResponse
type MissionDraftBody = MissionCreateDraftData["body"]
export type MissionDraftInput = MissionDraftBody & {
  authority?: ApiAuthority
  directory: string
  signal?: AbortSignal
}

export interface ActiveMissionHandoff extends MissionWakeResult {
  callerSessionID: string
  callerExperience: "chat" | "work"
  directory: string
}

export function activeMissionHandoff(
  event: WorkLedgerStreamEvent,
  selectedSource: BoardSource | null,
): ActiveMissionHandoff | null {
  if (event.type !== "work-ledger.mission-handoff") return null
  if (
    selectedSource?.kind !== "session" ||
    selectedSource.sessionKind !== "conversation" ||
    selectedSource.id !== event.callerSessionID ||
    selectedSource.experience !== event.callerExperience
  ) {
    return null
  }
  return {
    missionID: event.missionID,
    sessionID: event.sessionID,
    callerSessionID: event.callerSessionID,
    callerExperience: event.callerExperience,
    directory: event.directory,
    created: true,
    productPillar: event.callerExperience === "work" ? "work" : "code",
  }
}

type ListedMission = MissionListResponse[number]
export type MissionTask = ListedMission["tasks"][number] & {
  latestTurnFailed?: boolean
  latestTurnStopped?: boolean
}
export type MissionRecord = Omit<ListedMission, "tasks"> & {
  latestTurnFailed?: boolean
  latestTurnStopped?: boolean
  requestText?: string
  tasks: MissionTask[]
}
export type MissionBoardLane = MissionRecord["boardLane"]
export type MissionBoardCounts = Record<MissionBoardLane, number>

export const MISSION_BOARD_LANES: readonly MissionBoardLane[] = [
  "backlog",
  "running",
  "attention",
  "review",
  "completed",
]

export function missionSearchParts(mission: MissionRecord, projectName: string | undefined): readonly unknown[] {
  return [
    mission.title,
    mission.missionID,
    mission.sessionID,
    mission.directory,
    mission.directory.replaceAll("\\", "/"),
    projectName,
    mission.pendingPrompt?.text,
    mission.requestText,
    mission.outcome?.summary,
    ...(mission.outcome?.kind === "blocked" ? mission.outcome.unresolvedCriteria : []),
  ]
}

export function missionBoardCounts(records: readonly MissionRecord[]): MissionBoardCounts {
  return records.reduce<MissionBoardCounts>(
    (counts, record) => {
      counts[record.boardLane] += 1
      return counts
    },
    { backlog: 0, running: 0, attention: 0, review: 0, completed: 0 },
  )
}

export type MissionStatusSnapshot = MissionStatusResponse

export interface MissionActionTarget {
  authority?: ApiAuthority
  missionID: string
  directory: string
}

type MissionDraftTarget = MissionActionTarget & { sessionID: string }

export type MissionDraftEditInput = MissionEditDraftData["body"] & MissionDraftTarget

export const MISSION_DRAFT_MAX_LENGTH = 32_000

export function isMissionDraftEditDirty(request: string, expectedRequest: string | undefined): boolean {
  return request.trim() !== (expectedRequest ?? "").trim()
}

export type MissionDraftEditValidationIssue = "empty" | "too_long" | "unchanged" | "blocked"

export function missionDraftEditValidationIssue(input: {
  request: string
  expectedRequest: string | undefined
  saving: boolean
  connectionChanged: boolean
  requiresReview: boolean
}): MissionDraftEditValidationIssue | undefined {
  if (input.saving || input.connectionChanged || input.requiresReview) return "blocked"
  const trimmed = input.request.trim()
  if (!trimmed) return "empty"
  if (trimmed.length > MISSION_DRAFT_MAX_LENGTH) return "too_long"
  if (!isMissionDraftEditDirty(input.request, input.expectedRequest)) return "unchanged"
  return undefined
}

export function canSaveMissionDraftEdit(input: {
  request: string
  expectedRequest: string | undefined
  saving: boolean
  connectionChanged: boolean
  requiresReview: boolean
}): boolean {
  return missionDraftEditValidationIssue(input) === undefined
}

export class MissionDraftEditUnconfirmedError extends AggregateError {
  override readonly name = "MissionDraftEditUnconfirmedError"

  constructor(receiptError: unknown, verificationError: unknown) {
    super([receiptError, verificationError], "The Mission draft save could not be confirmed.")
  }
}

export interface MissionStatusRequest {
  authority?: ApiAuthority
  missionID: string
  directory: string
  signal?: AbortSignal
}

export async function loadMissions(
  opts: {
    authority?: ApiAuthority
    directory?: string
    search?: string
    limit?: number
    cursorUpdated?: number
    cursorSessionID?: string
    archived?: boolean
    signal?: AbortSignal
  } = {},
): Promise<MissionRecord[]> {
  const params = new URLSearchParams()
  if (opts.directory) params.set("directory", opts.directory)
  if (opts.search) params.set("search", opts.search)
  if (typeof opts.limit === "number") params.set("limit", String(opts.limit))
  if (typeof opts.cursorUpdated === "number") params.set("cursorUpdated", String(opts.cursorUpdated))
  if (opts.cursorSessionID) params.set("cursorSessionID", opts.cursorSessionID)
  if (typeof opts.archived === "boolean") params.set("archived", String(opts.archived))
  const suffix = params.toString() ? `?${params.toString()}` : ""
  const data = await apiJson<MissionRecord[]>(`mission${suffix}`, { signal: opts.signal, authority: opts.authority })
  if (!Array.isArray(data)) {
    throw new Error(
      `loadMissions: server returned non-array body (got ${typeof data}). Server contract has drifted from MissionRecord[].`,
    )
  }
  for (const mission of data) {
    if (mission.requestText !== undefined && typeof mission.requestText !== "string") {
      throw new TypeError("loadMissions: invalid requestText")
    }
    if ([mission, ...mission.tasks].some(item =>
      (item.latestTurnFailed !== undefined && typeof item.latestTurnFailed !== "boolean") ||
      (item.latestTurnStopped !== undefined && typeof item.latestTurnStopped !== "boolean"))) {
      throw new TypeError("loadMissions: invalid latestTurn outcome flags")
    }
  }
  return data
}

export async function loadMissionStatus(input: MissionStatusRequest): Promise<MissionStatusSnapshot> {
  const missionID = input.missionID.trim()
  const directory = input.directory.trim()
  if (!missionID || !directory) throw new Error("loadMissionStatus: missionID and directory are required")
  const params = new URLSearchParams({ directory })
  return await apiJson<MissionStatusResponse>(`mission/${encodeURIComponent(missionID)}/status?${params.toString()}`, {
    authority: input.authority,
    signal: input.signal,
  })
}

// An accepted dispatch can consume the draft before the client gets its receipt.
// Only an exact retry of that submission may reuse the reviewed request.
function retainedDispatchRequest(serialized: string | undefined, body: MissionWakeBody) {
  if (!serialized || !body.missionID) return
  let prior: unknown
  try { prior = JSON.parse(serialized) } catch { return }
  if (!Array.isArray(prior) || typeof prior[0] !== "string") return
  if (serialized === JSON.stringify([prior[0], body])) return prior[0]
}

export async function wakeMission(input: MissionWakeInput): Promise<MissionWakeResult> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const directory = input.directory.trim()
  if (!directory) throw new Error("wakeMission: directory is required")
  const text = input.text.trim()
  if (!text) throw new Error("wakeMission: text is required")
  const body: MissionWakeBody = {
    text,
    ...(input.requestID !== undefined ? { requestID: input.requestID } : {}),
    productPillar: input.productPillar,
    ...(input.missionID ? { missionID: input.missionID } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.variant !== undefined ? { variant: input.variant } : {}),
    ...(input.expertSquadIDs !== undefined ? { expertSquadIDs: input.expertSquadIDs } : {}),
    ...(input.attachments?.length
      ? {
          attachments: input.attachments.map((attachment) => ({
            mime: attachment.mime,
            ...("data" in attachment ? { data: attachment.data } : { url: attachment.url }),
            ...(attachment.filename !== undefined ? { filename: attachment.filename } : {}),
          })),
        }
      : {}),
  } satisfies MissionWakeBody
  const reviewed = input.reviewedRequest ?? retainedDispatchRequest(input.retainedSubmission, body)
  if (input.requestID === undefined) {
    body.requestID = input.composerDraftKey
      ? (await composerSubmission(input.composerDraftKey, JSON.stringify(reviewed ? [reviewed, body] : body))).messageID
      : randomUUID()
  }
  assertApiAuthorityCurrent(authority)
  if (input.signal?.aborted) throw input.signal.reason ?? new DOMException("Mission request aborted", "AbortError")
  const params = new URLSearchParams({ directory })
  input.onDispatch?.(body.requestID)
  if (body.missionID && reviewed) {
    const result = await dispatchMission({
      authority,
      directory,
      missionID: body.missionID,
      expectedRequest: reviewed,
      supplement: { text, attachments: body.attachments },
      signal: input.signal,
    }, body.model, body.requestID, body.variant)
    input.onAccepted?.()
    return result
  }
  const result = await apiJson<MissionWakeResponse>(
    `mission/wake?${params.toString()}`,
    serverSettledRequest({
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: input.signal,
    }),
  )
  input.onAccepted?.()
  return result
}

export async function createMissionDraft(input: MissionDraftInput): Promise<MissionCreateDraftResponse> {
  const directory = input.directory.trim()
  const title = input.title.trim()
  const request = input.request.trim()
  if (!directory || !title || !request) {
    throw new Error("createMissionDraft: directory, title, and request are required")
  }
  const body = {
    title,
    request,
    productPillar: input.productPillar,
    ...(input.requestID !== undefined ? { requestID: input.requestID } : {}),
    ...(input.expertSquadIDs !== undefined ? { expertSquadIDs: input.expertSquadIDs } : {}),
  } satisfies MissionDraftBody
  const params = new URLSearchParams({ directory })
  return await apiJson<MissionCreateDraftResponse>(
    `mission/draft?${params.toString()}`,
    serverSettledRequest({
      authority: input.authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: input.signal,
    }),
  )
}

export async function dispatchMission(
  target: MissionActionTarget & {
    expectedRequest: string
    supplement?: NonNullable<MissionDispatchData["body"]>["supplement"]
    signal?: AbortSignal
  },
  model?: string,
  requestID?: string,
  variant?: string | null,
): Promise<MissionDispatchResponse> {
  const body = {
    expectedRequest: target.expectedRequest,
    ...(target.supplement && { supplement: target.supplement }),
    ...(requestID !== undefined ? { requestID } : {}),
    ...(model?.trim() ? { model: model.trim() } : {}),
    ...(variant !== undefined ? { variant } : {}),
  } satisfies NonNullable<MissionDispatchData["body"]>
  return await apiJson<MissionDispatchResponse>(
    missionActionPath(target, "/dispatch"),
    serverSettledRequest({
      authority: target.authority,
      signal: target.signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  )
}

async function readMissionDraft(target: MissionDraftTarget & { signal?: AbortSignal }) {
  const missionID = target.missionID.trim()
  const sessionID = target.sessionID.trim()
  const directory = target.directory.trim()
  const row = await loadWorkLedgerSelection({
    kind: "session", id: sessionID, directory, authority: target.authority ?? captureApiAuthority(), signal: target.signal,
  })
  if (
    row.kind !== "mission" || row.missionID !== missionID || row.sessionID !== sessionID ||
    projectDirectoryKey(row.directory) !== projectDirectoryKey(directory)
  ) throw new Error("The draft check returned a different Mission identity.")
  return row
}

export async function loadEditableMissionDraft(target: MissionDraftTarget & { signal?: AbortSignal }): Promise<string> {
  const row = await readMissionDraft(target)
  if (row.archived !== undefined || !row.pendingPromptText) {
    throw new Error("The selected Mission no longer has an editable draft.")
  }
  return row.pendingPromptText
}

export async function editMissionDraft(input: MissionDraftEditInput): Promise<string> {
  const request = input.request.trim()
  const sessionID = input.sessionID.trim()
  if (!request || request.length > 32000 || !input.expectedRequest || input.expectedRequest.length > 32000) {
    throw new Error("editMissionDraft: request and expectedRequest must contain 1-32000 characters")
  }
  if (!sessionID) throw new Error("editMissionDraft: sessionID is required")
  const authority = input.authority ?? captureApiAuthority()
  const missionID = input.missionID.trim()
  const directory = input.directory.trim()
  const path = missionActionPath({ missionID, directory }, "/draft")
  const directoryKey = projectDirectoryKey(directory)
  return await settleMutationReceipt({
    authority,
    write: async () => {
      const receipt = await apiJson<MissionEditDraftResponse>(path, serverSettledRequest({
        authority,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request, expectedRequest: input.expectedRequest } satisfies MissionEditDraftData["body"]),
      }))
      if (
        receipt?.missionID !== missionID || receipt.sessionID !== sessionID ||
        typeof receipt.directory !== "string" || projectDirectoryKey(receipt.directory) !== directoryKey ||
        receipt.pendingPrompt?.text !== request || typeof receipt.title !== "string"
      ) throw new Error("The Mission draft receipt does not confirm the selected request.")
      return receipt.title
    },
    verify: async () => {
      const row = await readMissionDraft({ missionID, sessionID, directory, authority })
      if (row.pendingPromptText !== request) throw new Error("The current Mission draft does not contain the submitted request.")
      return row.title
    },
    UnconfirmedError: MissionDraftEditUnconfirmedError,
  })
}

function missionActionPath(target: MissionActionTarget, suffix = ""): string {
  const missionID = target.missionID.trim()
  const directory = target.directory.trim()
  if (!missionID || !directory) {
    throw new Error("missionActionPath: missionID and directory are required")
  }
  const params = new URLSearchParams({ directory })
  return `mission/${encodeURIComponent(missionID)}${suffix}?${params.toString()}`
}

export async function renameMission(target: MissionActionTarget, title: string): Promise<MissionRenameResponse> {
  const trimmed = title.trim()
  if (!trimmed || trimmed.length > 200) {
    throw new Error("renameMission: missionID, directory, and 1-200 character title are required")
  }
  return await apiJson<MissionRenameResponse>(missionActionPath(target, "/title"), {
    authority: target.authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: trimmed }),
  })
}

function isMissionAbortClosingError(error: unknown, missionID: string): boolean {
  if (!(error instanceof ApiError) || error.status !== 409) return false
  if (!error.body || typeof error.body !== "object") return false
  const body = error.body as { name?: unknown; data?: { missionID?: unknown; source?: unknown } }
  if (body.name !== "MissionExecutionClosingError") return false
  const data = body.data
  if (!data || typeof data !== "object") return false
  if (data.source !== "mission.abort") return false
  return typeof data.missionID !== "string" || data.missionID === missionID
}

export async function abortMission(
  target: MissionActionTarget,
  provenance: ExecutionStopRequestBody,
): Promise<boolean> {
  const body = ExecutionStopRequestBody.parse(provenance)
  try {
    return (await apiJson(missionActionPath(target, "/abort"), {
      authority: target.authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })) as boolean
  } catch (error) {
    if (!isMissionAbortClosingError(error, target.missionID)) throw error
    // The Mission stop was durably recorded as closing and is awaiting lease
    // handoff; poll briefly so callers refresh directly into the settled state
    // instead of displaying a contradictory retry failure dialog.
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      if (target.authority && !isApiAuthorityCurrent(target.authority)) return true
      try {
        const status = await apiJson<MissionStatusResponse>(missionActionPath(target, "/status"), {
          authority: target.authority,
        })
        if (status.status !== "running") return true
      } catch {
        break
      }
    }
    return true
  }
}

export async function deleteMission(
  target: MissionActionTarget & ArchiveDeletionOptions & { authority: ApiAuthority },
  provenance: TaskCancellationRequestBodyValue,
): Promise<boolean> {
  const body = TaskCancellationRequestBody.parse(provenance)
  try {
    const receipt = await requestDeletion(missionActionPath(target), target.authority, target, body)
    if (receipt !== true) throw new Error("The Mission deletion receipt is invalid.")
    return receipt
  } catch (error) {
    if (body.surface === "overlay.archive_panel" && error instanceof ApiError && error.status === 404) return true
    throw error
  }
}

type MissionArchiveTarget = MissionActionTarget & { sessionID: string }

export function setMissionArchived(
  target: MissionArchiveTarget,
  archived: true,
  provenance: TaskCancellationRequestBodyValue,
): Promise<void>
export function setMissionArchived(target: MissionArchiveTarget, archived: false): Promise<void>
export async function setMissionArchived(
  target: MissionArchiveTarget,
  archived: boolean,
  provenance?: TaskCancellationRequestBodyValue,
): Promise<void> {
  const authority = target.authority ?? captureApiAuthority()
  const missionID = target.missionID.trim()
  const sessionID = target.sessionID.trim()
  const directory = target.directory.trim()
  if (!sessionID) throw new Error("setMissionArchived: sessionID is required")
  const owner = { missionID, directory, authority }
  const path = missionActionPath(owner, "/archive")
  const body = TaskArchiveRequestBody.parse(archived
    ? { archived, ...TaskCancellationRequestBody.parse(provenance) }
    : { archived })
  const request = {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  } satisfies Parameters<typeof apiJson>[1]
  await settleArchiveState({
    authority,
    write: async () => {
      const receipt = await apiJson<MissionSetArchivedResponse>(path, archived ? serverSettledRequest(request) : request)
      if (
        receipt?.missionID !== missionID ||
        receipt.sessionID !== sessionID ||
        typeof receipt.directory !== "string" ||
        projectDirectoryKey(receipt.directory) !== projectDirectoryKey(directory) ||
        !matchesArchiveState(receipt.archived, archived)
      ) {
        throw new Error("The Mission archive receipt does not confirm the requested state for the selected Mission.")
      }
    },
    verify: () => verifyWorkLedgerArchiveState({ kind: "mission", ...owner, sessionID, archived }),
  })
}

export async function downloadMissionProjectArchive(target: MissionActionTarget): Promise<DownloadBlobOutcome> {
  return downloadZipArchive({
    path: missionActionPath(target, "/project-archive"),
  })
}
