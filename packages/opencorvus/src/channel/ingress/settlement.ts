import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { MessageStore } from "@/session/message-store"
import { enqueueParts } from "./outbound"
import { Database, eq } from "@/storage/db"
import {
  ControlLeaseFenceLostError,
  acquireControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  currentControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
} from "@/engine/control-lease"
import { ChannelIngressOutcomeTable } from "../channel.sql"
import { Log } from "@/util/log"
import z from "zod"
import { type Accepted, ChannelIngressResult } from "./schema"
import { assertCurrentOwner } from "./inspection"

const log = Log.create({ service: "channel.ingress" })
export function findOutcome(requestID: string) {
  return Database.use((db) =>
    db.select().from(ChannelIngressOutcomeTable).where(eq(ChannelIngressOutcomeTable.request_id, requestID)).get(),
  )
}

export function recordOutcome(
  db: Database.TxOrDb,
  accepted: Accepted,
  result: z.output<typeof ChannelIngressResult>,
  now: number,
) {
  db.insert(ChannelIngressOutcomeTable).values({ request_id: accepted.id, result, time_created: now }).run()
  if (!accepted.project_generation) throw new Error("Delivery requires a project occurrence")
  const { channel, conversation_root, reply_to } = accepted.input
  const thread = conversation_root ?? accepted.input.thread
  if (typeof channel !== "string" || typeof thread !== "string") throw new Error("Missing accepted channel address")
  const direct = "message" in result
  const text = direct
    ? result.message
    : MessageStore.getInTransaction(db, {
        sessionID: result.control_session_id,
        messageID: result.message_id,
      })
        .parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim()
  enqueueParts(
    db,
    {
      project_id: accepted.project_id,
      project_generation: accepted.project_generation,
      platform: accepted.platform,
      channel,
      thread,
      reply_to: typeof reply_to === "string" ? reply_to : thread,
      occurrence: accepted.id,
      result_id: direct ? (result.interaction_id ?? result.kind) : result.message_id,
    },
    text,
    (result.attachments ?? [])
      .filter((item) => item.mime.startsWith("image/"))
      .map((item) => {
        const resource = attachmentNameFromUrl(item.url)
        if (resource?.projectID !== accepted.project_id) throw new Error("Invalid channel attachment identity")
        return { kind: "image" as const, ...item }
      }),
  )
}

export function settleOutcome(
  accepted: Accepted,
  raw: z.output<typeof ChannelIngressResult>,
  lease: { id: string },
  ownerOccurrenceID: string,
) {
  const result = ChannelIngressResult.parse(raw)
  return Database.immediateTransaction((db) => {
    assertCurrentOwner(accepted)
    const existing = db
      .select()
      .from(ChannelIngressOutcomeTable)
      .where(eq(ChannelIngressOutcomeTable.request_id, accepted.id))
      .get()
    if (existing) {
      if (JSON.stringify(existing.result) !== JSON.stringify(result))
        throw new Error(`Channel ingress ${accepted.id} immutable outcome conflicts with original effect`)
      return ChannelIngressResult.parse(existing.result)
    }
    const now = Date.now()
    const settlementLease = currentOriginalLease(db, accepted, lease, ownerOccurrenceID, now)
    assertControlLeaseInTransaction(db, {
      target: "effect",
      targetID: accepted.id,
      leaseID: settlementLease.id,
      ownerOccurrenceID,
      now,
    })
    recordOutcome(db, accepted, result, now)
    releaseControlLeaseInTransaction(db, {
      target: "effect",
      targetID: accepted.id,
      leaseID: settlementLease.id,
      ownerOccurrenceID,
      now,
    })
    return result
  })
}

function currentOriginalLease(
  db: Database.TxOrDb,
  accepted: Accepted,
  lease: { id: string },
  ownerOccurrenceID: string,
  now: number,
) {
  const current = currentControlLeaseInTransaction(db, "effect", accepted.id)
  if (current?.id !== lease.id || current.owner_occurrence_id !== ownerOccurrenceID)
    throw new ControlLeaseFenceLostError(`Channel ingress ${accepted.id} original lease was superseded`)
  if (current.expires_at > now) return current
  const acquired = acquireControlLeaseInTransaction(db, {
    target: "effect",
    targetID: accepted.id,
    ownerOccurrenceID,
    now,
    leaseMilliseconds: 120_000,
  })
  if (!acquired.acquired)
    throw new ControlLeaseFenceLostError(`Channel ingress ${accepted.id} settlement lease is owned by another caller`)
  return acquired.lease
}

export function endOriginalLeaseOnError(accepted: Accepted, lease: { id: string }, ownerOccurrenceID: string) {
  try {
    Database.immediateTransaction((db) => {
      const current = currentControlLeaseInTransaction(db, "effect", accepted.id)
      if (current?.id !== lease.id || current.owner_occurrence_id !== ownerOccurrenceID) return
      const now = Date.now()
      const ending = currentOriginalLease(db, accepted, lease, ownerOccurrenceID, now)
      releaseControlLeaseInTransaction(db, {
        target: "effect",
        targetID: accepted.id,
        leaseID: ending.id,
        ownerOccurrenceID,
        now,
      })
    })
  } catch (error) {
    log.warn("Channel ingress effect lease could not be ended after its original failure", {
      acceptedID: accepted.id,
      leaseID: lease.id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
