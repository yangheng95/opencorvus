import z from "zod"
import { randomUUID } from "node:crypto"
import { sql } from "drizzle-orm"
import { findInteraction } from "@/engine/store"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { Database, and, eq } from "@/storage/db"
import {
  ChannelDeliveryRejectionTable,
  ChannelDeliveryTable as delivery,
  ChannelIngressOutcomeTable,
} from "../channel.sql"
import { MessageStore } from "@/session/message-store"
import { SessionTable, MessageTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { polishText, validateChannelDestination } from "@opencorvus-ai/channel-config"
import { enqueueParts } from "./outbound"
import { ChannelId } from "../catalog"
import { ChannelIngressValidationError } from "./schema"

const identity = { id: z.number().int().positive() }
const attempted = { ...identity, attempt: z.string().min(1) }
export const DeliveryCommand = z
  .object({
    platform: ChannelId,
    command: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("pending"), after: z.number().int().nonnegative() }).strict(),
      z.object({ kind: z.literal("ambiguous"), after: z.number().int().nonnegative() }).strict(),
      z
        .object({
          kind: z.literal("mirror"),
          sessionID: z.string().min(1),
          messageID: z.string().min(1),
          channel: z.string().min(1),
          thread: z.string(),
        })
        .strict(),
      z.object({ kind: z.literal("begin"), ...identity }).strict(),
      z.object({ kind: z.literal("reject_local"), ...identity, evidence: z.string().trim().min(1) }).strict(),
      z.object({ kind: z.literal("rejected"), ...attempted, evidence: z.string().trim().min(1) }).strict(),
      z
        .object({
          kind: z.literal("confirmed"),
          ...attempted,
          receipt: z.string().trim().min(1),
          providerID: z.string().min(1).optional(),
        })
        .strict(),
    ]),
  })
  .strict()
export const DeliveryResponse = z.object({
  status: z.enum(["page", "claimed", "conflict", "pending", "confirmed", "rejected_local", "queued", "duplicate", "incomplete"]),
  attempt: z.string().optional(),
  mirrored: z.string().optional(),
  parts: z.array(
    z.object({
      ...identity,
      attempt: z.string().optional(),
      claimedAt: z.number().optional(),
      occurrence: z.string().optional(),
      resultID: z.string().optional(),
      channel: z.string(),
      thread: z.string(),
      reply_to: z.string(),
      ordinal: z.number(),
      part: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("text"), text: z.string() }),
        z.object({ kind: z.literal("image"), mime: z.string(), url: z.string(), filename: z.string().optional() }),
      ]),
    }),
  ),
})

export class ChannelConversationRootConflictError extends Error {
  override readonly name = "ChannelConversationRootConflictError"
  constructor(
    readonly platform: string,
    readonly channel: string,
    readonly reference: string,
    readonly threads: readonly string[],
  ) {
    super(
      `Conflicting confirmed conversation roots for ${platform}/${channel} provider message ${reference}: ${threads.join(", ")}`,
    )
  }
}

export function resolveConfirmedConversationRoots(
  db: Database.TxOrDb,
  platform: string,
  channel: string,
  reference: string,
): string[] {
  const rows = db
    .select({ thread: delivery.thread })
    .from(delivery)
    .where(
      and(
        eq(delivery.project_id, Instance.project.id),
        eq(delivery.project_generation, Instance.projectGeneration),
        eq(delivery.platform, platform),
        eq(delivery.channel, channel),
        eq(delivery.provider_id, reference),
        eq(delivery.status, "confirmed"),
      ),
    )
    .all()
  return [...new Set(rows.map((row) => row.thread))]
}

export function conversationRoot(db: Database.TxOrDb, platform: string, channel: string, reference: string) {
  const roots = resolveConfirmedConversationRoots(db, platform, channel, reference)
  if (roots.length > 1) {
    throw new ChannelConversationRootConflictError(platform, channel, reference, roots)
  }
  return roots[0] ?? reference
}

// The persisted envelope is local evidence. Only the schema's public error
// category is suitable for an external conversation.
function publicAssistantError(error: { name: string }) {
  return /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? `Error: ${error.name}` : "Error: Assistant request failed"
}

export function operateDelivery({
  platform,
  command,
}: z.infer<typeof DeliveryCommand>): z.infer<typeof DeliveryResponse> {
  const owner = and(
    eq(delivery.project_id, Instance.project.id),
    eq(delivery.project_generation, Instance.projectGeneration),
    eq(delivery.platform, platform),
    sql`EXISTS (SELECT 1 FROM ${ProjectTable} WHERE ${ProjectTable.id}=${delivery.project_id}
      AND ${ProjectTable.generation}=${delivery.project_generation})`,
  )
  // Ambiguous sends block later parts in this conversation only. Never expire a send into a blind retry.
  const ready = and(
    owner,
    eq(delivery.status, "pending"),
    sql`NOT EXISTS (
    SELECT 1 FROM channel_delivery previous WHERE previous.project_id=${delivery.project_id}
    AND previous.project_generation=${delivery.project_generation} AND previous.platform=${delivery.platform}
    AND previous.channel=${delivery.channel} AND previous.thread=${delivery.thread}
    AND previous.id < ${delivery.id} AND previous.status <> 'confirmed')`,
  )
  if (command.kind === "mirror") {
    const addressIssue = validateChannelDestination({
      platform,
      channel: command.channel,
      thread: command.thread,
    })
    if (addressIssue) {
      throw new ChannelIngressValidationError({
        path: addressIssue.field,
        message: addressIssue.message,
      })
    }
    return Database.immediateTransaction((db) => {
      // Bind the persisted message, destination and generation in the same transaction as enqueue.
      const row = db
        .select({ message: MessageTable })
        .from(MessageTable)
        .innerJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
        .innerJoin(ProjectTable, eq(ProjectTable.id, SessionTable.project_id))
        .where(
          and(
            eq(ProjectTable.id, Instance.project.id),
            eq(ProjectTable.generation, Instance.projectGeneration),
            eq(SessionTable.id, command.sessionID),
            sessionNotDeletedSql(SessionTable.id),
            eq(MessageTable.id, command.messageID),
          ),
        )
        .get()
      if (!row) return { status: "conflict" as const, parts: [] }
      const { info, parts } = MessageStore.fromRowInTransaction(db, row.message)
      if (info.role === "assistant" && info.time.completed === undefined) {
        return { status: "incomplete" as const, parts: [] }
      }
      const occurrence = `${info.role}:${info.sessionID}`
      const prior = db
        .select({ id: delivery.id })
        .from(delivery)
        .where(
          and(
            owner,
            eq(delivery.channel, command.channel),
            eq(delivery.thread, command.thread),
            eq(delivery.occurrence, occurrence),
            eq(delivery.result_id, info.id),
          ),
        )
        .get()
      if (prior) return { status: "duplicate" as const, parts: [] }
      const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
      const mirrored =
        info.role === "user"
          ? text.trim() && `> ${text.trim()}`
          : [polishText(text), info.error && publicAssistantError(info.error)].filter(Boolean).join("\n")
      if (!mirrored) return { status: "incomplete" as const, parts: [] }
      enqueueParts(
        db,
        {
          project_id: Instance.project.id,
          project_generation: Instance.projectGeneration,
          platform,
          channel: command.channel,
          thread: command.thread,
          reply_to: command.thread,
          occurrence,
          result_id: info.id,
        },
        mirrored,
      )
      return { status: "queued" as const, mirrored: info.role === "assistant" ? mirrored : undefined, parts: [] }
    })
  }
  if (command.kind === "pending" || command.kind === "ambiguous")
    return Database.use((db) => ({
      status: "page" as const,
      parts: db
        .select({
          id: delivery.id,
          channel: delivery.channel,
          thread: delivery.thread,
          reply_to: delivery.reply_to,
          ordinal: delivery.ordinal,
          part: delivery.part,
          ...(command.kind === "ambiguous"
            ? {
                attempt: sql<string>`${delivery.attempt}`,
                claimedAt: delivery.time_updated,
                occurrence: delivery.occurrence,
                resultID: delivery.result_id,
              }
            : {}),
        })
        .from(delivery)
        .where(
          and(
            command.kind === "pending" ? ready : and(owner, eq(delivery.status, "ambiguous")),
            sql`${delivery.id} > ${command.after}`,
          ),
        )
        .orderBy(delivery.id)
        .limit(32)
        .all(),
    }))
  return Database.immediateTransaction((db) => {
    const id = eq(delivery.id, command.id)
    const time_updated = Date.now()
    const conflict = { status: "conflict" as const, parts: [] }
    if (command.kind === "begin") {
      const row = db
        .select({ occurrence: delivery.occurrence, result_id: delivery.result_id })
        .from(delivery)
        .where(and(id, ready))
        .get()
      if (!row) return conflict
      // The operator may have answered through another surface while disconnected.
      // Retire both the original interaction notice (occurrence = interactionID)
      // and repeated advisory panel_response prompts (result_id = interactionID),
      // while preserving successful interaction_answered acknowledgements.
      const interaction = findInteraction(row.occurrence)
      const retiredOriginal = Boolean(interaction && interaction.status !== "pending")
      let retiredAdvisory = false
      if (!retiredOriginal && row.result_id) {
        const advisoryInteraction = findInteraction(row.result_id)
        if (advisoryInteraction && advisoryInteraction.status !== "pending") {
          const outcome = db
            .select({ result: ChannelIngressOutcomeTable.result })
            .from(ChannelIngressOutcomeTable)
            .where(eq(ChannelIngressOutcomeTable.request_id, row.occurrence))
            .get()
          retiredAdvisory = (outcome?.result as { kind?: unknown } | undefined)?.kind === "panel_response"
        }
      }
      if (retiredOriginal || retiredAdvisory) {
        db.delete(delivery)
          .where(and(owner, eq(delivery.occurrence, row.occurrence), eq(delivery.status, "pending")))
          .run()
        return conflict
      }
      const attempt = randomUUID()
      const claimed = db
        .update(delivery)
        .set({ status: "ambiguous", attempt, time_updated })
        .where(and(id, ready))
        .returning({ id: delivery.id })
        .get()
      return claimed ? { status: "claimed" as const, attempt, parts: [] } : conflict
    }
    if (command.kind === "reject_local") {
      // Only a pending, unstarted head can be permanently retired on deterministic
      // local address validation failure; never retire an ambiguous in-flight send.
      const retired = db
        .delete(delivery)
        .where(and(id, ready))
        .returning({
          delivery_id: delivery.id,
          project_id: delivery.project_id,
          project_generation: delivery.project_generation,
          platform: delivery.platform,
        })
        .get()
      if (!retired) return conflict
      db.insert(ChannelDeliveryRejectionTable)
        .values({
          ...retired,
          attempt: `local:${randomUUID()}`,
          evidence: command.evidence,
          time_created: time_updated,
        })
        .run()
      return { status: "rejected_local" as const, parts: [] }
    }
    if (command.kind === "confirmed" && command.providerID) {
      const targetRow = db
        .select({ channel: delivery.channel, thread: delivery.thread })
        .from(delivery)
        .where(and(owner, id, eq(delivery.status, "ambiguous"), eq(delivery.attempt, command.attempt)))
        .get()
      if (!targetRow) return conflict
      const existingRoots = resolveConfirmedConversationRoots(db, platform, targetRow.channel, command.providerID)
      if (existingRoots.some((rootThread) => rootThread !== targetRow.thread)) {
        return conflict
      }
    }
    const change =
      command.kind === "confirmed"
        ? { status: "confirmed" as const, receipt: command.receipt, provider_id: command.providerID }
        : { status: "pending" as const, attempt: null }
    const updated = db
      .update(delivery)
      .set({ ...change, time_updated })
      .where(and(owner, id, eq(delivery.status, "ambiguous"), eq(delivery.attempt, command.attempt)))
      .returning({
        delivery_id: delivery.id,
        project_id: delivery.project_id,
        project_generation: delivery.project_generation,
        platform: delivery.platform,
      })
      .get()
    if (!updated) return conflict
    if (command.kind === "rejected") {
      db.insert(ChannelDeliveryRejectionTable)
        .values({ ...updated, attempt: command.attempt, evidence: command.evidence, time_created: time_updated })
        .run()
    }
    return { status: change.status, parts: [] }
  })
}
