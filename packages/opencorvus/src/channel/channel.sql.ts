import { sql } from "drizzle-orm"
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

export type ChannelIngressEffect =
  | { kind: "control"; taskID?: string }
  | {
      kind: "interaction"
      interactionID: string
      taskID: string
      sessionID: string
      requestID: string
      type: "permission" | "question"
    }

export const ChannelIngressAcceptedTable = sqliteTable(
  "channel_ingress_accepted",
  {
    id: text().primaryKey(),
    project_id: text().notNull(),
    project_generation: text(),
    effect: text({ mode: "json" }).$type<ChannelIngressEffect>(),
    platform: text().notNull(),
    request_id: text().notNull(),
    input: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
    time_created: integer().notNull(),
  },
  (table) => [
    uniqueIndex("channel_ingress_accepted_source_idx").on(table.project_id, table.platform, table.request_id),
    index("channel_ingress_accepted_project_time_idx").on(table.project_id, table.time_created),
    check(
      "channel_ingress_payload_owner_shape",
      sql`
      json_type(${table.input}, '$.platform') IS NULL
      AND json_type(${table.input}, '$.request_id') IS NULL
    `,
    ),
  ],
)

export const ChannelIngressOutcomeTable = sqliteTable("channel_ingress_outcome", {
  request_id: text()
    .primaryKey()
    .references(() => ChannelIngressAcceptedTable.id, { onDelete: "cascade" }),
  result: text({ mode: "json" }).$type<unknown>().notNull(),
  time_created: integer().notNull(),
})

export type DeliveryPart =
  | { kind: "text"; text: string }
  | { kind: "image"; mime: string; url: string; filename?: string }

export const ChannelDeliveryTable = sqliteTable(
  "channel_delivery",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    project_id: text().notNull(),
    project_generation: text().notNull(),
    occurrence: text().notNull(),
    result_id: text().notNull(),
    platform: text().notNull(),
    channel: text().notNull(),
    thread: text().notNull(),
    reply_to: text().notNull(),
    ordinal: integer().notNull(),
    part: text({ mode: "json" }).$type<DeliveryPart>().notNull(),
    status: text({ enum: ["pending", "ambiguous", "confirmed"] }).notNull(),
    attempt: text(),
    receipt: text(),
    provider_id: text(),
    time_updated: integer().notNull(),
  },
  (t) => [
    uniqueIndex("channel_delivery_identity").on(
      t.project_id,
      t.project_generation,
      t.occurrence,
      t.result_id,
      t.platform,
      t.channel,
      t.thread,
      t.ordinal,
    ),
    index("channel_delivery_pending").on(t.project_id, t.project_generation, t.platform, t.status, t.id),
    index("channel_delivery_order").on(t.project_id, t.project_generation, t.platform, t.channel, t.thread, t.id),
    index("channel_delivery_reply").on(t.project_id, t.project_generation, t.platform, t.channel, t.provider_id),
  ],
)

// Answered interactions retire pending parts. Keep their rejection evidence and original
// owner independently of the queue row, whose AUTOINCREMENT identity is never reused.
export const ChannelDeliveryRejectionTable = sqliteTable(
  "channel_delivery_rejection",
  {
    delivery_id: integer().notNull(),
    attempt: text().notNull(),
    project_id: text().notNull(),
    project_generation: text().notNull(),
    platform: text().notNull(),
    evidence: text().notNull(),
    time_created: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.delivery_id, table.attempt] }),
    index("channel_delivery_rejection_owner_idx").on(table.project_id, table.project_generation, table.platform),
    check("channel_delivery_rejection_evidence", sql`length(trim(${table.evidence})) > 0`),
  ],
)
