import { SessionWake } from "@/session/wake"
import { type GlobalConversationCreator } from "./contracts"
import { Log } from "@/util/log"
import { FifoPermitPool } from "@/util/queue"
import { globalExecutionCapacity } from "@/runtime/execution-capacity"
import { type ScheduledToolOccurrence } from "../tool-occurrence"
import { type AutomationRow } from "../automation-projection"
import { AutomationFireTable } from "../automation.sql"
import type { SchedulerExecutionInactivityFence } from "../execution-inactivity"

export const runtimeState: {
  wakeSessionForTest?: typeof SessionWake.wakeWithReceipt
  beforeMissionSessionAdmissionForTest?: () => void | Promise<void>
  beforeRunReservationForTest?: () => void | Promise<void>
  afterRunReservationForTest?: (input: { runIDs: string[] }) => void | Promise<void>
  afterExecutionPermitForTest?: () => void | Promise<void>
  claimClockForTest?: () => number
  globalConversationCreator?: GlobalConversationCreator
  executionCapacityForTest?: number
  globalRunning: boolean
  wakeActivePoll?: () => void
  leaseRenewTimerFactoryForTest?: LeaseRenewTimerFactory
  failurePersistenceHookForTest?: (phase: "before" | "after") => void | Promise<void>
} = { globalRunning: false }

export const log = Log.create({ service: "automation-service" })

export const POLL_INTERVAL_MS = 1_000
export const LEASE_MS = 2 * 60 * 1000
export const LEASE_RENEW_MS = 30 * 1000
export const HEARTBEAT_BUSY_RETRY_MS = 30 * 1000
export const MAX_BACKOFF_MS = 5 * 60 * 1000
export const MAX_FIRE_ATTEMPTS = 5
export const executionPermits = new FifoPermitPool(4)

export async function executionCapacity(): Promise<number> {
  return runtimeState.executionCapacityForTest ?? (await globalExecutionCapacity("automation"))
}

export async function acquireExecutionPermit(signal?: AbortSignal): Promise<() => void> {
  executionPermits.resize(await executionCapacity())
  return executionPermits.acquire(signal)
}

export type ScheduleToolCausation = {
  occurrence: ScheduledToolOccurrence
  inputDigest: string
}

export type AutomationDefinitionWriteSource =
  | { kind: "http"; requestID: string }
  | { kind: "tool"; causation: ScheduleToolCausation }

export function requireGlobalConversationCreator(): GlobalConversationCreator {
  if (!runtimeState.globalConversationCreator) {
    throw new Error("Global Automation conversation creator is not bound by the process runtime.")
  }
  return runtimeState.globalConversationCreator
}

export type LeaseRenewTimerFactory = (renew: () => boolean) => Disposable

export type FireExecution = {
  job: AutomationRow
  owner: string
  now: number
  fire: typeof AutomationFireTable.$inferSelect
  inactivityFence: SchedulerExecutionInactivityFence
}
