import z from "zod"
import { TaskCancellationRequestBody } from "@opencorvus-ai/transport-protocol"
import { Identifier } from "@/id/id"
import { TaskActivityStatus } from "@/engine/model"
import {
  ConversationHistoryFields,
  ConversationHistoryQuery,
  conversationHistoryCursor,
} from "@/conversation/history-window"
import { SessionArchiveTimestamp } from "@/session/archive-target"

export { SessionArchiveTimestamp }

export const HttpEmptyQuery = z.object({}).strict()

export const HttpQueryBoolean = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .meta({ description: 'Strict HTTP query boolean. Accepts only "true" or "false".' })

// Sequences, page limits, and timestamps use decimal integers. Hex, scientific
// notation, empty values, and prefixes must not silently coerce query params.
export function decimalCursor<T extends z.ZodNumber | z.ZodDefault<z.ZodNumber>>(schema: T) {
  return z.preprocess((value) => (typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value), schema)
}

export function httpQueryLimit(max = 200) {
  return decimalCursor(z.number().int().min(1).max(max))
}

export function httpQueryLimitWithDefault(max: number, fallback: number) {
  return decimalCursor(z.number().int().min(1).max(max).default(fallback))
}

export const HttpQueryLimit = httpQueryLimit(200)

const ArchiveTimestamp = z.number().int().positive()
export const ArchiveDeleteQuery = z
  .object({ expectedArchivedAt: decimalCursor(ArchiveTimestamp).optional() })
  .strict()
export const SessionArchiveDeleteQuery = z
  .object({ expectedArchivedAt: decimalCursor(SessionArchiveTimestamp).optional() })
  .strict()
export const ArchiveDeleteBody = TaskCancellationRequestBody.extend({ expectedArchivedAt: ArchiveTimestamp.optional() })

export const HttpEventCursor = decimalCursor(z.number().int().nonnegative())
export const HttpCursorTime = HttpEventCursor

export function compoundCursor(...keys: string[]) {
  return (value: Record<string, unknown>, ctx: z.RefinementCtx) => {
    if (keys.every((key) => value[key] === undefined)) return
    const missing = keys.find((key) => value[key] === undefined)
    if (missing)
      ctx.addIssue({ code: "custom", path: [missing], message: `${keys.join(", ")} must be supplied together` })
  }
}

export function compoundCursorDescription(label: string, keys: readonly string[]) {
  return `${label}. Must be supplied together with all compound cursor fields: ${keys.join(", ")}.`
}

export const HttpTaskListQuery = z.strictObject({
  q: z.string().optional(),
  status: TaskActivityStatus.optional(),
  limit: httpQueryLimit(100).optional(),
})

export const HttpOptionalDirectoryQuery = z
  .string()
  .superRefine((value, ctx) => {
    if (value.length > 0 && value.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "Directory filter must not be whitespace-only",
      })
    }
  })
  .transform((value) => {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : undefined
  })
  .optional()

export const HttpGlobalTaskListQuery = z
  .strictObject({
    ...HttpTaskListQuery.shape,
    taskID: Identifier.schema("task").optional(),
    directory: HttpOptionalDirectoryQuery,
    limit: HttpQueryLimit.optional(),
    cursor: HttpCursorTime.optional().meta({
      description: compoundCursorDescription("Compound cursor timestamp (milliseconds since epoch)", ["cursor", "cursorTaskID"]),
    }),
    cursorTaskID: Identifier.schema("task")
      .optional()
      .meta({
        description: compoundCursorDescription("Compound cursor task ID", ["cursor", "cursorTaskID"]),
      }),
  })
  .superRefine(compoundCursor("cursor", "cursorTaskID"))

export const HttpTaskEventQuery = z
  .strictObject({
    after: HttpEventCursor.optional().meta({ description: "Resume after this durable task-event sequence." }),
    after_live: HttpEventCursor.optional().meta({
      description: "Resume live projection after this sequence. Omit to skip live replay.",
    }),
    after_live_epoch: HttpEventCursor.optional().meta({
      description: "The live projection epoch the after_live cursor belongs to.",
    }),
  })
  .refine((value) => value.after_live_epoch === undefined || value.after_live !== undefined, {
    path: ["after_live"],
    message: "after_live_epoch requires after_live",
  })
  .refine((value) => !value.after_live || value.after_live_epoch !== undefined, {
    path: ["after_live_epoch"],
    message: "Positive after_live requires after_live_epoch",
  })

export const HttpSessionPageQuery = z
  .strictObject({
    cursorUpdated: HttpCursorTime.optional().meta({
      description: compoundCursorDescription("Compound cursor updated timestamp (milliseconds since epoch)", [
        "cursorUpdated",
        "cursorSessionID",
      ]),
    }),
    cursorSessionID: Identifier.schema("session")
      .optional()
      .meta({
        description: compoundCursorDescription("Compound cursor session ID", ["cursorUpdated", "cursorSessionID"]),
      }),
    search: z.string().optional().meta({ description: "Case-insensitive text search across title, ID, or directory" }),
    limit: HttpQueryLimit.optional().meta({ description: "Maximum number of sessions to return" }),
  })
  .superRefine(compoundCursor("cursorUpdated", "cursorSessionID"))

export const HttpSessionListQuery = HttpSessionPageQuery.safeExtend({
  directory: HttpOptionalDirectoryQuery.meta({ description: "Filter sessions by project directory" }),
  archived: HttpQueryBoolean.optional().meta({ description: "Include archived sessions (default false)" }),
})

// Replace the timestamp field at the HTTP boundary, then reuse the domain
// transform that binds the message identity and timestamp to the order key.
const HttpHistoryFields = ConversationHistoryFields.extend({
  before: decimalCursor(z.number().int().positive()).optional(),
})
export const HttpTaskTranscriptQuery = HttpHistoryFields.pipe(ConversationHistoryQuery.out)
const eventCursor = HttpEventCursor.optional().meta({
  description: "Continue execution events for this message page after this sequence.",
})
export const HttpTaskHistoryQuery = HttpHistoryFields.extend({ after_event_sequence: eventCursor }).transform(
  (query, ctx) => ({ ...query, before: conversationHistoryCursor(query, ctx) }),
)

export const HttpSessionHistoryQuery = HttpHistoryFields.extend({
  scope: z.enum(["session", "tree"]).default("tree"),
}).transform((query, ctx) => ({ ...query, before: conversationHistoryCursor(query, ctx) }))

export const HttpTaskSessionQuery = HttpHistoryFields.extend({
  after_event_sequence: eventCursor,
  after_live_sequence: HttpEventCursor.optional().meta({
    description: compoundCursorDescription("Resume the live transcript after this sequence", [
      "after_live_sequence",
      "after_live_epoch",
    ]),
  }),
  after_live_epoch: HttpEventCursor.optional().meta({
    description: compoundCursorDescription("The live projection epoch the after_live_sequence cursor belongs to", [
      "after_live_sequence",
      "after_live_epoch",
    ]),
  }),
})
  .superRefine(compoundCursor("after_live_sequence", "after_live_epoch"))
  .superRefine((value, ctx) => {
    if (
      value.after_event_sequence !== undefined &&
      (value.after_live_sequence !== undefined || value.after_live_epoch !== undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["after_event_sequence"],
        message: "after_event_sequence cannot be combined with after_live_sequence or after_live_epoch",
      })
    }
  })
  .transform((query, ctx) => ({ ...query, before: conversationHistoryCursor(query, ctx) }))
