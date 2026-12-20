import type { Bus } from "@/bus"
import { type EventJobFireCausationEntry } from "./event.sql"
import { type EventJobFireRow, type EventJobRow } from "./event-projection"
import { type ScheduledToolOccurrence } from "./tool-occurrence"

export type Match = Record<string, string | number | boolean>
export type EventEnvelope = Bus.Envelope
export type EventJob = EventJobRow
export type ScheduleToolCausation = { occurrence: ScheduledToolOccurrence; inputDigest: string }
export type EventJobFire = EventJobFireRow

export type EventJobView = {
  id: string
  name: string
  eventType: string
  match: Match
  prompt: string
  enabled: boolean
  oneShot: boolean
  cooldownMs: number
  lastRun: number | null
  lastEvent: string | null
  failureCount: number
  lastError: string | null
}

export type CreateEventJobInput = {
  name: string
  eventType: string
  match?: Match
  prompt: string
  projectId: string
  sessionId?: string
  oneShot?: boolean
  cooldownMs?: number
}

export type FireCausation = {
  parentFireID?: string
  ancestry: EventJobFireCausationEntry[]
}

export const FIRE_LEASE_MS = 30_000
