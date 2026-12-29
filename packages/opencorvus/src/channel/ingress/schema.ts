import { ControlMessageResult } from "@/control/message-schema"
import { TaskChannelBindingProjectConflictError, TaskGlobalProjectBindingError } from "@/engine/task-project-error"
import { ChannelId } from "../catalog"
import { isModelReference } from "@/provider/model-ref"
import { ChannelIngressAcceptedTable } from "../channel.sql"
import { NamedError } from "@opencorvus-ai/util/error"
import { nonBlankUntrimmedUnicodeString, wellFormedUnicodeString } from "@/util/unicode-schema"
import { decimalCursor, httpQueryLimit } from "@/server/query-schema"
import z from "zod"

export const ChannelIngressValidationError = NamedError.create(
  "ChannelIngressValidationError",
  z.object({
    message: z.string(),
    path: z.string(),
  }),
)

export type Accepted = typeof ChannelIngressAcceptedTable.$inferSelect
export const CHANNEL_CAUSATION_SOURCE = "channel.ingress"
export const MessageAttachmentInput = z
  .object({
    filename: wellFormedUnicodeString().trim().min(1),
    mime: wellFormedUnicodeString().trim().min(1),
    url: wellFormedUnicodeString().optional(),
    data: wellFormedUnicodeString().optional(),
  })
  .strict()

const NonBlankExternalIdentifier = nonBlankUntrimmedUnicodeString()

const CanonicalExternalRequestID = NonBlankExternalIdentifier.transform((value) => value.trim())

export const ChannelIngressInput = z
  .object({
    platform: ChannelId,
    channel: NonBlankExternalIdentifier,
    thread: NonBlankExternalIdentifier,
    reply_to: NonBlankExternalIdentifier.optional(),
    text: wellFormedUnicodeString(),
    task_id: NonBlankExternalIdentifier.optional(),
    user_id: wellFormedUnicodeString().optional(),
    request_id: CanonicalExternalRequestID,
    source: wellFormedUnicodeString().optional(),
    model: z
      .string()
      .refine(isModelReference, {
        message: 'Model must be in the format "provider/model".',
      })
      .optional(),
    allow_create: z.boolean().default(true),
    attachments: MessageAttachmentInput.array().default([]),
  })
  .strict()

export const ChannelDirectResult = z
  .object({
    kind: z.enum(["panel_response", "interaction"]),
    message: z.string(),
    task_id: z.string().optional(),
    interaction_id: z.string().optional(),
    attachments: z.never().optional(),
  })
  .strict()

export const ChannelIngressResult = z.union([ControlMessageResult, ChannelDirectResult])

const channelIngressLimit = httpQueryLimit(32)

export const ChannelIngressInspectionQuery = z
  .object({
    projectID: z.string().min(1).optional(),
    field: z.enum(["input", "effect", "outcome"]).default("input"),
    byteOffset: z.pipe(decimalCursor(z.number().int().min(0)).optional(), z.number().int().min(0).default(0)),
    afterSource: z.string().optional(),
    limit: z.pipe(channelIngressLimit.in, channelIngressLimit.out.default(16)),
  })
  .strict()

export const ChannelIngressInspection = z.object({
  acceptedID: z.string(),
  requestID: z.string(),
  platform: z.string(),
  projectID: z.string(),
  projectGeneration: z.string().nullable(),
  currentProjectGeneration: z.string().nullable(),
  owner: z.enum(["current", "retired", "unknown"]),
  effect: z.enum(["control", "interaction"]).nullable(),
  acceptedAt: z.number(),
  outcomeRecorded: z.boolean(),
  body: z.object({
    field: ChannelIngressInspectionQuery.shape.field,
    encoding: z.literal("base64"),
    byteOffset: z.number(),
    totalBytes: z.number(),
    data: z.string(),
    nextByteOffset: z.number().nullable(),
  }),
  sourceOccurrences: z.array(z.object({ occurrenceID: z.string(), type: z.string() })),
  nextSource: z.string().nullable(),
  lease: z
    .object({
      id: z.string(),
      target: z.string(),
      target_id: z.string(),
      owner_occurrence_id: z.string(),
      time_activated: z.number(),
      expires_at: z.number(),
    })
    .nullable(),
})

const diagnostic = { message: z.string(), diagnostic: ChannelIngressInspection }
export const ChannelIngressConflict = z
  .discriminatedUnion("name", [
    z.object({
      name: z.literal("ChannelIngressOutcomeUnknownError"),
      data: z.object({
        code: z.literal("CHANNEL_INGRESS_OUTCOME_UNKNOWN"),
        message: z.string(),
        requestID: z.string(),
        diagnostic: ChannelIngressInspection.optional(),
      }),
    }),
    z.object({
      name: z.literal("ChannelIngressProcessingError"),
      data: z.object({ code: z.literal("CHANNEL_INGRESS_PROCESSING"), ...diagnostic }),
    }),
    z.object({
      name: z.literal("ChannelIngressPayloadConflictError"),
      data: z.object({
        code: z.literal("CHANNEL_INGRESS_PAYLOAD_CONFLICT"),
        message: z.string(),
        requestID: z.string(),
        acceptedID: z.string(),
      }),
    }),
    z.object({
      name: z.literal("ChannelIngressOwnerConflictError"),
      data: z.object({ code: z.literal("CHANNEL_INGRESS_OWNER_CONFLICT"), ...diagnostic }),
    }),
    z.object({
      name: z.literal("ChannelIngressProjectContextConflictError"),
      data: z.object({
        code: z.literal("CHANNEL_INGRESS_PROJECT_CONTEXT_CONFLICT"),
        message: z.string(),
        requestID: z.string(),
        projectID: z.string(),
        contextGeneration: z.string(),
        currentGeneration: z.string().nullable(),
      }),
    }),
    TaskChannelBindingProjectConflictError.Schema,
    TaskGlobalProjectBindingError.Schema,
  ])
  .meta({ ref: "ChannelIngressConflict" })
