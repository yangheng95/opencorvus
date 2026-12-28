import { Identifier } from "@/id/id"
import { Message } from "@/session/message"
import { MessageTable } from "@/session/session.sql"
import { Database, and, desc, eq, inArray, sql } from "@/storage/db"
import { currentControlLeasesInTransaction } from "@/engine/control-lease"
import {
  AutomationDefinitionTombstoneTable,
  AutomationDelaySettlementTable,
  AutomationRunReceiptTable,
  AutomationRunTable,
} from "./automation.sql"
import { SessionWakeReason } from "@/session/wake-reason"
import { currentSessionDelayDefinitionsForSessionsInTransaction } from "./automation-projection"
import { clearAutomationFireFrontierInTransaction } from "./automation-fire-frontier"

function isSteeredPrefixContinuation(
  priorIDs: readonly string[],
  acceptedInputs: readonly Message.User[],
): boolean {
  if (priorIDs.length === 0 || priorIDs.length > acceptedInputs.length) return false
  for (let i = 0; i < priorIDs.length; i++) {
    if (acceptedInputs[i]?.id !== priorIDs[i]) return false
  }
  return acceptedInputs.slice(priorIDs.length).every((user) => user.deliveryLane === "next_step")
}

function isOpenToolTurnContinuationInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  acceptedInputs: readonly Message.User[],
): boolean {
  const latest = db
    .select({ id: MessageTable.id, data: MessageTable.data, sessionID: MessageTable.session_id })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role')='assistant'`,
        sql`COALESCE(json_extract(${MessageTable.data}, '$.author'), '')!='compaction'`,
        sql`COALESCE(json_extract(${MessageTable.data}, '$.summary'), 0)!=1`,
        sql`json_extract(${MessageTable.data}, '$.error') IS NULL`,
        sql`COALESCE(json_extract(${MessageTable.data}, '$.finish'), '')!='error'`,
      ),
    )
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(1)
    .get()
  if (!latest) return false
  const info = Message.Info.parse({ ...latest.data, id: latest.id, sessionID: latest.sessionID })
  if (info.role !== "assistant" || info.finish !== "tool-calls" || info.time.completed === undefined) {
    return false
  }
  return isSteeredPrefixContinuation(Message.acceptedInputMessageIDs(info), acceptedInputs)
}

/** Resolve ordinary Session input versus one-shot delay ownership in the same
 * transaction that accepts those input Messages for an assistant Turn. */
export function settleSessionDelaysAtAssistantAcceptanceInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    assistantMessageID: string
    acceptedInputs: readonly Message.User[]
    now: number
  },
) {
  const current = currentSessionDelayDefinitionsForSessionsInTransaction(db, [input.sessionID])
  if (!current.length) return
  const acceptedInputMessageIDs = input.acceptedInputs.map(user => user.id)
  const accepted = input.acceptedInputs.map(user => {
    const wake = SessionWakeReason.safeParse(user.extra?.wake_reason)
    return wake.success ? wake.data : undefined
  })
  const isOpenToolTurnContinuation = isOpenToolTurnContinuationInTransaction(db, input.sessionID, input.acceptedInputs)
  // A due wake can already own its input batch while its run is still
  // finishing. Only a replay of that wake must match the original batch.
  const admitted = new Map(db
    .select()
    .from(AutomationDelaySettlementTable)
    .where(inArray(AutomationDelaySettlementTable.definition_id, current.map(delay => delay.definition_id)))
    .all()
    .map(row => [row.definition_id, row]))
  for (const wake of accepted) {
    if (wake?.source !== "scheduler.automation") continue
    const prior = admitted.get(wake.jobID)
    if (!prior) continue
    const matchesPrior =
      JSON.stringify(prior.accepted_input_message_ids) === JSON.stringify(acceptedInputMessageIDs) ||
      (isOpenToolTurnContinuation && isSteeredPrefixContinuation(prior.accepted_input_message_ids, input.acceptedInputs))
    if (prior.disposition !== "due_accepted" || prior.fire_id !== wake.fireID || !matchesPrior) {
      throw new Error(`Session delay ${wake.jobID} already has a conflicting assistant admission`)
    }
  }
  // Continuing an already-open tool step (with optional next_step steer) holds
  // pending/due delays behind the turn boundary rather than starting a fresh
  // ordinary turn that competes with or supersedes them.
  if (isOpenToolTurnContinuation) return
  const delays = current.filter(delay => !admitted.has(delay.definition_id))
  if (!delays.length) return
  const hasOrdinaryInput = accepted.some(wake => !wake?.source.startsWith("scheduler."))
  const definitionIDs = delays.map((delay) => delay.definition_id)
  const revisionIDs = delays.map((delay) => delay.id)
  const leases = currentControlLeasesInTransaction(db, "automation", definitionIDs)
  const runs = db.select().from(AutomationRunTable).where(inArray(AutomationRunTable.automation_revision_id, revisionIDs)).all()
  const runIDs = runs.map((run) => run.id)
  const receipts = runIDs.length
    ? db.select().from(AutomationRunReceiptTable).where(inArray(AutomationRunReceiptTable.run_id, runIDs)).all()
    : []
  const terminalRunIDs = new Set(
    receipts.filter((receipt) => receipt.outcome !== "retry_wait").map((receipt) => receipt.run_id),
  )
  const runsByRevision = Map.groupBy(runs, (run) => run.automation_revision_id)
  const pendingWakeRows = db
    .select({ id: MessageTable.id, data: MessageTable.data, sessionID: MessageTable.session_id })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, input.sessionID),
        sql`json_extract(${MessageTable.data}, '$.role')='user'`,
        sql`json_extract(${MessageTable.data}, '$.pendingDelivery')=1`,
        sql`json_extract(${MessageTable.data}, '$.extra.wake_reason.source')='scheduler.automation'`,
        inArray(sql<string>`json_extract(${MessageTable.data}, '$.extra.wake_reason.jobID')`, definitionIDs),
      ),
    )
    .all()
  const pendingWakes = pendingWakeRows.flatMap((row) => {
    const info = Message.Info.parse({ ...row.data, id: row.id, sessionID: row.sessionID })
    if (info.role !== "user") return []
    const wake = SessionWakeReason.safeParse(info.extra?.wake_reason)
    return wake.success ? [wake.data] : []
  })
  for (const delay of delays) {
    const lease = leases.get(delay.definition_id)
    const delayRuns = runsByRevision.get(delay.id) ?? []
    const wake = accepted.find(candidate =>
      candidate?.source === "scheduler.automation" &&
      candidate.jobID === delay.definition_id &&
      delayRuns.some(run => run.fire_id === candidate.fireID),
    )
    if (wake?.source === "scheduler.automation") {
      if (!lease || lease.expires_at <= input.now) {
        throw new Error(
          `Session delay ${delay.definition_id} due wake lost its Automation owner before assistant ${input.assistantMessageID} acceptance`,
        )
      }
      db.insert(AutomationDelaySettlementTable)
        .values({
          definition_id: delay.definition_id,
          disposition: "due_accepted",
          assistant_message_id: input.assistantMessageID,
          accepted_input_message_ids: acceptedInputMessageIDs,
          fire_id: wake.fireID,
          time_created: input.now,
        })
        .run()
      continue
    }
    if (!hasOrdinaryInput) continue
    if (lease && lease.expires_at > input.now) {
      throw new Error(
        `Session delay ${delay.definition_id} owns a live due occurrence; assistant ${input.assistantMessageID} must retry`,
      )
    }
    const unsettled = delayRuns.filter((run) => !terminalRunIDs.has(run.id))
    const fireIDs = [...new Set(unsettled.map((run) => run.fire_id))]
    if (fireIDs.length > 1) {
      throw new Error(`Session delay ${delay.definition_id} owns multiple unsettled due occurrences`)
    }
    const unacceptedWake = pendingWakes.some(
      (wake) =>
        wake.source === "scheduler.automation" && wake.jobID === delay.definition_id && fireIDs.includes(wake.fireID),
    )
    if (unacceptedWake) {
      throw new Error(
        `Session delay ${delay.definition_id} has a persisted due wake outside assistant ${input.assistantMessageID} accepted input batch`,
      )
    }
    db.insert(AutomationDefinitionTombstoneTable)
      .values({
        id: Identifier.deterministic(
          "automation",
          `session-delay-input-consumption-v1\0${delay.definition_id}\0${input.assistantMessageID}`,
        ),
        definition_id: delay.definition_id,
        revision: delay.revision + 1,
        time_created: input.now,
      })
      .run()
    clearAutomationFireFrontierInTransaction(db, delay.definition_id)
    for (const run of unsettled) {
      db.insert(AutomationRunReceiptTable)
        .values({
          id: Identifier.ascending("automation"),
          run_id: run.id,
          outcome: "disposition",
          disposition: "superseded",
          time_created: input.now,
        })
        .run()
    }
    db.insert(AutomationDelaySettlementTable)
      .values({
        definition_id: delay.definition_id,
        disposition: "input_accepted",
        assistant_message_id: input.assistantMessageID,
        accepted_input_message_ids: acceptedInputMessageIDs,
        fire_id: fireIDs[0] ?? null,
        time_created: input.now,
      })
      .run()
  }
}
