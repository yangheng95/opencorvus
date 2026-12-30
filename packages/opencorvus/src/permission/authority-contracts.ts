import { BusEvent } from "@/bus/bus-event"
import { Log } from "@/util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import { AsyncLocalStorage } from "node:async_hooks"
import z from "zod"
import { InteractionUserInput } from "@/memory/interaction-user-input"
import { ToolInvocationProviderKind } from "./invocation"
import { PermissionDecision } from "./decision"
import { PermissionIdentity, PermissionMode, PermissionRequest } from "./types"

export const log = Log.create({ service: "permission-authority" })
export const Identity = PermissionIdentity
export const Mode = PermissionMode
export type Mode = z.infer<typeof Mode>

export const Decision = PermissionDecision
export type Decision = z.infer<typeof Decision>

export const Request = PermissionRequest
export type Request = z.infer<typeof Request>

export const LedgerEvent = z
  .object({
    id: Identity,
    request_id: Identity,
    project_id: z.string().nullable(),
    session_id: z.string().nullable(),
    task_id: z.string().nullable(),
    message_id: z.string().nullable(),
    tool_call_id: z.string().nullable(),
    attempt_id: Identity.nullable(),
    event_type: z.string(),
    mode: Mode.nullable(),
    policy_revision: z.string().nullable(),
    provider_kind: z.string().nullable(),
    provider_id: z.string().nullable(),
    provider_digest: z.string().nullable(),
    tool_name: z.string().nullable(),
    effect_class: z.string().nullable(),
    scope_version: z.string().nullable(),
    scope: z.record(z.string(), z.unknown()).nullable(),
    fingerprint: z.string().nullable(),
    summary: z.string().nullable(),
    decision_scope: z.string().nullable(),
    source_event_id: Identity.nullable(),
    decision_slot: Identity.nullable(),
    outcome_slot: Identity.nullable(),
    actor_id: z.string().nullable(),
    reason: z.string().nullable(),
    time_created: z.number(),
  })
  .passthrough()

export const ActorID = z
  .string()
  .regex(/\S/, "actorID must contain a non-whitespace character")
  .refine((value) => value.isWellFormed(), "actorID must contain valid Unicode scalar values")
  .trim()
  .min(1)

export const Reply = z
  .object({
    requestID: Identity,
    decision: Decision,
    actorID: ActorID.default("local-operator"),
    message: z
      .string()
      .refine((value) => value.isWellFormed(), "message must contain valid Unicode scalar values")
      .optional(),
    autoReply: z.boolean().default(false),
  })
  .meta({ ref: "PermissionReply" })
export type Reply = z.infer<typeof Reply>

export const UserReply = Reply.extend({ userInput: InteractionUserInput }).omit({ autoReply: true })
export type UserReply = z.infer<typeof UserReply>

export const Resolution = z.object({
  request: Request,
  decision: Decision,
  eventID: Identity,
  outcomeStatus: z.enum(["resolved", "cancelled", "stale"]).optional(),
  outcomeReason: z.string().optional(),
})
export type Resolution = z.infer<typeof Resolution>

export const ReplyDisposition = z.enum(["committed", "replayed", "conflict", "cancelled", "stale"])
export type ReplyDisposition = z.infer<typeof ReplyDisposition>

/**
 * Derive the caller's exact reply disposition from the single committed
 * permission ledger winner without adding a second ledger.
 */
export function classifyPermissionReplyDisposition(
  requestedDecision: Decision,
  resolution: Pick<Resolution, "decision" | "outcomeStatus">,
  won?: boolean,
): ReplyDisposition {
  if (resolution.outcomeStatus === "cancelled") return "cancelled"
  if (resolution.outcomeStatus === "stale") return "stale"
  if (resolution.decision !== requestedDecision) return "conflict"
  return won === false ? "replayed" : "committed"
}

export const Reconciliation = z
  .object({
    attemptID: Identity,
    outcome: z.enum(["execution_succeeded", "execution_failed"]),
    actorID: z.string().min(1).default("local-operator"),
    reason: z.string().min(1),
  })
  .meta({ ref: "PermissionExecutionReconciliation" })
export type Reconciliation = z.infer<typeof Reconciliation>

export const Event = {
  Asked: BusEvent.define("permission.asked", Request),
  Terminated: BusEvent.define("permission.terminated", z.object({
    projectID: z.string().min(1),
    sessionID: z.string().min(1),
    requestID: Identity,
    ledgerEventID: Identity,
    status: z.enum(["cancelled", "stale"]),
  })),
  Replied: BusEvent.define(
    "permission.replied",
    z.object({
      sessionID: z.string(),
      requestID: Identity,
      decision: Decision,
      actorID: z.string(),
      autoReply: z.boolean(),
      userInput: InteractionUserInput.optional(),
    }),
  ),
}

export type Waiter = (error?: Error) => void
export const exactContinuation = new AsyncLocalStorage<string>()
export const executionContext = new AsyncLocalStorage<{
  request: Request
  lease: EffectLease
  active: boolean
  recovering: boolean
  mcpResultReceived: boolean
}>()

export type EffectLease = {
  id: string
  ownerOccurrenceID: string
  targetID: string
}

export type InvocationIdentity = Readonly<{
  projectID: string
  sessionID: string
  messageID: string
  toolCallID: string
  parentToolCallID?: string
  parentToolName?: string
  toolPartID?: string
  providerKind: z.infer<typeof ToolInvocationProviderKind>
  providerID: string
  providerDigest?: string
  requiresMcpExecutionContext?: boolean
  toolName: string
  args: unknown
}>

export const McpTask = z.object({
  taskId: z.string().min(1),
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
  ttl: z.number().nullable(),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  pollInterval: z.number().optional(),
  statusMessage: z.string().optional(),
})
export type McpTask = z.infer<typeof McpTask>

export const PermissionDecisionIneligibleError = NamedError.create(
  "PermissionDecisionIneligibleError",
  z.object({
    requestID: z.string(),
    decision: z.string(),
    eligibleChoices: z.array(z.string()),
    message: z.string(),
  }),
)

export class RejectedError extends Error {
  override readonly name = "PermissionRejectedError"

  constructor(
    readonly requestID: string,
    message?: string,
    readonly source: "automatic" | "operator" | "cancelled" | "stale" = "operator",
  ) {
    const description = source === "cancelled" ? "The permission request was cancelled"
      : source === "stale" ? "The permission request is no longer current"
      : "The operator denied this Tool call"
    super(source === "automatic" ? message || "The Tool call was denied automatically."
      : message ? `${description}: ${message}` : `${description}.`)
  }
}

export class PermissionIdentityCollisionError extends Error {
  override readonly name = "PermissionIdentityCollisionError"
  readonly code = "PERMISSION_IDENTITY_COLLISION"

  constructor(
    readonly identity: string,
    readonly family: "request" | "attempt",
  ) {
    super(`Compact Permission ${family} identity ${identity} is already bound to different canonical material`)
  }
}

export class PermissionPausedError extends Error {
  constructor(readonly requestID: string) {
    super(`Permission request ${requestID} remains durably pending after runtime release.`)
  }
}

export class OutcomeUnknownError extends Error {
  constructor(readonly attemptID: string) {
    super(`Tool execution ${attemptID} has an unknown outcome and must be reconciled before retry.`)
  }
}

export class ExecutionAlreadySucceededError extends Error {
  constructor(
    readonly requestID: string,
    readonly attemptID: string,
    readonly toolPartID?: string,
  ) {
    super(`Tool execution ${attemptID} already succeeded; its result belongs to the canonical Session ToolPart.`)
    this.name = "ExecutionAlreadySucceededError"
  }
}

export class StaleContinuationError extends Error {
  constructor(
    readonly requestID: string,
    message?: string,
  ) {
    super(message ? `Permission continuation is stale: ${message}` : "Permission continuation is stale.")
    this.name = "StaleContinuationError"
  }
}
