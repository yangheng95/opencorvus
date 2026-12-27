import z from "zod"
import { isDeepStrictEqual } from "node:util"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { MessageTable, ToolPartRequestTable as PartTable } from "@/session/session.sql"
import { projectToolPartInTransaction } from "@/session/tool-part-facts"
import { Message } from "@/session/message"
import { rawToolResultOutput } from "@/session/tool-result-normalization"
import { SessionWakeReason } from "@/session/wake-reason"
import { EngineTaskTable } from "@/engine/engine.sql"
import { currentMissionTasks } from "@/engine/task-scope"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import { sameTaskObservationAnchor } from "@/engine/task-observation-schema"
import { AutomationFireTable, AutomationTable } from "@/scheduler/automation.sql"
import { resolveMissionArtifactReadAcceptancesBeforeCompletion } from "@/agent/artifact-read-facts"
import type { MissionSession } from "./session"
import {
  MissionBlockActionInput,
  MissionBlockReceipt,
  MISSION_OUTCOME_TASK_LIMIT,
  MissionCompletionActionInput,
  MissionCompletionReceipt,
  MissionOutcomeFact,
  type MissionOutcomeFactValue,
} from "./completion"

export const MissionBoardLane = z.enum(["backlog", "running", "attention", "review", "completed"])

const MissionBoardProjection = z.object({
  lane: MissionBoardLane,
  pendingInteractions: z.number().int().nonnegative(),
  outcome: MissionOutcomeFact.optional(),
})

export type MissionBoardProjectionInput = {
  interruptible: boolean
  hasFailedTurn: boolean
  hasStoppedTurn?: boolean
  pendingInteractions: number
  taskActivityStates: Array<{
    activityStatus: "running" | "inactive"
    cancellationStatus: "none" | "cancelling"
  }>
  outcome?: Pick<MissionOutcomeFactValue, "kind" | "summary">
}

export type MissionBoardProjectionValue = z.infer<typeof MissionBoardProjection>

function deriveMissionBoardLane(input: MissionBoardProjectionInput): z.infer<typeof MissionBoardLane> {
  const rules: Array<{ lane: z.infer<typeof MissionBoardLane>; matches: boolean }> = [
    {
      lane: "attention",
      matches: input.pendingInteractions > 0,
    },
    { lane: "completed", matches: input.outcome?.kind === "accepted" },
    { lane: "attention", matches: input.outcome?.kind === "blocked" },
    {
      lane: "running",
      matches:
        input.interruptible ||
        input.taskActivityStates.some(
          (task) => task.activityStatus === "running" || task.cancellationStatus === "cancelling",
        ),
    },
    { lane: "attention", matches: input.hasFailedTurn || Boolean(input.hasStoppedTurn) },
    {
      lane: "review",
      matches:
        input.taskActivityStates.length > 0 &&
        input.taskActivityStates.every(
          (task) => task.activityStatus === "inactive" && task.cancellationStatus === "none",
        ),
    },
    { lane: "backlog", matches: true },
  ]
  return rules.find((rule) => rule.matches)!.lane
}

const OUTCOME_PAGE = 32

type MissionBoardOwner = Pick<MissionSession, "id" | "missionID" | "projectID">

function latestMissionInput(session: MissionBoardOwner) {
  let cursor: { timeCreated: number; id: string } | undefined
  while (true) {
    const before = cursor
    const messages = Database.use((db) =>
      db
        .select({ id: MessageTable.id, timeCreated: MessageTable.time_created, data: MessageTable.data })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.session_id, session.id),
            sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
            sql`(json_extract(${MessageTable.data}, '$.author') = 'user' OR
          json_extract(${MessageTable.data}, '$.extra.wake_reason.source') IN
          ('scheduler.automation', 'mission.operator', 'conversation.handoff', 'api.chat'))`,
            before && sql`(${MessageTable.time_created}, ${MessageTable.id}) < (${before.timeCreated}, ${before.id})`,
          ),
        )
        .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
        .limit(OUTCOME_PAGE)
        .all(),
    )
    const latestUser = messages.find((message) => {
      if (message.data.role !== "user") return false
      if (message.data.author === "user") return true
      const extra = (message.data as { extra?: { wake_reason?: unknown } }).extra
      const wake = SessionWakeReason.safeParse(extra?.wake_reason)
      if (wake.success && wake.data.source === "scheduler.automation") {
        const reason = wake.data
        const delay = Database.use((db) =>
          db
            .select({ id: AutomationFireTable.id })
            .from(AutomationFireTable)
            .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationFireTable.automation_revision_id))
            .where(
              and(
                eq(AutomationFireTable.id, reason.fireID),
                eq(AutomationTable.definition_id, reason.jobID),
                eq(AutomationTable.kind, "delay"),
                eq(AutomationTable.session_id, session.id),
                eq(AutomationTable.project_id, session.projectID),
              ),
            )
            .get(),
        )
        return delay === undefined
      }
      return wake.success && ["mission.operator", "conversation.handoff", "api.chat"].includes(wake.data.source)
    })
    if (latestUser || messages.length < OUTCOME_PAGE) return latestUser
    cursor = messages.at(-1)!
  }
}

function* missionOutcomeParts(session: MissionBoardOwner) {
  const latest = latestMissionInput(session)
  let cursor: { time: number; messageID: string; partTime: number; id: string } | undefined
  const m = MessageTable
  const p = PartTable
  while (true) {
    const before = cursor
    const rows = Database.use((db) =>
      db
        .select({
          part: p,
          messageID: m.id,
          messageTimeCreated: m.time_created,
        })
        .from(m)
        .innerJoin(p, eq(p.message_id, m.id))
        .where(
          and(
            eq(m.session_id, session.id),
            sql`json_extract(${m.data}, '$.role') = 'assistant'`,
            sql`json_extract(${p.data}, '$.tool') IN ('panel_block_mission','panel_complete_mission')`,
            latest && sql`(${m.time_created}, ${m.id}) > (${latest.timeCreated}, ${latest.id})`,
            before &&
              sql`(${m.time_created}, ${m.id}, ${p.time_created}, ${p.id}) <
          (${before.time}, ${before.messageID}, ${before.partTime}, ${before.id})`,
          ),
        )
        .orderBy(desc(m.time_created), desc(m.id), desc(p.time_created), desc(p.id))
        .limit(OUTCOME_PAGE)
        .all(),
    )
    for (const row of rows)
      yield { ...row, projected: Database.use((db) => projectToolPartInTransaction(db, row.part)) }
    if (rows.length < OUTCOME_PAGE) return
    const last = rows.at(-1)!
    cursor = {
      time: last.messageTimeCreated,
      messageID: last.messageID,
      partTime: last.part.time_created,
      id: last.part.id,
    }
  }
}

export function currentMissionOutcome(session: MissionBoardOwner): MissionOutcomeFactValue | undefined {
  const currentTasks = Database.use((db) =>
    db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(currentMissionTasks({ projectID: session.projectID, missionID: session.missionID, sessionID: session.id }))
      .limit(MISSION_OUTCOME_TASK_LIMIT + 1)
      .all(),
  )
  if (currentTasks.length > MISSION_OUTCOME_TASK_LIMIT) return
  for (const row of missionOutcomeParts(session)) {
    const part = Message.ToolPart.safeParse(row.projected)
    if (!part.success || part.data.state.status !== "completed") continue
    const blocked = part.data.tool === "panel_block_mission"
    if (!blocked && part.data.tool !== "panel_complete_mission") continue
    if (!part.data.state.input || typeof part.data.state.input !== "object" || Array.isArray(part.data.state.input))
      continue
    let decoded: unknown
    try {
      decoded = JSON.parse(rawToolResultOutput(part.data.state.output, part.data.state.metadata))
    } catch {
      continue
    }
    let inputRows: Array<{ task_id: string; evidence_read_refs: string[] }>
    let receiptRows: Array<{
      task_id: string
      evidence_locators: z.infer<typeof MissionBlockReceipt>["task_reviews"][number]["evidence_locators"]
      task_observation: z.infer<typeof MissionBlockReceipt>["task_reviews"][number]["task_observation"]
    }>
    let receipt: {
      mission_id: string
      mission_session_id: string
      assistant_message_id: string
      tool_call_id: string
      tool_part_id: string
      summary: string
      time_recorded: number
    }
    let summary: string
    let unresolvedCriteria: string[] | undefined
    if (blocked) {
      const currentInput = MissionBlockActionInput.safeParse({
        action: "block_mission",
        ...(part.data.state.input as Record<string, unknown>),
      })
      const currentReceipt = MissionBlockReceipt.safeParse(decoded)
      if (!currentInput.success || !currentReceipt.success) continue
      inputRows = currentInput.data.task_reviews
      receiptRows = currentReceipt.data.task_reviews
      receipt = currentReceipt.data
      summary = currentInput.data.summary
      unresolvedCriteria = currentInput.data.unresolved_criteria
      if (!isDeepStrictEqual(currentReceipt.data.unresolved_criteria, unresolvedCriteria)) continue
    } else {
      const currentInput = MissionCompletionActionInput.safeParse({
        action: "complete_mission",
        ...(part.data.state.input as Record<string, unknown>),
      })
      const currentReceipt = MissionCompletionReceipt.safeParse(decoded)
      if (!currentInput.success || !currentReceipt.success) continue
      inputRows = currentInput.data.task_acceptances
      receiptRows = currentReceipt.data.task_acceptances
      receipt = currentReceipt.data
      summary = currentInput.data.summary
    }
    const reviewedIDs = new Set(receiptRows.map((review) => review.task_id))
    if (
      reviewedIDs.size !== receiptRows.length ||
      reviewedIDs.size !== currentTasks.length ||
      currentTasks.some((task) => {
        const review = receiptRows.find((entry) => entry.task_id === task.id)
        const currentAnchor = currentTaskObservationAnchor(task.id)
        return !review || !currentAnchor.settled || !sameTaskObservationAnchor(review.task_observation, currentAnchor)
      })
    )
      continue
    const receiptInputRows = receiptRows.map(({ task_observation: _observation, ...review }) => review)
    const receiptByTaskID = new Map(receiptRows.map((review) => [review.task_id, review]))
    const resolvedAcceptances = resolveMissionArtifactReadAcceptancesBeforeCompletion({
      sessionID: session.id,
      assistantMessageID: row.messageID,
      toolPartID: row.part.id,
      acceptances: inputRows.map((review) => {
        const receiptReview = receiptByTaskID.get(review.task_id)
        if (!receiptReview) {
          throw new Error(`Mission outcome receipt omits Task ${review.task_id}.`)
        }
        return {
          taskID: review.task_id,
          taskObservation: receiptReview.task_observation,
          references: review.evidence_read_refs,
        }
      }),
    })
    const evidenceLocatorsByTaskID = new Map(
      resolvedAcceptances.map((acceptance) => [acceptance.taskID, acceptance.evidenceLocators]),
    )
    const canonicalInputRows = inputRows.map((review) => {
      return {
        task_id: review.task_id,
        evidence_locators: evidenceLocatorsByTaskID.get(review.task_id)!,
      }
    })
    if (
      receipt.mission_id !== session.missionID ||
      receipt.mission_session_id !== session.id ||
      receipt.assistant_message_id !== row.messageID ||
      receipt.tool_call_id !== part.data.callID ||
      receipt.tool_part_id !== row.part.id ||
      receipt.summary !== summary ||
      !isDeepStrictEqual(receiptInputRows, canonicalInputRows)
    ) {
      continue
    }
    return MissionOutcomeFact.parse({
      kind: blocked ? "blocked" : "accepted",
      messageID: row.messageID,
      toolCallID: part.data.callID,
      toolPartID: row.part.id,
      summary: receipt.summary,
      timeRecorded: receipt.time_recorded,
      ...(blocked ? { unresolvedCriteria } : {}),
    })
  }
}

export function missionBoardProjection(
  session: MissionSession,
  input: Omit<MissionBoardProjectionInput, "outcome">,
): MissionBoardProjectionValue {
  const outcome = currentMissionOutcome(session)
  return MissionBoardProjection.parse({
    lane: deriveMissionBoardLane({ ...input, outcome }),
    pendingInteractions: input.pendingInteractions,
    outcome,
  })
}
