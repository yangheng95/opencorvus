import type { Bus } from "@/bus"
import z from "zod"
import { type EventJobFireCausationEntry } from "./event.sql"
import { type EventJobFireRow, type EventJobRow } from "./event-projection"
import { type ScheduledToolOccurrence } from "./tool-occurrence"

export const MatchSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
export type Match = z.infer<typeof MatchSchema>
export type EventEnvelope = Bus.Envelope
export type EventJob = EventJobRow
export type ScheduleToolCausation = { occurrence: ScheduledToolOccurrence; inputDigest: string }
export type EventJobFire = EventJobFireRow

export const EventJobView = z
  .object({
    id: z.string(),
    name: z.string(),
    eventType: z.string(),
    match: MatchSchema,
    prompt: z.string(),
    sessionId: z.string().nullable().describe("Configured session target, or null to allocate a session per fire."),
    enabled: z.boolean(),
    oneShot: z.boolean(),
    cooldownMs: z.number(),
    lastRun: z.number().nullable(),
    lastEvent: z.string().nullable(),
    failureCount: z.number(),
    lastError: z.string().nullable(),
  })
  .meta({ ref: "EventJobView" })
export type EventJobView = z.infer<typeof EventJobView>

export const EventJobCreateInput = z
  .object({
    name: z.string(),
    eventType: z.string(),
    match: MatchSchema.optional(),
    prompt: z.string(),
    sessionId: z.string().optional(),
    enabled: z.boolean().optional(),
    oneShot: z.boolean().optional(),
    cooldownMs: z.number().int().min(0).optional(),
  })
  .strict()
export type CreateEventJobInput = z.infer<typeof EventJobCreateInput> & { projectId: string }

export const EventJobUpdateInput = z.object({ enabled: z.boolean() }).strict()
export type UpdateEventJobInput = z.infer<typeof EventJobUpdateInput> & { projectId: string; id: string }

export type FireCausation = {
  parentFireID?: string
  ancestry: EventJobFireCausationEntry[]
}

export const FIRE_LEASE_MS = 30_000
