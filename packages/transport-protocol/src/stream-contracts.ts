import { z } from "zod"

// SSE means Server-Sent Events. These names bind browser request evidence to
// the exact transport-owned stream instance that produced it.
export const STREAM_INSTANCE_QUERY_KEY = "opencorvus_stream_instance"
export const STREAM_LIFECYCLE_EVENT_NAME = "opencorvus:stream-lifecycle"
export const STREAM_LIFECYCLE_PROTOCOL = "opencorvus.stream-lifecycle.v1" as const
export const STREAM_SUPERSESSION_INITIATOR = "superseded" as const
export const STREAM_FAILURE_PROVENANCE = "transport" as const

export type StreamCloseInitiator =
  | "superseded"
  | "consumer-dispose"
  | "abort-signal"
  | "consumer-error"
  | "transport-error"
  | "watchdog"

interface StreamLifecycleEventBase {
  protocol: typeof STREAM_LIFECYCLE_PROTOCOL
  streamID: string
  sequence: number
  timestampMilliseconds: number
  requestURL: string
}

export type StreamLifecycleEvent =
  | (StreamLifecycleEventBase & { phase: "opened" })
  | (StreamLifecycleEventBase & {
      phase: "closing"
      initiator: StreamCloseInitiator | "transport"
      reason: string
    })
  | (StreamLifecycleEventBase & {
      phase: "failed"
      failureProvenance: typeof STREAM_FAILURE_PROVENANCE
      reason: string
    })

// ── Panel message stream ──

export function panelMessageStreamEventSchema<ResultSchema extends z.ZodType>(result: ResultSchema) {
  return z.discriminatedUnion("type", [
    z.object({ type: z.literal("start") }).strict(),
    z.object({ type: z.literal("tool"), tool: z.string() }).strict(),
    z.object({ type: z.literal("done"), result }).strict(),
    z.object({ type: z.literal("error"), message: z.string() }).strict(),
  ])
}

// ── Version Control System commit-message stream ──

export const VcsCommitMessageStreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delta"), delta: z.string() }).strict(),
  z.object({ type: z.literal("done"), message: z.string() }).strict(),
  z
    .object({
      type: z.literal("error"),
      code: z.enum(["model_not_configured", "not_git", "nothing_to_commit", "generation_failed"]),
      message: z.string(),
    })
    .strict(),
])
export type VcsCommitMessageStreamEvent = z.infer<typeof VcsCommitMessageStreamEvent>

// ── Pseudo Terminal output stream ──

export const PtyStreamEnd = z.discriminatedUnion("type", [
  z.object({ type: z.literal("exit"), exitCode: z.number().int().nullable() }).strict(),
  z.object({ type: z.literal("close"), code: z.number().int(), reason: z.string() }).strict(),
])
export type PtyStreamEnd = z.infer<typeof PtyStreamEnd>

export const PtyOutputStreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("data"), data: z.string() }).strict(),
  z
    .object({
      type: z.literal("cursor"),
      cursor: z.number().int().nonnegative(),
      from: z.number().int().nonnegative(),
      truncated: z.boolean(),
    })
    .strict(),
  ...PtyStreamEnd.options,
])
export type PtyOutputStreamEvent = z.infer<typeof PtyOutputStreamEvent>

export const McpAppHostEvent = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("mcp-app.connected") }).strict(),
    z.object({ type: z.literal("mcp-app.heartbeat") }).strict(),
    z.object({ type: z.literal("mcp-app.lifecycle_changed"), artifactID: z.string().min(1) }).strict(),
    z.object({ type: z.literal("tools/list_changed"), serverID: z.string() }).strict(),
    z.object({ type: z.literal("resources/list_changed"), serverID: z.string() }).strict(),
    z.object({ type: z.literal("prompts/list_changed"), serverID: z.string() }).strict(),
  ])
  .meta({ ref: "McpAppHostEvent" })
export type McpAppHostEvent = z.infer<typeof McpAppHostEvent>

// ── Mailbox change stream ──

export const MailboxChangeStreamEvent = z
  .object({
    type: z.literal("mailbox.changed"),
    sourceType: z.string().min(1),
    messageID: z.string().min(1),
    taskID: z.string().min(1).nullable(),
    sequence: z.number(),
  })
  .strict()
export type MailboxChangeStreamEvent = z.infer<typeof MailboxChangeStreamEvent>
