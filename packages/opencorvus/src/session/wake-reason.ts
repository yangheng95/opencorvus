import type { UserMessagePersistenceHooks } from "./prompt/parts"
import { Identifier } from "@/id/id"
import { MissionOperatorWakeReason } from "@/mission/operator-wake-reason"
import { SchedulerEventWakeReason } from "@/protocol/scheduler-event-wake-reason"
import { SchedulerMessageWakeReason } from "@/protocol/scheduler-message-wake-reason"
import { MissionProcessRecoveryWakeReason } from "./mission-process-recovery-schema"
import z from "zod"
import { ContinuousGoalWakeReason } from "@/continuous-goal/schema"

/** Durable codec for authored scheduler/control wake provenance. This module
 * deliberately has no Session runtime imports so transaction-local readers do
 * not create a Session -> scheduler -> Session initialization cycle. */
export const SessionWakeReason = z.discriminatedUnion("source", [
  ContinuousGoalWakeReason,
  MissionOperatorWakeReason,
  MissionProcessRecoveryWakeReason,
  z.object({
    source: z.literal("conversation.handoff"),
    callerSessionID: Identifier.schema("session"),
    callerMessageID: Identifier.schema("message"),
    targetExperience: z.literal("work"),
  }),
  z
    .object({
      source: z.literal("api.chat"),
      requestID: z.string().trim().min(1).max(200),
      requestFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict(),
  SchedulerMessageWakeReason,
  z.object({
    source: z.literal("scheduler.automation"),
    jobID: z.string(),
    jobName: z.string(),
    fireID: z.string(),
    scope: z.enum(["session", "project", "global"]),
    recurrence: z.string().nullable(),
  }),
  SchedulerEventWakeReason,
])

export type SessionWakeReason = z.infer<typeof SessionWakeReason>

export function consumedWakeControls(reason: SessionWakeReason, controlID?: string): NonNullable<UserMessagePersistenceHooks["controls"]> {
  return (info) => [{
    id: controlID,
    sessionID: info.sessionID,
    kind: "wake_reason",
    status: "consumed",
    owner: reason.source,
    payload: { messageID: info.id, wake_reason: reason },
  }]
}

export function reasonExtra(reason: SessionWakeReason): { wake_reason: SessionWakeReason } {
  return { wake_reason: SessionWakeReason.parse(reason) }
}

/**
 * JSON path to one wake-reason field inside a persisted Message row.
 *
 * `reasonExtra` is the only encoder, so the shape it produces is stated here
 * too rather than copied into SQL string literals in other modules. Callers
 * bind the returned path as a `json_extract` argument; the field name is
 * checked against the union so a renamed discriminant fails to compile
 * instead of silently matching nothing.
 */
export function reasonJSONPath(field: SessionWakeReason extends infer R ? (R extends object ? keyof R : never) : never) {
  return `$.extra.wake_reason.${String(field)}`
}
